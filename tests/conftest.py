"""Builders for synthetic Bambu Studio-style .3mf projects used in tests."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

BASE_SETTINGS = {
    "printer_model": "Bambu Lab A1",
    "printer_settings_id": "Bambu Lab A1 0.4 nozzle",
    "filament_type": ["PLA"],
    "filament_colour": ["#FFFFFF"],
    "layer_height": "0.2",
    "enable_support": "1",
    "support_type": "normal(auto)",
    "support_style": "default",
    "support_threshold_angle": "45",
    "support_on_build_plate_only": "0",
    "tree_support_wall_count": "0",
    "raft_layers": "2",
    "raft_first_layer_expansion": "-1",
    "support_base_pattern_spacing": "0",
    "support_interface_top_layers": "5",
    "support_interface_spacing": "0",
    "support_object_xy_distance": "0.5",
    "support_top_z_distance": "0.1",
    "sparse_infill_pattern": "grid",
    "wall_generator": "arachne",
    "wall_loops": "1",
    "outer_wall_speed": ["200"],
    "outer_wall_acceleration": ["5000"],
    "reduce_crossing_wall": "0",
    "z_hop": ["0.2"],
    "flush_into_support": "1",
    "support_speed": ["150"],
    "support_interface_speed": ["80"],
    "travel_speed": ["700"],
    "textured_plate_temp": ["55"],
    "textured_plate_temp_initial_layer": ["55"],
    "brim_type": "auto_brim",
    "brim_width": "3",
    "different_settings_to_system": ["enable_support", "", ""],
}

MODEL_SETTINGS = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2">
    <metadata key="name" value="Tower"/>
    <metadata key="extruder" value="1"/>
    <part id="1" subtype="normal_part">
      <metadata key="name" value="Tower"/>
    </part>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
  </plate>
</config>
"""


def box_model(w: float, d: float, h: float) -> str:
    verts = [(x, y, z) for z in (0, h) for y in (0, d) for x in (0, w)]
    tris = [(0, 2, 1), (1, 2, 3), (4, 5, 6), (5, 7, 6), (0, 1, 4), (1, 5, 4),
            (2, 6, 3), (3, 6, 7), (0, 4, 2), (2, 4, 6), (1, 3, 5), (3, 7, 5)]
    v = "\n".join(f'     <vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in verts)
    t = "\n".join(f'     <triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model">
   <mesh>
    <vertices>
{v}
    </vertices>
    <triangles>
{t}
    </triangles>
   </mesh>
  </object>
 </resources>
</model>
"""


ROOT_MODEL = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
       xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <resources>
  <object id="2" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>
 </resources>
 <build>
  <item objectid="2" transform="1 0 0 0 1 0 0 0 1 118 118 0" printable="1"/>
 </build>
</model>
"""


@pytest.fixture
def make_3mf(tmp_path: Path):
    def _make(name: str = "part.3mf", overrides: dict | None = None, model_settings: str = MODEL_SETTINGS,
              box=(20.0, 20.0, 10.0), extra: dict | None = None) -> Path:
        settings = dict(BASE_SETTINGS)
        settings.update(overrides or {})
        path = tmp_path / name
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", "<Types/>")
            z.writestr("_rels/.rels", "<Relationships/>")
            z.writestr("3D/3dmodel.model", ROOT_MODEL)
            z.writestr("3D/Objects/object_1.model", box_model(*box))
            z.writestr("Metadata/project_settings.config", json.dumps(settings, indent=4))
            z.writestr("Metadata/model_settings.config", model_settings)
            z.writestr("Metadata/plate_1.png", b"\x89PNG fake thumbnail")
            for k, v in (extra or {}).items():
                z.writestr(k, v)
        return path

    return _make
