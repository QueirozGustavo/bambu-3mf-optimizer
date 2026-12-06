"""Inspect, diagnose, optimise and safely repackage Bambu Studio ``.3mf`` projects.

Profile: maximum visual quality + rock-solid stability on bed-slingers
(Bambu Lab A1 / A1 mini) with AMS. Only ``Metadata/project_settings.config``
is rewritten; every other archive entry is copied byte-for-byte.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from . import estimate, geometry, materials

PROJECT_SETTINGS = "Metadata/project_settings.config"
MODEL_SETTINGS = "Metadata/model_settings.config"
OPTIMIZED_SUFFIX = "_optimized"

COLLISION_INFILL = {"grid", "triangles", "cubic"}
FILAMENT_LEVEL_KEYS = {"textured_plate_temp", "textured_plate_temp_initial_layer"}
PRINTER_LEVEL_KEYS = {"z_hop"}
WARPING_MATERIALS = {"ABS", "ASA", "PC", "PA", "PA-CF", "PAHT-CF", "PET-CF", "PPS"}

# Keys whose per-object overrides in model_settings.config would silently
# defeat the project-level optimisation.
WATCHED_OVERRIDE_KEYS = {
    "layer_height", "enable_support", "support_type", "support_style", "support_threshold_angle",
    "support_on_build_plate_only", "support_base_pattern_spacing", "support_interface_top_layers",
    "support_interface_spacing", "support_object_xy_distance", "support_top_z_distance",
    "raft_layers", "sparse_infill_pattern", "wall_loops", "outer_wall_speed",
    "outer_wall_acceleration", "support_speed", "support_interface_speed", "travel_speed",
    "flush_into_support", "reduce_crossing_wall", "tree_support_wall_count",
    "brim_type", "brim_width",
}

# Tall-part heuristic for bed-slingers.
TALL_MIN_HEIGHT_MM = 30.0
TALL_SLENDERNESS = 3.5

# Bed-slingers: A1 / A1 mini, including internal codenames used by older files.
BED_SLINGER_CODES = {"N1", "N2S"}

# Supported print focus profiles. Every profile preserves core print-safety
# guardrails (collision-free gyroid infill, calibrated tree supports, z-hop,
# wall-crossing protection, and PLA textured PEI bed adhesion).
PROFILES: dict[str, dict[str, Any]] = {
    "quality": {
        "label": "Quality",
        "outer_wall_speed": 60,
        "outer_wall_acceleration": 2000,
        "inner_wall_speed": None,
        "sparse_infill_speed": None,
        "travel_speed": 400,
        "support_speed_pla": 70,
        "support_speed_petg": 50,
        "support_interface_speed": 45,
        "wall_loops_min": 2,
        "top_shell_layers_min": None,
        "bottom_shell_layers_min": None,
        "infill_density_min": None,
        "tree_support_wall_count": 2,
        "support_base_pattern_spacing": "2.5",
    },
    "balanced": {
        "label": "Balanced",
        "outer_wall_speed": 120,
        "outer_wall_acceleration": 3500,
        "inner_wall_speed": 200,
        "sparse_infill_speed": 250,
        "travel_speed": 500,
        "support_speed_pla": 100,
        "support_speed_petg": 70,
        "support_interface_speed": 60,
        "wall_loops_min": 2,
        "top_shell_layers_min": None,
        "bottom_shell_layers_min": None,
        "infill_density_min": None,
        "tree_support_wall_count": 2,
        "support_base_pattern_spacing": "2.5",
    },
    "speed": {
        "label": "Speed / Time",
        "outer_wall_speed": 160,
        "outer_wall_acceleration": 5000,
        "inner_wall_speed": 250,
        "sparse_infill_speed": 270,
        "travel_speed": 550,
        "support_speed_pla": 120,
        "support_speed_petg": 80,
        "support_interface_speed": 70,
        "wall_loops_min": 2,
        "top_shell_layers_min": None,
        "bottom_shell_layers_min": None,
        "infill_density_min": None,
        "tree_support_wall_count": 1,
        "support_base_pattern_spacing": "3",
    },
    "strength": {
        "label": "Strength",
        "outer_wall_speed": 80,
        "outer_wall_acceleration": 2500,
        "inner_wall_speed": 150,
        "sparse_infill_speed": 180,
        "travel_speed": 450,
        "support_speed_pla": 80,
        "support_speed_petg": 55,
        "support_interface_speed": 50,
        "wall_loops_min": 4,
        "top_shell_layers_min": 5,
        "bottom_shell_layers_min": 4,
        "infill_density_min": 25,
        "tree_support_wall_count": 2,
        "support_base_pattern_spacing": "2.5",
    },
}


class OptimizerError(Exception):
    """Raised when a file cannot be processed safely."""


class NotBambuProject(OptimizerError):
    """The archive is a plain 3MF without Bambu Studio project settings."""


def is_bed_slinger(printer: str) -> bool:
    text = printer.upper()
    tokens = set(text.replace("-", " ").split())
    return "A1" in tokens or bool(tokens & BED_SLINGER_CODES)


@dataclass
class Change:
    key: str
    before: Any
    after: Any
    reason: str


@dataclass
class Inspection:
    printer: str
    filament_types: list[str]
    used_filaments: list[int]
    material: str
    layer_height: float
    object_count: int
    ams_colors: int
    support_enabled: bool
    support_enforcers: bool
    painted_supports: bool
    current: dict[str, Any]


@dataclass
class Result:
    source: Path
    output: Path | None
    inspection: Inspection
    issues: list[str] = field(default_factory=list)
    changes: list[Change] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    dry_run: bool = False
    parts: list[geometry.PartFootprint] = field(default_factory=list)
    profile: str = "quality"
    nozzle_advice: dict[str, Any] | None = None
    brim_advice: dict[str, Any] | None = None
    material_report: dict[str, Any] | None = None
    estimates: dict[str, Any] | None = None
    preflight: dict[str, Any] | None = None
    support_advice: dict[str, Any] | None = None


# --------------------------------------------------------------------------- helpers


def _first(value: Any) -> Any:
    if isinstance(value, list):
        return value[0] if value else None
    return value


def _num(value: Any, default: float | None = None) -> float | None:
    try:
        return float(str(_first(value)).strip().rstrip("%"))
    except (TypeError, ValueError):
        return default


def _nums(value: Any) -> list[float]:
    items = value if isinstance(value, list) else [value]
    out = []
    for item in items:
        n = _num(item)
        if n is not None:
            out.append(n)
    return out


def _fmt(x: float) -> str:
    text = f"{x:.4f}".rstrip("0").rstrip(".")
    return text if text not in ("", "-0") else "0"


def _as_list(value: Any) -> list:
    if value is None:
        return []
    return list(value) if isinstance(value, list) else [value]


def _same(old: Any, new: Any) -> bool:
    if old is None:
        return new is None
    a, b = _as_list(old), _as_list(new)
    if isinstance(old, list) != isinstance(new, list) or len(a) != len(b):
        return False
    for x, y in zip(a, b):
        nx, ny = _num(x), _num(y)
        if nx is not None and ny is not None and "%" not in str(x) + str(y):
            if abs(nx - ny) > 1e-9:
                return False
        elif str(x) != str(y):
            return False
    return True


def material_family(filament_type: str) -> str:
    t = (filament_type or "").strip().upper()
    if t.startswith("PETG") or t in {"PET", "PCTG"}:
        return "PETG"
    if t.startswith("PLA"):
        return "PLA"
    return t or "UNKNOWN"


def support_top_z_distance(material: str, layer_height: float) -> float:
    """PLA: 0.16 (<=0.12) / 0.18 (~0.16) / 0.20 (>=0.20). PETG: +0.04."""
    if layer_height <= 0.12 + 1e-6:
        base = 0.16
    elif layer_height < 0.20 - 1e-6:
        base = 0.18
    else:
        base = 0.20
    if material == "PETG":
        base += 0.04
    return round(base, 2)


def output_path_for(source: Path) -> Path:
    return source.with_name(f"{source.stem}{OPTIMIZED_SUFFIX}.3mf")


def is_candidate(path: Path) -> bool:
    name = path.name.lower()
    return (
        path.is_file()
        and name.endswith(".3mf")
        and not name.endswith(f"{OPTIMIZED_SUFFIX}.3mf")
        and not name.endswith(".gcode.3mf")
    )


# --------------------------------------------------------------------------- model_settings


@dataclass
class _ModelInfo:
    object_count: int = 0
    names: dict[str, str] = field(default_factory=dict)
    extruders: set[int] = field(default_factory=set)
    support_enforcers: bool = False
    object_support: bool = False
    overrides: list[tuple[str, str, str]] = field(default_factory=list)  # (object, key, value)


def _read_model_settings(raw: bytes | None) -> _ModelInfo:
    info = _ModelInfo()
    if not raw:
        return info
    text = raw.decode("utf-8", errors="replace")
    info.support_enforcers = "support_enforcer" in text
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return info
    for obj in root.findall("object"):
        info.object_count += 1
        oid = obj.get("id", "")
        name = oid
        for meta in obj.iter("metadata"):
            key, value = meta.get("key"), meta.get("value", "")
            if key == "name" and name == oid:
                name = value
        info.names[oid] = name
        for meta in obj.iter("metadata"):
            key, value = meta.get("key"), meta.get("value", "")
            if key == "extruder":
                try:
                    info.extruders.add(int(value))
                except ValueError:
                    pass
            elif key == "enable_support" and value == "1":
                info.object_support = True
            if key in WATCHED_OVERRIDE_KEYS:
                info.overrides.append((name, key, value))
    return info


# --------------------------------------------------------------------------- inspection


def inspect(cfg: dict, model: _ModelInfo, geo: geometry.GeometryReport | None) -> Inspection:
    filament_types = [str(t) for t in _as_list(cfg.get("filament_type"))] or ["PLA"]
    n_slots = len(filament_types)
    if geo is not None and geo.painted_colors:
        used = list(range(1, n_slots + 1))
    else:
        used = sorted(e for e in (model.extruders or {1}) if 1 <= e <= n_slots) or [1]
    families = {material_family(filament_types[i - 1]) for i in used}
    material = "PETG" if "PETG" in families else ("PLA" if "PLA" in families else sorted(families)[0])

    printer = str(_first(cfg.get("printer_model")) or _first(cfg.get("printer_settings_id")) or "unknown")
    painted = bool(geo and geo.painted_supports)
    current_keys = [
        "enable_support", "support_type", "support_style", "support_threshold_angle",
        "support_base_pattern_spacing", "support_interface_top_layers", "support_interface_spacing",
        "support_top_z_distance", "raft_layers", "sparse_infill_pattern", "sparse_infill_density",
        "wall_loops", "outer_wall_speed", "support_speed", "travel_speed",
    ]
    return Inspection(
        printer=printer,
        filament_types=filament_types,
        used_filaments=used,
        material=material,
        layer_height=_num(cfg.get("layer_height"), 0.2) or 0.2,
        object_count=model.object_count,
        ams_colors=len(set(used)),
        support_enabled=str(_first(cfg.get("enable_support"))) == "1"
        or model.support_enforcers
        or model.object_support
        or painted,
        support_enforcers=model.support_enforcers,
        painted_supports=painted,
        current={k: cfg.get(k) for k in current_keys if k in cfg},
    )


# --------------------------------------------------------------------------- diagnostics


def diagnose(cfg: dict, insp: Inspection) -> list[str]:
    issues: list[str] = []
    g = lambda k: _num(cfg.get(k))  # noqa: E731
    support_limit = 50 if insp.material == "PETG" else 70

    if insp.support_enabled:
        if g("support_base_pattern_spacing") == 0:
            issues.append("Solid/massive support base (support_base_pattern_spacing = 0)")
        if g("support_interface_spacing") == 0:
            issues.append("Solid support interface (support_interface_spacing = 0) - hard removal, scarred surface")
        if (g("support_interface_top_layers") or 0) > 3:
            issues.append(f"Excessive interface layers (support_interface_top_layers = {g('support_interface_top_layers'):g})")
        if (g("raft_first_layer_expansion") or 0) < 5:
            issues.append("Missing base expansion on supports (raft_first_layer_expansion < 5) - tree bases can detach")
        if max(_nums(cfg.get("support_speed")) or [0]) > support_limit:
            issues.append(f"Support speed too high for a moving Y-bed (> {support_limit} mm/s)")
        if max(_nums(cfg.get("support_interface_speed")) or [0]) > 45:
            issues.append("Support interface speed > 45 mm/s - rough supported surfaces")
        if not str(_first(cfg.get("support_type")) or "").startswith("tree"):
            issues.append(f"Non-tree supports ({_first(cfg.get('support_type'))}) - more scarring and material")
    if (g("raft_layers") or 0) > 0:
        issues.append(f"Unnecessary raft enabled (raft_layers = {g('raft_layers'):g})")
    if str(_first(cfg.get("flush_into_support"))) == "1":
        issues.append("AMS flushing into supports (flush_into_support = 1) - weak, unpredictable supports")
    pattern = str(_first(cfg.get("sparse_infill_pattern")) or "")
    if pattern in COLLISION_INFILL:
        issues.append(f"Crossing infill pattern '{pattern}' - nozzle collisions at intersections")
    if max(_nums(cfg.get("travel_speed")) or [0]) > 400:
        issues.append("Travel speed > 400 mm/s - Y-bed jerk can knock over tall parts/supports")
    if str(_first(cfg.get("reduce_crossing_wall"))) != "1":
        issues.append("No wall-crossing protection (reduce_crossing_wall = 0)")
    if min(_nums(cfg.get("z_hop")) or [0]) < 0.4:
        issues.append("Z-hop < 0.4 mm - nozzle can catch printed edges/supports")
    if max(_nums(cfg.get("outer_wall_speed")) or [0]) > 60:
        issues.append("Outer wall speed > 60 mm/s - uneven sheen, softer details")
    if max(_nums(cfg.get("outer_wall_acceleration")) or [0]) > 2000:
        issues.append("Outer wall acceleration > 2000 mm/s² - ringing on a bed-slinger")
    if (g("wall_loops") or 0) < 2:
        issues.append("Fewer than 2 wall loops")
    return issues


# --------------------------------------------------------------------------- optimisation


class _Editor:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.changes: list[Change] = []

    def _commit(self, key: str, new: Any, reason: str) -> None:
        old = self.cfg.get(key)
        if not _same(old, new):
            self.cfg[key] = new
            self.changes.append(Change(key, old, new, reason))

    def set(self, key: str, value: str, reason: str, list_default: bool = False) -> None:
        old = self.cfg.get(key)
        if isinstance(old, list):
            new: Any = [value] * max(1, len(old))
        elif old is None:
            new = [value] if list_default else value
        else:
            new = value
        self._commit(key, new, reason)

    def map_numeric(self, key: str, fn: Callable[[float], float], default: str, reason: str,
                    list_default: bool = False) -> None:
        old = self.cfg.get(key)
        if old is None:
            return self.set(key, default, reason, list_default)

        def conv(item: Any) -> Any:
            n = _num(item)
            if n is None:
                return item
            m = fn(n)
            return item if abs(m - n) < 1e-9 else _fmt(m)

        new = [conv(i) for i in old] if isinstance(old, list) else conv(old)
        self._commit(key, new, reason)


def optimize(cfg: dict, insp: Inspection, preserve_manual: bool = False,
             profile: str = "quality", easy_supports: bool = False) -> list[Change]:
    if profile not in PROFILES:
        raise OptimizerError(f"Unknown profile '{profile}'. Expected one of: {', '.join(PROFILES)}")
    p = PROFILES[profile]
    ed = _Editor(cfg)
    petg = insp.material == "PETG"

    if insp.support_enabled:
        current_type = str(_first(cfg.get("support_type")) or "")
        if preserve_manual and current_type.endswith("(manual)"):
            ed.set("support_type", "tree(manual)", "Tree supports, manual painting preserved on request")
        else:
            ed.set("support_type", "tree(auto)", "Tree supports: fewer contact scars, less material")
        ed.set("support_style", "tree_strong", "Stiff trunks resist bed movement on A1")
        ed.set("support_threshold_angle", "30", "Support only real overhangs")
        ed.set("support_on_build_plate_only", "1", "No supports landing on the part surface")
        ed.set("support_remove_small_overhang", "1", "Skip tiny needle-like support nubs that are hard to remove")
        tree_walls = p["tree_support_wall_count"]
        ed.set(
            "tree_support_wall_count",
            str(tree_walls),
            "Stronger tree trunks" if tree_walls >= 2 else "Faster 1-wall strong trees (wide base keeps stability)",
        )
        ed.set("raft_first_layer_expansion", "5", "Wide tree bases prevent bed detachment")
        spacing = p["support_base_pattern_spacing"]
        ed.set(
            "support_base_pattern_spacing",
            spacing,
            "Lighter base, easy removal" if spacing == "2.5" else "Wider base spacing: faster print, easy removal",
        )
        ed.set("support_interface_pattern", "rectilinear", "Peels off in one clean strip instead of sticking")
        ed.set("support_interface_top_layers", "2", "Enough interface for a clean finish")
        iface_spacing = "0.25" if easy_supports else "0.2"
        xy_dist = "0.45" if easy_supports else "0.35"
        z = support_top_z_distance(insp.material, insp.layer_height)
        if easy_supports:
            z = round(z + 0.02, 2)
        ed.set(
            "support_interface_spacing",
            iface_spacing,
            "Easy-Peel interface spacing: pops off by hand" if easy_supports else "Dense-but-not-solid interface: smooth, removable",
        )
        ed.set(
            "support_object_xy_distance",
            xy_dist,
            "Easy-Peel XY clearance: clean side separation" if easy_supports else "Keeps supports from fusing to walls",
        )
        ed.set(
            "support_top_z_distance",
            _fmt(z),
            f"Easy-Peel Z-gap ({insp.material} @ {insp.layer_height:g} mm): effortless hand removal"
            if easy_supports
            else f"{insp.material} @ {insp.layer_height:g} mm layer: clean release without sagging",
        )
        ed.set(
            "support_bottom_z_distance",
            _fmt(z),
            "Matches top Z-gap so supports never weld from below",
        )

    ed.set("raft_layers", "0", "Raft unnecessary; worse bottom finish")

    pattern = str(_first(cfg.get("sparse_infill_pattern")) or "")
    if pattern in COLLISION_INFILL:
        ed.set("sparse_infill_pattern", "gyroid", "No crossing lines -> no nozzle scraping/collisions")

    min_walls = p["wall_loops_min"]
    ed.map_numeric(
        "wall_loops",
        lambda v, mw=min_walls: max(v, mw),
        str(min_walls),
        "Minimum 2 walls for strength/finish" if min_walls == 2 else f"At least {min_walls} walls for structural strength",
    )

    if p["top_shell_layers_min"] is not None:
        mt = p["top_shell_layers_min"]
        ed.map_numeric("top_shell_layers", lambda v, m=mt: max(v, m), str(mt),
                       f"At least {mt} top shells for load resistance")
    if p["bottom_shell_layers_min"] is not None:
        mb = p["bottom_shell_layers_min"]
        ed.map_numeric("bottom_shell_layers", lambda v, m=mb: max(v, m), str(mb),
                       f"At least {mb} bottom shells for base durability")
    if p["infill_density_min"] is not None:
        min_inf = p["infill_density_min"]
        old_inf = cfg.get("sparse_infill_density")
        cur_inf = _num(old_inf)
        if cur_inf is None or cur_inf < min_inf:
            suffix = "%" if (old_inf is None or "%" in str(_first(old_inf))) else ""
            ed.set("sparse_infill_density", f"{min_inf}{suffix}",
                   f"At least {min_inf}% gyroid infill for mechanical strength")

    ow_speed = p["outer_wall_speed"]
    ow_reason = (
        "Uniform sheen and sharp details"
        if profile == "quality"
        else f"{p['label']} profile: safe outer-wall speed cap ({ow_speed} mm/s)"
    )
    ed.map_numeric("outer_wall_speed", lambda v, cap=ow_speed: min(v, cap), str(ow_speed),
                   ow_reason, list_default=True)

    ow_accel = p["outer_wall_acceleration"]
    oa_reason = (
        "Less ringing on a moving Y-bed"
        if profile == "quality"
        else f"{p['label']} profile: bed-slinger outer-wall acceleration cap ({ow_accel} mm/s²)"
    )
    ed.map_numeric("outer_wall_acceleration", lambda v, cap=ow_accel: min(v, cap), str(ow_accel),
                   oa_reason, list_default=True)

    if p["inner_wall_speed"] is not None:
        iw_cap = p["inner_wall_speed"]
        ed.map_numeric("inner_wall_speed", lambda v, cap=iw_cap: min(v, cap), str(iw_cap),
                       f"{p['label']} profile: inner-wall speed cap ({iw_cap} mm/s)", list_default=True)
    if p["sparse_infill_speed"] is not None:
        inf_cap = p["sparse_infill_speed"]
        ed.map_numeric("sparse_infill_speed", lambda v, cap=inf_cap: min(v, cap), str(inf_cap),
                       f"{p['label']} profile: infill speed cap ({inf_cap} mm/s)", list_default=True)

    ed.set("reduce_crossing_wall", "1", "Avoid travel across walls (no scars/collisions)")
    ed.map_numeric("z_hop", lambda v: max(v, 0.4), "0.4", "Clear printed edges and supports",
                   list_default=True)

    ed.set("flush_into_support", "0", "Never purge AMS colour changes into supports")
    sup_speed = p["support_speed_petg"] if petg else p["support_speed_pla"]
    ed.set("support_speed", str(sup_speed),
           f"Stable supports on bed-slinger ({insp.material})", list_default=True)
    ed.set("support_interface_speed", str(p["support_interface_speed"]),
           "Smooth supported surfaces", list_default=True)
    ed.set("travel_speed", str(p["travel_speed"]),
           "Less Y-bed jerk; protects tall parts/supports", list_default=True)

    # PLA plate temperature on textured PEI (per filament slot).
    types = insp.filament_types
    for key in ("textured_plate_temp", "textured_plate_temp_initial_layer"):
        old = cfg.get(key)
        if old is None:
            continue
        items = _as_list(old)
        new_items = list(items)
        for i, item in enumerate(items):
            fam = material_family(types[i]) if i < len(types) else insp.material
            n = _num(item)
            if fam == "PLA" and n is not None and n < 60:
                new_items[i] = "65"
        ed._commit(key, new_items if isinstance(old, list) else new_items[0],
                   "PLA adhesion on textured PEI")

    return ed.changes


def sync_different_settings(cfg: dict, changes: list[Change], n_filaments: int) -> None:
    """Append modified keys to ``different_settings_to_system`` (no duplicates)."""
    keys = [c.key for c in changes]
    if not keys:
        return
    current = cfg.get("different_settings_to_system")
    if not isinstance(current, list) or not current:
        current = [""] + [""] * n_filaments + [""]

    def merge(entry: str, extra: list[str]) -> str:
        items = [k for k in str(entry).split(";") if k]
        for k in extra:
            if k not in items:
                items.append(k)
        return ";".join(items)

    current = list(current)
    current[0] = merge(current[0], keys)  # all keys -> process slot (Bambu sync)
    filament_keys = [k for k in keys if k in FILAMENT_LEVEL_KEYS]
    for i in range(1, min(len(current) - 1, n_filaments + 1)):
        if filament_keys:
            current[i] = merge(current[i], filament_keys)
    printer_keys = [k for k in keys if k in PRINTER_LEVEL_KEYS]
    if printer_keys and len(current) >= 2:
        current[-1] = merge(current[-1], printer_keys)
    cfg["different_settings_to_system"] = current


# --------------------------------------------------------------------------- warnings


def _compute_brim_advice(cfg: dict, geo: geometry.GeometryReport | None) -> dict[str, Any] | None:
    """Detect tall/slender parts that benefit from an outer brim on bed-slingers."""
    if geo is None:
        return None
    tall_parts = [
        part for part in geo.parts
        if part.height >= TALL_MIN_HEIGHT_MM and part.slenderness >= TALL_SLENDERNESS
    ]
    cur_type = str(_first(cfg.get("brim_type")) or "auto_brim")
    cur_w = _num(cfg.get("brim_width"), 0.0) or 0.0
    if tall_parts:
        max_slenderness = max(p.slenderness for p in tall_parts)
        rec_w = float(min(8, max(5, round(2.0 + max_slenderness))))
    else:
        rec_w = 0.0
    brim_ok = cur_type in {"outer_only", "outer_and_inner"} and cur_w >= max(5.0, rec_w)
    needed = bool(tall_parts) and not brim_ok
    return {
        "needed": needed,
        "applied": False,
        "recommended_width": rec_w,
        "current_type": cur_type,
        "current_width": cur_w,
        "parts": [
            {
                "name": p.name,
                "height": round(p.height, 1),
                "contact_area": round(p.contact_area, 1),
                "slenderness": round(p.slenderness, 2),
            }
            for p in tall_parts
        ],
    }


def build_warnings(
    cfg: dict,
    insp: Inspection,
    model: _ModelInfo,
    geo: geometry.GeometryReport | None,
    names: list[str],
    material_report: dict[str, Any] | None = None,
    brim_applied: bool = False,
) -> list[str]:
    warnings: list[str] = []
    if not is_bed_slinger(insp.printer):
        warnings.append(f"Printer is '{insp.printer}', profile is tuned for bed-slingers (A1); limits are conservative.")
    families = {material_family(insp.filament_types[i - 1]) for i in insp.used_filaments}
    has_pla_petg_warn = {"PLA", "PETG"} <= families
    if has_pla_petg_warn:
        warnings.append("PLA + PETG mixed in one print: they do not bond (fine only if PETG is used as a support interface).")
    others = families - {"PLA", "PETG"}
    has_warp_warn = False
    if others:
        warnings.append(f"Material(s) {', '.join(sorted(others))} outside the PLA/PETG profile; PLA baseline used for z-distance.")
        if others & WARPING_MATERIALS and (_num(cfg.get("raft_layers")) or 0) == 0:
            has_warp_warn = True
            warnings.append("Warping-prone material: consider a brim/enclosure since raft is disabled.")
    if material_report:
        for issue in material_report.get("issues", []):
            if issue.get("severity") not in {"caution", "incompatible"}:
                continue
            code = issue.get("code")
            if code == "no_bond" and has_pla_petg_warn and "PLA + PETG" in issue.get("message", ""):
                continue
            if code == "enclosure_needed" and has_warp_warn:
                continue
            warnings.append(issue["message"])
    for obj, key, value in model.overrides:
        warnings.append(f"Object '{obj}' overrides {key}={value} in model_settings.config (left untouched).")
    if geo is not None and not brim_applied:
        brim = str(_first(cfg.get("brim_type")) or "auto_brim")
        brim_w = _num(cfg.get("brim_width"), 0) or 0
        brim_ok = brim in {"outer_only", "outer_and_inner"} and brim_w >= 5
        for part in geo.parts:
            if part.height >= TALL_MIN_HEIGHT_MM and part.slenderness >= TALL_SLENDERNESS and not brim_ok:
                warnings.append(
                    f"'{part.name}' is {part.height:.0f} mm tall on ~{part.contact_area:.0f} mm² of bed contact: "
                    "set brim_type=outer_only with brim_width 5-8 mm (bed-slinger tip-over risk)."
                )
    if any(n.startswith("Metadata/") and n.endswith(".gcode") for n in names):
        warnings.append("Archive contains pre-sliced G-code; it is now stale - re-slice in Bambu Studio before printing.")
    return warnings


# --------------------------------------------------------------------------- packaging


def _write_archive(source: Path, target: Path, new_settings: bytes) -> None:
    with zipfile.ZipFile(source) as zin, zipfile.ZipFile(target, "w") as zout:
        for info in zin.infolist():
            zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
            zi.compress_type = info.compress_type
            zi.external_attr = info.external_attr
            zi.create_system = info.create_system
            zi.comment = info.comment
            if info.filename == PROJECT_SETTINGS:
                zout.writestr(zi, new_settings)
                continue
            if info.is_dir():
                zout.writestr(zi, b"")
                continue
            with zin.open(info) as src, zout.open(zi, "w", force_zip64=info.file_size > 0x7FFFFFFF) as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)


def validate(source: Path, output: Path, expected: dict) -> None:
    with zipfile.ZipFile(output) as zout, zipfile.ZipFile(source) as zin:
        bad = zout.testzip()
        if bad is not None:
            raise OptimizerError(f"Corrupted entry in output: {bad}")
        if zout.namelist() != zin.namelist():
            raise OptimizerError("Output archive entries differ from the original")
        for a, b in zip(zin.infolist(), zout.infolist()):
            if a.filename != PROJECT_SETTINGS and (a.CRC != b.CRC or a.file_size != b.file_size):
                raise OptimizerError(f"Entry changed unexpectedly: {a.filename}")
        try:
            written = json.loads(zout.read(PROJECT_SETTINGS).decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise OptimizerError(f"Invalid project_settings.config JSON: {exc}") from exc
        if written != expected:
            raise OptimizerError("Written project_settings.config does not match the optimised settings")


# --------------------------------------------------------------------------- pre-flight audit


def _printer_build_volume(printer: str) -> tuple[float, float, float]:
    low = (printer or "").lower()
    if "a1 mini" in low or "a1m" in low:
        return (180.0, 180.0, 180.0)
    if "h2d" in low:
        return (350.0, 320.0, 325.0)
    return (256.0, 256.0, 256.0)


def preflight_audit(
    cfg: dict,
    insp: Inspection,
    model: _ModelInfo,
    geo: geometry.GeometryReport | None,
    brim_advice: dict[str, Any] | None = None,
    material_report: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run deep pre-flight checks on geometry, overrides, and slicer physics; return a 0-100 score."""
    checks: list[dict[str, str]] = []
    deductions = 0
    bed_x, bed_y, bed_z = _printer_build_volume(insp.printer)
    parts = list(geo.parts) if geo else []

    # 1. Build volume overflow
    overflow_parts = [
        p for p in parts
        if p.size_x > bed_x + 0.5 or p.size_y > bed_y + 0.5 or p.height > bed_z + 0.5
    ]
    if overflow_parts:
        deductions += 25
        desc = ", ".join(
            f"{p.name} ({p.size_x:.0f}x{p.size_y:.0f}x{p.height:.0f} mm)"
            for p in overflow_parts[:3]
        )
        checks.append({
            "id": "build_volume",
            "severity": "critical",
            "title": f"Excede a mesa ({bed_x:.0f}×{bed_y:.0f}×{bed_z:.0f} mm)",
            "detail": f"{desc} — use a aba Dividir / Sem AMS para fatiar em partes.",
        })
    elif parts:
        checks.append({
            "id": "build_volume",
            "severity": "ok",
            "title": f"Cabe na mesa ({bed_x:.0f}×{bed_y:.0f}×{bed_z:.0f} mm)",
            "detail": "Todas as peças estão dentro do volume de impressão.",
        })

    # 2. Floating / hovering mesh (min_z > 0.25 mm)
    floating = [p for p in parts if p.min_z > 0.25]
    if floating:
        deductions += 25
        desc = ", ".join(f"{p.name} (Z={p.min_z:.2f} mm)" for p in floating[:3])
        checks.append({
            "id": "floating_part",
            "severity": "critical",
            "title": "Peça flutuando fora da mesa (Z > 0)",
            "detail": f"{desc} — abaixe para Z = 0 no Bambu Studio para evitar espaguete na 1ª camada.",
        })
    elif parts:
        checks.append({
            "id": "floating_part",
            "severity": "ok",
            "title": "Apoiada na mesa (Z = 0)",
            "detail": "Nenhuma peça flutuando detectada.",
        })

    # 3. Steep unsupported overhangs & mid-air floating islands vs. unnecessary supports
    total_islands = sum(p.floating_islands for p in parts)
    max_ovh_pct = max((p.steep_overhang_pct for p in parts), default=0.0)
    total_ovh_mm2 = sum(p.steep_overhang_mm2 for p in parts)
    if (total_islands >= 1 or max_ovh_pct >= 6.0 or total_ovh_mm2 >= 180.0) and not insp.support_enabled:
        if total_islands >= 1:
            deductions += 20
            checks.append({
                "id": "unsupported_overhangs",
                "severity": "critical",
                "title": f"Suporte necessário ({total_islands} ponta(s) solta(s) no ar · {max_ovh_pct:.1f}% overhang)",
                "detail": "Existem regiões começando no ar com suportes desligados — ative Auto-Suporte (árvore Easy-Peel).",
            })
        else:
            deductions += 15
            worst = max(parts, key=lambda p: p.steep_overhang_pct)
            checks.append({
                "id": "unsupported_overhangs",
                "severity": "warning",
                "title": f"Overhangs íngremes sem suporte ({worst.steep_overhang_pct:.1f}%)",
                "detail": f"{worst.name} tem áreas >50° no ar com suportes desligados — ative Auto-Suporte ou rotacione.",
            })
    elif parts and total_islands == 0 and max_ovh_pct < 2.0 and total_ovh_mm2 < 35.0 and insp.support_enabled and not (insp.painted_supports or insp.support_enforcers):
        checks.append({
            "id": "unnecessary_supports",
            "severity": "info",
            "title": "Suportes ativados sem necessidade (0% overhangs críticos)",
            "detail": "O modelo não tem overhangs >50° nem pontas no ar — desative suportes (ou use Auto-Suporte) para economizar filamento e tempo.",
        })

    # 4. Object-level override conflicts in model_settings.config
    conflicts = []
    for obj_name, key, val in model.overrides:
        proj_val = _first(cfg.get(key))
        if proj_val is not None and str(val) != str(proj_val):
            conflicts.append(f"{obj_name}: {key}={val} (projeto={proj_val})")
    if conflicts:
        deductions += 10
        checks.append({
            "id": "object_overrides",
            "severity": "warning",
            "title": f"{len(conflicts)} override(s) por objeto em model_settings.config",
            "detail": "; ".join(conflicts[:4]),
        })

    # 5. Layer height vs. nozzle diameter (OrcaSlicer Wiki: max 75% of nozzle)
    nozzle_d = _num(cfg.get("nozzle_diameter"), 0.4) or 0.4
    max_lh = round(nozzle_d * 0.75, 3)
    if insp.layer_height > max_lh + 1e-6:
        deductions += 20
        checks.append({
            "id": "layer_nozzle_ratio",
            "severity": "critical",
            "title": f"Altura de camada ({insp.layer_height:g} mm) > 75% do bico ({nozzle_d:g} mm)",
            "detail": f"Máximo seguro é {max_lh:g} mm para boa adesão entre camadas (OrcaSlicer Wiki).",
        })

    # 6. First-layer speed & nozzle temperature guardrails
    init_spd = max(_nums(cfg.get("initial_layer_speed")) or [0.0])
    if init_spd > 55.0:
        deductions += 8
        checks.append({
            "id": "initial_layer_speed",
            "severity": "warning",
            "title": f"Velocidade da 1ª camada alta ({init_spd:g} mm/s)",
            "detail": "Acima de 55 mm/s pode prejudicar a adesão inicial na placa texturizada PEI.",
        })

    temps = _nums(cfg.get("nozzle_temperature"))
    if temps:
        t_val = temps[0]
        if insp.material == "PLA" and (t_val < 190.0 or t_val > 235.0):
            deductions += 10
            checks.append({
                "id": "nozzle_temp",
                "severity": "warning",
                "title": f"Temperatura de bico fora da faixa PLA ({t_val:g} °C)",
                "detail": "Faixa segura recomendada para PLA: 190–235 °C.",
            })
        elif insp.material == "PETG" and (t_val < 225.0 or t_val > 265.0):
            deductions += 10
            checks.append({
                "id": "nozzle_temp",
                "severity": "warning",
                "title": f"Temperatura de bico fora da faixa PETG ({t_val:g} °C)",
                "detail": "Faixa segura recomendada para PETG: 225–265 °C.",
            })

    # 7. Tall-part brim & AMS material compatibility rollup
    if brim_advice and brim_advice.get("needed") and not brim_advice.get("applied"):
        deductions += 10
        checks.append({
            "id": "tall_brim",
            "severity": "warning",
            "title": "Peça alta sem brim externo",
            "detail": f"Ative Auto-brim ({brim_advice.get('recommended_width', 6):g} mm) para estabilidade na mesa móvel A1.",
        })

    if material_report and material_report.get("status") in ("incompatible", "error"):
        deductions += 20
        checks.append({
            "id": "ams_materials",
            "severity": "critical",
            "title": "Materiais incompatíveis no mesmo AMS",
            "detail": material_report.get("summary") or "Verifique a aba Tempo & Bico → Materiais AMS.",
        })

    score = max(0, min(100, 100 - deductions))
    critical_count = sum(1 for c in checks if c["severity"] == "critical")
    warning_count = sum(1 for c in checks if c["severity"] == "warning")
    if critical_count > 0 or score < 60:
        status = "action_needed"
    elif warning_count > 0 or score < 85:
        status = "caution"
    else:
        status = "ready"

    return {
        "score": score,
        "status": status,
        "critical_count": critical_count,
        "warning_count": warning_count,
        "bed_volume": [bed_x, bed_y, bed_z],
        "checks": checks,
    }


# --------------------------------------------------------------------------- entry point


HIDE_LINES_MODES = ("off", "smooth", "fuzzy")


def _compute_support_advice(insp: Inspection, geo: geometry.GeometryReport | None) -> dict[str, Any] | None:
    """Analyze mesh overhangs and mid-air floating islands to decide whether supports are necessary."""
    if geo is None or not geo.parts:
        return None
    parts = geo.parts
    max_pct = round(max(p.steep_overhang_pct for p in parts), 1)
    total_mm2 = round(sum(p.steep_overhang_mm2 for p in parts), 1)
    total_islands = sum(p.floating_islands for p in parts)

    if total_islands >= 1 or max_pct >= 6.0 or total_mm2 >= 180.0:
        verdict = "needed"
        if total_islands >= 1:
            reason = f"{total_islands} ponta(s) solta(s) no ar e {max_pct:.1f}% de overhang >50°"
        else:
            reason = f"{max_pct:.1f}% de área com overhang >50° ({total_mm2:.0f} mm²)"
    elif max_pct >= 2.0 or total_mm2 >= 35.0:
        verdict = "optional"
        reason = f"Overhangs leves ({max_pct:.1f}% · {total_mm2:.0f} mm²) — geralmente imprimem sem suporte"
    else:
        verdict = "not_needed"
        reason = "Nenhum overhang crítico >50° nem pontas soltas no ar"

    return {
        "verdict": verdict,
        "current_enabled": bool(insp.support_enabled),
        "action": "kept",
        "max_overhang_pct": max_pct,
        "total_overhang_mm2": total_mm2,
        "floating_islands": total_islands,
        "reason": reason,
    }


def process_file(
    path: str | os.PathLike,
    preserve_manual: bool = False,
    dry_run: bool = False,
    analyze_geometry: bool = True,
    profile: str = "quality",
    auto_brim: bool = False,
    hide_lines: str = "off",
    orca_ultra: bool = False,
    easy_supports: bool = False,
    crisp_text: bool = False,
    auto_supports: bool = False,
) -> Result:
    if profile not in PROFILES:
        raise OptimizerError(f"Unknown profile '{profile}'. Expected one of: {', '.join(PROFILES)}")
    if hide_lines not in HIDE_LINES_MODES:
        raise OptimizerError(f"Unknown hide_lines mode '{hide_lines}'. Expected one of: {', '.join(HIDE_LINES_MODES)}")
    source = Path(path).expanduser().resolve()
    if not source.is_file():
        raise OptimizerError(f"File not found: {source}")
    if source.name.lower().endswith(f"{OPTIMIZED_SUFFIX}.3mf"):
        raise OptimizerError(f"Already an optimised output: {source.name}")

    try:
        zf = zipfile.ZipFile(source)
    except zipfile.BadZipFile as exc:
        raise OptimizerError(f"Not a valid 3MF/ZIP archive: {source.name}") from exc
    with zf:
        names = zf.namelist()
        if PROJECT_SETTINGS not in names:
            raise NotBambuProject(f"{source.name}: no {PROJECT_SETTINGS} (not a Bambu Studio project)")
        raw = zf.read(PROJECT_SETTINGS)
        try:
            cfg = json.loads(raw.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise OptimizerError(f"{source.name}: project_settings.config is not valid JSON") from exc
        model = _read_model_settings(zf.read(MODEL_SETTINGS) if MODEL_SETTINGS in names else None)
        bambu_slice = estimate.read_slice_info(zf)
        geo = None
        if analyze_geometry:
            try:
                geo = geometry.analyze(zf, model.names)
            except Exception:  # geometry is advisory only; never block optimisation
                geo = None

    original_cfg = copy.deepcopy(cfg)
    insp = inspect(cfg, model, geo)
    issues = diagnose(cfg, insp)
    brim_advice = _compute_brim_advice(cfg, geo)
    support_advice = _compute_support_advice(insp, geo)
    pre_changes: list[Change] = []

    if auto_supports and support_advice is not None:
        ed_as = _Editor(cfg)
        if support_advice["verdict"] == "needed" and not insp.support_enabled:
            ed_as.set(
                "enable_support",
                "1",
                f"Auto-Support: enabled tree supports ({support_advice['reason']})",
            )
            insp.support_enabled = True
            support_advice["action"] = "enabled"
            support_advice["current_enabled"] = True
        elif (
            support_advice["verdict"] == "not_needed"
            and insp.support_enabled
            and not (insp.painted_supports or insp.support_enforcers)
        ):
            ed_as.set(
                "enable_support",
                "0",
                "Auto-Support: disabled unnecessary supports (0% critical overhangs)",
            )
            insp.support_enabled = False
            support_advice["action"] = "disabled"
            support_advice["current_enabled"] = False
        pre_changes.extend(ed_as.changes)

    changes = pre_changes + optimize(cfg, insp, preserve_manual=preserve_manual, profile=profile, easy_supports=easy_supports)

    if hide_lines != "off":
        ed_hl = _Editor(cfg)
        ed_hl.set("seam_position", "back", "Hide vertical Z-seam on the back face")
        ed_hl.set("enable_arc_fitting", "1", "Smooth G2/G3 arcs reduce faceted surface lines")
        ed_hl.set("wall_generator", "arachne", "Variable-width walls for cleaner curved surfaces")
        if hide_lines == "smooth":
            cur_lh = _num(cfg.get("layer_height"), 0.2) or 0.2
            if cur_lh > 0.12 + 1e-6:
                ed_hl.set("layer_height", "0.12", "0.12 mm layers cut visible stair-stepping by 40%")
                insp.layer_height = 0.12
                if insp.support_enabled:
                    new_z = support_top_z_distance(insp.material, 0.12)
                    if easy_supports:
                        new_z = round(new_z + 0.02, 2)
                    ed_hl.set("support_top_z_distance", _fmt(new_z), f"Recalibrated for 0.12 mm layer height ({insp.material})")
                    ed_hl.set("support_bottom_z_distance", _fmt(new_z), "Matches top Z-gap for 0.12 mm layer height")
            ed_hl.set("ironing_type", "top", "Iron top surfaces smooth to erase top print lines")
            ed_hl.set("seam_slope_type", "contour", "OrcaSlicer Scarf Joint Seam blends the Z-seam on outer contours")
            ed_hl.set("seam_slope_conditional", "1", "Apply scarf ramp only on smooth curves (keeps sharp corners crisp)")
            ed_hl.set("seam_slope_start_height", "10%", "Gradual scarf ramp start reduces visible seam ridge")
            ed_hl.set("seam_slope_steps", "10", "Smooth 10-step scarf transition along the outer wall")
        elif hide_lines == "fuzzy":
            ed_hl.set("fuzzy_skin", "contour", "Subtle matte micro-texture hides layer lines on outer walls")
            ed_hl.set("fuzzy_skin_thickness", "0.15", "Fine 0.15 mm grain keeps details sharp while masking lines")
            ed_hl.set("fuzzy_skin_point_distance", "0.3", "Tight 0.3 mm spacing for a uniform matte finish")
        changes.extend(ed_hl.changes)

    if crisp_text:
        ed_ct = _Editor(cfg)
        nozzle_d = _num(cfg.get("nozzle_diameter"), 0.4) or 0.4
        fine_lw = round(nozzle_d * 0.90, 2)  # 0.36 mm on 0.4 mm nozzle
        ed_ct.set("wall_generator", "arachne", "Crisp Text: Arachne variable-width walls prevent thin letters from disappearing")
        ed_ct.set("min_bead_width", "75%", "Crisp Text: allows finer letter strokes down to 75% line width")
        ed_ct.set("min_feature_size", "15%", "Crisp Text: preserves tiny serifs and narrow letter gaps")
        ed_ct.map_numeric(
            "outer_wall_line_width",
            lambda v, cap=fine_lw: min(v, cap) if v > 0 else cap,
            _fmt(fine_lw),
            f"Crisp Text: narrower {_fmt(fine_lw)} mm outer wall sharpens embossed/engraved letters",
        )
        ed_ct.map_numeric(
            "top_surface_line_width",
            lambda v, cap=fine_lw: min(v, cap) if v > 0 else cap,
            _fmt(fine_lw),
            f"Crisp Text: narrower {_fmt(fine_lw)} mm top lines make flat text crisp",
        )
        cur_lh = _num(cfg.get("layer_height"), 0.2) or 0.2
        if cur_lh > 0.12 + 1e-6:
            ed_ct.set("layer_height", "0.12", "Crisp Text: 0.12 mm layers sharpen fine lettering edges")
            insp.layer_height = 0.12
            if insp.support_enabled:
                new_z = support_top_z_distance(insp.material, 0.12)
                if easy_supports:
                    new_z = round(new_z + 0.02, 2)
                ed_ct.set("support_top_z_distance", _fmt(new_z), f"Recalibrated for 0.12 mm layer height ({insp.material})")
                ed_ct.set("support_bottom_z_distance", _fmt(new_z), "Matches top Z-gap for 0.12 mm layer height")
        ed_ct.map_numeric(
            "outer_wall_speed",
            lambda v: min(v, 45.0) if v > 0 else 45.0,
            "45",
            "Crisp Text: 45 mm/s outer wall eliminates ringing on letter corners",
            list_default=True,
        )
        ed_ct.map_numeric(
            "top_surface_speed",
            lambda v: min(v, 60.0) if v > 0 else 60.0,
            "60",
            "Crisp Text: 60 mm/s top surface keeps letter faces clean",
            list_default=True,
        )
        ed_ct.set("only_one_wall_top", "1", "Crisp Text: single perimeter on top surfaces prevents squished letter tops")
        ed_ct.set("small_area_infill_flow_compensation", "1", "Crisp Text: prevents over-extrusion blobs inside small letters")
        ed_ct.set("ironing_type", "top", "Crisp Text: smooths flat surfaces around embossed/engraved text")
        ed_ct.set("detect_overhang_wall", "1", "Crisp Text: detects tiny horizontal letter overhangs")
        ed_ct.set("enable_overhang_speed", "1", "Crisp Text: slows down on horizontal letter bars", list_default=True)
        changes.extend(ed_ct.changes)

    if orca_ultra:
        ed_ou = _Editor(cfg)
        # OrcaSlicer Wiki: Inner/Outer/Inner requires >=3 walls for best external finish & accuracy
        ed_ou.map_numeric(
            "wall_loops",
            lambda v: max(v, 3.0),
            "3",
            "OrcaSlicer Wiki: at least 3 walls required for Inner/Outer/Inner order",
        )
        ed_ou.set(
            "wall_sequence",
            "inner-outer-inner wall",
            "OrcaSlicer Wiki: prints outer wall undisturbed for best finish & dimensional accuracy",
        )
        ed_ou.set(
            "precise_outer_wall",
            "1",
            "OrcaSlicer Wiki: prevents inner walls/infill from pushing out the visible outer wall",
        )
        ed_ou.set(
            "wipe_before_external_loop",
            "1",
            "OrcaSlicer Wiki: hides de-retraction blobs inside the wall before external loop",
        )
        ed_ou.set(
            "small_area_infill_flow_compensation",
            "1",
            "OrcaSlicer Wiki: prevents over-extrusion on tiny top details & embossed text",
        )
        ed_ou.set(
            "seam_slope_type",
            "contour",
            "OrcaSlicer Wiki: Scarf Joint Seam blends the vertical Z-seam into outer contours",
        )
        ed_ou.set(
            "seam_slope_conditional",
            "1",
            "OrcaSlicer Wiki: scarf seam only on curved surfaces (preserves sharp corners)",
        )
        ed_ou.set(
            "seam_slope_start_height",
            "10%",
            "OrcaSlicer Wiki: gradual scarf ramp start minimizes seam artifacts",
        )
        ed_ou.set(
            "seam_slope_steps",
            "10",
            "OrcaSlicer Wiki: 10-step ramp for seamless outer-wall transitions",
        )
        ed_ou.set(
            "detect_overhang_wall",
            "1",
            "OrcaSlicer Wiki: detect overhanging walls for adaptive overhang slowdown",
        )
        ed_ou.set(
            "enable_overhang_speed",
            "1",
            "OrcaSlicer Wiki: slow down on steep overhangs to prevent curling and sagging",
            list_default=True,
        )
        ed_ou.map_numeric(
            "overhang_2_4_speed",
            lambda v: min(v, 50.0) if v > 0 else 50.0,
            "50",
            "OrcaSlicer Wiki: 25-50% overhang speed cap (50 mm/s)",
            list_default=True,
        )
        ed_ou.map_numeric(
            "overhang_3_4_speed",
            lambda v: min(v, 30.0) if v > 0 else 30.0,
            "30",
            "OrcaSlicer Wiki: 50-75% overhang speed cap (30 mm/s)",
            list_default=True,
        )
        ed_ou.map_numeric(
            "overhang_4_4_speed",
            lambda v: min(v, 15.0) if v > 0 else 15.0,
            "15",
            "OrcaSlicer Wiki: 75-100% steep overhang speed cap (15 mm/s)",
            list_default=True,
        )
        changes.extend(ed_ou.changes)

    if auto_brim and brim_advice is not None and brim_advice["needed"]:
        ed = _Editor(cfg)
        ed.set(
            "brim_type",
            "outer_only",
            "Tall/slender part(s) on bed-slinger: outer brim prevents tip-over",
        )
        ed.set(
            "brim_width",
            _fmt(brim_advice["recommended_width"]),
            f"Recommended {_fmt(brim_advice['recommended_width'])} mm outer brim for tall bed-slinger stability",
        )
        changes.extend(ed.changes)
        brim_advice["applied"] = True

    sync_different_settings(cfg, changes, len(insp.filament_types))
    material_report = materials.analyze_materials(cfg, insp.used_filaments, insp.printer)
    warnings = build_warnings(
        cfg,
        insp,
        model,
        geo,
        names,
        material_report=material_report,
        brim_applied=bool(brim_advice and brim_advice["applied"]),
    )

    nozzle_advice = None
    estimates = None
    if geo is not None and geo.parts:
        cur_nozzle = _num(cfg.get("nozzle_diameter"), 0.4) or 0.4
        wall_gen = str(_first(cfg.get("wall_generator")) or "")
        nozzle_advice = geometry.recommend_nozzle(geo.parts, current_nozzle=cur_nozzle, wall_generator=wall_gen)
        if nozzle_advice["status"] == "change":
            detected = ", ".join(nozzle_advice["detected_labels"])
            warnings.append(
                f"Nozzle recommendation ({detected}): {nozzle_advice['headline']} "
                f"(current: {nozzle_advice['current_nozzle']:g} mm -> recommended: {nozzle_advice['recommended_nozzle']:g} mm)."
            )
        estimates = {
            "profiles": estimate.compare_profiles(original_cfg, insp, geo.parts, preserve_manual=preserve_manual),
            "selected": profile,
            "bambu_slice": bambu_slice,
            "note": "Rough geometric estimate (±25%); re-slice in Bambu Studio for exact time.",
        }

    preflight = preflight_audit(
        cfg=cfg,
        insp=insp,
        model=model,
        geo=geo,
        brim_advice=brim_advice,
        material_report=material_report,
    )

    result = Result(
        source=source,
        output=None,
        inspection=insp,
        issues=issues,
        changes=changes,
        warnings=warnings,
        dry_run=dry_run,
        parts=list(geo.parts) if geo else [],
        profile=profile,
        nozzle_advice=nozzle_advice,
        brim_advice=brim_advice,
        material_report=material_report,
        estimates=estimates,
        preflight=preflight,
        support_advice=support_advice,
    )
    if dry_run:
        return result

    output = output_path_for(source)
    if output == source:
        raise OptimizerError("Refusing to overwrite the original file")
    payload = json.dumps(cfg, indent=4, ensure_ascii=False).encode("utf-8")
    tmp = output.with_name(output.name + ".tmp")
    try:
        _write_archive(source, tmp, payload)
        validate(source, tmp, cfg)
        os.replace(tmp, output)
    finally:
        if tmp.exists():
            tmp.unlink()
    result.output = output
    return result
