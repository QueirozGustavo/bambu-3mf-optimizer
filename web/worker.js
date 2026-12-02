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
import os
import re
import shutil
import struct
import tempfile
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path

from bambu3mf_optimizer.optimizer import (
    MODEL_SETTINGS,
    PROJECT_SETTINGS,
    TALL_MIN_HEIGHT_MM,
    TALL_SLENDERNESS,
    NotBambuProject,
    OptimizerError,
    process_file,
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


def optimize_bytes(filename: str, data, preserve_manual: bool, dry_run: bool, analyze_geometry: bool):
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

        out_bytes = None
        out_name = None
        if result.output and result.output.is_file():
            out_bytes = result.output.read_bytes()
            out_name = result.output.name

        visuals = _extract_visuals(src, result.inspection.used_filaments, result.parts)
        payload = to_dict(result)
        payload["source"] = safe_name
        payload["output"] = out_name
        return (
            json.dumps({
                "status": "ok",
                "filename": safe_name,
                "output_name": out_name,
                "input_size": len(raw),
                "output_size": len(out_bytes) if out_bytes is not None else None,
                "markdown": to_markdown(result, verbose=False),
                "visuals": visuals,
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
    const { id, options } = msg;
    try {
      const pyodide = await ensurePyodide();
      const makeSample = pyodide.globals.get("make_sample_3mf");
      const sampleProxy = makeSample();
      const sampleBytes = sampleProxy.toJs({ create_proxies: false });
      sampleProxy.destroy();
      makeSample.destroy();

      await runOptimize(pyodide, id, "sample_a1_tower.3mf", sampleBytes, options);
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
    const { id, filename, buffer, options } = msg;
    try {
      const pyodide = await ensurePyodide();
      await runOptimize(pyodide, id, filename, new Uint8Array(buffer), options);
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

async function runOptimize(pyodide, id, filename, uint8Data, options = {}) {
  const fn = pyodide.globals.get("optimize_bytes");
  const tupleProxy = fn(
    filename,
    uint8Data,
    Boolean(options.preserveManual),
    Boolean(options.dryRun),
    options.analyzeGeometry !== false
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
