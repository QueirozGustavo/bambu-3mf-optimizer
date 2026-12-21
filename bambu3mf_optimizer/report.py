"""Concise Markdown / JSON reporting."""

from __future__ import annotations

import json
from typing import Any

from .optimizer import Result


def _display(value: Any) -> str:
    if value is None:
        return "(unset)"
    if isinstance(value, list):
        unique = list(dict.fromkeys(str(v) for v in value))
        return unique[0] if len(unique) == 1 else "[" + ", ".join(str(v) for v in value) + "]"
    return str(value)


def _fmt_duration(seconds: int) -> str:
    mins = max(1, int(round(seconds / 60)))
    h, m = divmod(mins, 60)
    return f"{h}h {m:02d}m" if h else f"{m}m"


def to_markdown(result: Result, verbose: bool = False) -> str:
    insp = result.inspection
    lines: list[str] = []
    if result.dry_run:
        lines.append(f"**Dry run:** `{result.source}` (nothing written)")
    else:
        lines.append(f"**Optimized file:** `{result.output}`")
    if verbose:
        lines.append("")
        lines.append(
            f"Profile: {result.profile} | Printer: {insp.printer} | Material: {insp.material} ({', '.join(insp.filament_types)}) | "
            f"Layer: {insp.layer_height:g} mm | Objects: {insp.object_count} | AMS colours used: {insp.ams_colors} | "
            f"Supports: {'on' if insp.support_enabled else 'off'}"
        )
        if result.issues:
            lines.append("")
            lines.append("Issues found:")
            lines.extend(f"- {issue}" for issue in result.issues)
    lines.append("")
    if result.changes:
        lines.append("| Setting | Before | After | Reason |")
        lines.append("|---|---|---|---|")
        for c in result.changes:
            lines.append(f"| `{c.key}` | {_display(c.before)} | {_display(c.after)} | {c.reason} |")
    else:
        lines.append("_No changes needed - settings already match the profile._")
    if result.estimates and result.estimates.get("profiles"):
        lines.append("")
        lines.append("**Estimates (rough geometric ±25%):**")
        lines.append("")
        lines.append("| Profile | Time | Filament |")
        lines.append("|---|---|---|")
        for name, est in result.estimates["profiles"].items():
            mark = " (selected)" if name == result.profile else ""
            lines.append(f"| {name}{mark} | ~{_fmt_duration(est['time_s'])} | ~{est['filament_g']} g ({est['filament_m']} m) |")
    if result.warnings:
        lines.append("")
        lines.append("**Warnings:**")
        lines.extend(f"- ⚠️ {w}" for w in result.warnings)
    return "\n".join(lines)


def to_dict(result: Result) -> dict:
    insp = result.inspection
    return {
        "source": str(result.source),
        "output": str(result.output) if result.output else None,
        "dry_run": result.dry_run,
        "profile": result.profile,
        "inspection": {
            "printer": insp.printer,
            "filament_types": insp.filament_types,
            "used_filaments": insp.used_filaments,
            "material": insp.material,
            "layer_height": insp.layer_height,
            "object_count": insp.object_count,
            "ams_colors": insp.ams_colors,
            "support_enabled": insp.support_enabled,
            "support_enforcers": insp.support_enforcers,
            "painted_supports": insp.painted_supports,
            "current": insp.current,
        },
        "issues": result.issues,
        "changes": [
            {"setting": c.key, "before": c.before, "after": c.after, "reason": c.reason} for c in result.changes
        ],
        "warnings": result.warnings,
        "nozzle_advice": result.nozzle_advice,
        "brim_advice": result.brim_advice,
        "material_report": result.material_report,
        "estimates": result.estimates,
        "preflight": result.preflight,
        "manifold_report": result.manifold_report,
    }


def to_json(results: list[Result]) -> str:
    return json.dumps([to_dict(r) for r in results], indent=2, ensure_ascii=False)
