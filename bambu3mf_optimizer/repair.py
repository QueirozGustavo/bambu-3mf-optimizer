"""Stdlib-only 3MF mesh manifold inspector and automatic non-manifold edge repairer.

Detects and repairs the exact mesh topology defects that trigger Bambu Studio /
OrcaSlicer "non-manifold edges" warnings:
  - Degenerate triangles (repeated vertex index)
  - Exact or reversed duplicate triangles (creating degree-4 edges)
  - Over-shared edges (degree > 2, e.g. zero-thickness fins or pinched flaps)
  - Open boundary holes (degree == 1), sealed cleanly via simple-cycle
    centroid fan triangulation (safe even on figure-8 shared vertices).
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from typing import Any

NS_CORE = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
NS_PROD = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
_NS = {"m": NS_CORE, "p": NS_PROD}


@dataclass
class MeshManifoldFinding:
    model_path: str
    object_id: str
    name: str
    triangles: int
    open_edges: int
    non_manifold_edges: int
    degenerate_faces: int
    duplicate_faces: int
    repaired: bool = False
    after_open_edges: int | None = None
    after_non_manifold_edges: int | None = None

    @property
    def has_issues(self) -> bool:
        return (
            self.open_edges > 0
            or self.non_manifold_edges > 0
            or self.degenerate_faces > 0
            or self.duplicate_faces > 0
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ManifoldReport:
    meshes_checked: int = 0
    total_open_edges: int = 0
    total_non_manifold_edges: int = 0
    total_degenerate_faces: int = 0
    total_duplicate_faces: int = 0
    findings: list[MeshManifoldFinding] = field(default_factory=list)
    repaired_count: int = 0

    @property
    def has_issues(self) -> bool:
        return len(self.findings) > 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "meshes_checked": self.meshes_checked,
            "total_open_edges": self.total_open_edges,
            "total_non_manifold_edges": self.total_non_manifold_edges,
            "total_degenerate_faces": self.total_degenerate_faces,
            "total_duplicate_faces": self.total_duplicate_faces,
            "repaired_count": self.repaired_count,
            "affected_meshes": len(self.findings),
            "findings": [f.to_dict() for f in self.findings],
        }


def edge_stats(tris: list[tuple[int, int, int]]) -> tuple[Counter, int, int, int, int]:
    """Return (edge_counts, open_edges, non_manifold_edges, degenerate_faces, duplicate_faces)."""
    ec: Counter[tuple[int, int]] = Counter()
    seen_sorted: set[tuple[int, int, int]] = set()
    degen = 0
    dups = 0
    for a, b, c in tris:
        if a == b or b == c or c == a:
            degen += 1
            continue
        key = (a, b, c) if a < b < c else tuple(sorted((a, b, c)))
        if key in seen_sorted:
            dups += 1
        else:
            seen_sorted.add(key)
        for u, v in ((a, b), (b, c), (c, a)):
            ec[(u, v) if u < v else (v, u)] += 1
    open_e = sum(1 for n in ec.values() if n == 1)
    over_e = sum(1 for n in ec.values() if n > 2)
    return ec, open_e, over_e, degen, dups


def _collect_model_paths(zf: zipfile.ZipFile) -> list[str]:
    names = zf.namelist()
    sub_models = sorted(
        n for n in names if n.lower().startswith("3d/objects/") and n.lower().endswith(".model")
    )
    if sub_models:
        return sub_models
    return [n for n in names if n.lower() == "3d/3dmodel.model"]


def _map_submodel_names(zf: zipfile.ZipFile, object_names: dict[str, str] | None) -> dict[tuple[str, str], str]:
    """Map (model_path, sub_object_id) -> human-readable object name from 3D/3dmodel.model."""
    out: dict[tuple[str, str], str] = {}
    if not object_names:
        return out
    main_path = next((n for n in zf.namelist() if n.lower() == "3d/3dmodel.model"), None)
    if not main_path:
        return out
    try:
        root = ET.fromstring(zf.read(main_path))
    except ET.ParseError:
        return out
    for obj in root.findall(".//m:object", _NS):
        oid = obj.attrib.get("id", "")
        label = object_names.get(oid) or obj.attrib.get("name") or f"object_{oid}"
        for comp in obj.findall(".//m:component", _NS):
            cpath = (comp.attrib.get(f"{{{NS_PROD}}}path") or main_path).lstrip("/")
            cid = comp.attrib.get("objectid", "")
            if cid:
                out[(cpath, cid)] = label
    return out


def inspect_manifold(
    zf: zipfile.ZipFile,
    object_names: dict[str, str] | None = None,
) -> ManifoldReport:
    """Inspect all .model meshes inside a .3mf archive for non-manifold & open edges."""
    report = ManifoldReport()
    name_map = _map_submodel_names(zf, object_names)

    for model_path in _collect_model_paths(zf):
        try:
            root = ET.fromstring(zf.read(model_path))
        except ET.ParseError:
            continue
        for obj in root.findall(".//m:object", _NS):
            mesh = obj.find("m:mesh", _NS)
            if mesh is None:
                continue
            tris_el = mesh.find("m:triangles", _NS)
            if tris_el is None:
                continue
            tris = [
                (int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"]))
                for t in tris_el.findall("m:triangle", _NS)
            ]
            if not tris:
                continue
            report.meshes_checked += 1
            _, open_e, over_e, degen, dups = edge_stats(tris)
            if open_e or over_e or degen or dups:
                oid = obj.attrib.get("id", "1")
                label = name_map.get((model_path, oid)) or obj.attrib.get("name") or f"{model_path}#{oid}"
                report.total_open_edges += open_e
                report.total_non_manifold_edges += over_e
                report.total_degenerate_faces += degen
                report.total_duplicate_faces += dups
                report.findings.append(
                    MeshManifoldFinding(
                        model_path=model_path,
                        object_id=oid,
                        name=label,
                        triangles=len(tris),
                        open_edges=open_e,
                        non_manifold_edges=over_e,
                        degenerate_faces=degen,
                        duplicate_faces=dups,
                    )
                )
    return report


def repair_mesh(
    verts: list[tuple[float, float, float]],
    tris: list[tuple[int, int, int]],
) -> tuple[list[tuple[float, float, float]], list[tuple[int, int, int]], int, int]:
    """Repair degenerate, duplicate, over-shared (>2) and open (==1) edges in a triangle mesh."""
    verts = list(verts)

    # 1. Remove degenerate triangles & deduplicate identical/reversed vertex triples
    by_sorted: dict[tuple[int, int, int], list[tuple[int, int, int]]] = defaultdict(list)
    for a, b, c in tris:
        if a == b or b == c or c == a:
            continue
        by_sorted[tuple(sorted((a, b, c)))].append((a, b, c))

    clean: list[tuple[int, int, int]] = []
    dup_keys: set[tuple[int, int, int]] = set()
    for key, group in by_sorted.items():
        clean.append(group[0])
        if len(group) > 1:
            dup_keys.add(key)

    ec, _, _, _, _ = edge_stats(clean)
    filtered: list[tuple[int, int, int]] = []
    for t in clean:
        key = tuple(sorted(t))
        if key in dup_keys:
            es = [(u, v) if u < v else (v, u) for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))]
            if all(ec[e] > 2 for e in es):
                for e in es:
                    ec[e] -= 1
                continue
        filtered.append(t)
    clean = filtered

    # 2. Iteratively peel remaining over-shared (degree > 2) non-manifold faces
    for _ in range(300):
        ec, _, over_e, _, _ = edge_stats(clean)
        if over_e == 0:
            break
        scored: list[tuple[int, int, list[tuple[int, int]]]] = []
        for idx, t in enumerate(clean):
            es = [(u, v) if u < v else (v, u) for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))]
            n_over = sum(1 for e in es if ec[e] > 2)
            if n_over == 0:
                continue
            n_open = sum(1 for e in es if ec[e] == 1)
            scored.append((n_over * 3 + n_open * 2, idx, es))
        if not scored:
            break
        scored.sort(reverse=True)
        removed: set[int] = set()
        for _, idx, es in scored:
            if any(ec[e] > 2 for e in es):
                if all(ec[e] >= 2 for e in es) or sum(1 for e in es if ec[e] > 2) >= 2:
                    removed.add(idx)
                    for e in es:
                        ec[e] -= 1
        if not removed:
            removed.add(scored[0][1])
        clean = [t for i, t in enumerate(clean) if i not in removed]

    # 3. Seal all open boundary loops (degree == 1) via strictly simple-cycle centroid fan
    for _ in range(10):
        ec, open_e, _, _, _ = edge_stats(clean)
        if open_e == 0:
            break
        dir_edges: set[tuple[int, int]] = set()
        for a, b, c in clean:
            dir_edges.add((a, b))
            dir_edges.add((b, c))
            dir_edges.add((c, a))
        adj: dict[int, list[int]] = defaultdict(list)
        open_undir: set[tuple[int, int]] = set()
        for (u, v), cnt in ec.items():
            if cnt == 1:
                adj[u].append(v)
                adj[v].append(u)
                open_undir.add((u, v))

        used: set[tuple[int, int]] = set()
        added: list[tuple[int, int, int]] = []
        for u0, v0 in sorted(open_undir):
            if (u0, v0) in used:
                continue
            start, nxt = (v0, u0) if (u0, v0) in dir_edges else (u0, v0)
            used.add((start, nxt) if start < nxt else (nxt, start))
            path = [start]
            pos = {start: 0}
            curr = nxt
            steps = 0
            while steps < 5000:
                if curr in pos:
                    sub_loop = path[pos[curr]:]
                    if len(sub_loop) >= 3:
                        cx = sum(verts[i][0] for i in sub_loop) / len(sub_loop)
                        cy = sum(verts[i][1] for i in sub_loop) / len(sub_loop)
                        cz = sum(verts[i][2] for i in sub_loop) / len(sub_loop)
                        c_idx = len(verts)
                        verts.append((round(cx, 5), round(cy, 5), round(cz, 5)))
                        n_loop = len(sub_loop)
                        for i in range(n_loop):
                            added.append((sub_loop[i], sub_loop[(i + 1) % n_loop], c_idx))
                    for v_rem in path[pos[curr] + 1:]:
                        pos.pop(v_rem, None)
                    path = path[:pos[curr] + 1]
                else:
                    pos[curr] = len(path)
                    path.append(curr)
                cands = [w for w in adj[curr] if ((curr, w) if curr < w else (w, curr)) not in used]
                if not cands:
                    break
                w = cands[0]
                used.add((curr, w) if curr < w else (w, curr))
                curr = w
                steps += 1
        if not added:
            break
        clean.extend(added)

    _, open_after, over_after, _, _ = edge_stats(clean)
    return verts, clean, open_after, over_after


def repair_archive_meshes(
    zf: zipfile.ZipFile,
    report: ManifoldReport,
) -> dict[str, bytes]:
    """Repair all broken meshes listed in *report* and return ``{model_path: xml_bytes}``."""
    by_path: dict[str, list[MeshManifoldFinding]] = defaultdict(list)
    for finding in report.findings:
        by_path[finding.model_path].append(finding)

    repaired_files: dict[str, bytes] = {}
    ET.register_namespace("", NS_CORE)
    ET.register_namespace("p", NS_PROD)

    for model_path, findings in by_path.items():
        finding_by_oid = {f.object_id: f for f in findings}
        root = ET.fromstring(zf.read(model_path))
        changed = False
        for obj in root.findall(".//m:object", _NS):
            oid = obj.attrib.get("id", "1")
            finding = finding_by_oid.get(oid)
            if finding is None:
                continue
            mesh = obj.find("m:mesh", _NS)
            if mesh is None:
                continue
            verts_el = mesh.find("m:vertices", _NS)
            tris_el = mesh.find("m:triangles", _NS)
            if verts_el is None or tris_el is None:
                continue

            verts = [
                (float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"]))
                for v in verts_el.findall("m:vertex", _NS)
            ]
            tris = [
                (int(t.attrib["v1"]), int(t.attrib["v2"]), int(t.attrib["v3"]))
                for t in tris_el.findall("m:triangle", _NS)
            ]
            nv, nt, o_after, over_after = repair_mesh(verts, tris)
            finding.after_open_edges = o_after
            finding.after_non_manifold_edges = over_after
            if o_after < finding.open_edges or over_after < finding.non_manifold_edges or (o_after == 0 and over_after == 0):
                verts_el.clear()
                for x, y, z in nv:
                    ET.SubElement(verts_el, f"{{{NS_CORE}}}vertex", x=str(x), y=str(y), z=str(z))
                tris_el.clear()
                for a, b, c in nt:
                    ET.SubElement(tris_el, f"{{{NS_CORE}}}triangle", v1=str(a), v2=str(b), v3=str(c))
                finding.repaired = True
                report.repaired_count += 1
                changed = True

        if changed:
            repaired_files[model_path] = (
                b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")
            )

    return repaired_files
