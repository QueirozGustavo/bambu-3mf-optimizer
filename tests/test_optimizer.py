import hashlib
import json
import zipfile

import pytest

from bambu3mf_optimizer import OptimizerError, process_file
from bambu3mf_optimizer.cli import main
from bambu3mf_optimizer.optimizer import PROJECT_SETTINGS, support_top_z_distance


def settings_of(path):
    with zipfile.ZipFile(path) as z:
        return json.loads(z.read(PROJECT_SETTINGS))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_full_pipeline_pla(make_3mf):
    src = make_3mf()
    before = sha(src)
    result = process_file(src)

    assert sha(src) == before, "original must never be modified"
    assert result.output.name == "part_optimized.3mf"
    s = settings_of(result.output)
    assert s["support_type"] == "tree(auto)"
    assert s["support_style"] == "tree_strong"
    assert s["support_threshold_angle"] == "30"
    assert s["support_on_build_plate_only"] == "1"
    assert s["tree_support_wall_count"] == "2"
    assert s["raft_layers"] == "0"
    assert s["raft_first_layer_expansion"] == "5"
    assert s["support_base_pattern_spacing"] == "2.5"
    assert s["support_interface_top_layers"] == "2"
    assert s["support_interface_spacing"] == "0.2"
    assert s["support_object_xy_distance"] == "0.35"
    assert s["support_top_z_distance"] == "0.2"
    assert s["sparse_infill_pattern"] == "gyroid"
    assert s["wall_loops"] == "2"
    assert s["wall_generator"] == "arachne"
    assert s["outer_wall_speed"] == ["60"]
    assert s["outer_wall_acceleration"] == ["2000"]
    assert s["reduce_crossing_wall"] == "1"
    assert s["z_hop"] == ["0.4"]
    assert s["flush_into_support"] == "0"
    assert s["support_speed"] == ["70"]
    assert s["support_interface_speed"] == ["45"]
    assert s["travel_speed"] == ["400"]
    assert s["textured_plate_temp"] == ["65"]
    assert s["textured_plate_temp_initial_layer"] == ["65"]

    process_keys = s["different_settings_to_system"][0].split(";")
    assert process_keys[0] == "enable_support"
    assert len(process_keys) == len(set(process_keys))
    for c in result.changes:
        assert c.key in process_keys
    assert "textured_plate_temp" in s["different_settings_to_system"][1]
    assert "z_hop" in s["different_settings_to_system"][-1]

    assert len(result.issues) >= 10


def test_other_entries_untouched(make_3mf):
    src = make_3mf()
    out = process_file(src).output
    with zipfile.ZipFile(src) as a, zipfile.ZipFile(out) as b:
        assert a.namelist() == b.namelist()
        assert b.testzip() is None
        for name in a.namelist():
            if name != PROJECT_SETTINGS:
                assert a.read(name) == b.read(name), name


@pytest.mark.parametrize(
    "material,layer,expected",
    [("PLA", 0.08, 0.16), ("PLA", 0.12, 0.16), ("PLA", 0.16, 0.18), ("PLA", 0.2, 0.2), ("PLA", 0.28, 0.2),
     ("PETG", 0.12, 0.2), ("PETG", 0.16, 0.22), ("PETG", 0.24, 0.24)],
)
def test_top_z_distance_table(material, layer, expected):
    assert support_top_z_distance(material, layer) == expected


def test_petg_profile(make_3mf):
    src = make_3mf(overrides={"filament_type": ["PETG"], "layer_height": "0.16",
                              "textured_plate_temp": ["70"], "textured_plate_temp_initial_layer": ["70"]})
    s = settings_of(process_file(src).output)
    assert s["support_top_z_distance"] == "0.22"
    assert s["support_speed"] == ["50"]
    assert s["textured_plate_temp"] == ["70"]  # only PLA plate temps are raised


def test_caps_do_not_raise_lower_values(make_3mf):
    src = make_3mf(overrides={"outer_wall_speed": ["40"], "outer_wall_acceleration": ["1000"],
                              "z_hop": ["0.6"], "wall_loops": "3", "sparse_infill_pattern": "honeycomb",
                              "textured_plate_temp": ["62"]})
    s = settings_of(process_file(src).output)
    assert s["outer_wall_speed"] == ["40"]
    assert s["outer_wall_acceleration"] == ["1000"]
    assert s["z_hop"] == ["0.6"]
    assert s["wall_loops"] == "3"
    assert s["sparse_infill_pattern"] == "honeycomb"
    assert s["textured_plate_temp"] == ["62"]


def test_supports_disabled_leaves_support_geometry_settings(make_3mf):
    src = make_3mf(overrides={"enable_support": "0"})
    s = settings_of(process_file(src).output)
    assert s["support_type"] == "normal(auto)"
    assert s["support_base_pattern_spacing"] == "0"
    assert s["raft_layers"] == "0"
    assert s["flush_into_support"] == "0"


def test_support_enforcer_triggers_support_block(make_3mf):
    ms = """<config><object id="2"><metadata key="name" value="X"/>
            <part id="2" subtype="support_enforcer"/></object></config>"""
    src = make_3mf(overrides={"enable_support": "0"}, model_settings=ms)
    s = settings_of(process_file(src).output)
    assert s["support_type"] == "tree(auto)"


def test_preserve_manual(make_3mf):
    src = make_3mf(overrides={"support_type": "normal(manual)"})
    assert settings_of(process_file(src, preserve_manual=True).output)["support_type"] == "tree(manual)"
    assert settings_of(process_file(src).output)["support_type"] == "tree(auto)"


def test_idempotent(make_3mf, tmp_path):
    src = make_3mf()
    out = process_file(src).output
    second = tmp_path / "again.3mf"
    second.write_bytes(out.read_bytes())
    assert process_file(second).changes == []


def test_tall_part_warning(make_3mf):
    src = make_3mf(box=(10.0, 10.0, 120.0))
    result = process_file(src)
    assert any("brim_type=outer_only" in w and "Tower" in w for w in result.warnings)
    small = process_file(make_3mf(name="small.3mf", box=(40.0, 40.0, 20.0)))
    assert not any("brim_type" in w for w in small.warnings)


def test_override_and_gcode_warnings(make_3mf):
    ms = """<config><object id="2"><metadata key="name" value="Gear"/>
            <metadata key="sparse_infill_pattern" value="grid"/></object></config>"""
    src = make_3mf(model_settings=ms, extra={"Metadata/plate_1.gcode": "G28"})
    w = process_file(src).warnings
    assert any("Gear" in x and "sparse_infill_pattern" in x for x in w)
    assert any("G-code" in x for x in w)


def test_rejects_non_bambu_and_optimized(tmp_path, make_3mf):
    plain = tmp_path / "plain.3mf"
    with zipfile.ZipFile(plain, "w") as z:
        z.writestr("3D/3dmodel.model", "<model/>")
    with pytest.raises(OptimizerError):
        process_file(plain)
    out = process_file(make_3mf()).output
    with pytest.raises(OptimizerError):
        process_file(out)


def test_dry_run_writes_nothing(make_3mf):
    src = make_3mf()
    r = process_file(src, dry_run=True)
    assert r.output is None and r.changes
    assert not (src.parent / "part_optimized.3mf").exists()


def test_cli_folder_batch(make_3mf, tmp_path, capsys):
    make_3mf("a.3mf")
    make_3mf("b.3mf", overrides={"filament_type": ["PETG"]})
    (tmp_path / "c_optimized.3mf").write_bytes(b"ignored")
    assert main([str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "a_optimized.3mf" in out and "b_optimized.3mf" in out
    assert "| Setting | Before | After | Reason |" in out
    assert not (tmp_path / "c_optimized_optimized.3mf").exists()


def test_bed_slinger_detection():
    from bambu3mf_optimizer.optimizer import is_bed_slinger
    assert is_bed_slinger("Bambu Lab A1")
    assert is_bed_slinger("Bambu Lab A1 mini")
    assert is_bed_slinger("Bambu Lab N1")
    assert is_bed_slinger("Bambu Lab N2S")
    assert not is_bed_slinger("Bambu Lab X1 Carbon")
    assert not is_bed_slinger("Bambu Lab P1S")


@pytest.mark.parametrize(
    "profile,outer_speed,travel,support_speed,min_walls,tree_walls",
    [
        ("quality", "60", "400", "70", "2", "2"),
        ("balanced", "120", "500", "100", "2", "2"),
        ("speed", "160", "550", "120", "2", "1"),
        ("strength", "80", "450", "80", "4", "2"),
    ],
)
def test_print_profiles_preserve_safety_guardrails(
    make_3mf, profile, outer_speed, travel, support_speed, min_walls, tree_walls
):
    src = make_3mf(
        f"{profile}.3mf",
        overrides={
            "outer_wall_speed": "220",
            "outer_wall_acceleration": "6000",
            "travel_speed": "800",
            "wall_loops": "1",
            "sparse_infill_density": "15%",
        },
    )
    res = process_file(src, profile=profile)
    assert res.profile == profile
    cfg = settings_of(res.output)

    # Profile-specific targets (preserving original list/string shapes from fixture)
    assert cfg["outer_wall_speed"] == outer_speed
    assert cfg["travel_speed"] == travel
    assert cfg["support_speed"] == [support_speed]
    assert cfg["wall_loops"] == min_walls
    assert cfg["tree_support_wall_count"] == tree_walls

    if profile == "strength":
        assert cfg["sparse_infill_density"] == "25%"
        assert cfg["top_shell_layers"] == "5"
        assert cfg["bottom_shell_layers"] == "4"

    # Non-negotiable safety guardrails across EVERY profile
    assert cfg["sparse_infill_pattern"] == "gyroid"
    assert cfg["reduce_crossing_wall"] == "1"
    assert float(cfg["z_hop"][0]) >= 0.4
    assert cfg["flush_into_support"] == "0"
    assert cfg["raft_layers"] == "0"
    assert cfg["support_type"] == "tree(auto)"
    assert cfg["support_on_build_plate_only"] == "1"
    assert cfg["raft_first_layer_expansion"] == "5"
    assert cfg["support_interface_top_layers"] == "2"
    assert cfg["textured_plate_temp"] == ["65"]


def test_unknown_profile_raises_and_cli_profile_flag(make_3mf):
    src = make_3mf("bad_prof.3mf")
    with pytest.raises(OptimizerError, match="Unknown profile"):
        process_file(src, profile="turbo_yolo")

    cli_src = make_3mf("cli_speed.3mf")
    assert main(["--profile", "speed", str(cli_src)]) == 0
    cfg = settings_of(cli_src.with_name("cli_speed_optimized.3mf"))
    assert cfg["travel_speed"] == ["550"]
    assert cfg["outer_wall_speed"] == ["160"]


def _box_mesh_xml(name: str, sx: float, sy: float, sz: float, extra_blocks: list[tuple] | None = None) -> str:
    """Build a valid 3MF model XML with a main box plus optional embossed relief strokes on top."""
    verts = []
    tris = []

    def add_box(x0, y0, z0, x1, y1, z1):
        base = len(verts)
        verts.extend([
            (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
            (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1),
        ])
        for a, b, c in [
            (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7),
            (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5),
            (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7),
        ]:
            tris.append((base + a, base + b, base + c))

    add_box(0.0, 0.0, 0.0, sx, sy, sz)
    for bx in extra_blocks or []:
        add_box(*bx)

    v_xml = "\n".join(f'          <vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in verts)
    t_xml = "\n".join(f'          <triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="{name}">
      <mesh>
        <vertices>
{v_xml}
        </vertices>
        <triangles>
{t_xml}
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1"/></build>
</model>
"""


def test_geometry_detects_flat_card_with_letters_and_recommends_02_nozzle(tmp_path):
    # 85x54x2.0 mm business card with 6 tiny 0.45mm wide embossed letter strokes (0.6mm tall) on top
    strokes = [(10.0 + i * 2.0, 20.0, 2.0, 10.45 + i * 2.0, 26.0, 2.6) for i in range(6)]
    card_xml = _box_mesh_xml("Business_Card_Text", 85.0, 54.0, 2.0, extra_blocks=strokes)

    def write_card(fname: str, nozzle: str, wall_gen: str):
        p = tmp_path / fname
        cfg = {
            "printer_model": "Bambu Lab A1",
            "filament_type": ["PLA"],
            "layer_height": "0.2",
            "nozzle_diameter": [nozzle],
            "wall_generator": wall_gen,
            "sparse_infill_pattern": "gyroid",
            "different_settings_to_system": ["", "", ""],
        }
        with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("3D/3dmodel.model", card_xml)
            zf.writestr("Metadata/project_settings.config", json.dumps(cfg))
        return p

    src_04 = write_card("card_04.3mf", "0.4", "classic")
    res_04 = process_file(src_04, dry_run=True)
    advice = res_04.nozzle_advice
    assert advice is not None
    assert "flat_card" in advice["detected_features"]
    assert "embossed_text" in advice["detected_features"]
    assert advice["recommended_nozzle"] == 0.2
    assert advice["status"] == "change"
    assert any("Arachne" in tip for tip in advice["tips"])
    assert any("ironing" in tip.lower() for tip in advice["tips"])
    assert any("0.2 mm" in w for w in res_04.warnings)

    # Same card when already using a 0.2 mm nozzle -> status == "optimal" (no swap warning)
    src_02 = write_card("card_02.3mf", "0.2", "arachne")
    res_02 = process_file(src_02, dry_run=True)
    assert res_02.nozzle_advice["status"] == "optimal"
    assert res_02.nozzle_advice["recommended_nozzle"] == 0.2
    assert not any("Nozzle recommendation" in w for w in res_02.warnings)


def test_geometry_detects_large_structural_part_and_recommends_06_nozzle(make_3mf):
    src = make_3mf(
        "big_box.3mf",
        overrides={"nozzle_diameter": ["0.4"]},
        box=(180.0, 140.0, 120.0),
    )
    res = process_file(src, dry_run=True)
    advice = res.nozzle_advice
    assert advice is not None
    assert "large_structural" in advice["detected_features"]
    assert advice["recommended_nozzle"] == 0.6
    assert advice["status"] == "change"
    assert any("0.6 mm" in w for w in res.warnings)



def test_auto_brim_applied_on_tall_tower_and_skipped_on_small_part(make_3mf):
    tower = make_3mf("tall_tower.3mf", box=(10.0, 10.0, 90.0))

    # Default (auto_brim=False): advisory only, warning emitted
    advisory = process_file(tower, dry_run=True, auto_brim=False)
    assert advisory.brim_advice is not None
    assert advisory.brim_advice["needed"] is True
    assert advisory.brim_advice["applied"] is False
    assert 5.0 <= advisory.brim_advice["recommended_width"] <= 8.0
    assert any("brim_type=outer_only" in w for w in advisory.warnings)

    # With auto_brim=True: sets brim_type=outer_only & recommended width, suppresses warning
    applied = process_file(tower, auto_brim=True)
    assert applied.brim_advice["applied"] is True
    out_cfg = settings_of(applied.output)
    assert out_cfg["brim_type"] == "outer_only"
    assert 5.0 <= float(out_cfg["brim_width"]) <= 8.0
    assert any(c.key == "brim_type" for c in applied.changes)
    assert any(c.key == "brim_width" for c in applied.changes)
    assert not any("brim_type=outer_only" in w for w in applied.warnings)

    # Small flat part does not need a brim
    small = make_3mf("flat_tile.3mf", box=(40.0, 40.0, 8.0))
    res_small = process_file(small, dry_run=True, auto_brim=True)
    assert res_small.brim_advice["needed"] is False
    assert res_small.brim_advice["applied"] is False


def test_material_compatibility_matrix():
    from bambu3mf_optimizer.materials import analyze_materials

    # Single PLA -> ok
    ok = analyze_materials({"filament_type": ["PLA"], "nozzle_temperature": ["220"], "textured_plate_temp": ["65"]}, [1], "Bambu Lab A1")
    assert ok["status"] == "ok"
    assert ok["issues"] == []

    # PLA + PETG without support interface -> incompatible no_bond
    bad = analyze_materials(
        {"filament_type": ["PLA", "PETG"], "nozzle_temperature": ["220", "255"], "textured_plate_temp": ["65", "70"]},
        [1, 2],
        "Bambu Lab A1",
    )
    assert bad["status"] == "incompatible"
    codes = {i["code"] for i in bad["issues"]}
    assert "no_bond" in codes
    assert "temp_gap" in codes

    # PLA + PETG with PETG as support_interface_filament -> info interface_pair
    sup = analyze_materials(
        {"filament_type": ["PLA", "PETG"], "support_interface_filament": "2", "nozzle_temperature": ["220", "245"]},
        [1, 2],
        "Bambu Lab A1",
    )
    assert sup["status"] == "ok"
    assert any(i["code"] == "interface_pair" for i in sup["issues"])

    # ABS on open-frame A1 -> enclosure_needed
    abs_rep = analyze_materials({"filament_type": ["ABS"]}, [1], "Bambu Lab A1")
    assert abs_rep["status"] == "caution"
    assert any(i["code"] == "enclosure_needed" for i in abs_rep["issues"])

    # PLA-CF -> abrasive
    cf_rep = analyze_materials({"filament_type": ["PLA-CF"]}, [1], "Bambu Lab A1")
    assert cf_rep["status"] == "caution"
    assert any(i["code"] == "abrasive" for i in cf_rep["issues"])

    # TPU in multi-slot AMS -> tpu_ams
    tpu_rep = analyze_materials({"filament_type": ["PLA", "TPU 95A"]}, [1, 2], "Bambu Lab A1")
    assert any(i["code"] == "tpu_ams" for i in tpu_rep["issues"])


def test_geometry_volume_and_profile_estimates(make_3mf, tmp_path):
    from bambu3mf_optimizer.estimate import read_slice_info

    cube = make_3mf("cube20.3mf", box=(20.0, 20.0, 20.0))
    res = process_file(cube, dry_run=True, profile="quality")
    assert len(res.parts) == 1
    assert abs(res.parts[0].volume_mm3 - 8000.0) < 80.0
    assert abs(res.parts[0].surface_mm2 - 2400.0) < 25.0

    est = res.estimates
    assert est is not None
    profiles = est["profiles"]
    assert set(profiles.keys()) == {"original", "quality", "balanced", "speed", "strength"}
    assert profiles["speed"]["time_s"] < profiles["quality"]["time_s"]
    assert profiles["strength"]["filament_g"] >= profiles["quality"]["filament_g"]
    assert est["selected"] == "quality"

    # slice_info.config parser
    p = tmp_path / "sliced.3mf"
    slice_xml = (
        '<?xml version="1.0" encoding="UTF-8"?><config>'
        '<plate><metadata key="prediction" value="3600"/><metadata key="weight" value="42.5"/></plate>'
        "</config>"
    )
    with zipfile.ZipFile(p, "w") as zf:
        zf.writestr("Metadata/slice_info.config", slice_xml)
    with zipfile.ZipFile(p) as zf:
        info = read_slice_info(zf)
    assert info == {"time_s": 3600, "filament_g": 42.5, "plates": 1}


def test_cli_auto_brim_flag(make_3mf):
    from bambu3mf_optimizer.cli import main as cli_main

    tower = make_3mf("cli_tower.3mf", box=(10.0, 10.0, 85.0))
    rc = cli_main([str(tower), "--auto-brim", "--dry-run", "--json"])
    assert rc == 0

def test_hide_lines_smooth_and_fuzzy_modes(make_3mf):
    src = make_3mf("vase.3mf", overrides={"layer_height": "0.2", "enable_support": "1"}, box=(40.0, 40.0, 60.0))

    smooth = process_file(src, hide_lines="smooth")
    cfg_s = settings_of(smooth.output)
    assert cfg_s["layer_height"] == "0.12"
    assert cfg_s["seam_position"] == "back"
    assert cfg_s["enable_arc_fitting"] == "1"
    assert cfg_s["wall_generator"] == "arachne"
    assert cfg_s["ironing_type"] == "top"
    assert cfg_s["seam_slope_type"] == "contour"
    assert cfg_s["seam_slope_conditional"] == "1"
    assert cfg_s["support_top_z_distance"] == "0.16"

    fuzzy = process_file(src, hide_lines="fuzzy")
    cfg_f = settings_of(fuzzy.output)
    assert cfg_f["fuzzy_skin"] == "contour"
    assert cfg_f["fuzzy_skin_thickness"] == "0.15"
    assert cfg_f["fuzzy_skin_point_distance"] == "0.3"
    assert cfg_f["seam_position"] == "back"


def test_orca_ultra_wiki_best_practices(make_3mf):
    src = make_3mf(overrides={
        "wall_loops": "2",
        "overhang_2_4_speed": ["80"],
        "overhang_3_4_speed": ["20"],  # already slower than 30 -> keep 20
        "overhang_4_4_speed": ["40"],
    })
    res = process_file(src, orca_ultra=True)
    cfg = settings_of(res.output)
    assert cfg["wall_loops"] == "3"
    assert cfg["wall_sequence"] == "inner-outer-inner wall"
    assert cfg["precise_outer_wall"] == "1"
    assert cfg["wipe_before_external_loop"] == "1"
    assert cfg["small_area_infill_flow_compensation"] == "1"
    assert cfg["seam_slope_type"] == "contour"
    assert cfg["seam_slope_conditional"] == "1"
    assert cfg["detect_overhang_wall"] == "1"
    assert cfg["enable_overhang_speed"] == ["1"]
    assert cfg["overhang_2_4_speed"] == ["50"]
    assert cfg["overhang_3_4_speed"] == ["20"]
    assert cfg["overhang_4_4_speed"] == ["15"]

    synced = set(cfg["different_settings_to_system"][0].split(";"))
    for key in (
        "wall_sequence",
        "precise_outer_wall",
        "wipe_before_external_loop",
        "small_area_infill_flow_compensation",
        "seam_slope_type",
        "detect_overhang_wall",
    ):
        assert key in synced

    assert main([str(src), "--orca-ultra", "--dry-run"]) == 0


def test_preflight_audit_scoring_and_blind_spots(make_3mf):
    # Healthy small part on A1 -> high score, status ready
    good = make_3mf(
        name="healthy.3mf",
        overrides={"nozzle_diameter": ["0.4"], "layer_height": "0.2", "nozzle_temperature": ["215"]},
        box=(40.0, 40.0, 20.0),
    )
    res_ok = process_file(good, dry_run=True)
    assert res_ok.preflight is not None
    assert res_ok.preflight["score"] >= 90
    assert res_ok.preflight["status"] == "ready"

    # Problematic part: exceeds A1 mini bed (180mm), layer height > 75% nozzle,
    # initial layer speed too fast, PLA temp too high
    bad = make_3mf(
        name="risky.3mf",
        overrides={
            "printer_model": "Bambu Lab A1 mini",
            "nozzle_diameter": ["0.4"],
            "layer_height": "0.36",
            "initial_layer_speed": ["80"],
            "nozzle_temperature": ["255"],
        },
        box=(210.0, 40.0, 20.0),
    )
    res_bad = process_file(bad, dry_run=True)
    pf = res_bad.preflight
    assert pf is not None
    assert pf["status"] == "action_needed"
    assert pf["score"] < 60
    check_ids = {c["id"] for c in pf["checks"]}
    assert "build_volume" in check_ids
    assert "layer_nozzle_ratio" in check_ids
    assert "initial_layer_speed" in check_ids
    assert "nozzle_temp" in check_ids


def test_easy_supports_pop_off_clearance(make_3mf):
    src = make_3mf(overrides={"enable_support": "1", "layer_height": "0.2"})
    # Default mode always sets zero-downside easy-release keys
    res_std = process_file(src)
    cfg_std = settings_of(res_std.output)
    assert cfg_std["support_interface_pattern"] == "rectilinear"
    assert cfg_std["support_remove_small_overhang"] == "1"
    assert cfg_std["support_top_z_distance"] == "0.2"
    assert cfg_std["support_bottom_z_distance"] == "0.2"

    # Easy-Peel mode adds +0.02mm Z-gap, 0.25mm interface spacing, 0.45mm XY distance
    res_easy = process_file(src, easy_supports=True)
    cfg_easy = settings_of(res_easy.output)
    assert cfg_easy["support_interface_pattern"] == "rectilinear"
    assert cfg_easy["support_remove_small_overhang"] == "1"
    assert cfg_easy["support_interface_spacing"] == "0.25"
    assert cfg_easy["support_object_xy_distance"] == "0.45"
    assert cfg_easy["support_top_z_distance"] == "0.22"
    assert cfg_easy["support_bottom_z_distance"] == "0.22"
    assert main([str(src), "--easy-supports", "--dry-run"]) == 0


def test_crisp_text_and_split_name_plaque(make_3mf):
    from bambu3mf_optimizer import noams

    src = make_3mf(
        overrides={
            "wall_generator": "classic",
            "outer_wall_line_width": "0.42",
            "top_surface_line_width": "0.42",
            "layer_height": "0.16",
            "outer_wall_speed": ["60"],
            "top_surface_speed": ["150"],
        },
        box=(50.0, 80.0, 100.0),
    )
    res = process_file(src, crisp_text=True)
    cfg = settings_of(res.output)
    assert cfg["wall_generator"] == "arachne"
    assert cfg["min_bead_width"] == "75%"
    assert cfg["min_feature_size"] == "15%"
    assert cfg["outer_wall_line_width"] == "0.36"
    assert cfg["top_surface_line_width"] == "0.36"
    assert cfg["layer_height"] == "0.12"
    assert cfg["outer_wall_speed"] == ["45"]
    assert cfg["top_surface_speed"] == ["60"]
    assert cfg["only_one_wall_top"] == "1"
    assert cfg["ironing_type"] == "top"
    assert main([str(src), "--crisp-text", "--dry-run"]) == 0

    parts = noams.split_name_plaque(res.output.read_bytes(), source_filename=src.name)
    assert len(parts) == 2
    assert parts[0]["role"] == "body"
    assert parts[1]["role"] == "name_plaque"
    # Plaque rotated flat face-up -> Z height is the thin plaque thickness (~3 mm)
    assert parts[1]["dims"]["z"] <= 5.5
    assert parts[1]["preview_png"].startswith(b"\x89PNG")


def test_smart_support_analyzer_and_auto_supports(make_3mf):
    # 1. Plain box has 0% steep overhangs -> verdict is "not_needed"
    box_src = make_3mf(
        name="simple_box.3mf",
        overrides={"enable_support": "1"},
        box=(30.0, 30.0, 20.0),
    )
    res_box = process_file(box_src, auto_supports=True)
    assert res_box.support_advice is not None
    assert res_box.support_advice["verdict"] == "not_needed"
    assert res_box.support_advice["action"] == "disabled"
    assert settings_of(res_box.output)["enable_support"] == "0"

    # 2. Inverted frustum / overhanging mushroom cap -> verdict is "needed" -> auto_supports turns ON Easy-Peel tree supports
    import zipfile
    ovh_src = make_3mf(
        name="overhang_cap.3mf",
        overrides={"enable_support": "0"},
        box=(10.0, 10.0, 10.0),
    )
    # Replace mesh with an inverted pyramid (wide flat top at Z=25, narrow base at Z=0, steep 65° overhang!)
    # Plus a horizontal shelf at Z=15 sticking out 20mm (90° overhang!)
    ovh_model = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="2" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="6" y="0" z="0"/><vertex x="6" y="6" z="0"/><vertex x="0" y="6" z="0"/>
          <vertex x="-15" y="-15" z="12"/><vertex x="21" y="-15" z="12"/><vertex x="21" y="21" z="12"/><vertex x="-15" y="21" z="12"/>
          <vertex x="-15" y="-15" z="18"/><vertex x="21" y="-15" z="18"/><vertex x="21" y="21" z="18"/><vertex x="-15" y="21" z="18"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/>
          <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/>
          <triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
          <triangle v1="3" v2="0" v3="4"/><triangle v1="3" v2="4" v3="7"/>
          <triangle v1="4" v2="5" v3="9"/><triangle v1="4" v2="9" v3="8"/>
          <triangle v1="5" v2="6" v3="10"/><triangle v1="5" v2="10" v3="9"/>
          <triangle v1="6" v2="7" v3="11"/><triangle v1="6" v2="11" v3="10"/>
          <triangle v1="7" v2="4" v3="8"/><triangle v1="7" v2="8" v3="11"/>
          <triangle v1="8" v2="9" v3="10"/><triangle v1="8" v2="10" v3="11"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="2"/></build>
</model>
"""
    with zipfile.ZipFile(ovh_src, "r") as zin:
        items = [(i, zin.read(i.filename)) for i in zin.infolist()]
    with zipfile.ZipFile(ovh_src, "w") as zout:
        for info, raw in items:
            if info.filename == "3D/3dmodel.model":
                zout.writestr(info, ovh_model.encode("utf-8"))
            else:
                zout.writestr(info, raw)

    res_ovh = process_file(ovh_src, auto_supports=True, easy_supports=True)
    assert res_ovh.support_advice is not None
    assert res_ovh.support_advice["verdict"] == "needed"
    assert res_ovh.support_advice["action"] == "enabled"
    cfg_ovh = settings_of(res_ovh.output)
    assert cfg_ovh["enable_support"] == "1"
    assert cfg_ovh["support_type"] == "tree(auto)"
    assert cfg_ovh["support_interface_pattern"] == "rectilinear"
    assert main([str(ovh_src), "--auto-supports", "--dry-run"]) == 0





