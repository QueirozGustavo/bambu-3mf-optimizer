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

