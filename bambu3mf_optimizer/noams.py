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
import struct
import xml.etree.ElementTree as ET
import zipfile
import zlib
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

        out_bytes = buf.getvalue()
        preview_png, dims = render_split_preview_png(out_bytes, hex_color=col)
        outputs.append({
            "slot": slot,
            "color": col,
            "material": mat,
            "part_count": len(items),
            "part_names": [obj_names.get(oid, oid) for oid, _ in items],
            "filename": out_name,
            "dims": dims,
            "preview_png": preview_png,
            "bytes": out_bytes,
        })

    return outputs


def _hex_to_rgb(hex_color: str | None) -> tuple[int, int, int]:
    norm = _norm_hex(hex_color)
    if not norm:
        return (28, 95, 103)  # Sala de Máquinas 3D petrol teal fallback
    return (int(norm[1:3], 16), int(norm[3:5], 16), int(norm[5:7], 16))


def _encode_png_rgb(width: int, height: int, rgb: bytearray) -> bytes:
    """Encode a flat RGB bytearray into a valid PNG using Python stdlib only."""
    def _chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    stride = width * 3
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type 0 (None)
        start = y * stride
        raw.extend(rgb[start:start + stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(raw), level=6))
        + _chunk(b"IEND", b"")
    )


def _raster_tri(
    buf: bytearray,
    width: int,
    height: int,
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    color: tuple[int, int, int],
) -> None:
    x0, y0 = p0
    x1, y1 = p1
    x2, y2 = p2
    min_x = max(0, int(math.floor(min(x0, x1, x2))))
    max_x = min(width - 1, int(math.ceil(max(x0, x1, x2))))
    min_y = max(0, int(math.floor(min(y0, y1, y2))))
    max_y = min(height - 1, int(math.ceil(max(y0, y1, y2))))
    if min_x > max_x or min_y > max_y:
        return

    denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if abs(denom) < 1e-6:
        return
    inv_d = 1.0 / denom
    r, g, b = color

    for py in range(min_y, max_y + 1):
        yc = py + 0.5
        row_off = py * width * 3
        for px in range(min_x, max_x + 1):
            xc = px + 0.5
            w0 = ((y1 - y2) * (xc - x2) + (x2 - x1) * (yc - y2)) * inv_d
            if w0 < -1e-4:
                continue
            w1 = ((y2 - y0) * (xc - x2) + (x0 - x2) * (yc - y2)) * inv_d
            if w1 < -1e-4 or w0 + w1 > 1.0001:
                continue
            idx = row_off + px * 3
            buf[idx] = r
            buf[idx + 1] = g
            buf[idx + 2] = b


def render_split_preview_png(
    archive_bytes: bytes,
    hex_color: str | None = None,
    width: int = 240,
    height: int = 180,
) -> tuple[bytes, dict[str, float]]:
    """Render a clean isometric 3D preview PNG of the build items in a split 3MF."""
    base_r, base_g, base_b = _hex_to_rgb(hex_color)
    # Prevent pure-white filaments from disappearing against the light studio backdrop
    if base_r > 235 and base_g > 235 and base_b > 235:
        base_r, base_g, base_b = 224, 228, 230

    # Background: architectural alabaster (#F1F5F5)
    buf = bytearray([241, 245, 245] * (width * height))

    tris_world: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]] = []
    xmin = ymin = zmin = math.inf
    xmax = ymax = zmax = -math.inf

    try:
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as zf:
            names = set(zf.namelist())
            if ROOT_MODEL not in names:
                return _encode_png_rgb(width, height, buf), {"x": 0.0, "y": 0.0, "z": 0.0}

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
                            cur = {"id": elem.get("id", ""), "verts": [], "tris": [], "comps": []}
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
                            if len(cur["tris"]) < 3000:
                                try:
                                    cur["tris"].append((
                                        int(elem.get("v1", 0)),
                                        int(elem.get("v2", 0)),
                                        int(elem.get("v3", 0)),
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

            build_items: list[tuple[str, geometry.Transform]] = []
            with zf.open(ROOT_MODEL) as fh:
                for _, elem in ET.iterparse(fh, events=("end",)):
                    if elem.tag.rsplit("}", 1)[-1] == "item" and elem.get("printable", "1") != "0":
                        build_items.append((
                            elem.get("objectid", ""),
                            geometry.parse_transform(elem.get("transform")),
                        ))

            def walk(mpath: str, oid: str, tf: geometry.Transform, depth: int = 0):
                obj = get_objs(mpath).get(oid)
                if not obj or depth > 16:
                    return
                if obj["verts"]:
                    yield obj, tf
                for cpath, cid, ctf in obj["comps"]:
                    yield from walk(cpath, cid, geometry.compose(ctf, tf), depth + 1)

            for oid, tf in build_items:
                for obj, mtf in walk(ROOT_MODEL, oid, tf):
                    wverts = [
                        (
                            x * mtf[0] + y * mtf[3] + z * mtf[6] + mtf[9],
                            x * mtf[1] + y * mtf[4] + z * mtf[7] + mtf[10],
                            x * mtf[2] + y * mtf[5] + z * mtf[8] + mtf[11],
                        )
                        for x, y, z in obj["verts"]
                    ]
                    for wx, wy, wz in wverts:
                        xmin, xmax = min(xmin, wx), max(xmax, wx)
                        ymin, ymax = min(ymin, wy), max(ymax, wy)
                        zmin, zmax = min(zmin, wz), max(zmax, wz)
                    n_v = len(wverts)
                    for v1, v2, v3 in obj["tris"]:
                        if v1 < n_v and v2 < n_v and v3 < n_v:
                            tris_world.append((wverts[v1], wverts[v2], wverts[v3]))
                            if len(tris_world) >= 3500:
                                break
    except Exception:
        return _encode_png_rgb(width, height, buf), {"x": 0.0, "y": 0.0, "z": 0.0}

    if not tris_world or xmin is math.inf:
        return _encode_png_rgb(width, height, buf), {"x": 0.0, "y": 0.0, "z": 0.0}

    dims = {
        "x": round(xmax - xmin, 1),
        "y": round(ymax - ymin, 1),
        "z": round(zmax - zmin, 1),
    }

    cx = 0.5 * (xmin + xmax)
    cy = 0.5 * (ymin + ymax)
    cz = 0.5 * (zmin + zmax)

    def iso(x: float, y: float, z: float) -> tuple[float, float]:
        rx, ry, rz = x - cx, y - cy, z - cz
        return ((rx - ry) * 0.8660254, (rx + ry) * 0.48 - rz * 0.92)

    # Fit bounding box + subtle base plate into canvas
    pad_xy = max(dims["x"], dims["y"], 10.0) * 0.22
    plate_corners = [
        (xmin - pad_xy, ymin - pad_xy, zmin),
        (xmax + pad_xy, ymin - pad_xy, zmin),
        (xmax + pad_xy, ymax + pad_xy, zmin),
        (xmin - pad_xy, ymax + pad_xy, zmin),
    ]
    all_pts = [iso(px, py, pz) for px, py, pz in plate_corners]
    for a, b, c in tris_world:
        all_pts.append(iso(*a))
        all_pts.append(iso(*b))
        all_pts.append(iso(*c))

    umin = min(p[0] for p in all_pts)
    umax = max(p[0] for p in all_pts)
    vmin = min(p[1] for p in all_pts)
    vmax = max(p[1] for p in all_pts)
    span_u = max(umax - umin, 1e-3)
    span_v = max(vmax - vmin, 1e-3)
    scale = min((width - 28.0) / span_u, (height - 24.0) / span_v)
    ox = width * 0.5 - 0.5 * (umin + umax) * scale
    oy = height * 0.5 - 0.5 * (vmin + vmax) * scale

    def to_px(x: float, y: float, z: float) -> tuple[float, float]:
        u, v = iso(x, y, z)
        return (u * scale + ox, v * scale + oy)

    # Draw subtle isometric build plate diamond underneath
    p_px = [to_px(*pt) for pt in plate_corners]
    plate_col = (224, 232, 232)
    _raster_tri(buf, width, height, p_px[0], p_px[1], p_px[2], plate_col)
    _raster_tri(buf, width, height, p_px[0], p_px[2], p_px[3], plate_col)

    # Light direction (top-front-left)
    lx, ly, lz = -0.45, -0.55, 0.70

    # Sort triangles back-to-front by isometric depth (painter's algorithm)
    scored = []
    for a, b, c in tris_world:
        depth = (a[0] + b[0] + c[0]) + (a[1] + b[1] + c[1]) + 0.35 * (a[2] + b[2] + c[2])
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        mag = math.sqrt(nx * nx + ny * ny + nz * nz)
        if mag > 1e-8:
            dot = abs((nx * lx + ny * ly + nz * lz) / mag)
            shade = 0.42 + 0.58 * dot
        else:
            shade = 0.72
        col = (
            min(255, int(base_r * shade)),
            min(255, int(base_g * shade)),
            min(255, int(base_b * shade)),
        )
        scored.append((depth, to_px(*a), to_px(*b), to_px(*c), col))

    scored.sort(key=lambda item: item[0])
    for _, p0, p1, p2, col in scored:
        _raster_tri(buf, width, height, p0, p1, p2, col)

    return _encode_png_rgb(width, height, buf), dims


def render_slice_preview_png(
    archive_bytes: bytes,
    hex_color: str | None = None,
    layer_height: float = 0.2,
    highlight_lines: bool = True,
    width: int = 320,
    height: int = 220,
) -> tuple[bytes, dict[str, Any]]:
    """Render a 3D isometric slice/layer preview PNG with optional stair-stepping heatmap.

    Returns ``(png_bytes, metrics)`` where ``metrics`` contains:
      - ``dims``: ``{"x", "y", "z"}``
      - ``layers``: estimated layer count at ``layer_height``
      - ``stair_step_pct``: percentage of total surface area with shallow slopes
        (``0.30 < nz < 0.96``) prone to visible stair-stepping print lines
      - ``overhang_pct``: percentage of surface area facing downward (``nz < -0.5``)
    """
    base_r, base_g, base_b = _hex_to_rgb(hex_color)
    if base_r > 235 and base_g > 235 and base_b > 235:
        base_r, base_g, base_b = 222, 226, 228

    buf = bytearray([241, 245, 245] * (width * height))
    tris_world: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]] = []
    xmin = ymin = zmin = math.inf
    xmax = ymax = zmax = -math.inf

    try:
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as zf:
            names = set(zf.namelist())
            if ROOT_MODEL not in names:
                return _encode_png_rgb(width, height, buf), {
                    "dims": {"x": 0.0, "y": 0.0, "z": 0.0},
                    "layers": 0,
                    "stair_step_pct": 0.0,
                    "overhang_pct": 0.0,
                }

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
                            cur = {"id": elem.get("id", ""), "verts": [], "tris": [], "comps": []}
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
                            if len(cur["tris"]) < 3500:
                                try:
                                    cur["tris"].append((
                                        int(elem.get("v1", 0)),
                                        int(elem.get("v2", 0)),
                                        int(elem.get("v3", 0)),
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

            build_items: list[tuple[str, geometry.Transform]] = []
            with zf.open(ROOT_MODEL) as fh:
                for _, elem in ET.iterparse(fh, events=("end",)):
                    if elem.tag.rsplit("}", 1)[-1] == "item" and elem.get("printable", "1") != "0":
                        build_items.append((
                            elem.get("objectid", ""),
                            geometry.parse_transform(elem.get("transform")),
                        ))

            def walk(mpath: str, oid: str, tf: geometry.Transform, depth: int = 0):
                obj = get_objs(mpath).get(oid)
                if not obj or depth > 16:
                    return
                if obj["verts"]:
                    yield obj, tf
                for cpath, cid, ctf in obj["comps"]:
                    yield from walk(cpath, cid, geometry.compose(ctf, tf), depth + 1)

            for oid, tf in build_items:
                for obj, mtf in walk(ROOT_MODEL, oid, tf):
                    wverts = [
                        (
                            x * mtf[0] + y * mtf[3] + z * mtf[6] + mtf[9],
                            x * mtf[1] + y * mtf[4] + z * mtf[7] + mtf[10],
                            x * mtf[2] + y * mtf[5] + z * mtf[8] + mtf[11],
                        )
                        for x, y, z in obj["verts"]
                    ]
                    for wx, wy, wz in wverts:
                        xmin, xmax = min(xmin, wx), max(xmax, wx)
                        ymin, ymax = min(ymin, wy), max(ymax, wy)
                        zmin, zmax = min(zmin, wz), max(zmax, wz)
                    n_v = len(wverts)
                    for v1, v2, v3 in obj["tris"]:
                        if v1 < n_v and v2 < n_v and v3 < n_v:
                            tris_world.append((wverts[v1], wverts[v2], wverts[v3]))
                            if len(tris_world) >= 4000:
                                break
    except Exception:
        return _encode_png_rgb(width, height, buf), {
            "dims": {"x": 0.0, "y": 0.0, "z": 0.0},
            "layers": 0,
            "stair_step_pct": 0.0,
            "overhang_pct": 0.0,
        }

    if not tris_world or xmin is math.inf:
        return _encode_png_rgb(width, height, buf), {
            "dims": {"x": 0.0, "y": 0.0, "z": 0.0},
            "layers": 0,
            "stair_step_pct": 0.0,
            "overhang_pct": 0.0,
        }

    dims = {
        "x": round(xmax - xmin, 1),
        "y": round(ymax - ymin, 1),
        "z": round(zmax - zmin, 1),
    }
    lh = max(0.04, float(layer_height or 0.2))
    layers = max(1, int(math.ceil(dims["z"] / lh))) if dims["z"] > 0 else 0

    cx, cy, cz = 0.5 * (xmin + xmax), 0.5 * (ymin + ymax), 0.5 * (zmin + zmax)

    def iso(x: float, y: float, z: float) -> tuple[float, float]:
        rx, ry, rz = x - cx, y - cy, z - cz
        return ((rx - ry) * 0.8660254, (rx + ry) * 0.48 - rz * 0.92)

    pad_xy = max(dims["x"], dims["y"], 10.0) * 0.22
    plate_corners = [
        (xmin - pad_xy, ymin - pad_xy, zmin),
        (xmax + pad_xy, ymin - pad_xy, zmin),
        (xmax + pad_xy, ymax + pad_xy, zmin),
        (xmin - pad_xy, ymax + pad_xy, zmin),
    ]
    all_pts = [iso(px, py, pz) for px, py, pz in plate_corners]
    for a, b, c in tris_world:
        all_pts.append(iso(*a))
        all_pts.append(iso(*b))
        all_pts.append(iso(*c))

    umin = min(p[0] for p in all_pts)
    umax = max(p[0] for p in all_pts)
    vmin = min(p[1] for p in all_pts)
    vmax = max(p[1] for p in all_pts)
    scale = min((width - 30.0) / max(umax - umin, 1e-3), (height - 26.0) / max(vmax - vmin, 1e-3))
    ox = width * 0.5 - 0.5 * (umin + umax) * scale
    oy = height * 0.5 - 0.5 * (vmin + vmax) * scale

    def to_px(x: float, y: float, z: float) -> tuple[float, float]:
        u, v = iso(x, y, z)
        return (u * scale + ox, v * scale + oy)

    # Isometric build plate diamond
    p_px = [to_px(*pt) for pt in plate_corners]
    plate_col = (224, 232, 232)
    _raster_tri(buf, width, height, p_px[0], p_px[1], p_px[2], plate_col)
    _raster_tri(buf, width, height, p_px[0], p_px[2], p_px[3], plate_col)

    lx, ly, lz = -0.45, -0.55, 0.70
    total_area = 0.0
    stair_area = 0.0
    overhang_area = 0.0
    scored = []

    for a, b, c in tris_world:
        depth = (a[0] + b[0] + c[0]) + (a[1] + b[1] + c[1]) + 0.35 * (a[2] + b[2] + c[2])
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        mag = math.sqrt(nx * nx + ny * ny + nz * nz)
        area = 0.5 * mag
        total_area += area

        nz_u = (nz / mag) if mag > 1e-8 else 0.0
        is_stair = 0.30 < nz_u < 0.96
        is_overhang = nz_u < -0.50
        if is_stair:
            stair_area += area
        if is_overhang:
            overhang_area += area

        dot = abs((nx * lx + ny * ly + nz * lz) / mag) if mag > 1e-8 else 0.72
        shade = 0.42 + 0.58 * dot

        # Subtle visual layer-band modulation based on active layer_height
        zc = (a[2] + b[2] + c[2]) / 3.0 - zmin
        band = int(zc / max(lh * 2.5, 0.25)) % 2
        if band == 1:
            shade *= 0.95

        if highlight_lines and is_stair:
            # Blend amber highlight onto shallow-slope stair-stepping zones
            r = min(255, int((base_r * 0.45 + 230 * 0.55) * shade))
            g = min(255, int((base_g * 0.45 + 145 * 0.55) * shade))
            b_c = min(255, int((base_b * 0.45 + 38 * 0.55) * shade))
            col = (r, g, b_c)
        else:
            col = (
                min(255, int(base_r * shade)),
                min(255, int(base_g * shade)),
                min(255, int(base_b * shade)),
            )
        scored.append((depth, to_px(*a), to_px(*b), to_px(*c), col))

    scored.sort(key=lambda item: item[0])
    for _, p0, p1, p2, col in scored:
        _raster_tri(buf, width, height, p0, p1, p2, col)

    stair_pct = round((stair_area / max(total_area, 1e-6)) * 100.0, 1)
    overhang_pct = round((overhang_area / max(total_area, 1e-6)) * 100.0, 1)

    return _encode_png_rgb(width, height, buf), {
        "dims": dims,
        "layers": layers,
        "layer_height": lh,
        "stair_step_pct": stair_pct,
        "overhang_pct": overhang_pct,
    }

# ---------------------------------------------------------------------------
# Planar Mesh Cutter: Slice any .3mf into N printable parts along Z / X / Y
# ---------------------------------------------------------------------------


def _clip_poly_plane(
    poly: list[tuple[float, float, float]],
    axis_idx: int,
    plane_val: float,
    keep_above: bool,
) -> tuple[list[tuple[float, float, float]], list[tuple[float, float, float]]]:
    """Clip a convex polygon against `coord >= plane_val` (keep_above) or `<= plane_val`.

    Returns ``(clipped_poly, plane_points)`` where ``plane_points`` are vertices
    lying directly on the cut plane (used for capping).
    """
    if not poly:
        return [], []
    eps = 1e-6

    def inside(p: tuple[float, float, float]) -> bool:
        return (p[axis_idx] >= plane_val - eps) if keep_above else (p[axis_idx] <= plane_val + eps)

    def intersect(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
        da = a[axis_idx] - plane_val
        db = b[axis_idx] - plane_val
        denom = da - db
        t = (da / denom) if abs(denom) > 1e-12 else 0.5
        t = max(0.0, min(1.0, t))
        return (
            a[0] + t * (b[0] - a[0]),
            a[1] + t * (b[1] - a[1]),
            a[2] + t * (b[2] - a[2]),
        )

    out: list[tuple[float, float, float]] = []
    on_plane: list[tuple[float, float, float]] = []
    n = len(poly)
    for i in range(n):
        cur = poly[i]
        nxt = poly[(i + 1) % n]
        c_in = inside(cur)
        n_in = inside(nxt)
        if c_in:
            out.append(cur)
            if abs(cur[axis_idx] - plane_val) <= 1e-4:
                on_plane.append(cur)
            if not n_in:
                ip = intersect(cur, nxt)
                out.append(ip)
                on_plane.append(ip)
        elif n_in:
            ip = intersect(cur, nxt)
            out.append(ip)
            on_plane.append(ip)

    return out, on_plane


def _cap_cut_segments(
    segments: list[tuple[tuple[float, float, float], tuple[float, float, float]]],
    axis_idx: int,
    plane_val: float,
    outward_positive: bool,
) -> list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]]:
    """Generate flat cap triangles closing a planar cut cross-section."""
    if not segments:
        return []
    sx = sy = sz = 0.0
    cnt = 0
    for a, b in segments:
        sx += a[0] + b[0]
        sy += a[1] + b[1]
        sz += a[2] + b[2]
        cnt += 2
    cx, cy, cz = sx / cnt, sy / cnt, sz / cnt
    if axis_idx == 0:
        center = (plane_val, cy, cz)
    elif axis_idx == 1:
        center = (cx, plane_val, cz)
    else:
        center = (cx, cy, plane_val)

    caps = []
    target_sign = 1.0 if outward_positive else -1.0
    for a, b in segments:
        if math.dist(a, b) < 1e-5:
            continue
        ux, uy, uz = a[0] - center[0], a[1] - center[1], a[2] - center[2]
        vx, vy, vz = b[0] - center[0], b[1] - center[1], b[2] - center[2]
        nvec = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        if abs(nvec[axis_idx]) < 1e-8:
            continue
        if (nvec[axis_idx] > 0.0) == (target_sign > 0.0):
            caps.append((center, a, b))
        else:
            caps.append((center, b, a))
    return caps


def _build_single_mesh_model_xml(
    tris: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]],
    part_name: str,
) -> bytes:
    """Serialize world-space triangles into a clean 3MF `3D/3dmodel.model` XML."""
    vert_map: dict[tuple[float, float, float], int] = {}
    verts: list[tuple[float, float, float]] = []
    tri_indices: list[tuple[int, int, int]] = []

    def vid(p: tuple[float, float, float]) -> int:
        key = (round(p[0], 4), round(p[1], 4), round(p[2], 4))
        idx = vert_map.get(key)
        if idx is None:
            idx = len(verts)
            vert_map[key] = idx
            verts.append(key)
        return idx

    for a, b, c in tris:
        i0, i1, i2 = vid(a), vid(b), vid(c)
        if i0 != i1 and i1 != i2 and i2 != i0:
            tri_indices.append((i0, i1, i2))

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
        "  <resources>",
        f'    <object id="1" name="{part_name}" type="model">',
        "      <mesh>",
        "        <vertices>",
    ]
    for x, y, z in verts:
        lines.append(f'          <vertex x="{x:g}" y="{y:g}" z="{z:g}"/>')
    lines.append("        </vertices>")
    lines.append("        <triangles>")
    for i0, i1, i2 in tri_indices:
        lines.append(f'          <triangle v1="{i0}" v2="{i1}" v3="{i2}"/>')
    lines.extend([
        "        </triangles>",
        "      </mesh>",
        "    </object>",
        "  </resources>",
        "  <build>",
        '    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>',
        "  </build>",
        "</model>",
    ])
    return "\n".join(lines).encode("utf-8")


def cut_into_multiparts(
    source_bytes: bytes,
    parts_count: int = 2,
    axis: str = "z",
    source_filename: str = "model.3mf",
    no_ams: bool = False,
) -> list[dict[str, Any]]:
    """Slice any Bambu Studio ``.3mf`` into ``parts_count`` printable parts along Z, X, or Y.

    Clips every triangle cleanly against the cut planes, caps each cut face flat,
    grounds every resulting piece to ``Z = 0``, packages valid ``.3mf`` archives,
    and renders a 3D isometric preview PNG for every piece.
    """
    n_parts = max(2, min(6, int(parts_count or 2)))
    axis_clean = str(axis or "z").strip().lower()
    if axis_clean not in ("x", "y", "z"):
        axis_clean = "z"
    axis_idx = {"x": 0, "y": 1, "z": 2}[axis_clean]

    stem = Path(source_filename).stem
    if stem.lower().endswith("_optimized"):
        stem = stem[:-10]

    with zipfile.ZipFile(io.BytesIO(source_bytes)) as zin:
        names = set(zin.namelist())
        if PROJECT_SETTINGS not in names or ROOT_MODEL not in names:
            return []
        cfg = json.loads(zin.read(PROJECT_SETTINGS).decode("utf-8-sig"))
        fc_list = _as_list(cfg.get("filament_colour"))
        first_hex = _norm_hex(fc_list[0]) if fc_list else None
        ft_list = _as_list(cfg.get("filament_type"))
        first_mat = str(ft_list[0]) if ft_list else "PLA"

        # Parse all printable build meshes into world-space triangles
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
            with zin.open(norm) as fh:
                for event, elem in ET.iterparse(fh, events=("start", "end")):
                    tag = elem.tag.rsplit("}", 1)[-1]
                    if event == "start" and tag == "object":
                        cur = {"id": elem.get("id", ""), "verts": [], "tris": [], "comps": []}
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
                        try:
                            cur["tris"].append((
                                int(elem.get("v1", 0)),
                                int(elem.get("v2", 0)),
                                int(elem.get("v3", 0)),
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

        build_items: list[tuple[str, geometry.Transform]] = []
        with zin.open(ROOT_MODEL) as fh:
            for _, elem in ET.iterparse(fh, events=("end",)):
                if elem.tag.rsplit("}", 1)[-1] == "item" and elem.get("printable", "1") != "0":
                    build_items.append((
                        elem.get("objectid", ""),
                        geometry.parse_transform(elem.get("transform")),
                    ))

        def walk(mpath: str, oid: str, tf: geometry.Transform, depth: int = 0):
            obj = get_objs(mpath).get(oid)
            if not obj or depth > 16:
                return
            if obj["verts"]:
                yield obj, tf
            for cpath, cid, ctf in obj["comps"]:
                yield from walk(cpath, cid, geometry.compose(ctf, tf), depth + 1)

        all_tris: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]] = []
        lo = math.inf
        hi = -math.inf

        for oid, tf in build_items:
            for obj, mtf in walk(ROOT_MODEL, oid, tf):
                wverts = [
                    (
                        x * mtf[0] + y * mtf[3] + z * mtf[6] + mtf[9],
                        x * mtf[1] + y * mtf[4] + z * mtf[7] + mtf[10],
                        x * mtf[2] + y * mtf[5] + z * mtf[8] + mtf[11],
                    )
                    for x, y, z in obj["verts"]
                ]
                for wv in wverts:
                    cval = wv[axis_idx]
                    if cval < lo:
                        lo = cval
                    if cval > hi:
                        hi = cval
                n_v = len(wverts)
                for v1, v2, v3 in obj["tris"]:
                    if v1 < n_v and v2 < n_v and v3 < n_v:
                        all_tris.append((wverts[v1], wverts[v2], wverts[v3]))

        if not all_tris or hi - lo < 0.2:
            return []

        # Keep metadata/rels/content-types from source, dropping nested 3D/Objects/*.model
        base_entries = [
            (info, zin.read(info.filename) if not info.is_dir() else b"")
            for info in zin.infolist()
            if not (info.filename.startswith("3D/Objects/") and info.filename.endswith(".model"))
        ]

    final_cfg = _collapse_cfg_to_single_slot(cfg, slot=1) if no_ams else cfg
    cfg_bytes = json.dumps(final_cfg, indent=4, ensure_ascii=False).encode("utf-8")

    step = (hi - lo) / n_parts
    outputs: list[dict[str, Any]] = []

    for part_idx in range(n_parts):
        cut_lo = lo + part_idx * step
        cut_hi = hi if part_idx == n_parts - 1 else lo + (part_idx + 1) * step

        slice_tris = []
        lo_segs: list[tuple[tuple[float, float, float], tuple[float, float, float]]] = []
        hi_segs: list[tuple[tuple[float, float, float], tuple[float, float, float]]] = []

        for a, b, c in all_tris:
            tmin = min(a[axis_idx], b[axis_idx], c[axis_idx])
            tmax = max(a[axis_idx], b[axis_idx], c[axis_idx])
            if tmax < cut_lo - 1e-5 or tmin > cut_hi + 1e-5:
                continue

            poly = [a, b, c]
            if part_idx > 0 and tmin < cut_lo - 1e-5:
                poly, pts_lo = _clip_poly_plane(poly, axis_idx, cut_lo, keep_above=True)
                if len(pts_lo) >= 2:
                    lo_segs.append((pts_lo[0], pts_lo[-1]))
            if not poly:
                continue
            if part_idx < n_parts - 1 and tmax > cut_hi + 1e-5:
                poly, pts_hi = _clip_poly_plane(poly, axis_idx, cut_hi, keep_above=False)
                if len(pts_hi) >= 2:
                    hi_segs.append((pts_hi[0], pts_hi[-1]))
            if len(poly) >= 3:
                for k in range(1, len(poly) - 1):
                    slice_tris.append((poly[0], poly[k], poly[k + 1]))

        if not slice_tris:
            continue

        # Cap cut planes flat so each piece is closed & printable
        if part_idx > 0 and lo_segs:
            slice_tris.extend(_cap_cut_segments(lo_segs, axis_idx, cut_lo, outward_positive=False))
        if part_idx < n_parts - 1 and hi_segs:
            slice_tris.extend(_cap_cut_segments(hi_segs, axis_idx, cut_hi, outward_positive=True))

        # Ground this slice to Z = 0
        zmin_slice = min(min(t[0][2], t[1][2], t[2][2]) for t in slice_tris)
        if abs(zmin_slice) > 1e-5:
            slice_tris = [
                (
                    (a[0], a[1], a[2] - zmin_slice),
                    (b[0], b[1], b[2] - zmin_slice),
                    (c[0], c[1], c[2] - zmin_slice),
                )
                for a, b, c in slice_tris
            ]

        part_label = f"{stem}_parte{part_idx + 1}_{axis_clean.upper()}"
        out_name = f"{part_label}.3mf"
        model_xml = _build_single_mesh_model_xml(slice_tris, part_label)
        ms_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            "<config>\n"
            '  <object id="1">\n'
            f'    <metadata key="name" value="{part_label}"/>\n'
            '    <metadata key="extruder" value="1"/>\n'
            "  </object>\n"
            "</config>\n"
        ).encode("utf-8")

        buf = io.BytesIO()
        has_ms = False
        with zipfile.ZipFile(buf, "w") as zout:
            for info, raw in base_entries:
                zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                zi.compress_type = info.compress_type
                zi.external_attr = info.external_attr
                zi.create_system = info.create_system
                zi.comment = info.comment
                if info.is_dir():
                    zout.writestr(zi, b"")
                    continue
                if info.filename == PROJECT_SETTINGS:
                    zout.writestr(zi, cfg_bytes)
                elif info.filename == ROOT_MODEL:
                    zout.writestr(zi, model_xml)
                elif info.filename == MODEL_SETTINGS:
                    has_ms = True
                    zout.writestr(zi, ms_xml)
                else:
                    zout.writestr(zi, raw)
            if not has_ms:
                zout.writestr(MODEL_SETTINGS, ms_xml)

        out_bytes = buf.getvalue()
        preview_png, dims = render_split_preview_png(out_bytes, hex_color=first_hex)
        outputs.append({
            "part_index": part_idx + 1,
            "total_parts": n_parts,
            "axis": axis_clean.upper(),
            "color": first_hex,
            "material": first_mat,
            "filename": out_name,
            "dims": dims,
            "preview_png": preview_png,
            "bytes": out_bytes,
        })

    return outputs


def _rotate_face_up(
    pt: tuple[float, float, float],
    face: str,
) -> tuple[float, float, float]:
    """Rotate a point by 90 degrees so the chosen vertical side face points straight up (+Z)."""
    x, y, z = pt
    if face == "+X":
        return (-z, y, x)
    if face == "-X":
        return (z, y, -x)
    if face == "+Y":
        return (x, -z, y)
    if face == "-Y":
        return (x, z, -y)
    return pt


def split_name_plaque(
    source_bytes: bytes,
    source_filename: str = "model.3mf",
    plaque_thickness_mm: float = 0.0,
    no_ams: bool = False,
) -> list[dict[str, Any]]:
    """Detect the vertical side face with fine text/logo detail, slice it off as a flat plaque,
    rotate the plaque face-up (+Z) with Crisp Text settings, and return [body, name_plaque].
    """
    stem = Path(source_filename).stem
    for suffix in ("_optimized", "_noams"):
        if stem.lower().endswith(suffix):
            stem = stem[: -len(suffix)]
    stem = stem or "model"

    with zipfile.ZipFile(io.BytesIO(source_bytes)) as zin:
        names = zin.namelist()
        if PROJECT_SETTINGS not in names or ROOT_MODEL not in names:
            return []
        cfg = json.loads(zin.read(PROJECT_SETTINGS).decode("utf-8-sig"))
        f_types = [_first(t) or "PLA" for t in _as_list(cfg.get("filament_type"))] or ["PLA"]
        f_cols = [_norm_hex(c) for c in _as_list(cfg.get("filament_colour"))]
        first_hex = f_cols[0] if f_cols and f_cols[0] else "#1C5F67"
        first_mat = str(f_types[0] or "PLA")

        obj_cache: dict[str, dict[str, dict[str, Any]]] = {}

        def get_objs(mpath: str) -> dict[str, dict[str, Any]]:
            if mpath in obj_cache:
                return obj_cache[mpath]
            out: dict[str, dict[str, Any]] = {}
            if mpath not in names:
                obj_cache[mpath] = out
                return out
            root = ET.fromstring(zin.read(mpath))
            for obj_el in root.iter():
                if not obj_el.tag.endswith("object"):
                    continue
                oid = obj_el.get("id", "")
                if not oid:
                    continue
                verts: list[tuple[float, float, float]] = []
                tris: list[tuple[int, int, int]] = []
                comps: list[tuple[str, str, geometry.Transform]] = []
                for child in obj_el:
                    ctag = child.tag.rsplit("}", 1)[-1]
                    if ctag == "mesh":
                        for sub in child:
                            stag = sub.tag.rsplit("}", 1)[-1]
                            if stag == "vertices":
                                for v in sub:
                                    verts.append((
                                        float(v.get("x", 0.0)),
                                        float(v.get("y", 0.0)),
                                        float(v.get("z", 0.0)),
                                    ))
                            elif stag == "triangles":
                                for t in sub:
                                    tris.append((
                                        int(t.get("v1", 0)),
                                        int(t.get("v2", 0)),
                                        int(t.get("v3", 0)),
                                    ))
                    elif ctag == "components":
                        for c in child:
                            if c.tag.rsplit("}", 1)[-1] == "component":
                                cid = c.get("objectid", "")
                                cpath = (c.get(f"{{{geometry.PROD_NS}}}path") or mpath).lstrip("/")
                                ctf = geometry.parse_transform(c.get("transform"))
                                comps.append((cpath, cid, ctf))
                out[oid] = {"verts": verts, "tris": tris, "comps": comps}
            obj_cache[mpath] = out
            return out

        root_el = ET.fromstring(zin.read(ROOT_MODEL))
        build_items: list[tuple[str, geometry.Transform]] = []
        for elem in root_el.iter():
            if elem.tag.rsplit("}", 1)[-1] == "item":
                oid = elem.get("objectid", "")
                if oid:
                    build_items.append((oid, geometry.parse_transform(elem.get("transform"))))

        def walk(mpath: str, oid: str, tf: geometry.Transform, depth: int = 0):
            obj = get_objs(mpath).get(oid)
            if not obj or depth > 16:
                return
            if obj["verts"]:
                yield obj, tf
            for cpath, cid, ctf in obj["comps"]:
                yield from walk(cpath, cid, geometry.compose(ctf, tf), depth + 1)

        all_tris: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]] = []
        xmin = ymin = zmin = math.inf
        xmax = ymax = zmax = -math.inf

        for oid, tf in build_items:
            for obj, mtf in walk(ROOT_MODEL, oid, tf):
                wverts = [
                    (
                        x * mtf[0] + y * mtf[3] + z * mtf[6] + mtf[9],
                        x * mtf[1] + y * mtf[4] + z * mtf[7] + mtf[10],
                        x * mtf[2] + y * mtf[5] + z * mtf[8] + mtf[11],
                    )
                    for x, y, z in obj["verts"]
                ]
                for wx, wy, wz in wverts:
                    if wx < xmin:
                        xmin = wx
                    if wx > xmax:
                        xmax = wx
                    if wy < ymin:
                        ymin = wy
                    if wy > ymax:
                        ymax = wy
                    if wz < zmin:
                        zmin = wz
                    if wz > zmax:
                        zmax = wz
                n_v = len(wverts)
                for v1, v2, v3 in obj["tris"]:
                    if v1 < n_v and v2 < n_v and v3 < n_v:
                        all_tris.append((wverts[v1], wverts[v2], wverts[v3]))

        if not all_tris or xmax - xmin < 4.0 or ymax - ymin < 4.0:
            return []

        base_entries = [
            (info, zin.read(info.filename) if not info.is_dir() else b"")
            for info in zin.infolist()
            if not (info.filename.startswith("3D/Objects/") and info.filename.endswith(".model"))
        ]

    # Detect which vertical side face (+X, -X, +Y, -Y) holds the dense text/logo triangles
    face_depths: dict[str, list[float]] = {"+X": [], "-X": [], "+Y": [], "-Y": []}
    for a, b, c in all_tris:
        e_min = min(math.dist(a, b), math.dist(b, c), math.dist(c, a))
        if e_min >= 1.0:
            continue
        cx = (a[0] + b[0] + c[0]) / 3.0
        cy = (a[1] + b[1] + c[1]) / 3.0
        if xmax - cx <= 5.0:
            face_depths["+X"].append(xmax - min(a[0], b[0], c[0]))
        if cx - xmin <= 5.0:
            face_depths["-X"].append(max(a[0], b[0], c[0]) - xmin)
        if ymax - cy <= 5.0:
            face_depths["+Y"].append(ymax - min(a[1], b[1], c[1]))
        if cy - ymin <= 5.0:
            face_depths["-Y"].append(max(a[1], b[1], c[1]) - ymin)

    best_face = max(face_depths.keys(), key=lambda f: len(face_depths[f]))
    if len(face_depths[best_face]) < 10:
        best_face = "+X"

    axis_idx = 0 if best_face.endswith("X") else 1
    is_pos = best_face.startswith("+")
    outer_coord = (xmax if is_pos else xmin) if axis_idx == 0 else (ymax if is_pos else ymin)

    if plaque_thickness_mm > 0.5:
        thickness = plaque_thickness_mm
    elif face_depths[best_face]:
        depths_sorted = sorted(face_depths[best_face])
        p98_depth = depths_sorted[int(0.98 * (len(depths_sorted) - 1))]
        thickness = max(2.2, min(5.0, round(p98_depth + 0.6, 2)))
    else:
        thickness = 3.0

    cut_pos = outer_coord - thickness if is_pos else outer_coord + thickness

    body_tris = []
    plaque_tris = []
    body_segs = []
    plaque_segs = []

    for a, b, c in all_tris:
        tmin = min(a[axis_idx], b[axis_idx], c[axis_idx])
        tmax = max(a[axis_idx], b[axis_idx], c[axis_idx])

        # Body side
        if (is_pos and tmin < cut_pos + 1e-5) or (not is_pos and tmax > cut_pos - 1e-5):
            poly = [a, b, c]
            if (is_pos and tmax > cut_pos + 1e-5) or (not is_pos and tmin < cut_pos - 1e-5):
                poly, pts = _clip_poly_plane(poly, axis_idx, cut_pos, keep_above=not is_pos)
                if len(pts) >= 2:
                    body_segs.append((pts[0], pts[-1]))
            if len(poly) >= 3:
                for k in range(1, len(poly) - 1):
                    body_tris.append((poly[0], poly[k], poly[k + 1]))

        # Plaque side
        if (is_pos and tmax > cut_pos - 1e-5) or (not is_pos and tmin < cut_pos + 1e-5):
            poly = [a, b, c]
            if (is_pos and tmin < cut_pos - 1e-5) or (not is_pos and tmax > cut_pos + 1e-5):
                poly, pts = _clip_poly_plane(poly, axis_idx, cut_pos, keep_above=is_pos)
                if len(pts) >= 2:
                    plaque_segs.append((pts[0], pts[-1]))
            if len(poly) >= 3:
                for k in range(1, len(poly) - 1):
                    plaque_tris.append((poly[0], poly[k], poly[k + 1]))

    if not body_tris or not plaque_tris:
        return []

    if body_segs:
        body_tris.extend(_cap_cut_segments(body_segs, axis_idx, cut_pos, outward_positive=is_pos))
    if plaque_segs:
        plaque_tris.extend(_cap_cut_segments(plaque_segs, axis_idx, cut_pos, outward_positive=not is_pos))

    # Rotate plaque so the engraved/embossed text face points straight UP (+Z)
    plaque_tris = [
        (_rotate_face_up(a, best_face), _rotate_face_up(b, best_face), _rotate_face_up(c, best_face))
        for a, b, c in plaque_tris
    ]

    # Build Crisp Text config for the flat face-up name plaque
    base_cfg = _collapse_cfg_to_single_slot(cfg, slot=1) if no_ams else copy.deepcopy(cfg)
    plaque_cfg = copy.deepcopy(base_cfg)
    crisp_updates = {
        "wall_generator": "arachne",
        "min_bead_width": "75%",
        "min_feature_size": "15%",
        "outer_wall_line_width": "0.36",
        "top_surface_line_width": "0.36",
        "layer_height": "0.12",
        "only_one_wall_top": "1",
        "small_area_infill_flow_compensation": "1",
        "ironing_type": "top",
        "enable_support": "0",
    }
    for k, v in crisp_updates.items():
        old = plaque_cfg.get(k)
        plaque_cfg[k] = [v] * max(1, len(old)) if isinstance(old, list) else v
    for k, v in (("outer_wall_speed", "45"), ("top_surface_speed", "60")):
        old = plaque_cfg.get(k)
        plaque_cfg[k] = [v] * max(1, len(old)) if isinstance(old, list) else [v]
    diff = plaque_cfg.get("different_settings_to_system")
    if isinstance(diff, list) and diff:
        items = [x for x in str(diff[0]).split(";") if x]
        for k in list(crisp_updates.keys()) + ["outer_wall_speed", "top_surface_speed"]:
            if k not in items:
                items.append(k)
        diff = list(diff)
        diff[0] = ";".join(items)
        plaque_cfg["different_settings_to_system"] = diff

    def _package(tris, label: str, piece_cfg: dict, role: str, idx: int) -> dict[str, Any]:
        z0 = min(min(t[0][2], t[1][2], t[2][2]) for t in tris)
        if abs(z0) > 1e-5:
            tris = [
                ((a[0], a[1], a[2] - z0), (b[0], b[1], b[2] - z0), (c[0], c[1], c[2] - z0))
                for a, b, c in tris
            ]
        out_name = f"{label}.3mf"
        model_xml = _build_single_mesh_model_xml(tris, label)
        ms_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            "<config>\n"
            '  <object id="1">\n'
            f'    <metadata key="name" value="{label}"/>\n'
            '    <metadata key="extruder" value="1"/>\n'
            "  </object>\n"
            "</config>\n"
        ).encode("utf-8")
        c_bytes = json.dumps(piece_cfg, indent=4, ensure_ascii=False).encode("utf-8")
        buf = io.BytesIO()
        has_ms = False
        with zipfile.ZipFile(buf, "w") as zout:
            for info, raw in base_entries:
                zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                zi.compress_type = info.compress_type
                zi.external_attr = info.external_attr
                zi.create_system = info.create_system
                zi.comment = info.comment
                if info.is_dir():
                    zout.writestr(zi, b"")
                    continue
                if info.filename == PROJECT_SETTINGS:
                    zout.writestr(zi, c_bytes)
                elif info.filename == ROOT_MODEL:
                    zout.writestr(zi, model_xml)
                elif info.filename == MODEL_SETTINGS:
                    has_ms = True
                    zout.writestr(zi, ms_xml)
                else:
                    zout.writestr(zi, raw)
            if not has_ms:
                zout.writestr(MODEL_SETTINGS, ms_xml)
        out_bytes = buf.getvalue()
        preview_png, dims = render_split_preview_png(out_bytes, hex_color=first_hex)
        return {
            "part_index": idx,
            "total_parts": 2,
            "role": role,
            "face": best_face,
            "thickness_mm": round(thickness, 2),
            "axis": best_face,
            "color": first_hex,
            "material": first_mat,
            "filename": out_name,
            "dims": dims,
            "preview_png": preview_png,
            "bytes": out_bytes,
        }

    return [
        _package(body_tris, f"{stem}_corpo", base_cfg, "body", 1),
        _package(plaque_tris, f"{stem}_placa_nome_faceup", plaque_cfg, "name_plaque", 2),
    ]

