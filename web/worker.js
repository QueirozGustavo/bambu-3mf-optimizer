/**
 * Web Worker running bambu3mf_optimizer locally in WebAssembly via Pyodide.
 * Files stay strictly in browser memory (Pyodide MEMFS) and are cleaned up after each run.
 */

const PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const PYODIDE_MJS_URL = `${PYODIDE_INDEX_URL}pyodide.mjs`;
const PACKAGE_FILES = ["__init__.py", "geometry.py", "optimizer.py", "report.py"];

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

from bambu3mf_optimizer import geometry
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


def optimize_bytes(
    filename: str,
    data,
    preserve_manual: bool,
    dry_run: bool,
    analyze_geometry: bool,
    paint_config_json: str = "",
    paint_grid=None,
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
    workdir = Path(tempfile.mkdtemp(prefix="bambu3mf_"))
    try:
        src = workdir / safe_name
        src.write_bytes(raw)
        try:
            result = process_file(
                src,
                preserve_manual=bool(preserve_manual),
                dry_run=bool(dry_run),
                analyze_geometry=bool(analyze_geometry),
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
        visual_source = src
        used_filaments = list(result.inspection.used_filaments)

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

        out_bytes = None
        out_name = None
        if result.output and result.output.is_file():
            out_bytes = result.output.read_bytes()
            out_name = result.output.name

        visuals = _extract_visuals(visual_source, used_filaments, result.parts)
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
                "input_size": len(raw),
                "output_size": len(out_bytes) if out_bytes is not None else None,
                "markdown": to_markdown(result, verbose=False),
                "visuals": visuals,
                "paint": paint_report,
                "result": payload,
            }),
            out_bytes,
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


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
    paintGrid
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
