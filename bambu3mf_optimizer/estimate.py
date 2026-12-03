"""Geometric print time & filament usage estimator (stdlib only).

Provides a fast, zero-slicer estimate (±25%) for comparing print focus profiles
(Original, Quality, Balanced, Speed / Time, Strength) directly from 3MF mesh
volume/surface area and Bambu Studio slicing settings, plus optional reading of
pre-sliced ``Metadata/slice_info.config`` when available.
"""

from __future__ import annotations

import copy
import math
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

SLICE_INFO_PATH = "Metadata/slice_info.config"

# Standard filament densities (g/cm^3)
MATERIAL_DENSITY: dict[str, float] = {
    "PLA": 1.24,
    "PETG": 1.27,
    "ABS": 1.04,
    "ASA": 1.07,
    "TPU": 1.21,
    "PA": 1.14,
    "PC": 1.20,
    "PVA": 1.23,
    "BVOH": 1.14,
    "HIPS": 1.04,
    "PPS": 1.35,
}

# Fixed startup overhead: bed leveling, heat-up, flow calibration (~6 min)
STARTUP_OVERHEAD_S = 360
# Per-layer z-hop / travel / seam overhead (seconds)
PER_LAYER_OVERHEAD_S = 2.5


def _first(val: Any) -> Any:
    if isinstance(val, list):
        return val[0] if val else None
    return val


def _num(val: Any, default: float) -> float:
    try:
        raw = _first(val)
        if raw is None:
            return default
        return float(str(raw).strip().rstrip("%"))
    except (TypeError, ValueError):
        return default


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def estimate_print(parts: list[Any], cfg: dict, material: str = "PLA") -> dict[str, Any]:
    """Estimate print time (s), filament weight (g) & length (m) from mesh geometry + cfg."""
    if not parts:
        return {
            "time_s": 0,
            "filament_g": 0.0,
            "filament_m": 0.0,
            "layers": 0,
            "method": "geometry",
        }

    layer_h = _clamp(_num(cfg.get("layer_height"), 0.2), 0.04, 0.6)
    nozzle = _clamp(_num(cfg.get("nozzle_diameter"), 0.4), 0.15, 1.2)
    line_w = _num(cfg.get("line_width"), 0.0)
    if line_w <= 0.05:
        line_w = nozzle * 1.05

    wall_loops = max(1, int(round(_num(cfg.get("wall_loops"), 2))))
    top_layers = max(0, int(round(_num(cfg.get("top_shell_layers"), 4))))
    bottom_layers = max(0, int(round(_num(cfg.get("bottom_shell_layers"), 3))))
    infill_pct = _clamp(_num(cfg.get("sparse_infill_density"), 15.0), 0.0, 100.0) / 100.0

    support_on = str(_first(cfg.get("enable_support"))) == "1"
    brim_type = str(_first(cfg.get("brim_type")) or "")
    brim_w = _num(cfg.get("brim_width"), 0.0) if brim_type in {"outer_only", "outer_and_inner"} else 0.0

    # Speeds (mm/s) & volumetric flow cap (mm^3/s)
    outer_speed = _clamp(_num(cfg.get("outer_wall_speed"), 120.0), 15.0, 400.0)
    inner_speed = _clamp(_num(cfg.get("inner_wall_speed"), max(outer_speed, 200.0)), 20.0, 500.0)
    infill_speed = _clamp(_num(cfg.get("sparse_infill_speed"), 250.0), 25.0, 500.0)
    solid_speed = _clamp(
        _num(cfg.get("internal_solid_infill_speed"), _num(cfg.get("top_surface_speed"), 180.0)),
        20.0,
        450.0,
    )
    support_speed = _clamp(_num(cfg.get("support_speed"), 70.0), 20.0, 300.0)
    max_flow = _clamp(_num(cfg.get("filament_max_volumetric_speed"), 21.0), 3.0, 40.0)

    # Acceleration factor: lower outer_wall_acceleration reduces effective average speed on small perimeters
    outer_accel = _clamp(_num(cfg.get("outer_wall_acceleration"), 3000.0), 500.0, 12000.0)
    accel_eff = _clamp(0.55 + 0.45 * min(1.0, outer_accel / 5000.0), 0.55, 1.0)

    def effective_flow(speed_mm_s: float, eff: float = 0.85) -> float:
        return max(0.5, min(speed_mm_s * eff * line_w * layer_h, max_flow))

    total_outer_v = 0.0
    total_inner_v = 0.0
    total_solid_v = 0.0
    total_infill_v = 0.0
    total_support_v = 0.0
    total_brim_v = 0.0
    max_height = 0.0

    for part in parts:
        vol = max(0.0, float(getattr(part, "volume_mm3", 0.0) or 0.0))
        surf = max(0.0, float(getattr(part, "surface_mm2", 0.0) or 0.0))
        h = max(0.0, float(getattr(part, "height", 0.0) or 0.0))
        sx = max(0.1, float(getattr(part, "size_x", 0.0) or 0.1))
        sy = max(0.1, float(getattr(part, "size_y", 0.0) or 0.1))
        contact = max(0.0, float(getattr(part, "contact_area", 0.0) or 0.0))
        max_height = max(max_height, h)

        # Fallback if a mock/synthetic part lacks mesh volume
        if vol <= 1e-3 and h > 0:
            vol = sx * sy * h * 0.5
        if surf <= 1e-3 and h > 0:
            surf = 2.0 * (sx * sy + sx * h + sy * h)

        # Approximate side surface area vs projected top/bottom area
        proj_area = max(contact, min(sx * sy, surf * 0.35))
        side_area = max(0.0, surf - 2.0 * proj_area)

        outer_v = min(vol, side_area * line_w)
        inner_v = min(max(0.0, vol - outer_v), side_area * max(0, wall_loops - 1) * line_w)
        tb_v = min(max(0.0, vol - outer_v - inner_v), proj_area * (top_layers + bottom_layers) * layer_h)
        core_v = max(0.0, vol - outer_v - inner_v - tb_v)
        infill_v = core_v * infill_pct

        total_outer_v += outer_v
        total_inner_v += inner_v
        total_solid_v += tb_v
        total_infill_v += infill_v

        if support_on:
            # ~8% of solid volume for tree supports when enabled
            total_support_v += (outer_v + inner_v + tb_v + infill_v) * 0.08
        if brim_w > 0 and contact > 0:
            perim = 2.0 * math.sqrt(math.pi * contact)
            total_brim_v += perim * brim_w * layer_h

    extruded_mm3 = (
        total_outer_v + total_inner_v + total_solid_v + total_infill_v + total_support_v + total_brim_v
    )

    layers = max(1, int(math.ceil(max_height / layer_h))) if max_height > 0 else 0

    print_s = (
        total_outer_v / effective_flow(outer_speed, accel_eff)
        + total_inner_v / effective_flow(inner_speed, 0.85)
        + total_solid_v / effective_flow(solid_speed, 0.82)
        + total_infill_v / effective_flow(infill_speed, 0.85)
        + total_support_v / effective_flow(support_speed, 0.78)
        + total_brim_v / effective_flow(min(outer_speed, 50.0), 0.8)
    )
    total_time_s = int(round(STARTUP_OVERHEAD_S + layers * PER_LAYER_OVERHEAD_S + print_s))

    density = _num(cfg.get("filament_density"), MATERIAL_DENSITY.get(material.upper(), 1.24))
    if density <= 0.1:
        density = MATERIAL_DENSITY.get(material.upper(), 1.24)
    filament_g = (extruded_mm3 / 1000.0) * density

    diameter = _num(cfg.get("filament_diameter"), 1.75)
    if diameter <= 0.5:
        diameter = 1.75
    cross_section_mm2 = math.pi * (diameter / 2.0) ** 2
    filament_m = (extruded_mm3 / cross_section_mm2) / 1000.0

    return {
        "time_s": total_time_s,
        "filament_g": round(filament_g, 1),
        "filament_m": round(filament_m, 2),
        "layers": layers,
        "method": "geometry",
    }


def compare_profiles(
    original_cfg: dict,
    insp: Any,
    parts: list[Any],
    preserve_manual: bool = False,
) -> dict[str, dict[str, Any]]:
    """Compute estimates for the original config and all 4 optimization profiles."""
    from .optimizer import PROFILES, optimize

    out: dict[str, dict[str, Any]] = {
        "original": estimate_print(parts, original_cfg, material=insp.material),
    }
    for prof_name in PROFILES:
        cfg_copy = copy.deepcopy(original_cfg)
        optimize(cfg_copy, insp, preserve_manual=preserve_manual, profile=prof_name)
        out[prof_name] = estimate_print(parts, cfg_copy, material=insp.material)
    return out


def read_slice_info(zf: zipfile.ZipFile) -> dict[str, Any] | None:
    """Read Bambu Studio's pre-sliced prediction & weight from Metadata/slice_info.config."""
    if SLICE_INFO_PATH not in zf.namelist():
        return None
    try:
        raw = zf.read(SLICE_INFO_PATH)
        root = ET.fromstring(raw)
    except (KeyError, ET.ParseError, OSError):
        return None

    total_time_s = 0
    total_weight_g = 0.0
    plates = 0

    for plate in root.findall("plate"):
        p_time = 0
        p_weight = 0.0
        found_any = False
        for meta in plate.findall("metadata"):
            key = meta.get("key")
            val = meta.get("value", "")
            if key == "prediction":
                try:
                    p_time = int(round(float(val)))
                    found_any = True
                except ValueError:
                    pass
            elif key == "weight":
                try:
                    p_weight = float(val)
                    found_any = True
                except ValueError:
                    pass
        if found_any:
            plates += 1
            total_time_s += p_time
            total_weight_g += p_weight

    if plates == 0 or (total_time_s == 0 and total_weight_g == 0.0):
        return None
    return {
        "time_s": total_time_s,
        "filament_g": round(total_weight_g, 1),
        "plates": plates,
    }
