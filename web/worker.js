/**
 * Web Worker running bambu3mf_optimizer locally in WebAssembly via Pyodide.
 * Files stay strictly in browser memory (Pyodide MEMFS) and are cleaned up after each run.
 */

const PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const PYODIDE_MJS_URL = `${PYODIDE_INDEX_URL}pyodide.mjs`;
const PACKAGE_FILES = ["__init__.py", "estimate.py", "geometry.py", "materials.py", "noams.py", "optimizer.py", "repair.py", "report.py"];

const BRIDGE_PYTHON = `
import base64
import io
import json
import math
import os
import re
import shutil
import struct
import tempfile
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path

from bambu3mf_optimizer import geometry, noams
from bambu3mf_optimizer.optimizer import (
    MODEL_SETTINGS,
    PROJECT_SETTINGS,
    TALL_MIN_HEIGHT_MM,
    TALL_SLENDERNESS,
    NotBambuProject,
    OptimizerError,
    optimize,
    process_file,
    sync_different_settings,
)
from bambu3mf_optimizer.report import to_dict, to_markdown

_HEX_RE = re.compile(r"^#?[0-9a-fA-F]{3,8}$")
_PLATE_RE = re.compile(r"^metadata/plate_([0-9]+)[.]png$", re.IGNORECASE)
_PLATE_SMALL_RE = re.compile(r"^metadata/plate_([0-9]+)_small[.]png$", re.IGNORECASE)
_MAX_PLATES = 8
_MAX_THUMB_BYTES = 2 * 1024 * 1024


def _normalize_hex(raw) -> str | None:
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not _HEX_RE.match(text):
        return None
    h = text.lstrip("#").upper()
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    elif len(h) == 8:
        h = h[:6]
    elif len(h) != 6:
        return None
    return "#" + h


def _as_list(val) -> list:
    if val is None:
        return []
    return list(val) if isinstance(val, list) else [val]


def _extract_plate_map(zf: zipfile.ZipFile, names: list[str]) -> dict[str, int]:
    """Map object_id -> plate number from Metadata/model_settings.config."""
    plate_map: dict[str, int] = {}
    if MODEL_SETTINGS not in names:
        return plate_map
    try:
        root = ET.fromstring(zf.read(MODEL_SETTINGS))
    except Exception:
        return plate_map
    for plate in root.findall("plate"):
        plater_id = None
        for meta in plate.findall("metadata"):
            if meta.get("key") == "plater_id":
                try:
                    plater_id = int(meta.get("value", ""))
                except ValueError:
                    plater_id = None
                break
        if plater_id is None:
            continue
        for inst in plate.findall("model_instance"):
            for meta in inst.findall("metadata"):
                if meta.get("key") == "object_id" and meta.get("value"):
                    plate_map.setdefault(str(meta.get("value")), plater_id)
    return plate_map


def _extract_visuals(src_path: Path, used_filaments: list[int], raw_parts: list) -> dict:
    """Read-only extraction of plate PNG previews, AMS colors, and part dimensions."""
    plates: list[dict] = []
    filaments: list[dict] = []
    parts: list[dict] = []
    used_set = set(used_filaments or [])
    plate_map: dict[str, int] = {}

    try:
        with zipfile.ZipFile(src_path) as zf:
            names = zf.namelist()
            plate_map = _extract_plate_map(zf, names)
            if PROJECT_SETTINGS in names:
                cfg = json.loads(zf.read(PROJECT_SETTINGS).decode("utf-8-sig"))
                types = [str(t) for t in _as_list(cfg.get("filament_type"))]
                colors = _as_list(cfg.get("filament_colour"))
                profiles = [str(p) for p in _as_list(cfg.get("filament_settings_id"))]
                count = max(len(types), len(colors))
                for idx in range(count):
                    slot = idx + 1
                    filaments.append({
                        "slot": slot,
                        "type": types[idx] if idx < len(types) else "Unknown",
                        "color": _normalize_hex(colors[idx]) if idx < len(colors) else None,
                        "profile": profiles[idx] if idx < len(profiles) else None,
                        "used": slot in used_set,
                    })

            primary: list[tuple[int, str]] = []
            small: list[tuple[int, str]] = []
            fallback: list[str] = []
            for name in names:
                m = _PLATE_RE.match(name)
                if m:
                    primary.append((int(m.group(1)), name))
                    continue
                ms = _PLATE_SMALL_RE.match(name)
                if ms:
                    small.append((int(ms.group(1)), name))
                    continue
                low = name.lower()
                if low in (
                    "auxiliaries/.thumbnails/thumbnail_300x300.png",
                    "metadata/thumbnail.png",
                    "metadata/plate_1_no_light.png",
                ):
                    fallback.append(name)

            chosen: list[tuple[str, str]] = []
            if primary:
                for num, name in sorted(primary)[:_MAX_PLATES]:
                    chosen.append((f"Plate {num}", name))
            elif small:
                for num, name in sorted(small)[:_MAX_PLATES]:
                    chosen.append((f"Plate {num}", name))
            elif fallback:
                chosen.append(("Preview", fallback[0]))

            for label, entry in chosen:
                info = zf.getinfo(entry)
                if info.file_size <= 0 or info.file_size > _MAX_THUMB_BYTES:
                    continue
                raw_png = zf.read(entry)
                if not raw_png.startswith(bytes([137, 80, 78, 71])):
                    continue
                b64 = base64.b64encode(raw_png).decode("ascii")
                plates.append({
                    "label": label,
                    "data_url": f"data:image/png;base64,{b64}",
                })
    except Exception:
        pass

    for part in raw_parts or []:
        parts.append({
            "object_id": str(part.object_id),
            "name": str(part.name),
            "plate": plate_map.get(str(part.object_id)),
            "size_x": round(float(part.size_x), 2),
            "size_y": round(float(part.size_y), 2),
            "height": round(float(part.height), 2),
            "contact_area": round(float(part.contact_area), 1),
            "slenderness": round(float(part.slenderness), 2),
            "tip_over_risk": bool(
                part.height >= TALL_MIN_HEIGHT_MM and part.slenderness >= TALL_SLENDERNESS
            ),
            "features": [
                geometry.FEATURE_LABELS.get(f, f) for f in (getattr(part, "features", None) or [])
            ],
        })

    return {"plates": plates, "filaments": filaments, "parts": parts}


_WS = " " + chr(9) + chr(10) + chr(13)
_OBJ_BLOCK_RE = re.compile(
    "<object[" + _WS + "][^>]*id=" + chr(34) + "([^" + chr(34) + "]+)" + chr(34) + "[^>]*>.*?</object>",
    re.DOTALL,
)
_TRI_BLOCK_RE = re.compile("<triangles[^>]*>.*?</triangles>", re.DOTALL)
_TRI_TAG_RE = re.compile("<triangle[" + _WS + "][^>]*>", re.DOTALL)
_PAINT_ATTR_RE = re.compile("[" + _WS + "]+paint_color=" + chr(34) + "[^" + chr(34) + "]*" + chr(34))

_PER_FILAMENT_EXTRA_KEYS = {
    "hot_plate_temp",
    "hot_plate_temp_initial_layer",
    "cool_plate_temp",
    "cool_plate_temp_initial_layer",
    "eng_plate_temp",
    "eng_plate_temp_initial_layer",
    "textured_plate_temp",
    "textured_plate_temp_initial_layer",
    "supertack_plate_temp",
    "supertack_plate_temp_initial_layer",
    "nozzle_temperature",
    "nozzle_temperature_initial_layer",
    "nozzle_temperature_range_high",
    "nozzle_temperature_range_low",
    "fan_max_speed",
    "fan_min_speed",
    "fan_cooling_layer_time",
    "overhang_fan_speed",
    "overhang_fan_threshold",
    "slow_down_layer_time",
    "slow_down_min_speed",
    "slow_down_for_layer_cooling",
    "close_fan_the_first_x_layers",
    "full_fan_speed_layer",
    "reduce_fan_stop_start_freq",
    "additional_cooling_fan_speed",
    "activate_air_filtration",
    "during_print_exhaust_fan_speed",
    "complete_print_exhaust_fan_speed",
    "chamber_temperature",
    "temperature_vitrification",
    "default_filament_colour",
    "required_nozzle_HRC",
    "enable_pressure_advance",
    "pressure_advance",
    "single_extruder_multi_material_priming",
}


def encode_paint_color(slot: int) -> str:
    """Encode 1-based AMS filament slot to Bambu Studio paint_color leaf hex string."""
    if slot <= 0:
        return "0"
    if slot == 1:
        return "4"
    if slot == 2:
        return "8"
    if slot <= 18:
        return format(slot - 3, "X") + "C"
    return "4"


def _expand_filament_settings(cfg: dict, palette: list[str]) -> None:
    """Safely expand per-filament arrays in project_settings.config to match palette length."""
    old_types = _as_list(cfg.get("filament_type"))
    old_count = max(1, len(old_types))
    new_count = max(old_count, len(palette))

    colors = list(palette)
    while len(colors) < new_count:
        colors.append(palette[-1] if palette else "#FFFFFF")
    cfg["filament_colour"] = colors

    if new_count > old_count:
        extra = new_count - old_count
        for key, val in list(cfg.items()):
            if not isinstance(val, list) or len(val) != old_count:
                continue
            if key == "filament_colour":
                continue
            if key.startswith("filament_") or key in _PER_FILAMENT_EXTRA_KEYS:
                fill = val[0] if val else ""
                cfg[key] = list(val) + [fill] * extra

        diff = cfg.get("different_settings_to_system")
        if isinstance(diff, list) and len(diff) >= 2 and len(diff) < new_count + 2:
            need = (new_count + 2) - len(diff)
            cfg["different_settings_to_system"] = diff[:-1] + [""] * need + [diff[-1]]

        fvm = cfg.get("flush_volumes_matrix")
        if isinstance(fvm, list) and len(fvm) == old_count * old_count:
            matrix = []
            for r in range(new_count):
                for c in range(new_count):
                    matrix.append("0" if r == c else "280")
            cfg["flush_volumes_matrix"] = matrix

        fvv = cfg.get("flush_volumes_vector")
        if isinstance(fvv, list) and len(fvv) == old_count * 2:
            cfg["flush_volumes_vector"] = list(fvv) + ["140"] * (extra * 2)


def _sample_grid(grid: bytes, width: int, height: int, u: float, v: float) -> int:
    px = min(width - 1, max(0, int(u * (width - 1) + 0.5)))
    py = min(height - 1, max(0, int(v * (height - 1) + 0.5)))
    val = grid[py * width + px]
    if val != 255:
        return val
    # Fallback search for nearest opaque pixel around transparent edges
    for radius in (1, 2, 4, 8):
        for dy in (-radius, 0, radius):
            ny = py + dy
            if ny < 0 or ny >= height:
                continue
            for dx in (-radius, 0, radius):
                nx = px + dx
                if 0 <= nx < width:
                    cand = grid[ny * width + nx]
                    if cand != 255:
                        return cand
    return 0


def _parse_model_geometry(raw_xml: bytes) -> tuple[dict, list]:
    """Return ({oid: (vertices, triangles, components)}, build_items)."""
    objs: dict[str, tuple[list, list, list]] = {}
    build: list[tuple[str, tuple, bool]] = []
    root = ET.fromstring(raw_xml)
    prod_path_attr = "{" + geometry.PROD_NS + "}path"

    for elem in root.iter():
        tag = elem.tag.rsplit("}", 1)[-1]
        if tag == "object":
            oid = elem.get("id", "")
            verts: list[tuple[float, float, float]] = []
            tris: list[tuple[int, int, int]] = []
            comps: list[tuple[str, str, tuple]] = []
            for child in elem.iter():
                ctag = child.tag.rsplit("}", 1)[-1]
                if ctag == "vertex":
                    verts.append((
                        float(child.get("x", 0)),
                        float(child.get("y", 0)),
                        float(child.get("z", 0)),
                    ))
                elif ctag == "triangle":
                    tris.append((
                        int(child.get("v1", 0)),
                        int(child.get("v2", 0)),
                        int(child.get("v3", 0)),
                    ))
                elif ctag == "component":
                    cpath = (child.get(prod_path_attr) or "").lstrip("/")
                    comps.append((
                        cpath,
                        child.get("objectid", ""),
                        geometry.parse_transform(child.get("transform")),
                    ))
            if oid:
                objs[oid] = (verts, tris, comps)
        elif tag == "item":
            build.append((
                elem.get("objectid", ""),
                geometry.parse_transform(elem.get("transform")),
                elem.get("printable", "1") != "0",
            ))
    return objs, build


def _inject_paint_attrs(xml_text: str, codes_by_oid: dict[str, list[str]]) -> str:
    """Inject paint_color attributes onto <triangle> tags while preserving XML namespaces."""
    def _replace_object(obj_match):
        oid = obj_match.group(1)
        codes = codes_by_oid.get(oid)
        if not codes:
            return obj_match.group(0)
        idx = [0]

        def _replace_tri(tri_match):
            i = idx[0]
            idx[0] += 1
            tag = tri_match.group(0)
            if i >= len(codes):
                return tag
            cleaned = _PAINT_ATTR_RE.sub("", tag)
            attr = " paint_color=" + chr(34) + codes[i] + chr(34)
            if cleaned.endswith("/>"):
                return cleaned[:-2] + attr + "/>"
            return cleaned[:-1] + attr + ">"

        def _replace_tris_block(tb_match):
            return _TRI_TAG_RE.sub(_replace_tri, tb_match.group(0))

        return _TRI_BLOCK_RE.sub(_replace_tris_block, obj_match.group(0), count=1)

    return _OBJ_BLOCK_RE.sub(_replace_object, xml_text)


def _paint_archive_from_image(
    archive_path: Path,
    palette: list[str],
    width: int,
    height: int,
    grid: bytes,
    projection: str,
    mirror: bool,
    preserve_manual: bool,
) -> dict:
    """Project quantized image grid onto printable 3MF triangles and update AMS settings."""
    with zipfile.ZipFile(archive_path) as zin:
        names = zin.namelist()
        if geometry.ROOT_MODEL not in names:
            return {"applied": False, "skipped": True, "reason": "No 3D/3dmodel.model found"}

        parsed_cache: dict[str, dict] = {}
        raw_models: dict[str, bytes] = {}

        def _get_objs(path: str):
            norm = path.lstrip("/")
            if norm not in parsed_cache:
                if norm not in names:
                    parsed_cache[norm] = {}
                    return {}
                raw_xml = zin.read(norm)
                raw_models[norm] = raw_xml
                objs, _ = _parse_model_geometry(raw_xml)
                parsed_cache[norm] = objs
            return parsed_cache[norm]

        root_raw = zin.read(geometry.ROOT_MODEL)
        raw_models[geometry.ROOT_MODEL] = root_raw
        root_objs, build_items = _parse_model_geometry(root_raw)
        parsed_cache[geometry.ROOT_MODEL] = root_objs

        # Resolve printable (model_path, oid, world_transform) leaf meshes
        leaf_meshes: list[tuple[str, str, tuple]] = []
        seen_keys: set[tuple[str, str]] = set()

        def _walk(mpath: str, oid: str, tf: tuple, depth: int = 0):
            if depth > 16:
                return
            obj = _get_objs(mpath).get(oid)
            if obj is None:
                return
            verts, tris, comps = obj
            if verts and tris and (mpath, oid) not in seen_keys:
                seen_keys.add((mpath, oid))
                leaf_meshes.append((mpath, oid, tf))
            for cpath, cid, ctf in comps:
                next_path = cpath or mpath
                _walk(next_path, cid, geometry.compose(ctf, tf), depth + 1)

        for oid, tf, printable in build_items:
            if printable:
                _walk(geometry.ROOT_MODEL, oid, tf)

        if not leaf_meshes:
            return {"applied": False, "skipped": True, "reason": "No printable triangles found"}

        # Compute global world bounding box
        xmin = ymin = zmin = math.inf
        xmax = ymax = zmax = -math.inf
        world_verts_cache: dict[tuple[str, str], list[tuple[float, float, float]]] = {}
        for mpath, oid, t in leaf_meshes:
            verts, _, _ = parsed_cache[mpath][oid]
            wverts = []
            for x, y, z in verts:
                wx = x * t[0] + y * t[3] + z * t[6] + t[9]
                wy = x * t[1] + y * t[4] + z * t[7] + t[10]
                wz = x * t[2] + y * t[5] + z * t[8] + t[11]
                wverts.append((wx, wy, wz))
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
            world_verts_cache[(mpath, oid)] = wverts

        dx = max(xmax - xmin, 1e-6)
        dy = max(ymax - ymin, 1e-6)
        dz = max(zmax - zmin, 1e-6)

        codes_by_file: dict[str, dict[str, list[str]]] = {}
        used_slots: set[int] = set()
        total_tris = 0

        for mpath, oid, _ in leaf_meshes:
            _, tris, _ = parsed_cache[mpath][oid]
            wverts = world_verts_cache[(mpath, oid)]
            n_verts = len(wverts)
            codes: list[str] = []
            for v1, v2, v3 in tris:
                if v1 >= n_verts or v2 >= n_verts or v3 >= n_verts:
                    codes.append(encode_paint_color(1))
                    used_slots.add(1)
                    continue
                a, b, c = wverts[v1], wverts[v2], wverts[v3]
                cx = (a[0] + b[0] + c[0]) / 3.0
                cy = (a[1] + b[1] + c[1]) / 3.0
                cz = (a[2] + b[2] + c[2]) / 3.0

                # Face normal for optional back-face masking when mirror=False
                e1x, e1y, e1z = b[0] - a[0], b[1] - a[1], b[2] - a[2]
                e2x, e2y, e2z = c[0] - a[0], c[1] - a[1], c[2] - a[2]
                nx = e1y * e2z - e1z * e2y
                ny = e1z * e2x - e1x * e2z
                nz = e1x * e2y - e1y * e2x
                nlen = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                nx, ny, nz = nx / nlen, ny / nlen, nz / nlen

                back_facing = False
                if projection == "top":
                    u = (cx - xmin) / dx
                    v = 1.0 - (cy - ymin) / dy
                    if not mirror and nz < -0.35:
                        back_facing = True
                elif projection == "side":
                    u = (cy - ymin) / dy
                    v = 1.0 - (cz - zmin) / dz
                    if not mirror and nx < -0.35:
                        back_facing = True
                else:
                    # Front (X-Z)
                    u = (cx - xmin) / dx
                    v = 1.0 - (cz - zmin) / dz
                    if not mirror and ny > 0.35:
                        back_facing = True

                if back_facing:
                    slot = 1
                else:
                    idx = _sample_grid(grid, width, height, u, v)
                    slot = min(len(palette), max(1, idx + 1))

                used_slots.add(slot)
                codes.append(encode_paint_color(slot))
                total_tris += 1

            codes_by_file.setdefault(mpath, {})[oid] = codes

        updated_models: dict[str, bytes] = {}
        for mpath, oid_codes in codes_by_file.items():
            xml_text = raw_models[mpath].decode("utf-8-sig")
            patched = _inject_paint_attrs(xml_text, oid_codes)
            updated_models[mpath] = patched.encode("utf-8")

        cfg = json.loads(zin.read(PROJECT_SETTINGS).decode("utf-8-sig"))
        _expand_filament_settings(cfg, palette)
        # Re-apply PLA bed temp optimization for any newly expanded slots
        types = [str(t) for t in _as_list(cfg.get("filament_type"))]
        for temp_key in ("textured_plate_temp", "textured_plate_temp_initial_layer"):
            vals = cfg.get(temp_key)
            if isinstance(vals, list):
                changed_temp = False
                new_vals = list(vals)
                for i, v in enumerate(new_vals):
                    ft = types[i].upper() if i < len(types) else "PLA"
                    try:
                        num_v = float(str(v))
                    except ValueError:
                        num_v = 65.0
                    if ft.startswith("PLA") and num_v < 60.0:
                        new_vals[i] = "65"
                        changed_temp = True
                if changed_temp:
                    cfg[temp_key] = new_vals

        new_settings_bytes = json.dumps(cfg, indent=4, ensure_ascii=False).encode("utf-8")

        tmp_path = archive_path.with_name(archive_path.name + ".paint.tmp")
        with zipfile.ZipFile(tmp_path, "w") as zout:
            for info in zin.infolist():
                zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                zi.compress_type = info.compress_type
                zi.external_attr = info.external_attr
                zi.create_system = info.create_system
                zi.comment = info.comment
                if info.filename == PROJECT_SETTINGS:
                    zout.writestr(zi, new_settings_bytes)
                elif info.filename in updated_models:
                    zout.writestr(zi, updated_models[info.filename])
                elif info.is_dir():
                    zout.writestr(zi, b"")
                else:
                    with zin.open(info) as src_fh, zout.open(zi, "w", force_zip64=info.file_size > 0x7FFFFFFF) as dst_fh:
                        shutil.copyfileobj(src_fh, dst_fh, 1024 * 1024)

    with zipfile.ZipFile(tmp_path) as zcheck:
        bad = zcheck.testzip()
        if bad is not None:
            tmp_path.unlink(missing_ok=True)
            raise OptimizerError(f"Painted archive validation failed on {bad}")
        json.loads(zcheck.read(PROJECT_SETTINGS).decode("utf-8"))

    os.replace(tmp_path, archive_path)
    return {
        "applied": True,
        "skipped": False,
        "triangles_painted": total_tris,
        "colors_used": len(used_slots),
        "used_slots": sorted(used_slots),
        "palette": palette,
        "projection": projection,
        "mirror": bool(mirror),
    }


def _archive_has_paint(archive_path: Path) -> bool:
    try:
        with zipfile.ZipFile(archive_path) as zf:
            for name in zf.namelist():
                if name.startswith("3D/") and name.endswith(".model"):
                    raw_model = zf.read(name)
                    if b"paint_color=" in raw_model or b"mmu_segmentation=" in raw_model:
                        return True
    except Exception:
        pass
    return False


_BUILD_BLOCK_RE = re.compile("<build[^>]*>.*?</build>", re.DOTALL)
_ITEM_TAG_RE = re.compile("<item[" + _WS + "][^>]*>", re.DOTALL)
_TRANSFORM_ATTR_RE = re.compile("[" + _WS + "]+transform=" + chr(34) + "[^" + chr(34) + "]*" + chr(34))


def _rot_matrix(rx_deg: float, ry_deg: float, rz_deg: float) -> tuple:
    """Return 3x3 rotation matrix R = Rz(rz) @ Ry(ry) @ Rx(rx)."""
    ax, ay, az = math.radians(rx_deg), math.radians(ry_deg), math.radians(rz_deg)
    cx, sx = math.cos(ax), math.sin(ax)
    cy, sy = math.cos(ay), math.sin(ay)
    cz, sz = math.cos(az), math.sin(az)
    return (
        (cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx),
        (sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx),
        (-sy, cy * sx, cy * cx),
    )


def _align_normal_down_matrix(nx: float, ny: float, nz: float) -> tuple:
    """Return 3x3 rotation matrix rotating unit vector (nx, ny, nz) to (0, 0, -1)."""
    # Target is t = (0, 0, -1); dot = -nz
    dot = max(-1.0, min(1.0, -nz))
    if dot > 0.9995:
        return ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))
    if dot < -0.9995:
        return _rot_matrix(180.0, 0.0, 0.0)
    # Axis = n x t = (-ny, nx, 0)
    ax, ay = -ny, nx
    alen = math.hypot(ax, ay) or 1.0
    ux, uy = ax / alen, ay / alen
    angle = math.acos(dot)
    c, s = math.cos(angle), math.sin(angle)
    omc = 1.0 - c
    return (
        (c + ux * ux * omc, ux * uy * omc, uy * s),
        (uy * ux * omc, c + uy * uy * omc, -ux * s),
        (-uy * s, ux * s, c),
    )


def _matrix_to_euler_deg(R: tuple) -> tuple[int, int, int]:
    """Extract readable (rx, ry, rz) degrees from R = Rz @ Ry @ Rx."""
    sy = max(-1.0, min(1.0, -R[2][0]))
    ry = math.asin(sy)
    if abs(math.cos(ry)) > 1e-5:
        rx = math.atan2(R[2][1], R[2][2])
        rz = math.atan2(R[1][0], R[0][0])
    else:
        rx = math.atan2(-R[1][2], R[1][1])
        rz = 0.0
    def _clean(deg: float) -> int:
        v = int(round(deg))
        return 0 if v == -180 or v == 360 or v == -360 else v
    return (_clean(math.degrees(rx)), _clean(math.degrees(ry)), _clean(math.degrees(rz)))


def _mat_mul3(A: tuple, B: tuple) -> tuple:
    return tuple(
        tuple(sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3))
        for i in range(3)
    )


def _matrix_to_3mf(R: tuple) -> tuple:
    """Convert column-vector 3x3 matrix R into 3MF 12-float row-vector transform."""
    return (
        R[0][0], R[1][0], R[2][0],
        R[0][1], R[1][1], R[2][1],
        R[0][2], R[1][2], R[2][2],
        0.0, 0.0, 0.0,
    )


def _format_rotation(rx: int, ry: int, rz: int) -> str:
    parts = []
    if rx:
        parts.append(f"X {rx:+d}°")
    if ry:
        parts.append(f"Y {ry:+d}°")
    if rz:
        parts.append(f"Z {rz:+d}°")
    return " · ".join(parts) if parts else "0° (current)"


def _score_orientation(tris_data: list, R: tuple, goal: str, total_area: float) -> dict:
    r00, r01, r02 = R[0]
    r10, r11, r12 = R[1]
    r20, r21, r22 = R[2]

    zmin = math.inf
    zmax = -math.inf
    xmin = ymin = math.inf
    xmax = ymax = -math.inf
    rotated = []
    for area, cx, cy, cz, nx, ny, nz, is_front in tris_data:
        rx = r00 * cx + r01 * cy + r02 * cz
        ry = r10 * cx + r11 * cy + r12 * cz
        rz = r20 * cx + r21 * cy + r22 * cz
        rnz = r20 * nx + r21 * ny + r22 * nz
        if rz < zmin:
            zmin = rz
        if rz > zmax:
            zmax = rz
        if rx < xmin:
            xmin = rx
        if rx > xmax:
            xmax = rx
        if ry < ymin:
            ymin = ry
        if ry > ymax:
            ymax = ry
        rotated.append((area, rz, rnz, is_front))

    bed_z = zmin + 0.4
    overhang = 0.0
    steep_overhang = 0.0
    front_overhang = 0.0
    bed_contact = 0.0
    stair_area = 0.0

    for area, rz, rnz, is_front in rotated:
        if rnz < -0.94 and rz <= bed_z:
            bed_contact += area
        elif rnz < -0.707 and rz > bed_z:
            overhang += area
            if rnz < -0.866:
                steep_overhang += area
            if is_front:
                front_overhang += area
        elif 0.30 < rnz < 0.96:
            stair_area += area

    height = max(0.0, zmax - zmin)
    size_x = max(0.0, xmax - xmin)
    size_y = max(0.0, ymax - ymin)
    slenderness = height / math.sqrt(max(bed_contact, 1.0))

    if goal == "hide_front":
        score = (
            front_overhang * 5.0
            + overhang * 1.0
            + steep_overhang * 0.8
            + max(0.0, slenderness - 3.5) * 40.0
            - min(bed_contact, total_area * 0.25) * 0.35
        )
    elif goal == "hide_lines":
        score = (
            stair_area * 4.2
            + overhang * 1.1
            + steep_overhang * 0.9
            + max(0.0, slenderness - 3.5) * 45.0
            - min(bed_contact, total_area * 0.30) * 0.45
        )
    else:
        score = (
            overhang * 1.5
            + steep_overhang * 1.2
            + max(0.0, slenderness - 3.0) * 65.0
            + height * 0.4
            - min(bed_contact, total_area * 0.35) * 0.8
        )

    return {
        "score": score,
        "overhang_area": round(overhang, 1),
        "front_overhang_area": round(front_overhang, 1),
        "stair_area": round(stair_area, 1),
        "bed_contact": round(bed_contact, 1),
        "height": round(height, 1),
        "size_x": round(size_x, 1),
        "size_y": round(size_y, 1),
        "slenderness": round(slenderness, 2),
    }


def _patch_build_item_transforms(xml_text: str, new_transforms_by_index: dict[int, tuple]) -> str:
    """Update transform="..." on specific <item> tags inside <build> preserving XML formatting."""
    idx = [0]

    def _fmt_tf(tf: tuple) -> str:
        return " ".join(f"{v:.6f}".rstrip("0").rstrip(".") or "0" for v in tf)

    def _replace_item(item_match):
        i = idx[0]
        idx[0] += 1
        tag = item_match.group(0)
        tf = new_transforms_by_index.get(i)
        if tf is None:
            return tag
        cleaned = _TRANSFORM_ATTR_RE.sub("", tag)
        attr = " transform=" + chr(34) + _fmt_tf(tf) + chr(34)
        if cleaned.endswith("/>"):
            return cleaned[:-2] + attr + "/>"
        return cleaned[:-1] + attr + ">"

    def _replace_build(build_match):
        return _ITEM_TAG_RE.sub(_replace_item, build_match.group(0))

    return _BUILD_BLOCK_RE.sub(_replace_build, xml_text, count=1)


def _analyze_and_orient_archive(
    archive_path: Path,
    model_names: dict[str, str],
    goal: str,
    apply_rotation: bool,
    has_manual_supports: bool,
    bed_slinger: bool,
) -> dict:
    """Evaluate print orientations per part and optionally apply optimal transforms in-place."""
    results_list: list[dict] = []
    transforms_to_patch: dict[int, tuple] = {}
    any_recommended = False

    with zipfile.ZipFile(archive_path) as zin:
        names = zin.namelist()
        if geometry.ROOT_MODEL not in names:
            return {"goal": goal, "applied": False, "parts": []}

        parsed_cache: dict[str, dict] = {}
        root_raw = zin.read(geometry.ROOT_MODEL)
        root_objs, build_items = _parse_model_geometry(root_raw)
        parsed_cache[geometry.ROOT_MODEL] = root_objs

        def _get_objs(path: str):
            norm = path.lstrip("/")
            if norm not in parsed_cache:
                if norm not in names:
                    parsed_cache[norm] = {}
                    return {}
                objs, _ = _parse_model_geometry(zin.read(norm))
                parsed_cache[norm] = objs
            return parsed_cache[norm]

        for item_idx, (oid, item_tf, printable) in enumerate(build_items):
            if not printable:
                continue

            # Collect all world-space triangles + vertices belonging to this build item
            world_verts: list[tuple[float, float, float]] = []
            tris_raw: list[tuple[float, float, float, float, float, float, float, bool]] = []
            total_area = 0.0
            normal_bins: dict[tuple[int, int, int], list] = {}

            def _collect(mpath: str, cur_oid: str, tf: tuple, depth: int = 0):
                nonlocal total_area
                if depth > 16:
                    return
                obj = _get_objs(mpath).get(cur_oid)
                if obj is None:
                    return
                verts, tris, comps = obj
                if verts and tris:
                    wverts = [
                        (
                            x * tf[0] + y * tf[3] + z * tf[6] + tf[9],
                            x * tf[1] + y * tf[4] + z * tf[7] + tf[10],
                            x * tf[2] + y * tf[5] + z * tf[8] + tf[11],
                        )
                        for x, y, z in verts
                    ]
                    world_verts.extend(wverts)
                    nv = len(wverts)
                    stride = max(1, len(tris) // 15000)
                    for ti in range(0, len(tris), stride):
                        v1, v2, v3 = tris[ti]
                        if v1 >= nv or v2 >= nv or v3 >= nv:
                            continue
                        a, b, c = wverts[v1], wverts[v2], wverts[v3]
                        e1x, e1y, e1z = b[0] - a[0], b[1] - a[1], b[2] - a[2]
                        e2x, e2y, e2z = c[0] - a[0], c[1] - a[1], c[2] - a[2]
                        nx = e1y * e2z - e1z * e2y
                        ny = e1z * e2x - e1x * e2z
                        nz = e1x * e2y - e1y * e2x
                        mag = math.sqrt(nx * nx + ny * ny + nz * nz)
                        if mag < 1e-8:
                            continue
                        area = 0.5 * mag * stride
                        nx, ny, nz = nx / mag, ny / mag, nz / mag
                        cx = (a[0] + b[0] + c[0]) / 3.0
                        cy = (a[1] + b[1] + c[1]) / 3.0
                        cz = (a[2] + b[2] + c[2]) / 3.0
                        is_front = ny < -0.25
                        tris_raw.append((area, cx, cy, cz, nx, ny, nz, is_front))
                        total_area += area
                        bk = (int(round(nx * 6)), int(round(ny * 6)), int(round(nz * 6)))
                        entry = normal_bins.get(bk)
                        if entry is None:
                            normal_bins[bk] = [area, nx * area, ny * area, nz * area]
                        else:
                            entry[0] += area
                            entry[1] += nx * area
                            entry[2] += ny * area
                            entry[3] += nz * area
                for cpath, cid, ctf in comps:
                    _collect(cpath or mpath, cid, geometry.compose(ctf, tf), depth + 1)

            _collect(geometry.ROOT_MODEL, oid, item_tf)
            if not tris_raw or not world_verts:
                continue

            # Build candidate rotation matrices
            if goal == "hide_front":
                euler_cands = [
                    (0, 0, 0),
                    (-15, 0, 0), (-25, 0, 0), (-35, 0, 0), (-45, 0, 0), (-90, 0, 0),
                    (90, 0, 0), (180, 0, 0), (0, 90, 0), (0, -90, 0),
                ]
            else:
                euler_cands = [
                    (0, 0, 0), (180, 0, 0), (90, 0, 0), (-90, 0, 0), (0, 90, 0), (0, -90, 0),
                    (-25, 0, 0), (25, 0, 0), (0, 25, 0), (0, -25, 0),
                ]

            candidates: list[tuple[tuple[int, int, int], tuple]] = [
                (ang, _rot_matrix(*ang)) for ang in euler_cands
            ]
            # Add top data-driven flat faces from the mesh itself
            top_faces = sorted(normal_bins.values(), key=lambda x: x[0], reverse=True)[:4]
            seen_eulers = {ang for ang, _ in candidates}
            for f_area, sx, sy, sz in top_faces:
                if f_area < total_area * 0.04:
                    continue
                fl = math.sqrt(sx * sx + sy * sy + sz * sz) or 1.0
                R_face = _align_normal_down_matrix(sx / fl, sy / fl, sz / fl)
                eul = _matrix_to_euler_deg(R_face)
                if eul not in seen_eulers:
                    seen_eulers.add(eul)
                    candidates.append((eul, R_face))

            baseline = _score_orientation(tris_raw, candidates[0][1], goal, total_area)
            best_euler, best_R, best_metrics = (0, 0, 0), candidates[0][1], baseline

            for eul, R_cand in candidates[1:]:
                m = _score_orientation(tris_raw, R_cand, goal, total_area)
                if m["score"] < best_metrics["score"]:
                    best_euler, best_R, best_metrics = eul, R_cand, m

            # Meaningful improvement threshold (hysteresis)
            meaningful = False
            if best_euler != (0, 0, 0):
                score_drop = baseline["score"] - best_metrics["score"]
                rel_improve = score_drop / max(abs(baseline["score"]), 10.0)
                front_fixed = (
                    goal == "hide_front"
                    and baseline["front_overhang_area"] >= 5.0
                    and best_metrics["front_overhang_area"] <= baseline["front_overhang_area"] * 0.55
                )
                stability_fixed = (
                    baseline["slenderness"] >= TALL_SLENDERNESS
                    and best_metrics["slenderness"] < 3.0
                    and best_metrics["overhang_area"] <= baseline["overhang_area"] * 1.15
                )
                overhang_drop = (
                    baseline["overhang_area"] >= 10.0
                    and best_metrics["overhang_area"] <= baseline["overhang_area"] * 0.75
                )
                if rel_improve >= 0.15 or front_fixed or stability_fixed or overhang_drop:
                    meaningful = True

            # Optional bed-slinger Y-axis alignment for tall elongated parts in min_supports mode
            if (
                bed_slinger
                and goal == "min_supports"
                and best_metrics["height"] >= TALL_MIN_HEIGHT_MM
                and best_metrics["size_x"] > best_metrics["size_y"] * 1.35
            ):
                R_z90 = _rot_matrix(0.0, 0.0, 90.0)
                best_R = _mat_mul3(R_z90, best_R)
                best_euler = _matrix_to_euler_deg(best_R)
                best_metrics = _score_orientation(tris_raw, best_R, goal, total_area)
                meaningful = True

            if not meaningful:
                best_euler = (0, 0, 0)
                best_R = candidates[0][1]
                best_metrics = baseline
            else:
                any_recommended = True

            # Build concise human-readable reason
            reasons = []
            if meaningful:
                if goal == "hide_front" and baseline["front_overhang_area"] > best_metrics["front_overhang_area"] + 1.0:
                    reasons.append(
                        f"hides front overhangs ({baseline['front_overhang_area']:.0f} -> {best_metrics['front_overhang_area']:.0f} mm²)"
                    )
                if baseline["overhang_area"] > best_metrics["overhang_area"] + 2.0:
                    pct = int(round((1.0 - best_metrics["overhang_area"] / max(baseline["overhang_area"], 1e-6)) * 100))
                    reasons.append(f"-{pct}% total overhangs")
                if best_metrics["bed_contact"] > baseline["bed_contact"] * 1.25 + 10.0:
                    reasons.append(
                        f"bed contact {baseline['bed_contact']:.0f} -> {best_metrics['bed_contact']:.0f} mm²"
                    )
                if baseline["slenderness"] >= TALL_SLENDERNESS and best_metrics["slenderness"] < 3.0:
                    reasons.append("eliminates tip-over risk")
                if not reasons:
                    reasons.append("better bed-slinger stability & support angle")

            applied_here = False
            if meaningful and apply_rotation and not has_manual_supports:
                # Compose rotation around part XY center and re-ground z_min = 0
                old_xs = [v[0] for v in world_verts]
                old_ys = [v[1] for v in world_verts]
                old_cx = 0.5 * (min(old_xs) + max(old_xs))
                old_cy = 0.5 * (min(old_ys) + max(old_ys))

                tf_rot = geometry.compose(item_tf, _matrix_to_3mf(best_R))
                r00, r01, r02 = best_R[0]
                r10, r11, r12 = best_R[1]
                r20, r21, r22 = best_R[2]
                nx_min = ny_min = nz_min = math.inf
                nx_max = ny_max = -math.inf
                for wx, wy, wz in world_verts:
                    rx = r00 * wx + r01 * wy + r02 * wz
                    ry = r10 * wx + r11 * wy + r12 * wz
                    rz = r20 * wx + r21 * wy + r22 * wz
                    if rx < nx_min:
                        nx_min = rx
                    if rx > nx_max:
                        nx_max = rx
                    if ry < ny_min:
                        ny_min = ry
                    if ry > ny_max:
                        ny_max = ry
                    if rz < nz_min:
                        nz_min = rz
                shift_x = old_cx - 0.5 * (nx_min + nx_max)
                shift_y = old_cy - 0.5 * (ny_min + ny_max)
                shift_z = -nz_min
                final_tf = (
                    tf_rot[0], tf_rot[1], tf_rot[2],
                    tf_rot[3], tf_rot[4], tf_rot[5],
                    tf_rot[6], tf_rot[7], tf_rot[8],
                    tf_rot[9] + shift_x, tf_rot[10] + shift_y, tf_rot[11] + shift_z,
                )
                transforms_to_patch[item_idx] = final_tf
                applied_here = True

            part_label = model_names.get(oid) or f"object {oid}"
            results_list.append({
                "object_id": oid,
                "name": part_label,
                "recommended": meaningful,
                "applied": applied_here,
                "rotation": list(best_euler),
                "rotation_label": _format_rotation(*best_euler),
                "reason": "; ".join(reasons) if reasons else "Current orientation is already optimal",
                "before": {
                    "overhang_area": baseline["overhang_area"],
                    "front_overhang_area": baseline["front_overhang_area"],
                    "bed_contact": baseline["bed_contact"],
                    "height": baseline["height"],
                    "slenderness": baseline["slenderness"],
                },
                "after": {
                    "overhang_area": best_metrics["overhang_area"],
                    "front_overhang_area": best_metrics["front_overhang_area"],
                    "bed_contact": best_metrics["bed_contact"],
                    "height": best_metrics["height"],
                    "slenderness": best_metrics["slenderness"],
                },
            })

        # Write updated 3D/3dmodel.model transforms if any rotation was applied
        if transforms_to_patch:
            patched_root = _patch_build_item_transforms(
                root_raw.decode("utf-8-sig"), transforms_to_patch
            ).encode("utf-8")
            tmp_path = archive_path.with_name(archive_path.name + ".orient.tmp")
            with zipfile.ZipFile(tmp_path, "w") as zout:
                for info in zin.infolist():
                    zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                    zi.compress_type = info.compress_type
                    zi.external_attr = info.external_attr
                    zi.create_system = info.create_system
                    zi.comment = info.comment
                    if info.filename == geometry.ROOT_MODEL:
                        zout.writestr(zi, patched_root)
                    elif info.is_dir():
                        zout.writestr(zi, b"")
                    else:
                        with zin.open(info) as s_fh, zout.open(zi, "w", force_zip64=info.file_size > 0x7FFFFFFF) as d_fh:
                            shutil.copyfileobj(s_fh, d_fh, 1024 * 1024)
            with zipfile.ZipFile(tmp_path) as zcheck:
                bad = zcheck.testzip()
                if bad is not None:
                    tmp_path.unlink(missing_ok=True)
                    raise OptimizerError(f"Rotated archive validation failed on {bad}")
            os.replace(tmp_path, archive_path)

    return {
        "goal": goal,
        "applied": bool(transforms_to_patch),
        "applied_count": len(transforms_to_patch),
        "recommended_count": sum(1 for p in results_list if p["recommended"]),
        "skipped_manual_supports": bool(apply_rotation and has_manual_supports and any_recommended),
        "parts": results_list,
    }


def optimize_bytes(
    filename: str,
    data,
    preserve_manual: bool,
    dry_run: bool,
    analyze_geometry: bool,
    paint_config_json: str = "",
    paint_grid=None,
    auto_orient: bool = False,
    orient_goal: str = "hide_front",
    profile: str = "quality",
    auto_brim: bool = False,
    hide_lines: str = "off",
    orca_ultra: bool = False,
    easy_supports: bool = False,
    crisp_text: bool = False,
    repair_meshes: bool = False,
):
    safe_name = Path(filename).name or "project.3mf"
    if safe_name.lower().endswith(".gcode.3mf"):
        return (
            json.dumps({
                "status": "skipped",
                "filename": safe_name,
                "message": "Pre-sliced .gcode.3mf file skipped: optimize the source Bambu Studio project instead.",
            }),
            None,
        )

    raw = bytes(data)
    is_already_opt = safe_name.lower().endswith("_optimized.3mf")
    if is_already_opt:
        base_stem = safe_name[:-14] or "project"
        work_name = base_stem + ".3mf"
    else:
        work_name = safe_name

    workdir = Path(tempfile.mkdtemp(prefix="bambu3mf_"))
    try:
        src = workdir / work_name
        src.write_bytes(raw)
        try:
            result = process_file(
                src,
                preserve_manual=bool(preserve_manual),
                dry_run=bool(dry_run),
                analyze_geometry=bool(analyze_geometry),
                profile=str(profile or "quality"),
                auto_brim=bool(auto_brim),
                hide_lines=str(hide_lines or "off"),
                orca_ultra=bool(orca_ultra),
                easy_supports=bool(easy_supports),
                crisp_text=bool(crisp_text),
                repair_meshes=bool(repair_meshes),
            )
        except NotBambuProject as exc:
            return (
                json.dumps({
                    "status": "skipped",
                    "filename": safe_name,
                    "message": str(exc),
                }),
                None,
            )
        except OptimizerError as exc:
            return (
                json.dumps({
                    "status": "error",
                    "filename": safe_name,
                    "message": str(exc),
                }),
                None,
            )

        paint_report = None
        orient_report = None
        visual_source = src
        used_filaments = list(result.inspection.used_filaments)
        parts_list = list(result.parts)

        # Orientation analysis (always runs when geometry analysis is enabled) + optional auto-rotate
        if analyze_geometry:
            orient_target = result.output if (result.output and result.output.is_file()) else src
            name_map = {str(p.object_id): str(p.name) for p in parts_list}
            has_manual_sup = bool(
                result.inspection.painted_supports or result.inspection.support_enforcers
            )
            bed_slinger = "A1" in result.inspection.printer.upper() or "N1" in result.inspection.printer.upper()
            try:
                orient_report = _analyze_and_orient_archive(
                    orient_target,
                    model_names=name_map,
                    goal=str(orient_goal or "hide_front"),
                    apply_rotation=bool(auto_orient and not dry_run and result.output is not None),
                    has_manual_supports=has_manual_sup,
                    bed_slinger=bed_slinger,
                )
                if orient_report and orient_report.get("applied") and result.output:
                    visual_source = result.output
                    with zipfile.ZipFile(result.output) as zf_new:
                        geo_new = geometry.analyze(zf_new, name_map)
                        parts_list = list(geo_new.parts)
            except Exception:
                orient_report = None

        if paint_config_json:
            pconf = json.loads(paint_config_json)
            palette = [c for c in (_normalize_hex(x) for x in pconf.get("palette", [])) if c]
            only_if_uncolored = bool(pconf.get("only_if_uncolored", True))
            has_existing_color = bool(len(used_filaments) > 1 or _archive_has_paint(src))
            if not palette or paint_grid is None:
                paint_report = {"applied": False, "skipped": True, "reason": "No image palette provided"}
            elif only_if_uncolored and has_existing_color:
                paint_report = {
                    "applied": False,
                    "skipped": True,
                    "reason": "Skipped auto-paint because model already has colors",
                }
            elif dry_run:
                paint_report = {
                    "applied": False,
                    "dry_run": True,
                    "would_paint": True,
                    "palette": palette,
                    "projection": str(pconf.get("projection", "front")),
                }
            elif result.output and result.output.is_file():
                paint_report = _paint_archive_from_image(
                    result.output,
                    palette=palette,
                    width=int(pconf.get("width", 1)),
                    height=int(pconf.get("height", 1)),
                    grid=bytes(paint_grid),
                    projection=str(pconf.get("projection", "front")),
                    mirror=bool(pconf.get("mirror", True)),
                    preserve_manual=bool(preserve_manual),
                )
                if paint_report.get("applied"):
                    visual_source = result.output
                    used_filaments = paint_report.get("used_slots", list(range(1, len(palette) + 1)))

        did_modify = bool(
            result.changes
            or (orient_report and orient_report.get("applied"))
            or (paint_report and paint_report.get("applied"))
        )
        passthrough_optimized = bool(is_already_opt and not did_modify)

        out_bytes = None
        out_name = None
        if not dry_run:
            if passthrough_optimized:
                out_bytes = raw
                out_name = safe_name
            elif result.output and result.output.is_file():
                out_bytes = result.output.read_bytes()
                out_name = safe_name if is_already_opt else result.output.name

        visuals = _extract_visuals(visual_source, used_filaments, parts_list)
        noams_info = None
        slice_preview = None
        try:
            with zipfile.ZipFile(visual_source) as zf_noams:
                cfg_noams = json.loads(zf_noams.read(PROJECT_SETTINGS).decode("utf-8-sig"))
                noams_info = noams.analyze_noams(zf_noams, cfg_noams)
        except Exception:
            noams_info = None

        if analyze_geometry:
            try:
                first_hex = None
                for f_item in visuals.get("filaments", []):
                    if f_item.get("used") and f_item.get("color"):
                        first_hex = f_item["color"]
                        break
                preview_src_bytes = out_bytes if out_bytes is not None else raw
                sp_png, sp_metrics = noams.render_slice_preview_png(
                    preview_src_bytes,
                    hex_color=first_hex,
                    layer_height=float(result.inspection.layer_height or 0.2),
                    highlight_lines=(str(hide_lines or "off") != "fuzzy"),
                )
                slice_preview = {
                    "data_url": "data:image/png;base64," + base64.b64encode(sp_png).decode("ascii"),
                    "before_data_url": None,
                    "hide_lines": str(hide_lines or "off"),
                    **sp_metrics,
                }
                if orient_report and orient_report.get("applied"):
                    b_png, b_metrics = noams.render_slice_preview_png(
                        raw,
                        hex_color=first_hex,
                        layer_height=float(result.inspection.layer_height or 0.2),
                        highlight_lines=True,
                    )
                    slice_preview["before_data_url"] = "data:image/png;base64," + base64.b64encode(b_png).decode("ascii")
                    slice_preview["before_stair_step_pct"] = b_metrics.get("stair_step_pct")
            except Exception:
                slice_preview = None

        payload = to_dict(result)
        payload["source"] = safe_name
        payload["output"] = out_name
        if paint_report and paint_report.get("applied"):
            payload["inspection"]["ams_colors"] = paint_report["colors_used"]
            payload["inspection"]["used_filaments"] = used_filaments
        return (
            json.dumps({
                "status": "ok",
                "filename": safe_name,
                "output_name": out_name,
                "already_optimized": passthrough_optimized,
                "input_size": len(raw),
                "output_size": len(out_bytes) if out_bytes is not None else None,
                "markdown": to_markdown(result, verbose=False),
                "visuals": visuals,
                "paint": paint_report,
                "orientation": orient_report,
                "noams": noams_info,
                "slice_preview": slice_preview,
                "result": payload,
            }),
            out_bytes,
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def noams_single_bytes(filename: str, data, slot: int = 1):
    safe_name = Path(filename).name or "project.3mf"
    stem = Path(safe_name).stem
    if stem.lower().endswith("_optimized"):
        stem = stem[:-10]
    out_bytes = noams.convert_single_color(bytes(data), slot=int(slot or 1))
    out_name = stem + "_noams_1cor.3mf"
    col = None
    mat = "PLA"
    try:
        with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf_out:
            cfg_out = json.loads(zf_out.read(PROJECT_SETTINGS).decode("utf-8-sig"))
            ft = cfg_out.get("filament_type")
            fc = cfg_out.get("filament_colour")
            if isinstance(ft, list) and ft:
                mat = str(ft[0])
            elif ft:
                mat = str(ft)
            if isinstance(fc, list) and fc:
                col = _normalize_hex(fc[0])
            elif fc:
                col = _normalize_hex(fc)
    except Exception:
        pass
    preview_png, dims = noams.render_split_preview_png(out_bytes, hex_color=col)
    preview_url = "data:image/png;base64," + base64.b64encode(preview_png).decode("ascii")
    return (
        json.dumps({
            "status": "ok",
            "filename": out_name,
            "size": len(out_bytes),
            "slot": int(slot or 1),
            "color": col,
            "material": mat,
            "dims": dims,
            "preview_data_url": preview_url,
        }),
        out_bytes,
    )


def noams_split_bytes(filename: str, data):
    safe_name = Path(filename).name or "project.3mf"
    items = noams.split_by_color(bytes(data), source_filename=safe_name)
    files = []
    for item in items:
        preview_b64 = base64.b64encode(item["preview_png"]).decode("ascii") if item.get("preview_png") else ""
        files.append({
            "slot": item["slot"],
            "color": item["color"],
            "material": item["material"],
            "part_count": item["part_count"],
            "part_names": item["part_names"],
            "filename": item["filename"],
            "dims": item.get("dims"),
            "preview_data_url": ("data:image/png;base64," + preview_b64) if preview_b64 else "",
            "size": len(item["bytes"]),
            "b64": base64.b64encode(item["bytes"]).decode("ascii"),
        })
    return json.dumps({"status": "ok", "files": files})


def noams_cut_bytes(filename: str, data, parts_count: int = 2, axis: str = "z", no_ams: bool = False):
    safe_name = Path(filename).name or "project.3mf"
    items = noams.cut_into_multiparts(
        bytes(data),
        parts_count=int(parts_count or 2),
        axis=str(axis or "z"),
        source_filename=safe_name,
        no_ams=bool(no_ams),
    )
    files = []
    for item in items:
        preview_b64 = base64.b64encode(item["preview_png"]).decode("ascii") if item.get("preview_png") else ""
        files.append({
            "part_index": item["part_index"],
            "total_parts": item["total_parts"],
            "axis": item["axis"],
            "color": item["color"],
            "material": item["material"],
            "filename": item["filename"],
            "dims": item.get("dims"),
            "preview_data_url": ("data:image/png;base64," + preview_b64) if preview_b64 else "",
            "size": len(item["bytes"]),
            "b64": base64.b64encode(item["bytes"]).decode("ascii"),
        })
    return json.dumps({"status": "ok", "files": files})


def noams_plaque_bytes(filename: str, data, no_ams: bool = False):
    safe_name = Path(filename).name or "project.3mf"
    items = noams.split_name_plaque(
        bytes(data),
        source_filename=safe_name,
        no_ams=bool(no_ams),
    )
    files = []
    for item in items:
        preview_b64 = base64.b64encode(item["preview_png"]).decode("ascii") if item.get("preview_png") else ""
        files.append({
            "part_index": item["part_index"],
            "total_parts": item["total_parts"],
            "role": item.get("role", ""),
            "face": item.get("face", "+X"),
            "thickness_mm": item.get("thickness_mm", 3.0),
            "axis": item["axis"],
            "color": item["color"],
            "material": item["material"],
            "filename": item["filename"],
            "dims": item.get("dims"),
            "preview_data_url": ("data:image/png;base64," + preview_b64) if preview_b64 else "",
            "size": len(item["bytes"]),
            "b64": base64.b64encode(item["bytes"]).decode("ascii"),
        })
    return json.dumps({"status": "ok", "files": files})


def _make_sample_plate_png(size: int = 240) -> bytes:
    """Render a clean isometric build plate + tower preview PNG using stdlib only."""
    w = h = size
    bg = (244, 241, 234)
    plate_top = (218, 222, 226)
    plate_edge = (182, 188, 194)
    plate_grid = (202, 207, 212)
    tower_left = (0, 146, 56)
    tower_right = (0, 174, 66)
    tower_top = (62, 206, 114)
    shadow = (196, 201, 206)

    cx = w // 2
    py_center = int(h * 0.68)
    rx = int(w * 0.37)
    ry = int(h * 0.17)

    tw = int(w * 0.11)
    td = int(h * 0.055)
    th = int(h * 0.42)
    base_y = py_center + int(ry * 0.12)
    top_y = base_y - th

    rows = []
    for y in range(h):
        row = bytearray([0])
        for x in range(w):
            r, g, b = bg
            dx = x - cx
            dy = y - py_center
            # Build plate isometric diamond
            u = abs(dx) / rx + abs(dy) / ry
            if u <= 1.0:
                r, g, b = plate_top
                # Subtle textured PEI grid lines
                gx = (dx / rx + dy / ry) * 4.0
                gy = (dx / rx - dy / ry) * 4.0
                if abs(gx - round(gx)) < 0.04 or abs(gy - round(gy)) < 0.04:
                    r, g, b = plate_grid
                # Soft ground shadow under tower
                if -tw * 1.4 <= dx <= tw * 2.1 and -td * 1.0 <= (y - base_y) <= td * 1.6:
                    sd = abs((dx - tw * 0.35) / (tw * 1.65)) + abs((y - base_y - td * 0.2) / (td * 1.3))
                    if sd <= 1.0:
                        r, g, b = shadow
            elif u <= 1.07 and dy > 0 and abs(dx) < rx:
                r, g, b = plate_edge

            # Isometric rectangular tower
            # Top diamond centered at (cx, top_y - td)
            tdx = x - cx
            tdy = y - (top_y - td)
            if abs(tdx) / tw + abs(tdy) / td <= 1.0:
                r, g, b = tower_top
            elif -tw <= tdx <= 0:
                y_top = top_y - td * (1.0 + tdx / tw)
                y_bot = base_y - td * (1.0 + tdx / tw) + td
                if y_top <= y <= y_bot:
                    r, g, b = tower_left
            elif 0 < tdx <= tw:
                y_top = top_y - td * (1.0 - tdx / tw)
                y_bot = base_y - td * (1.0 - tdx / tw) + td
                if y_top <= y <= y_bot:
                    r, g, b = tower_right

            row.extend((r, g, b))
        rows.append(bytes(row))

    def _chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"".join(rows), level=6)
    png_sig = bytes([137, 80, 78, 71, 13, 10, 26, 10])
    return png_sig + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


def make_sample_3mf() -> bytes:
    """Create a realistic Bambu Studio A1 .3mf sample to demonstrate optimization."""
    project_settings = {
        "printer_model": "Bambu Lab A1",
        "printer_settings_id": "Bambu Lab A1 0.4 nozzle",
        "filament_type": ["PLA", "PLA"],
        "filament_colour": ["#00AE42", "#F4EFE6"],
        "filament_settings_id": ["Bambu PLA Basic @BBL A1", "Bambu PLA Matte @BBL A1"],
        "layer_height": "0.2",
        "enable_support": "1",
        "support_type": "normal(auto)",
        "support_style": "default",
        "support_threshold_angle": "30",
        "support_on_build_plate_only": "0",
        "tree_support_wall_count": "1",
        "raft_first_layer_expansion": "2",
        "support_base_pattern_spacing": "0",
        "support_interface_top_layers": "4",
        "support_interface_spacing": "0",
        "support_object_xy_distance": "0.2",
        "support_top_z_distance": "0.1",
        "raft_layers": "2",
        "sparse_infill_pattern": "grid",
        "sparse_infill_density": "15%",
        "wall_loops": "2",
        "outer_wall_speed": "200",
        "outer_wall_acceleration": "5000",
        "reduce_crossing_wall": "0",
        "z_hop": ["0.2"],
        "flush_into_support": "1",
        "support_speed": "150",
        "support_interface_speed": "80",
        "travel_speed": "700",
        "textured_plate_temp": ["55", "55"],
        "textured_plate_temp_initial_layer": ["55", "55"],
        "brim_type": "auto_brim",
        "brim_width": "0",
        "different_settings_to_system": ["", "", ""],
    }

    model_settings = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="1">
    <metadata key="name" value="A1_Demo_Tower"/>
    <metadata key="extruder" value="1"/>
  </object>
  <object id="2">
    <metadata key="name" value="A1_Tower_Base"/>
    <metadata key="extruder" value="1"/>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <model_instance>
      <metadata key="object_id" value="1"/>
    </model_instance>
    <model_instance>
      <metadata key="object_id" value="2"/>
    </model_instance>
  </plate>
</config>
"""

    # Two parts on Plate 1: 10x10x80 mm tower (tip-over demo) + 36x36x22 mm base
    model_xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="A1_Demo_Tower">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="10" y="0" z="0"/>
          <vertex x="10" y="10" z="0"/>
          <vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="80"/>
          <vertex x="10" y="0" z="80"/>
          <vertex x="10" y="10" z="80"/>
          <vertex x="0" y="10" z="80"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/>
          <triangle v1="0" v2="3" v3="2"/>
          <triangle v1="4" v2="5" v3="6"/>
          <triangle v1="4" v2="6" v3="7"/>
          <triangle v1="0" v2="1" v3="5"/>
          <triangle v1="0" v2="5" v3="4"/>
          <triangle v1="1" v2="2" v3="6"/>
          <triangle v1="1" v2="6" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/>
          <triangle v1="2" v2="7" v3="6"/>
          <triangle v1="3" v2="0" v3="4"/>
          <triangle v1="3" v2="4" v3="7"/>
        </triangles>
      </mesh>
    </object>
    <object id="2" type="model" name="A1_Tower_Base">
      <mesh>
        <vertices>
          <vertex x="30" y="0" z="0"/>
          <vertex x="66" y="0" z="0"/>
          <vertex x="66" y="36" z="0"/>
          <vertex x="30" y="36" z="0"/>
          <vertex x="30" y="0" z="22"/>
          <vertex x="66" y="0" z="22"/>
          <vertex x="66" y="36" z="22"/>
          <vertex x="30" y="36" z="22"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/>
          <triangle v1="0" v2="3" v3="2"/>
          <triangle v1="4" v2="5" v3="6"/>
          <triangle v1="4" v2="6" v3="7"/>
          <triangle v1="0" v2="1" v3="5"/>
          <triangle v1="0" v2="5" v3="4"/>
          <triangle v1="1" v2="2" v3="6"/>
          <triangle v1="1" v2="6" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/>
          <triangle v1="2" v2="7" v3="6"/>
          <triangle v1="3" v2="0" v3="4"/>
          <triangle v1="3" v2="4" v3="7"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1"/>
    <item objectid="2"/>
  </build>
</model>
"""

    content_types = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="config" ContentType="text/plain"/>
  <Default Extension="png" ContentType="image/png"/>
</Types>
"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr("Metadata/model_settings.config", model_settings)
        zf.writestr("Metadata/plate_1.png", _make_sample_plate_png())
        zf.writestr(
            "Metadata/project_settings.config",
            json.dumps(project_settings, indent=4),
        )
    return buf.getvalue()
`;

let pyodidePromise = null;

async function fetchPackageFile(filename) {
  const candidates = [
    new URL(`./python/bambu3mf_optimizer/${filename}`, self.location.href),
    new URL(`../bambu3mf_optimizer/${filename}`, self.location.href),
  ];
  let lastStatus = "";
  for (const url of candidates) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return await response.text();
      }
      lastStatus = `${response.status} ${response.statusText}`;
    } catch (err) {
      lastStatus = String(err);
    }
  }
  throw new Error(`Could not load bambu3mf_optimizer/${filename} (${lastStatus})`);
}

async function ensurePyodide() {
  if (pyodidePromise) {
    return pyodidePromise;
  }

  pyodidePromise = (async () => {
    self.postMessage({ type: "status", state: "loading", text: "Loading Python runtime (Pyodide)…" });

    const { loadPyodide } = await import(PYODIDE_MJS_URL);
    const pyodide = await loadPyodide({ indexURL: PYODIDE_INDEX_URL });

    self.postMessage({ type: "status", state: "loading", text: "Loading bambu3mf_optimizer modules…" });

    pyodide.FS.mkdirTree("/app/bambu3mf_optimizer");
    const sources = await Promise.all(
      PACKAGE_FILES.map(async (name) => [name, await fetchPackageFile(name)])
    );
    for (const [name, content] of sources) {
      pyodide.FS.writeFile(`/app/bambu3mf_optimizer/${name}`, content, { encoding: "utf8" });
    }

    pyodide.runPython(`
import sys
if "/app" not in sys.path:
    sys.path.insert(0, "/app")
`);
    pyodide.runPython(BRIDGE_PYTHON);

    self.postMessage({ type: "status", state: "ready", text: "Python runtime ready (local)" });
    return pyodide;
  })();

  pyodidePromise.catch(() => {
    pyodidePromise = null;
  });

  return pyodidePromise;
}

self.addEventListener("message", async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === "init") {
    try {
      await ensurePyodide();
    } catch (err) {
      self.postMessage({
        type: "status",
        state: "error",
        text: "Failed to load Python runtime",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "sample") {
    const { id, options, paint } = msg;
    try {
      const pyodide = await ensurePyodide();
      const makeSample = pyodide.globals.get("make_sample_3mf");
      const sampleProxy = makeSample();
      const sampleBytes = sampleProxy.toJs({ create_proxies: false });
      sampleProxy.destroy();
      makeSample.destroy();

      await runOptimize(pyodide, id, "sample_a1_tower.3mf", sampleBytes, options, paint);
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: {
          status: "error",
          filename: "sample_a1_tower.3mf",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
    return;
  }

  if (msg.type === "optimize") {
    const { id, filename, buffer, options, paint } = msg;
    try {
      const pyodide = await ensurePyodide();
      await runOptimize(pyodide, id, filename, new Uint8Array(buffer), options, paint);
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: {
          status: "error",
          filename,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
    return;
  }

  if (msg.type === "noams_single") {
    const { id, filename, buffer, slot } = msg;
    try {
      const pyodide = await ensurePyodide();
      const fn = pyodide.globals.get("noams_single_bytes");
      const tupleProxy = fn(filename, new Uint8Array(buffer), Number(slot || 1));
      try {
        const payload = JSON.parse(tupleProxy.get(0));
        const outProxy = tupleProxy.get(1);
        const outU8 = outProxy.toJs({ create_proxies: false });
        outProxy.destroy();
        const copy = new Uint8Array(outU8.byteLength);
        copy.set(outU8);
        self.postMessage({ type: "result", id, payload, buffer: copy.buffer }, [copy.buffer]);
      } finally {
        tupleProxy.destroy();
        fn.destroy();
      }
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: { status: "error", message: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (msg.type === "noams_split") {
    const { id, filename, buffer } = msg;
    try {
      const pyodide = await ensurePyodide();
      const fn = pyodide.globals.get("noams_split_bytes");
      const jsonText = fn(filename, new Uint8Array(buffer));
      fn.destroy();
      self.postMessage({ type: "result", id, payload: JSON.parse(jsonText), buffer: null });
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: { status: "error", message: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (msg.type === "noams_cut") {
    const { id, filename, buffer, partsCount, axis, noAms } = msg;
    try {
      const pyodide = await ensurePyodide();
      const fn = pyodide.globals.get("noams_cut_bytes");
      const jsonText = fn(
        filename,
        new Uint8Array(buffer),
        Number(partsCount || 2),
        String(axis || "z"),
        Boolean(noAms)
      );
      fn.destroy();
      self.postMessage({ type: "result", id, payload: JSON.parse(jsonText), buffer: null });
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: { status: "error", message: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (msg.type === "noams_plaque") {
    const { id, filename, buffer, noAms } = msg;
    try {
      const pyodide = await ensurePyodide();
      const fn = pyodide.globals.get("noams_plaque_bytes");
      const jsonText = fn(filename, new Uint8Array(buffer), Boolean(noAms));
      fn.destroy();
      self.postMessage({ type: "result", id, payload: JSON.parse(jsonText), buffer: null });
    } catch (err) {
      self.postMessage({
        type: "result",
        id,
        payload: { status: "error", message: err instanceof Error ? err.message : String(err) },
      });
    }
  }
});

async function runOptimize(pyodide, id, filename, uint8Data, options = {}, paint = null) {
  const fn = pyodide.globals.get("optimize_bytes");
  const paintJson = paint ? JSON.stringify(paint.config) : "";
  const paintGrid = paint && paint.gridBuffer ? new Uint8Array(paint.gridBuffer) : null;
  const tupleProxy = fn(
    filename,
    uint8Data,
    Boolean(options.preserveManual),
    Boolean(options.dryRun),
    options.analyzeGeometry !== false,
    paintJson,
    paintGrid,
    Boolean(options.autoOrient),
    String(options.orientGoal || "hide_front"),
    String(options.profile || "quality"),
    Boolean(options.autoBrim),
    String(options.hideLines || "off"),
    Boolean(options.orcaUltra),
    Boolean(options.easySupports),
    Boolean(options.crispText),
    Boolean(options.repairMeshes)
  );
  try {
    const jsonText = tupleProxy.get(0);
    const outProxy = tupleProxy.get(1);
    const payload = JSON.parse(jsonText);

    let outBuffer = null;
    const transfer = [];
    if (outProxy !== null && outProxy !== undefined) {
      const outU8 = outProxy.toJs({ create_proxies: false });
      outProxy.destroy();
      const copy = new Uint8Array(outU8.byteLength);
      copy.set(outU8);
      outBuffer = copy.buffer;
      transfer.push(outBuffer);
    }

    self.postMessage({ type: "result", id, payload, buffer: outBuffer }, transfer);
  } finally {
    tupleProxy.destroy();
    fn.destroy();
  }
}
