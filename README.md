# Bambu 3MF Optimizer 🖨️

An agent plus a zero-dependency Python CLI. It inspects every Bambu Studio `.3mf` project, diagnoses quality and stability problems, and writes an `_optimized.3mf` tuned for **maximum visual quality and rock-solid stability on bed-slingers** (Bambu Lab A1 / A1 mini with AMS).

> It optimizes the **project settings** that Bambu Studio uses when it slices. Open the `_optimized.3mf` in Bambu Studio and slice/print as usual. Every change shows up as a modified setting.

## Quick start
```bash
git clone <this-repo> && cd bambu-3mf-optimizer
pip install -e .

bambu3mf-optimize model.3mf             # one file
bambu3mf-optimize ~/Prints -r           # every .3mf in a folder tree
bambu3mf-optimize ~/Prints --watch      # agent mode: optimizes new/changed files automatically
```

| Flag | Purpose |
|---|---|
| `-p, --profile {quality,balanced,speed,strength}` | Print focus profile (default: `quality`; all keep core safety guardrails) |
| `-r, --recursive` | Include sub-folders |
| `--preserve-manual-supports` | Keep `tree(manual)` support painting |
| `--dry-run` | Report only, write nothing |
| `--json` | Machine-readable output |
| `-v, --verbose` | Also print the inspection summary and the full issue list |
| `--no-geometry` | Skip mesh analysis (faster on huge files) |
| `--watch --interval 5` | Keep running and process files once they stop growing |

## Example output
```
**Optimized file:** `/prints/benchy_optimized.3mf`

| Setting | Before | After | Reason |
|---|---|---|---|
| `support_type` | normal(auto) | tree(auto) | Tree supports: fewer contact scars, less material |
| `support_top_z_distance` | 0.1 | 0.2 | PLA @ 0.2 mm layer: clean release without sagging |
| `sparse_infill_pattern` | grid | gyroid | No crossing lines -> no nozzle scraping/collisions |
| `travel_speed` | 700 | 400 | Less Y-bed jerk; protects tall parts/supports |

**Warnings:**
- ⚠️ 'Tower' is 120 mm tall on ~100 mm² of bed contact: set brim_type=outer_only with brim_width 5-8 mm (bed-slinger tip-over risk).
```

## Safety guarantees
- The original file is **never** modified. Output goes to `<name>_optimized.3mf`, written through a temp file and an atomic rename.
- Only `Metadata/project_settings.config` changes. Meshes, AMS painting, plates, `model_settings.config`, thumbnails, and `_rels` are copied byte for byte, and the copy is verified by CRC.
- `zipfile.testzip()` and a JSON re-parse run on every output.
- Mesh analysis is read-only and only advisory: it detects tall/slender parts, painted supports, and painted colors.

## Using it as an AI agent
- [`AGENTS.md`](AGENTS.md) holds the full role, workflow, optimization profile, and report format. Codex, Claude Code, Gemini CLI, Antigravity, and Cursor pick it up automatically ([`CLAUDE.md`](CLAUDE.md) and [`GEMINI.md`](GEMINI.md) point to it).
- [`prompts/system_prompt.md`](prompts/system_prompt.md) is a standalone system prompt you can paste into any LLM that has a code tool.
- **GitHub Action** ([`.github/workflows/optimize-3mf.yml`](.github/workflows/optimize-3mf.yml)): push `.3mf` files to the repo (or run it manually) and download the optimized files plus a report from the run's artifacts.

## Web App (GitHub Pages)
A zero-backend browser app lives in [`web/`](web/). It runs the exact `bambu3mf_optimizer` Python package locally in your browser via WebAssembly ([Pyodide](https://pyodide.org/)), so `.3mf` files never leave the user's device.

- **Automatic deployment:** [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) builds and publishes the app to GitHub Pages on every push to `main`.
- **One-time setup:** In your repository on GitHub, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**. Your shareable URL will be `https://<your-username>.github.io/bambu-3mf-optimizer/`.
- **Preview locally:**
  ```bash
  python scripts/build_pages.py --output dist
  python -m http.server --directory dist 8000
  ```

## Development
```bash
pip install -e '.[dev]'
pytest
```

## License
MIT

