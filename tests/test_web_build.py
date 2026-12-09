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
        "i18n.js",
        "pricing.js",
        "db.js",
        "crm.js",
        "spools.js",
        "offer_pdf.js",
        "worker.js",
        "assets/logo.png",
        "assets/logo-mark.png",
        "assets/card-optimize.webp",
        "assets/card-paint.webp",
        "assets/card-orient.webp",
        "assets/card-nozzle.webp",
        ".nojekyll",
        "python/bambu3mf_optimizer/__init__.py",
        "python/bambu3mf_optimizer/estimate.py",
        "python/bambu3mf_optimizer/geometry.py",
        "python/bambu3mf_optimizer/materials.py",
        "python/bambu3mf_optimizer/noams.py",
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

    # Plate preview thumbnail + AMS filament swatches + parts geometry
    visuals = payload["visuals"]
    assert len(visuals["plates"]) == 1
    assert visuals["plates"][0]["label"] == "Plate 1"
    assert visuals["plates"][0]["data_url"].startswith("data:image/png;base64,")
    assert len(visuals["filaments"]) == 2
    assert visuals["filaments"][0]["color"] == "#00AE42"
    assert visuals["filaments"][0]["used"] is True
    assert visuals["filaments"][1]["color"] == "#F4EFE6"
    assert visuals["filaments"][1]["used"] is False
    assert len(visuals["parts"]) == 2
    by_name = {p["name"]: p for p in visuals["parts"]}
    assert by_name["A1_Demo_Tower"]["height"] == 80.0
    assert by_name["A1_Demo_Tower"]["plate"] == 1
    assert by_name["A1_Demo_Tower"]["tip_over_risk"] is True
    assert by_name["A1_Tower_Base"]["height"] == 22.0
    assert by_name["A1_Tower_Base"]["size_x"] == 36.0
    assert by_name["A1_Tower_Base"]["plate"] == 1
    assert by_name["A1_Tower_Base"]["tip_over_risk"] is False

    with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf:
        assert zf.testzip() is None
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["sparse_infill_pattern"] == "gyroid"
        assert cfg["support_type"] == "tree(auto)"


def test_worker_bridge_multiplate_and_filament_colors():
    bridge = _load_worker_bridge()
    png = bridge["_make_sample_plate_png"](32)
    settings = {
        "printer_model": "Bambu Lab A1",
        "filament_type": ["PLA", "PETG", "PLA"],
        "filament_colour": ["#ff00aa80", "#fff", "invalid"],
        "filament_settings_id": ["Slot 1", "Slot 2", "Slot 3"],
        "layer_height": "0.2",
        "sparse_infill_pattern": "gyroid",
        "different_settings_to_system": ["", "", ""],
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Metadata/project_settings.config", json.dumps(settings))
        zf.writestr("Metadata/plate_10.png", png)
        zf.writestr("Metadata/plate_2.png", png)
        zf.writestr("Metadata/plate_1.png", png)
        zf.writestr("Metadata/pick_1.png", png)  # Bambu hit-test map, must be ignored

    json_text, _ = bridge["optimize_bytes"]("multi.3mf", buf.getvalue(), False, True, False)
    payload = json.loads(json_text)
    assert payload["status"] == "ok"

    plates = payload["visuals"]["plates"]
    assert [p["label"] for p in plates] == ["Plate 1", "Plate 2", "Plate 10"]

    filaments = payload["visuals"]["filaments"]
    assert [f["color"] for f in filaments] == ["#FF00AA", "#FFFFFF", None]
    assert [f["slot"] for f in filaments] == [1, 2, 3]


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


def test_encode_paint_color_matches_bambu_spec():
    bridge = _load_worker_bridge()
    enc = bridge["encode_paint_color"]
    assert enc(1) == "4"
    assert enc(2) == "8"
    assert enc(3) == "0C"
    assert enc(4) == "1C"
    assert enc(7) == "4C"


def test_worker_bridge_paints_uncolored_3mf_and_skips_already_colored():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    # 2x2 quantized grid using 4 AMS colors: top-left=0, top-right=1, bottom-left=2, bottom-right=3
    paint_cfg = json.dumps({
        "palette": ["#E63946", "#F1FAEE", "#457B9D", "#1D3557"],
        "width": 2,
        "height": 2,
        "projection": "front",
        "mirror": True,
        "only_if_uncolored": True,
    })
    grid = bytes([0, 1, 2, 3])

    json_text, out_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True, paint_cfg, grid
    )
    payload = json.loads(json_text)
    assert payload["status"] == "ok"
    assert payload["paint"]["applied"] is True
    assert payload["paint"]["triangles_painted"] == 24
    assert payload["paint"]["colors_used"] >= 2
    assert out_bytes is not None

    with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf:
        assert zf.testzip() is None
        model_xml = zf.read("3D/3dmodel.model").decode("utf-8")
        assert 'paint_color="' in model_xml
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["filament_colour"] == ["#E63946", "#F1FAEE", "#457B9D", "#1D3557"]
        assert len(cfg["filament_type"]) == 4
        assert cfg["textured_plate_temp"] == ["65", "65", "65", "65"]
        assert len(cfg["different_settings_to_system"]) == 6

    # Re-running with only_if_uncolored=True on the now-painted archive must skip painting
    json_skip, _ = bridge["optimize_bytes"](
        "already_painted.3mf", out_bytes, False, False, True, paint_cfg, grid
    )
    skip_payload = json.loads(json_skip)
    assert skip_payload["status"] == "ok"
    assert skip_payload["paint"]["applied"] is False
    assert skip_payload["paint"]["skipped"] is True


def test_worker_bridge_paints_nested_component_model_preserving_namespaces():
    bridge = _load_worker_bridge()
    settings = {
        "printer_model": "Bambu Lab A1",
        "filament_type": ["PLA"],
        "filament_colour": ["#808080"],
        "textured_plate_temp": ["55"],
        "textured_plate_temp_initial_layer": ["55"],
        "flush_volumes_matrix": ["0"],
        "flush_volumes_vector": ["140", "140"],
        "different_settings_to_system": ["", "", ""],
        "sparse_infill_pattern": "gyroid",
    }
    root_xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
       xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
  <resources>
    <object id="2" type="model" p:UUID="abc">
      <components>
        <component p:path="/3D/Objects/part_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
      </components>
    </object>
  </resources>
  <build><item objectid="2"/></build>
</model>
"""
    sub_xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
       xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
  <resources>
    <object id="1" type="model" p:UUID="def">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/>
          <vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/>
          <vertex x="0" y="0" z="20"/><vertex x="20" y="0" z="20"/>
          <vertex x="20" y="20" z="20"/><vertex x="0" y="20" z="20"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/>
          <triangle v1="4" v2="5" v3="6"/>
          <triangle v1="0" v2="1" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/>
        </triangles>
      </mesh>
    </object>
  </resources>
</model>
"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Metadata/project_settings.config", json.dumps(settings))
        zf.writestr("3D/3dmodel.model", root_xml)
        zf.writestr("3D/Objects/part_1.model", sub_xml)

    paint_cfg = json.dumps({
        "palette": ["#112233", "#AABBCC", "#FF5500"],
        "width": 2,
        "height": 2,
        "projection": "top",
        "mirror": True,
        "only_if_uncolored": True,
    })
    json_text, out_bytes = bridge["optimize_bytes"](
        "nested.3mf", buf.getvalue(), False, False, True, paint_cfg, bytes([0, 1, 2, 2])
    )
    payload = json.loads(json_text)
    assert payload["paint"]["applied"] is True
    assert payload["paint"]["triangles_painted"] == 4

    with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf:
        assert zf.testzip() is None
        sub_out = zf.read("3D/Objects/part_1.model").decode("utf-8")
        assert 'p:UUID="def"' in sub_out
        assert 'paint_color="' in sub_out
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert len(cfg["flush_volumes_matrix"]) == 9
        assert len(cfg["flush_volumes_vector"]) == 6
        assert len(cfg["different_settings_to_system"]) == 5


def test_worker_bridge_orientation_advisor_and_auto_rotate():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    # 1) Advisory only (auto_orient=False): detects slender 10x10x80 tower can lie flat
    adv_json, adv_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True, "", None, False, "min_supports"
    )
    adv = json.loads(adv_json)
    orient = adv["orientation"]
    assert orient["applied"] is False
    assert orient["recommended_count"] >= 1
    by_name = {p["name"]: p for p in orient["parts"]}
    assert by_name["A1_Demo_Tower"]["recommended"] is True
    assert by_name["A1_Demo_Tower"]["after"]["bed_contact"] > by_name["A1_Demo_Tower"]["before"]["bed_contact"]
    assert by_name["A1_Tower_Base"]["recommended"] is False

    # 2) Opt-in auto_orient=True: updates transform on <item> and re-grounds cleanly to Z=0
    rot_json, rot_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True, "", None, True, "min_supports"
    )
    rot = json.loads(rot_json)
    assert rot["orientation"]["applied"] is True
    assert rot["orientation"]["applied_count"] == 1
    parts_after = {p["name"]: p for p in rot["visuals"]["parts"]}
    assert parts_after["A1_Demo_Tower"]["height"] == 10.0
    assert parts_after["A1_Demo_Tower"]["contact_area"] == 800.0
    assert parts_after["A1_Tower_Base"]["height"] == 22.0

    with zipfile.ZipFile(io.BytesIO(rot_bytes)) as zf:
        assert zf.testzip() is None
        root_xml = zf.read("3D/3dmodel.model").decode("utf-8")
        assert 'transform="' in root_xml


def test_worker_bridge_orientation_hides_front_overhangs_and_respects_manual_supports():
    bridge = _load_worker_bridge()
    settings = {
        "printer_model": "Bambu Lab A1",
        "filament_type": ["PLA"],
        "layer_height": "0.2",
        "sparse_infill_pattern": "gyroid",
        "different_settings_to_system": ["", "", ""],
    }
    # Inverted overhang wedge facing -Y (front) and -Z: front-facing overhang at z=20..40
    # Vertices define a flat bottom at z=0 and a large front face sloping outward as z increases
    model_xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="FrontOverhangBust">
      <mesh>
        <vertices>
          <vertex x="0" y="20" z="0"/>
          <vertex x="30" y="20" z="0"/>
          <vertex x="30" y="40" z="0"/>
          <vertex x="0" y="40" z="0"/>
          <vertex x="0" y="0" z="30"/>
          <vertex x="30" y="0" z="30"/>
          <vertex x="30" y="40" z="30"/>
          <vertex x="0" y="40" z="30"/>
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
  <build><item objectid="1"/></build>
</model>
"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Metadata/project_settings.config", json.dumps(settings))
        zf.writestr("3D/3dmodel.model", model_xml)

    json_text, _ = bridge["optimize_bytes"](
        "bust.3mf", buf.getvalue(), False, False, True, "", None, True, "hide_front"
    )
    payload = json.loads(json_text)
    part_orient = payload["orientation"]["parts"][0]
    assert part_orient["recommended"] is True
    assert part_orient["applied"] is True
    assert part_orient["after"]["front_overhang_area"] == 0.0

    # If the model has painted supports, auto_orient must NOT apply rotation
    painted_xml = model_xml.replace('<triangle v1="0" v2="1" v3="5"/>', '<triangle v1="0" v2="1" v3="5" paint_supports="1"/>')
    buf2 = io.BytesIO()
    with zipfile.ZipFile(buf2, "w") as zf:
        zf.writestr("Metadata/project_settings.config", json.dumps(settings))
        zf.writestr("3D/3dmodel.model", painted_xml)

    skip_json, _ = bridge["optimize_bytes"](
        "bust_painted_sup.3mf", buf2.getvalue(), False, False, True, "", None, True, "hide_front"
    )
    skip_payload = json.loads(skip_json)
    assert skip_payload["orientation"]["applied"] is False
    assert skip_payload["orientation"]["skipped_manual_supports"] is True


def test_worker_bridge_print_profiles():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    speed_json, speed_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, False, "", None, False, "hide_front", "speed"
    )
    speed_payload = json.loads(speed_json)
    assert speed_payload["status"] == "ok"
    assert speed_payload["result"]["profile"] == "speed"
    with zipfile.ZipFile(io.BytesIO(speed_bytes)) as zf:
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["outer_wall_speed"] == "160"
        assert cfg["travel_speed"] == "550"
        assert cfg["sparse_infill_pattern"] == "gyroid"

    strength_json, strength_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, False, "", None, False, "hide_front", "strength"
    )
    strength_payload = json.loads(strength_json)
    assert strength_payload["result"]["profile"] == "strength"
    with zipfile.ZipFile(io.BytesIO(strength_bytes)) as zf:
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["wall_loops"] == "4"
        assert cfg["sparse_infill_density"] == "25%"


def test_worker_bridge_auto_brim_materials_and_estimates():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    res_json, out_bytes = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True, "", None, False, "hide_front", "quality", True
    )
    payload = json.loads(res_json)
    assert payload["status"] == "ok"
    res = payload["result"]
    assert res["brim_advice"]["needed"] is True
    assert res["brim_advice"]["applied"] is True
    assert res["material_report"]["status"] in {"ok", "caution", "incompatible"}
    assert "profiles" in res["estimates"]
    assert set(res["estimates"]["profiles"].keys()) == {"original", "quality", "balanced", "speed", "strength"}

    with zipfile.ZipFile(io.BytesIO(out_bytes)) as zf:
        cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg["brim_type"] == "outer_only"
        assert 5.0 <= float(cfg["brim_width"]) <= 8.0

def test_worker_bridge_allows_reuploading_optimized_3mf():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    # First pass produces an optimized .3mf
    first_json, opt_bytes = bridge["optimize_bytes"](
        "jesus_sitting_AMS.3mf", sample_bytes, False, False, True, "", None, False, "hide_front", "quality", False
    )
    first_payload = json.loads(first_json)
    assert first_payload["status"] == "ok"
    assert first_payload["output_name"] == "jesus_sitting_AMS_optimized.3mf"

    # Re-uploading the already-optimized file with the same profile returns bytes directly (no re-optimize, no error)
    second_json, second_bytes = bridge["optimize_bytes"](
        "jesus_sitting_AMS_optimized.3mf", opt_bytes, False, False, True, "", None, False, "hide_front", "quality", False
    )
    second_payload = json.loads(second_json)
    assert second_payload["status"] == "ok"
    assert second_payload["already_optimized"] is True
    assert second_payload["output_name"] == "jesus_sitting_AMS_optimized.3mf"
    assert second_payload["result"]["changes"] == []
    assert second_bytes == opt_bytes

    # Re-uploading with a different profile (e.g. speed) applies the new profile cleanly without double suffix
    third_json, third_bytes = bridge["optimize_bytes"](
        "jesus_sitting_AMS_optimized.3mf", opt_bytes, False, False, True, "", None, False, "hide_front", "speed", False
    )
    third_payload = json.loads(third_json)
    assert third_payload["status"] == "ok"
    assert third_payload["already_optimized"] is False
    assert third_payload["output_name"] == "jesus_sitting_AMS_optimized.3mf"
    assert len(third_payload["result"]["changes"]) > 0
    assert third_bytes != opt_bytes

def test_noams_split_single_color_and_z_layer_swaps():
    from bambu3mf_optimizer import noams

    # Build a 2-object multicolor 3MF: base box (slot 1, Z 0..2) + top plaque (slot 2, Z 2..4)
    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter">'
        "<resources>"
        '<object id="1" type="model"><mesh><vertices>'
        '<vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/>'
        '<vertex x="0" y="0" z="2"/><vertex x="20" y="0" z="2"/><vertex x="20" y="20" z="2"/><vertex x="0" y="20" z="2"/>'
        "</vertices><triangles>"
        '<triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/>'
        '<triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>'
        '<triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/>'
        "</triangles></mesh></object>"
        '<object id="2" type="model"><mesh><vertices>'
        '<vertex x="4" y="4" z="2"/><vertex x="16" y="4" z="2"/><vertex x="16" y="16" z="2"/><vertex x="4" y="16" z="2"/>'
        '<vertex x="4" y="4" z="4"/><vertex x="16" y="4" z="4"/><vertex x="16" y="16" z="4"/><vertex x="4" y="16" z="4"/>'
        "</vertices><triangles>"
        '<triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/>'
        '<triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>'
        "</triangles></mesh></object>"
        "</resources>"
        "<build>"
        '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>'
        '<item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>'
        "</build></model>"
    )
    model_settings = (
        '<?xml version="1.0" encoding="UTF-8"?><config>'
        '<object id="1"><metadata key="name" value="Base"/><metadata key="extruder" value="1"/></object>'
        '<object id="2"><metadata key="name" value="Letters"/><metadata key="extruder" value="2"/></object>'
        "</config>"
    )
    cfg = {
        "printer_model": "Bambu Lab A1",
        "filament_type": ["PLA", "PLA"],
        "filament_colour": ["#1C5F67", "#FFFFFF"],
        "layer_height": "0.2",
        "enable_prime_tower": "1",
        "flush_into_support": "1",
        "different_settings_to_system": ["", "", "", ""],
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr("Metadata/model_settings.config", model_settings)
        zf.writestr("Metadata/project_settings.config", json.dumps(cfg))
    src_bytes = buf.getvalue()

    with zipfile.ZipFile(io.BytesIO(src_bytes)) as zf:
        info = noams.analyze_noams(zf, cfg)
    assert info["is_multicolor"] is True
    assert info["can_split_parts"] is True
    assert len(info["color_groups"]) == 2
    assert len(info["layer_swaps"]) >= 1
    assert info["layer_swaps"][0]["to_slot"] == 2

    # Split into 2 separate No-AMS .3mf files, each grounded to Z=0 and single-slot
    parts = noams.split_by_color(src_bytes, "nameplate.3mf")
    assert len(parts) == 2
    assert parts[0]["filename"] == "nameplate_noams_cor1_PLA.3mf"
    assert parts[1]["filename"] == "nameplate_noams_cor2_PLA.3mf"

    # Verify slot 2 file has prime tower off, 1 filament, only objectid="2", and shifted down by -2 mm
    with zipfile.ZipFile(io.BytesIO(parts[1]["bytes"])) as zf2:
        cfg2 = json.loads(zf2.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfg2["enable_prime_tower"] == "0"
        assert cfg2["filament_type"] == ["PLA"]
        assert cfg2["filament_colour"] == ["#FFFFFF"]
        root_xml2 = zf2.read("3D/3dmodel.model").decode("utf-8")
        assert 'objectid="2"' in root_xml2
        assert 'objectid="1"' not in root_xml2
        assert "-2" in root_xml2

    # Convert to single-color No-AMS
    single_bytes = noams.convert_single_color(src_bytes, slot=1)
    with zipfile.ZipFile(io.BytesIO(single_bytes)) as zfs:
        cfgs = json.loads(zfs.read("Metadata/project_settings.config").decode("utf-8"))
        assert cfgs["enable_prime_tower"] == "0"
        assert cfgs["filament_type"] == ["PLA"]
        ms = zfs.read("Metadata/model_settings.config").decode("utf-8")
        assert 'value="2"' not in ms

    # Worker bridge smoke check
    bridge = _load_worker_bridge()
    split_payload = json.loads(bridge["noams_split_bytes"]("nameplate.3mf", src_bytes))
    assert split_payload["status"] == "ok"
    assert len(split_payload["files"]) == 2
    assert parts[0]["preview_png"].startswith(b"\x89PNG\r\n\x1a\n")
    assert split_payload["files"][0]["preview_data_url"].startswith("data:image/png;base64,")
    assert split_payload["files"][0]["dims"]["x"] == 20.0
    assert split_payload["files"][1]["dims"]["z"] == 2.0
    single_meta, single_out = bridge["noams_single_bytes"]("nameplate.3mf", src_bytes, 1)
    single_info = json.loads(single_meta)
    assert single_info["filename"] == "nameplate_noams_1cor.3mf"
    assert single_info["preview_data_url"].startswith("data:image/png;base64,")
    assert single_info["dims"]["x"] == 20.0
    assert len(single_out) > 100

def test_worker_bridge_slice_preview_and_hide_lines():
    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    res_json, _ = bridge["optimize_bytes"](
        "sample_a1_tower.3mf", sample_bytes, False, False, True, "", None, False, "hide_lines", "quality", False, "smooth"
    )
    payload = json.loads(res_json)
    assert payload["status"] == "ok"
    sp = payload["slice_preview"]
    assert sp is not None
    assert sp["data_url"].startswith("data:image/png;base64,")
    assert sp["layer_height"] == 0.12
    assert sp["layers"] > 100
    assert sp["hide_lines"] == "smooth"

def test_cut_into_multiparts_planar_z_and_worker():
    from bambu3mf_optimizer import noams

    bridge = _load_worker_bridge()
    sample_bytes = bridge["make_sample_3mf"]()

    parts = noams.cut_into_multiparts(sample_bytes, parts_count=3, axis="z", source_filename="tower.3mf", no_ams=True)
    assert len(parts) == 3
    for idx, part in enumerate(parts, start=1):
        assert part["part_index"] == idx
        assert part["total_parts"] == 3
        assert part["axis"] == "Z"
        assert part["filename"] == f"tower_parte{idx}_Z.3mf"
        assert part["preview_png"].startswith(b"\x89PNG\r\n\x1a\n")
        assert part["dims"]["z"] > 5.0
        with zipfile.ZipFile(io.BytesIO(part["bytes"])) as zf:
            assert zf.testzip() is None
            cfg = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
            assert cfg["enable_prime_tower"] == "0"

    # Worker bridge smoke check
    cut_payload = json.loads(bridge["noams_cut_bytes"]("tower.3mf", sample_bytes, 2, "x", True))
    assert cut_payload["status"] == "ok"
    assert len(cut_payload["files"]) == 2
    assert cut_payload["files"][0]["preview_data_url"].startswith("data:image/png;base64,")
