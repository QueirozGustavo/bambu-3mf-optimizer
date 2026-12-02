/**
 * Web Worker running bambu3mf_optimizer locally in WebAssembly via Pyodide.
 * Files stay strictly in browser memory (Pyodide MEMFS) and are cleaned up after each run.
 */

const PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const PYODIDE_MJS_URL = `${PYODIDE_INDEX_URL}pyodide.mjs`;
const PACKAGE_FILES = ["__init__.py", "geometry.py", "optimizer.py", "report.py"];

const BRIDGE_PYTHON = `
import io
import json
import os
import shutil
import tempfile
import zipfile
from pathlib import Path

from bambu3mf_optimizer.optimizer import NotBambuProject, OptimizerError, process_file
from bambu3mf_optimizer.report import to_dict, to_markdown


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
                "result": payload,
            }),
            out_bytes,
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def make_sample_3mf() -> bytes:
    """Create a realistic Bambu Studio A1 .3mf sample to demonstrate optimization."""
    project_settings = {
        "printer_model": "Bambu Lab A1",
        "printer_settings_id": "Bambu Lab A1 0.4 nozzle",
        "filament_type": ["PLA", "PLA"],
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
</config>
"""

    # 10x10x80 mm rectangular tower (tall & slender for bed-slinger warning demo)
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
  </resources>
  <build>
    <item objectid="1"/>
  </build>
</model>
"""

    content_types = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="config" ContentType="text/plain"/>
</Types>
"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr("Metadata/model_settings.config", model_settings)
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
