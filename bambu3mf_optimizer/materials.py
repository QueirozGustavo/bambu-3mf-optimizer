"""AMS multi-material compatibility checks (stdlib only).

Analyses the filament slots actively used in a Bambu Studio project and flags
incompatible pairs (e.g. PLA + PETG without support-interface assignment),
nozzle/bed temperature gaps, open-frame warping risks, TPU in AMS, and
abrasive carbon/glass-fibre filaments.
"""

from __future__ import annotations

from typing import Any

BED_SLINGER_CODES = {"N1", "N2S"}

# Pairs of material families that do not chemically bond well when printed
# together in the same part.
NON_BONDING_PAIRS: set[frozenset[str]] = {
    frozenset({"PLA", "PETG"}),
    frozenset({"PLA", "ABS"}),
    frozenset({"PLA", "ASA"}),
    frozenset({"PLA", "PC"}),
    frozenset({"PLA", "PA"}),
    frozenset({"PETG", "ABS"}),
    frozenset({"PETG", "ASA"}),
    frozenset({"PETG", "PA"}),
    frozenset({"TPU", "ABS"}),
    frozenset({"TPU", "ASA"}),
}

ENCLOSURE_FAMILIES = {"ABS", "ASA", "PC", "PA", "PPS"}
SOLUBLE_FAMILIES = {"PVA", "BVOH"}

BED_TYPE_TO_KEY = {
    "textured pei plate": "textured_plate_temp",
    "cool plate": "cool_plate_temp",
    "engineering plate": "eng_plate_temp",
    "high temp plate": "hot_plate_temp",
    "smooth pei plate": "hot_plate_temp",
}

_SEVERITY_RANK = {"info": 0, "caution": 1, "incompatible": 2}


def _as_list(val: Any) -> list:
    if val is None:
        return []
    return list(val) if isinstance(val, list) else [val]


def _num(val: Any) -> float | None:
    if isinstance(val, list):
        val = val[0] if val else None
    if val is None:
        return None
    try:
        return float(str(val).strip().rstrip("%"))
    except (TypeError, ValueError):
        return None


def _is_bed_slinger(printer: str) -> bool:
    text = (printer or "").upper()
    tokens = set(text.replace("-", " ").split())
    return "A1" in tokens or bool(tokens & BED_SLINGER_CODES)


def classify_family(filament_type: str) -> str:
    t = (filament_type or "").strip().upper()
    if not t:
        return "UNKNOWN"
    if t.startswith("PETG") or t in {"PET", "PCTG"} or t.startswith("PET-"):
        return "PETG"
    if t.startswith("PLA"):
        return "PLA"
    if t.startswith("ABS"):
        return "ABS"
    if t.startswith("ASA"):
        return "ASA"
    if t.startswith("TPU") or t.startswith("TPE") or "FLEX" in t:
        return "TPU"
    if t.startswith("PA") or "NYLON" in t:
        return "PA"
    if t.startswith("PC"):
        return "PC"
    if t.startswith("PVA"):
        return "PVA"
    if t.startswith("BVOH"):
        return "BVOH"
    if t.startswith("HIPS"):
        return "HIPS"
    if t.startswith("PPS"):
        return "PPS"
    return t


def is_abrasive(filament_type: str) -> bool:
    t = (filament_type or "").upper()
    return "-CF" in t or "-GF" in t or "CF" in t.split() or "GF" in t.split() or "CARBON" in t or "GLASS" in t


def _slot_temp(cfg: dict, key: str, slot_idx: int) -> float | None:
    vals = _as_list(cfg.get(key))
    if not vals:
        return None
    if slot_idx < len(vals):
        return _num(vals[slot_idx])
    return _num(vals[0])


def _bed_temp_key(cfg: dict) -> str:
    raw = cfg.get("curr_bed_type")
    if isinstance(raw, list):
        raw = raw[0] if raw else ""
    bed = str(raw or "").strip().lower()
    for name, key in BED_TYPE_TO_KEY.items():
        if name in bed:
            return key
    return "textured_plate_temp"


def _support_slots(cfg: dict) -> set[int]:
    slots: set[int] = set()
    for key in ("support_interface_filament", "support_filament"):
        n = _num(cfg.get(key))
        if n is not None and int(n) > 0:
            slots.add(int(n))
    return slots


def analyze_materials(cfg: dict, used_slots: list[int], printer: str) -> dict[str, Any]:
    """Return a structured AMS material compatibility report."""
    filament_types = [str(t) for t in _as_list(cfg.get("filament_type"))] or ["PLA"]
    bed_key = _bed_temp_key(cfg)
    support_assigned = _support_slots(cfg)

    unique_used = sorted({int(s) for s in used_slots if 1 <= int(s) <= len(filament_types)}) or [1]
    slots_info: list[dict[str, Any]] = []
    families_order: list[str] = []

    for slot in unique_used:
        ftype = filament_types[slot - 1]
        fam = classify_family(ftype)
        if fam not in families_order:
            families_order.append(fam)
        slots_info.append({
            "slot": slot,
            "type": ftype,
            "family": fam,
            "nozzle_temp": _slot_temp(cfg, "nozzle_temperature", slot - 1),
            "bed_temp": _slot_temp(cfg, bed_key, slot - 1),
        })

    issues: list[dict[str, Any]] = []

    # 1. Pairwise bonding compatibility
    by_family: dict[str, list[int]] = {}
    for s in slots_info:
        by_family.setdefault(s["family"], []).append(s["slot"])

    fams = list(by_family.keys())
    for i in range(len(fams)):
        for j in range(i + 1, len(fams)):
            f1, f2 = fams[i], fams[j]
            pair = frozenset({f1, f2})
            pair_slots = sorted(by_family[f1] + by_family[f2])

            if pair in NON_BONDING_PAIRS:
                f1_is_sup = bool(set(by_family[f1]) <= support_assigned)
                f2_is_sup = bool(set(by_family[f2]) <= support_assigned)
                if f1_is_sup or f2_is_sup:
                    sup_fam = f1 if f1_is_sup else f2
                    body_fam = f2 if f1_is_sup else f1
                    issues.append({
                        "severity": "info",
                        "code": "interface_pair",
                        "message": f"{sup_fam} is assigned as support interface for {body_fam}: clean peel-away release.",
                        "slots": pair_slots,
                    })
                else:
                    issues.append({
                        "severity": "incompatible",
                        "code": "no_bond",
                        "message": f"{f1} + {f2} do not bond well together and can delaminate unless one is used only as a support interface.",
                        "slots": pair_slots,
                    })

    # 2. Soluble support pairing (PVA / BVOH)
    for sol in SOLUBLE_FAMILIES:
        if sol in by_family:
            if "PETG" in by_family:
                issues.append({
                    "severity": "caution",
                    "code": "soluble_support",
                    "message": f"{sol} bonds poorly with PETG and can clog at PETG temperatures; keep nozzle temp low.",
                    "slots": sorted(by_family[sol] + by_family["PETG"]),
                })
            elif "PLA" in by_family:
                issues.append({
                    "severity": "info",
                    "code": "soluble_support",
                    "message": f"{sol} + PLA is a compatible water-soluble support pair; keep {sol} dry before printing.",
                    "slots": sorted(by_family[sol] + by_family["PLA"]),
                })

    # 3. Nozzle temperature gap (> 30 C)
    nozzle_temps = [(s["slot"], s["nozzle_temp"]) for s in slots_info if s["nozzle_temp"] is not None]
    if len(nozzle_temps) >= 2:
        lo_slot, lo_t = min(nozzle_temps, key=lambda x: x[1])
        hi_slot, hi_t = max(nozzle_temps, key=lambda x: x[1])
        gap = hi_t - lo_t
        if gap > 30.0:
            issues.append({
                "severity": "caution",
                "code": "temp_gap",
                "message": f"Large nozzle temperature gap ({lo_t:g} °C vs {hi_t:g} °C, Δ{gap:g} °C) increases purge time and heat-creep risk.",
                "slots": sorted({lo_slot, hi_slot}),
            })

    # 4. Bed temperature gap (> 20 C)
    bed_temps = [(s["slot"], s["bed_temp"]) for s in slots_info if s["bed_temp"] is not None]
    if len(bed_temps) >= 2:
        lo_slot, lo_t = min(bed_temps, key=lambda x: x[1])
        hi_slot, hi_t = max(bed_temps, key=lambda x: x[1])
        gap = hi_t - lo_t
        if gap > 20.0:
            issues.append({
                "severity": "caution",
                "code": "bed_temp_gap",
                "message": f"Large bed temperature gap ({lo_t:g} °C vs {hi_t:g} °C, Δ{gap:g} °C) can cause warping or poor first-layer adhesion.",
                "slots": sorted({lo_slot, hi_slot}),
            })

    # 5. Open-frame enclosure requirement on bed-slingers (A1 / A1 mini)
    if _is_bed_slinger(printer):
        encl_slots = [s["slot"] for s in slots_info if s["family"] in ENCLOSURE_FAMILIES]
        if encl_slots:
            encl_fams = sorted({s["family"] for s in slots_info if s["family"] in ENCLOSURE_FAMILIES})
            issues.append({
                "severity": "caution",
                "code": "enclosure_needed",
                "message": f"{', '.join(encl_fams)} needs a heated enclosure; printing on an open-frame {printer} risks warping and fumes.",
                "slots": encl_slots,
            })

    # 6. TPU in multi-slot / AMS
    if "TPU" in by_family and len(filament_types) > 1:
        issues.append({
            "severity": "caution",
            "code": "tpu_ams",
            "message": "TPU is too flexible for standard AMS / AMS lite feeders — load it from the external spool holder.",
            "slots": by_family["TPU"],
        })

    # 7. Abrasive CF / GF filaments
    abrasive_slots = [s["slot"] for s in slots_info if is_abrasive(s["type"])]
    if abrasive_slots:
        abrasive_names = sorted({s["type"] for s in slots_info if is_abrasive(s["type"])})
        issues.append({
            "severity": "caution",
            "code": "abrasive",
            "message": f"Abrasive filament ({', '.join(abrasive_names)}) rapidly wears brass/stainless nozzles — use a hardened steel nozzle.",
            "slots": abrasive_slots,
        })

    worst = "ok"
    for issue in issues:
        sev = issue["severity"]
        if sev == "incompatible":
            worst = "incompatible"
            break
        if sev == "caution":
            worst = "caution"

    return {
        "status": worst,
        "families": families_order,
        "slots": slots_info,
        "issues": issues,
    }
