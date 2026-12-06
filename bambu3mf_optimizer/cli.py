"""Command line interface: single files, folders (batch) or a watch-folder agent."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from . import __version__
from .optimizer import PROFILES, NotBambuProject, OptimizerError, is_candidate, output_path_for, process_file
from .report import to_json, to_markdown


def _collect(paths: list[str], recursive: bool) -> list[Path]:
    files: list[Path] = []
    for raw in paths:
        p = Path(raw).expanduser()
        if p.is_dir():
            pattern = "**/*" if recursive else "*"
            files.extend(sorted(f for f in p.glob(pattern) if is_candidate(f)))
        elif p.is_file():
            files.append(p)
        else:
            print(f"Not found: {p}", file=sys.stderr)
    seen, unique = set(), []
    for f in files:
        key = f.resolve()
        if key not in seen:
            seen.add(key)
            unique.append(f)
    return unique


def _run(files: list[Path], args) -> tuple[list, int]:
    results, failures = [], 0
    for f in files:
        if f.name.lower().endswith(".gcode.3mf"):
            print(f"Skipping pre-sliced print file {f.name}: optimise the source project instead.", file=sys.stderr)
            continue
        try:
            results.append(
                process_file(
                    f,
                    preserve_manual=args.preserve_manual_supports,
                    dry_run=args.dry_run,
                    analyze_geometry=not args.no_geometry,
                    profile=args.profile,
                    auto_brim=args.auto_brim,
                    hide_lines=args.hide_lines,
                    orca_ultra=args.orca_ultra,
                    easy_supports=args.easy_supports,
                    crisp_text=args.crisp_text,
                    auto_supports=args.auto_supports,
                )
            )
        except NotBambuProject as exc:
            print(f"SKIP: {exc}", file=sys.stderr)
        except OptimizerError as exc:
            failures += 1
            print(f"ERROR: {exc}", file=sys.stderr)
        if not args.json and results and results[-1].source == f.resolve():
            print(to_markdown(results[-1], verbose=args.verbose) + "\n", flush=True)
    return results, failures


def _needs_work(f: Path) -> bool:
    out = output_path_for(f)
    return not out.exists() or out.stat().st_mtime < f.stat().st_mtime


def _watch(args) -> int:
    folders = [Path(p).expanduser() for p in args.paths]
    print(f"Watching {', '.join(map(str, folders))} every {args.interval}s (Ctrl+C to stop)...", file=sys.stderr)
    sizes: dict[Path, int] = {}
    try:
        while True:
            for f in _collect([str(p) for p in folders], args.recursive):
                if not _needs_work(f):
                    continue
                size = f.stat().st_size
                if sizes.get(f) != size:  # wait until the file stops growing
                    sizes[f] = size
                    continue
                _run([f], args)
                sizes.pop(f, None)
            time.sleep(args.interval)
    except KeyboardInterrupt:
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="bambu3mf-optimize",
        description="Inspect, diagnose and optimise Bambu Studio .3mf projects for maximum quality and "
                    "stability on bed-slingers (A1). Writes <name>_optimized.3mf; never touches the original.",
    )
    parser.add_argument("paths", nargs="+", help=".3mf files and/or folders")
    parser.add_argument("-r", "--recursive", action="store_true", help="recurse into sub-folders")
    parser.add_argument(
        "-p",
        "--profile",
        choices=list(PROFILES.keys()),
        default="quality",
        help="print focus profile (default: quality); every profile keeps core bed-slinger safety guardrails",
    )
    parser.add_argument(
        "--hide-lines",
        choices=("off", "smooth", "fuzzy"),
        default="off",
        help="hide visible print lines: smooth (0.12mm + scarf seam + arcs + ironing) or fuzzy (subtle matte fuzzy skin)",
    )
    parser.add_argument(
        "--orca-ultra",
        action="store_true",
        help="apply OrcaSlicer Wiki best practices (Inner/Outer/Inner walls, Precise Wall, Scarf Seam, Wipe Before External, Small Area Flow, Overhang Slowdown)",
    )
    parser.add_argument(
        "--easy-supports",
        action="store_true",
        help="prioritize effortless hand removal of supports (+0.02mm Z-gap, 0.25mm interface spacing, 0.45mm XY distance)",
    )
    parser.add_argument(
        "--crisp-text",
        action="store_true",
        help="optimize for legible embossed/engraved names and logos (Arachne, 0.36mm lines, 0.12mm layers, 45mm/s outer wall, ironing)",
    )
    parser.add_argument(
        "--auto-supports",
        action="store_true",
        help="automatically enable Easy-Peel tree supports when overhangs/islands need them, or disable unnecessary supports",
    )
    parser.add_argument("--auto-brim", action="store_true",
                        help="automatically apply outer brim (5-8 mm) when tall/slender parts are detected")
    parser.add_argument("--preserve-manual-supports", action="store_true",
                        help="keep tree(manual) when the project uses manual support painting")
    parser.add_argument("--dry-run", action="store_true", help="analyse and report without writing files")
    parser.add_argument("--no-geometry", action="store_true", help="skip mesh analysis (faster on huge files)")
    parser.add_argument("--json", action="store_true", help="machine-readable JSON output")
    parser.add_argument("-v", "--verbose", action="store_true", help="also print inspection + issue list")
    parser.add_argument("--watch", action="store_true", help="keep running and optimise new/changed .3mf files")
    parser.add_argument("--interval", type=float, default=5.0, help="watch polling interval in seconds")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    args = parser.parse_args(argv)

    if args.watch:
        return _watch(args)

    files = _collect(args.paths, args.recursive)
    if not files:
        print("No .3mf files to process.", file=sys.stderr)
        return 1
    results, failures = _run(files, args)
    if args.json:
        print(to_json(results))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
