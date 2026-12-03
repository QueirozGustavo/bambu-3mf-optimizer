"""No-AMS converter & color splitter for Bambu Studio ``.3mf`` projects (stdlib only).

Supports three practical workflows for printers without an AMS (or to avoid
multi-hour purge waste):
  1. ``split_by_color``: splits multi-part multicolor ``.3mf`` projects into
     separate printable single-color ``.3mf`` files (one per color/extruder,
     prime tower disabled, grounded to Z = 0).
  2. ``convert_single_color``: strips AMS painting, prime tower, and multi-slot
     filament arrays into one clean single-spool ``.3mf``.
  3. ``analyze_noams``: detects extruder color groups, painted colors, and
     Z-height layer transitions (Pause-at-Layer manual spool swaps for signs,
     cards, coasters, and relief models).
"""

from __future__ import annotations

import copy
import io
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from . import geometry

PROJECT_SETTINGS = "Metadata/project_settings.config"
MODEL_SETTINGS = "Metadata/model_settings.config"
ROOT_MODEL = "3D/3dmodel.model"

_PAINT_ATTR_RE = re.compile(r'\s+(?:paint_color|mmu_segmentation)="[^"]*"')
_EXTRUDER_META_RE = re.compile(
    r'(<metadata\b[^>]*\bkey="extruder"[^>]*\bvalue=")[^"]*(")',
    re.IGNORECASE,
)
_ITEM_TAG_RE = re.compile(r"<item\b[^>]*/>|<item\b[^>]*>.*?</item>", re.DOTALL)
_BUILD_BLOCK_RE = re.compile(r"(<build\b[^>]*>)(.*?)(</build>)", re.DOTALL)
_OBJECTID_RE = re.compile(r'\bobjectid="([^"]+)"')
_TRANSFORM_RE = re.compile(r'\btransform="([^"]*)"')


def _as_list(val: Any) -> list:
    if val is None:
        return []
    return list(val) if isinstance(val, list) else [val]


def _first(val: Any) -> Any:
    if isinstance(val, list):
        return val[0] if val else None
    return val


def _num(val: Any, default: float = 0.0) -> float:
    try:
        raw = _first(val)
        return float(str(raw).strip().rstrip("%")) if raw is not None else default
    except (TypeError, ValueError):
        return default


def _norm_hex(raw: Any) -> str | None:
    if not raw:
        return None
    s = str(raw).strip().lstrip("#")
    if len(s) == 8:
        s = s[:6]
    if len(s) == 6 and all(c in "0123456789abcdefABCDEF" for c in s):
        return f"#{s.upper()}"
    return None


def decode_paint_color_slot(code: str | None) -> int | None:
    """Decode Bambu Studio leaf triangle ``paint_color`` code back to 1-based slot.

    Matches Bambu Studio right-to-left nibble encoding:
      - ``"4"`` -> slot 1
      - ``"8"`` -> slot 2
      - ``"<X>C"`` -> slot ``3 + int(X, 16)``
    For subdivided triangles (longer strings), inspects the last leaf token.
    """
    if not code:
        return None
    s = str(code).strip().upper()
    if not s:
        return None
    if s == "4":
        return 1
    if s == "8":
        return 2
    if len(s) == 2 and s.endswith("C"):
        try:
            return 3 + int(s[0], 16)
        except ValueError:
            return None
    # Subdivided triangle: inspect rightmost nibble(s)
    if s.endswith("C") and len(s) >= 2:
        try:
            return 3 + int(s[-2], 16)
        except ValueError:
            return None
    if s.endswith("4"):
        return 1
    if s.endswith("8"):
        return 2
    return None


def _parse_object_extruders(raw_model_settings: bytes | None) -> tuple[dict[str, int], dict[str, str]]:
    """Return ``(object_id -> 1-based extruder slot, object_id -> name)``."""
    extruders: dict[str, int] = {}
    names: dict[str, str] = {}
    if not raw_model_settings:
        return extruders, names
    try:
        root = ET.fromstring(raw_model_settings)
    except ET.ParseError:
        return extruders, names

    for obj in root.findall("object"):
        oid = obj.get("id", "")
        if not oid:
            continue
        name = oid
        ext: int | None = None
        for meta in obj.findall("metadata"):
            k, v = meta.get("key"), meta.get("value", "")
            if k == "name" and name == oid:
                name = v
            elif k == "extruder":
                try:
                    ext = max(1, int(v))
                except ValueError:
                    pass
        if ext is None:
            for meta in obj.iter("metadata"):
                if meta.get("key") == "extruder":
                    try:
                        ext = max(1, int(meta.get("value", "1")))
                        break
                    except ValueError:
                        pass
        names[oid] = name
        extruders[oid] = ext or 1
    return extruders, names


def _detect_paint_and_z_layers(
    zf: zipfile.ZipFile,
    obj_extruders: dict[str, int],
    layer_height: float,
    filament_types: list[str],
    filament_colors: list[str | None],
) -> tuple[bool, list[dict[str, Any]], list[tuple[str, geometry.Transform, float]]]:
    """Scan meshes for painted colors, Z-height color layers, and per-item min Z."""
    names = set(zf.namelist())
    has_paint = False
    for name in names:
        if name.startswith("3D/") and name.endswith(".model"):
            raw = zf.read(name)
            if b"paint_color=" in raw or b"mmu_segmentation=" in raw:
                has_paint = True
                break

    if ROOT_MODEL not in names:
        return has_paint, [], []

    # Parse build items and objects (with sampled triangle paint slots for Z-layer analysis)
    cache: dict[str, dict[str, dict[str, Any]]] = {}

    def get_objs(path: str) -> dict[str, dict[str, Any]]:
        norm = path.lstrip("/")
        if norm in cache:
            return cache[norm]
        objs: dict[str, dict[str, Any]] = {}
        if norm not in names:
            cache[norm] = objs
            return objs
        cur = None
        with zf.open(norm) as fh:
            for event, elem in ET.iterparse(fh, events=("start", "end")):
                tag = elem.tag.rsplit("}", 1)[-1]
                if event == "start" and tag == "object":
                    cur = {
                        "id": elem.get("id", ""),
                        "verts": [],
                        "tris": [],  # (v1, v2, v3, paint_slot_or_None)
                        "comps": [],
                    }
                    continue
                if event != "end":
                    continue
                if tag == "vertex" and cur is not None:
                    cur["verts"].append((
                        float(elem.get("x", 0)),
                        float(elem.get("y", 0)),
                        float(elem.get("z", 0)),
                    ))
                elif tag == "triangle" and cur is not None:
                    if len(cur["tris"]) < 8000:
                        try:
                            cur["tris"].append((
                                int(elem.get("v1", 0)),
                                int(elem.get("v2", 0)),
                                int(elem.get("v3", 0)),
                                decode_paint_color_slot(elem.get("paint_color")),
                            ))
                        except ValueError:
                            pass
                elif tag == "component" and cur is not None:
                    cpath = elem.get(f"{{{geometry.PROD_NS}}}path") or norm
                    cur["comps"].append((
                        cpath.lstrip("/"),
                        elem.get("objectid", ""),
                        geometry.parse_transform(elem.get("transform")),
                    ))
                elif tag == "object" and cur is not None:
                    objs[cur["id"]] = cur
                    cur = None
                elif tag in ("vertices", "triangles"):
                    elem.clear()
        cache[norm] = objs
        return objs

    # Read build items from root model
    build_items: list[tuple[str, geometry.Transform]] = []
    with zf.open(ROOT_MODEL) as fh:
        for _, elem in ET.iterparse(fh, events=("end",)):
            if elem.tag.rsplit("}", 1)[-1] == "item":
                if elem.get("printable", "1") != "0":
                    build_items.append((
                        elem.get("objectid", ""),
                        geometry.parse_transform(elem.get("transform")),
                    ))

    def walk_meshes(mpath: str, oid: str, tf: geometry.Transform, depth: int = 0):
        obj = get_objs(mpath).get(oid)
        if not obj or depth > 16:
            return
        if obj["verts"]:
            yield obj, tf
        for cpath, cid, ctf in obj["comps"]:
            yield from walk_meshes(cpath, cid, geometry.compose(ctf, tf), depth + 1)

    global_zmin = math.inf
    item_zmins: list[tuple[str, geometry.Transform, float]] = []
    tri_z_slots: list[tuple[float, int]] = []

    for oid, tf in build_items:
        default_slot = obj_extruders.get(oid, 1)
        item_zmin = math.inf
        for obj, mtf in walk_meshes(ROOT_MODEL, oid, tf):
            wzs = [
                x * mtf[2] + y * mtf[5] + z * mtf[8] + mtf[11]
                for x, y, z in obj["verts"]
            ]
            if wzs:
                local_min = min(wzs)
                item_zmin = min(item_zmin, local_min)
                global_zmin = min(global_zmin, local_min)
            n_v = len(wzs)
            for v1, v2, v3, pslot in obj["tris"]:
                if v1 < n_v and v2 < n_v and v3 < n_v:
                    zc = (wzs[v1] + wzs[v2] + wzs[v3]) / 3.0
                    tri_z_slots.append((zc, pslot or default_slot))
        item_zmins.append((oid, tf, item_zmin if item_zmin is not math.inf else 0.0))

    # Bucket triangles into layers and detect clean Z-height color transitions
    layer_swaps: list[dict[str, Any]] = []
    if global_zmin is not math.inf and tri_z_slots and layer_height > 0.02:
        buckets: dict[int, dict[int, int]] = {}
        for zc, slot in tri_z_slots:
            layer_idx = max(1, int(round((zc - global_zmin) / layer_height)) + 1)
            b = buckets.setdefault(layer_idx, {})
            b[slot] = b.get(slot, 0) + 1

        # Check purity: how many layers are >= 75% a single color?
        sorted_layers = sorted(buckets.keys())
        pure_count = 0
        dominant_seq: list[tuple[int, int]] = []
        for lidx in sorted_layers:
            counts = buckets[lidx]
            total = sum(counts.values())
            best_slot, best_cnt = max(counts.items(), key=lambda kv: kv[1])
            if total > 0 and best_cnt / total >= 0.72:
                pure_count += 1
            dominant_seq.append((lidx, best_slot))

        purity = pure_count / max(1, len(sorted_layers))
        if purity >= 0.75:
            prev_slot = dominant_seq[0][1]
            for lidx, slot in dominant_seq[1:]:
                if slot != prev_slot:
                    z_mm = round((lidx - 1) * layer_height, 2)
                    mat = filament_types[slot - 1] if slot - 1 < len(filament_types) else "PLA"
                    col = filament_colors[slot - 1] if slot - 1 < len(filament_colors) else None
                    layer_swaps.append({
                        "layer": lidx,
                        "z_mm": z_mm,
                        "from_slot": prev_slot,
                        "to_slot": slot,
                        "to_color": col,
                        "to_material": mat,
                    })
                    prev_slot = slot
            # If there are > 8 swaps it's probably noisy/organic rather than layered signage
            if len(layer_swaps) > 8:
                layer_swaps = []

    return has_paint, layer_swaps, item_zmins


def analyze_noams(zf: zipfile.ZipFile, cfg: dict) -> dict[str, Any]:
    """Analyze a Bambu Studio ``.3mf`` for No-AMS conversion & color splitting."""
    names = set(zf.namelist())
    raw_ms = zf.read(MODEL_SETTINGS) if MODEL_SETTINGS in names else None
    obj_extruders, obj_names = _parse_object_extruders(raw_ms)

    filament_types = [str(t) for t in _as_list(cfg.get("filament_type"))] or ["PLA"]
    filament_colors = [_norm_hex(c) for c in _as_list(cfg.get("filament_colour"))]
    while len(filament_colors) < len(filament_types):
        filament_colors.append(None)

    layer_height = max(0.04, _num(cfg.get("layer_height"), 0.2))
    has_paint, layer_swaps, item_zmins = _detect_paint_and_z_layers(
        zf, obj_extruders, layer_height, filament_types, filament_colors
    )

    # Group build items by extruder slot
    groups_map: dict[int, dict[str, Any]] = {}
    for oid, _tf, _zmin in item_zmins:
        slot = obj_extruders.get(oid, 1)
        grp = groups_map.get(slot)
        if grp is None:
            mat = filament_types[slot - 1] if slot - 1 < len(filament_types) else "PLA"
            col = filament_colors[slot - 1] if slot - 1 < len(filament_colors) else None
            grp = {
                "slot": slot,
                "color": col,
                "material": mat,
                "object_ids": [],
                "part_names": [],
                "count": 0,
            }
            groups_map[slot] = grp
        grp["object_ids"].append(oid)
        grp["part_names"].append(obj_names.get(oid, oid))
        grp["count"] += 1

    color_groups = [groups_map[k] for k in sorted(groups_map.keys())]
    can_split_parts = len(color_groups) >= 2
    is_multicolor = can_split_parts or has_paint or len(filament_types) > 1

    if can_split_parts:
        recommended_mode = "split_parts"
    elif layer_swaps:
        recommended_mode = "layer_pause"
    elif is_multicolor:
        recommended_mode = "single_color"
    else:
        recommended_mode = "already_single"

    return {
        "is_multicolor": is_multicolor,
        "can_split_parts": can_split_parts,
        "has_painted_colors": has_paint,
        "color_groups": color_groups,
        "layer_swaps": layer_swaps,
        "is_layered_color": bool(layer_swaps),
        "recommended_mode": recommended_mode,
    }


def _collapse_cfg_to_single_slot(cfg: dict, slot: int = 1) -> dict:
    """Collapse multi-filament project_settings.config to a single No-AMS spool."""
    out = copy.deepcopy(cfg)
    old_types = _as_list(out.get("filament_type"))
    old_n = max(1, len(old_types))
    idx = max(0, min(old_n - 1, slot - 1))

    if old_n > 1:
        for key, val in list(out.items()):
            if key == "different_settings_to_system":
                continue
            if isinstance(val, list) and len(val) == old_n:
                out[key] = [val[idx]]

    # Disable AMS-only features
    for key in (
        "enable_prime_tower",
        "flush_into_support",
        "flush_into_infill",
        "flush_into_objects",
        "support_filament",
        "support_interface_filament",
    ):
        if key in out or key == "enable_prime_tower":
            out[key] = "0"

    # Sync different_settings_to_system to 3 entries: [process, filament_1, printer]
    diff = out.get("different_settings_to_system")
    if isinstance(diff, list) and len(diff) >= 2:
        proc = str(diff[0])
        fil = str(diff[1 + idx]) if 1 + idx < len(diff) - 1 else (str(diff[1]) if len(diff) >= 3 else "")
        printer = str(diff[-1])
        proc_keys = [k for k in proc.split(";") if k]
        for k in ("enable_prime_tower", "flush_into_support"):
            if k not in proc_keys:
                proc_keys.append(k)
        out["different_settings_to_system"] = [";".join(proc_keys), fil, printer]

    return out


def convert_single_color(source_bytes: bytes, slot: int = 1) -> bytes:
    """Strip AMS painting, prime tower, and extra slots into a single-color No-AMS 3MF."""
    out_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source_bytes)) as zin, zipfile.ZipFile(out_buf, "w") as zout:
        for info in zin.infolist():
            zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            zi.compress_type = info.compress_type
            zi.external_attr = info.external_attr
            zi.create_system = info.create_system
            zi.comment = info.comment

            if info.is_dir():
                zout.writestr(zi, b"")
                continue

            raw = zin.read(info.filename)
            if info.filename == PROJECT_SETTINGS:
                cfg = json.loads(raw.decode("utf-8-sig"))
                new_cfg = _collapse_cfg_to_single_slot(cfg, slot=slot)
                zout.writestr(zi, json.dumps(new_cfg, indent=4, ensure_ascii=False).encode("utf-8"))
            elif info.filename == MODEL_SETTINGS:
                text = raw.decode("utf-8", errors="replace")
                text = _EXTRUDER_META_RE.sub(r"\g<1>1\g<2>", text)
                zout.writestr(zi, text.encode("utf-8"))
            elif info.filename.startswith("3D/") and info.filename.endswith(".model"):
                text = raw.decode("utf-8", errors="replace")
                text = _PAINT_ATTR_RE.sub("", text)
                zout.writestr(zi, text.encode("utf-8"))
            else:
                zout.writestr(zi, raw)
    return out_buf.getvalue()


def _filter_build_items(root_xml: str, keep_oids: set[str], z_shift_by_oid: dict[str, float]) -> str:
    """Keep only `<item>` elements whose `objectid` is in `keep_oids` and ground them to Z=0."""
    def _replace_build(m: re.Match) -> str:
        open_tag, body, close_tag = m.group(1), m.group(2), m.group(3)
        kept: list[str] = []
        for item_m in _ITEM_TAG_RE.finditer(body):
            tag = item_m.group(0)
            oid_m = _OBJECTID_RE.search(tag)
            if not oid_m or oid_m.group(1) not in keep_oids:
                continue
            oid = oid_m.group(1)
            z_shift = z_shift_by_oid.get(oid, 0.0)
            if abs(z_shift) > 0.05:
                tf_m = _TRANSFORM_RE.search(tag)
                if tf_m:
                    vals = list(geometry.parse_transform(tf_m.group(1)))
                    vals[11] = round(vals[11] - z_shift, 4)
                    tf_str = " ".join(f"{v:.6g}" for v in vals)
                    tag = tag[:tf_m.start(1)] + tf_str + tag[tf_m.end(1):]
                else:
                    tf_str = f"1 0 0 0 1 0 0 0 1 0 0 {round(-z_shift, 4):.6g}"
                    tag = tag.replace("<item ", f'<item transform="{tf_str}" ', 1)
            kept.append(tag)
        return open_tag + "\n" + "\n".join(kept) + "\n" + close_tag

    return _BUILD_BLOCK_RE.sub(_replace_build, root_xml, count=1)


def split_by_color(source_bytes: bytes, source_filename: str = "model.3mf") -> list[dict[str, Any]]:
    """Split a multi-part multicolor ``.3mf`` into separate No-AMS ``.3mf`` files per color."""
    stem = Path(source_filename).stem
    if stem.lower().endswith("_optimized"):
        stem = stem[:-10]

    with zipfile.ZipFile(io.BytesIO(source_bytes)) as zin:
        names = set(zin.namelist())
        if PROJECT_SETTINGS not in names or ROOT_MODEL not in names:
            return []
        cfg = json.loads(zin.read(PROJECT_SETTINGS).decode("utf-8-sig"))
        raw_ms = zin.read(MODEL_SETTINGS) if MODEL_SETTINGS in names else None
        obj_extruders, obj_names = _parse_object_extruders(raw_ms)
        filament_types = [str(t) for t in _as_list(cfg.get("filament_type"))] or ["PLA"]
        filament_colors = [_norm_hex(c) for c in _as_list(cfg.get("filament_colour"))]
        while len(filament_colors) < len(filament_types):
            filament_colors.append(None)

        layer_height = max(0.04, _num(cfg.get("layer_height"), 0.2))
        _, _, item_zmins = _detect_paint_and_z_layers(
            zin, obj_extruders, layer_height, filament_types, filament_colors
        )

        by_slot: dict[int, list[tuple[str, float]]] = {}
        for oid, _tf, zmin in item_zmins:
            slot = obj_extruders.get(oid, 1)
            by_slot.setdefault(slot, []).append((oid, zmin))

        if len(by_slot) < 2:
            return []

        entries = [(info, zin.read(info.filename) if not info.is_dir() else b"") for info in zin.infolist()]

    outputs: list[dict[str, Any]] = []
    for slot in sorted(by_slot.keys()):
        items = by_slot[slot]
        keep_oids = {oid for oid, _ in items}
        z_shift_by_oid = {oid: zmin for oid, zmin in items}
        mat = filament_types[slot - 1] if slot - 1 < len(filament_types) else "PLA"
        col = filament_colors[slot - 1] if slot - 1 < len(filament_colors) else None
        safe_mat = re.sub(r"[^A-Za-z0-9]+", "", mat) or "PLA"
        out_name = f"{stem}_noams_cor{slot}_{safe_mat}.3mf"

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zout:
            for info, raw in entries:
                zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                zi.compress_type = info.compress_type
                zi.external_attr = info.external_attr
                zi.create_system = info.create_system
                zi.comment = info.comment

                if info.is_dir():
                    zout.writestr(zi, b"")
                    continue
                if info.filename == PROJECT_SETTINGS:
                    new_cfg = _collapse_cfg_to_single_slot(cfg, slot=slot)
                    zout.writestr(zi, json.dumps(new_cfg, indent=4, ensure_ascii=False).encode("utf-8"))
                elif info.filename == MODEL_SETTINGS:
                    text = raw.decode("utf-8", errors="replace")
                    text = _EXTRUDER_META_RE.sub(r"\g<1>1\g<2>", text)
                    zout.writestr(zi, text.encode("utf-8"))
                elif info.filename == ROOT_MODEL:
                    text = raw.decode("utf-8", errors="replace")
                    text = _PAINT_ATTR_RE.sub("", text)
                    text = _filter_build_items(text, keep_oids, z_shift_by_oid)
                    zout.writestr(zi, text.encode("utf-8"))
                elif info.filename.startswith("3D/") and info.filename.endswith(".model"):
                    text = raw.decode("utf-8", errors="replace")
                    text = _PAINT_ATTR_RE.sub("", text)
                    zout.writestr(zi, text.encode("utf-8"))
                else:
                    zout.writestr(zi, raw)

        outputs.append({
            "slot": slot,
            "color": col,
            "material": mat,
            "part_count": len(items),
            "part_names": [obj_names.get(oid, oid) for oid, _ in items],
            "filename": out_name,
            "bytes": buf.getvalue(),
        })

    return outputs
