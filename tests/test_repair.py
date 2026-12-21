"""Unit tests for non-manifold edge detection and automatic 3MF mesh repair."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

from bambu3mf_optimizer.optimizer import PROJECT_SETTINGS, process_file
from bambu3mf_optimizer.repair import edge_stats, inspect_manifold, repair_mesh


def _cube_mesh():
    verts = [
        (0.0, 0.0, 0.0), (10.0, 0.0, 0.0), (10.0, 10.0, 0.0), (0.0, 10.0, 0.0),
        (0.0, 0.0, 10.0), (10.0, 0.0, 10.0), (10.0, 10.0, 10.0), (0.0, 10.0, 10.0),
    ]
    tris = [
        (0, 2, 1), (0, 3, 2),
        (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4),
        (1, 2, 6), (1, 6, 5),
        (2, 3, 7), (2, 7, 6),
        (3, 0, 4), (3, 4, 7),
    ]
    return verts, tris


def _write_test_3mf(path: Path, verts, tris) -> None:
    v_xml = "\n".join(f'          <vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in verts)
    t_xml = "\n".join(f'          <triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris)
    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
        '  <resources>\n'
        '    <object id="1" type="model" name="BrokenPart">\n'
        '      <mesh>\n'
        f'        <vertices>\n{v_xml}\n        </vertices>\n'
        f'        <triangles>\n{t_xml}\n        </triangles>\n'
        '      </mesh>\n'
        '    </object>\n'
        '  </resources>\n'
        '  <build><item objectid="1"/></build>\n'
        '</model>\n'
    )
    cfg = {
        "printer_model": "Bambu Lab A1",
        "filament_type": ["PLA"],
        "layer_height": "0.2",
        "sparse_infill_pattern": "grid",
        "different_settings_to_system": ["", "", ""],
    }
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr(PROJECT_SETTINGS, json.dumps(cfg))


def test_repair_mesh_fixes_duplicates_and_open_holes():
    verts, tris = _cube_mesh()
    # Inject a duplicate face (causes degree-3/4 edges) AND remove one face (creates an open hole)
    broken = tris[:-1] + [tris[0], (0, 0, 1)]
    _, open_b, over_b, degen_b, dup_b = edge_stats(broken)
    assert open_b > 0 and over_b > 0 and degen_b == 1 and dup_b == 1

    nv, nt, open_a, over_a = repair_mesh(verts, broken)
    assert open_a == 0
    assert over_a == 0
    assert len(nv) >= len(verts)
    assert len(nt) >= 12


def test_process_file_detects_and_optionally_repairs_non_manifold(tmp_path: Path):
    verts, tris = _cube_mesh()
    broken = tris[:-1] + [tris[0]]
    src = tmp_path / "broken_part.3mf"
    _write_test_3mf(src, verts, broken)

    # 1. Default mode (repair_meshes=False): detects in preflight & warnings without touching mesh
    res_detect = process_file(src, dry_run=True, repair_meshes=False)
    assert res_detect.manifold_report is not None
    assert res_detect.manifold_report["total_non_manifold_edges"] > 0
    assert res_detect.manifold_report["total_open_edges"] > 0
    assert any(c["id"] == "manifold_integrity" for c in res_detect.preflight["checks"])

    # 2. Repair mode (repair_meshes=True): repairs mesh to 0 non-manifold & 0 open edges
    res_fix = process_file(src, dry_run=False, repair_meshes=True)
    assert res_fix.output is not None and res_fix.output.is_file()
    assert res_fix.manifold_report["repaired_count"] == 1
    assert not any(c["id"] == "manifold_integrity" for c in res_fix.preflight["checks"])

    with zipfile.ZipFile(res_fix.output) as zf:
        after = inspect_manifold(zf)
        assert after.total_open_edges == 0
        assert after.total_non_manifold_edges == 0
