#!/usr/bin/env python3
"""Assemble the static GitHub Pages bundle into ``dist/`` (stdlib only).

Copies ``web/*`` to the output root and copies the pure-Python
``bambu3mf_optimizer`` modules into ``python/bambu3mf_optimizer/`` so Pyodide
loads the exact repository implementation without duplicating code.
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
PKG_DIR = ROOT / "bambu3mf_optimizer"
PKG_FILES = ("__init__.py", "estimate.py", "geometry.py", "materials.py", "noams.py", "optimizer.py", "repair.py", "report.py")


def _asset_version(output_dir: Path) -> str:
    h = hashlib.sha256()
    for rel in (
        "index.html",
        "styles.css",
        "app.js",
        "i18n.js",
        "pricing.js",
        "db.js",
        "crm.js",
        "spools.js",
        "inventory.js",
        "finance.js",
        "quotes.js",
        "utilities.js",
        "consignment.js",
        "offer_pdf.js",
        "worker.js",
    ):
        p = output_dir / rel
        if p.is_file():
            h.update(p.read_bytes())
    return h.hexdigest()[:8]


def _stamp_cache_bust(output_dir: Path, ver: str) -> None:
    index_path = output_dir / "index.html"
    if index_path.is_file():
        html = index_path.read_text(encoding="utf-8")
        html = html.replace('href="./styles.css"', f'href="./styles.css?v={ver}"')
        html = html.replace('src="./app.js"', f'src="./app.js?v={ver}"')
        index_path.write_text(html, encoding="utf-8")

    for js_name in ("app.js", "pricing.js", "crm.js", "spools.js", "inventory.js", "finance.js", "quotes.js", "utilities.js", "consignment.js"):
        p = output_dir / js_name
        if p.is_file():
            js = p.read_text(encoding="utf-8")
            js = js.replace('from "./i18n.js"', f'from "./i18n.js?v={ver}"')
            js = js.replace('from "./pricing.js"', f'from "./pricing.js?v={ver}"')
            js = js.replace('from "./db.js"', f'from "./db.js?v={ver}"')
            js = js.replace('from "./crm.js"', f'from "./crm.js?v={ver}"')
            js = js.replace('from "./spools.js"', f'from "./spools.js?v={ver}"')
            js = js.replace('from "./inventory.js"', f'from "./inventory.js?v={ver}"')
            js = js.replace('from "./finance.js"', f'from "./finance.js?v={ver}"')
            js = js.replace('from "./quotes.js"', f'from "./quotes.js?v={ver}"')
            js = js.replace('from "./utilities.js"', f'from "./utilities.js?v={ver}"')
            js = js.replace('from "./consignment.js"', f'from "./consignment.js?v={ver}"')
            js = js.replace('from "./offer_pdf.js"', f'from "./offer_pdf.js?v={ver}"')
            js = js.replace('new Worker("./worker.js"', f'new Worker("./worker.js?v={ver}"')
            p.write_text(js, encoding="utf-8")


def build(output_dir: Path) -> Path:
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    for item in WEB_DIR.iterdir():
        dest = output_dir / item.name
        if item.is_dir():
            shutil.copytree(item, dest)
        else:
            shutil.copy2(item, dest)

    py_dest = output_dir / "python" / "bambu3mf_optimizer"
    py_dest.mkdir(parents=True, exist_ok=True)
    for name in PKG_FILES:
        src = PKG_DIR / name
        if not src.is_file():
            raise FileNotFoundError(f"Missing package file: {src}")
        shutil.copy2(src, py_dest / name)

    _stamp_cache_bust(output_dir, _asset_version(output_dir))
    (output_dir / ".nojekyll").write_text("", encoding="utf-8")
    return output_dir


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the static GitHub Pages site.")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=ROOT / "dist",
        help="Destination directory (default: dist/)",
    )
    args = parser.parse_args()
    out = build(args.output.resolve())
    print(f"Built static site in {out}")


if __name__ == "__main__":
    main()
