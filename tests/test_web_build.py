"""Tests for the static GitHub Pages build and the Pyodide worker Python bridge."""

from __future__ import annotations

import importlib.util
import io
import json
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_build_module():
    spec = importlib.util.spec_from_file_location("build_pages", ROOT / "scripts" / "build_pages.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_worker_bridge() -> dict:
    worker_js = (ROOT / "web" / "worker.js").read_text(encoding="utf-8")
    match = re.search(r"const BRIDGE_PYTHON = `([\s\S]*?)`;", worker_js)
    assert match, "BRIDGE_PYTHON block not found in web/worker.js"
    ns: dict = {}
    exec(match.group(1), ns)
    return ns


def test_build_pages_outputs_complete_bundle(tmp_path: Path):
    build_pages = _load_build_module()
    out = build_pages.build(tmp_path / "site")

    for rel in [
        "index.html",
        "styles.css",
        "app.js",
        "worker.js",
        ".nojekyll",
        "python/bambu3mf_optimizer/__init__.py",
        "python/bambu3mf_optimizer/geometry.py",
        "python/bambu3mf_optimizer/optimizer.py",
        "python/bambu3mf_optimizer/report.py",
    ]:
        assert (out / rel).is_file(), f"Expected built file missing: {rel}"


def test_worker_bridge_sample_and_optimize():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()
    assert isinstance(sample_bytes, bytes) and len(sample_bytes) > 100

    json_text, out_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True
    )
    payload = json.loads(json_text)
    assert payload["status"] == "ok"
    assert payload["output_name"] == "sample_a1_tower_optimized.3mf"
    assert out_bytes is not None
    assert len(payload["result"]["changes"]) >= 10
    assert any("tip-over" in w for w in payload["result"]["warnings"])
    assert "| Setting | Before | After | Reason |" in payload["markdown"]

    with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf:
        assert zf.testzip() is None
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["sparse_infill_pattern"] == "gyroid"
        assert cfg["support_type"] == "tree(auto)"


def test_worker_bridge_dry_run_and_edge_cases():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    dry_json, dry_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, True, True, True
    )
    dry_payload = json.loads(dry_json)
    assert dry_payload["status"] == "ok"
    assert dry_payload["result"]["dry_run"] is True
    assert dry_bytes is None

    gcode_json, gcode_bytes = bridge["optimize_bytes"](
        "plate1.gcode.3mf", sample_bytes, False, False, True
    )
    assert json.loads(gcode_json)["status"] == "skipped"
    assert gcode_bytes is None

    plain_buf = io.BytesIO()
    with zipfile.ZipFile(plain_buf, "w") as zf:
        zf.writestr("3D/3dmodel.model", "<model/>")
    plain_json, plain_bytes = bridge["optimize_bytes"](
        "plain.3mf", plain_buf.getvalue(), False, False, True
    )
    assert json.loads(plain_json)["status"] == "skipped"
    assert plain_bytes is None

    bad_json, bad_bytes = bridge["optimize_bytes"](
        "broken.3mf", b"not a zip", False, False, True
    )
    assert json.loads(bad_json)["status"] == "error"
    assert bad_bytes is None
