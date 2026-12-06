"""Lightweight, read-only 3MF mesh analysis (stdlib only).

Used for stability warnings: it resolves every build item (including Bambu's
component indirection into ``3D/Objects/*.model``), applies the 3MF transforms
and measures part height vs. the convex-hull area of the first-layer contact.
It also detects painted supports / painted AMS colours on triangles.
"""

from __future__ import annotations

import math
import xml.etree.ElementTree as ET
import zipfile
from array import array
from dataclasses import dataclass, field

PROD_NS = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
ROOT_MODEL = "3D/3dmodel.model"
IDENTITY = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)
_BOTTOM_TOLERANCE_MM = 0.25
_FLUSH_EVERY = 5000

Transform = tuple  # 12 floats, 3MF row-vector convention


@dataclass
class PartFootprint:
    object_id: str
    name: str
    height: float
    contact_area: float
    size_x: float
    size_y: float
    triangle_count: int = 0
    p25_edge_mm: float = 0.0
    fine_edge_ratio: float = 0.0
    has_top_relief: bool = False
    features: list[str] = field(default_factory=list)
    volume_mm3: float = 0.0
    surface_mm2: float = 0.0
    min_z: float = 0.0
    steep_overhang_pct: float = 0.0
    steep_overhang_mm2: float = 0.0
    floating_islands: int = 0

    @property
    def slenderness(self) -> float:
        """Height divided by the side of a square with the same contact area."""
        return self.height / math.sqrt(max(self.contact_area, 1.0))


@dataclass
class GeometryReport:
    parts: list[PartFootprint] = field(default_factory=list)
    painted_supports: bool = False
    painted_colors: bool = False


@dataclass
class _Obj:
    oid: str
    name: str
    vertices: array = field(default_factory=lambda: array("d"))
    tri_sample: array = field(default_factory=lambda: array("I"))
    triangle_count: int = 0
    components: list = field(default_factory=list)
    # Streaming mesh integrals over ALL triangles (local coordinates):
    #   vol6  = sum a.(b x c)            (6 x signed volume, divergence theorem)
    #   area2 = sum |n|, n = (b-a)x(c-a)  (2 x surface area)
    #   nn    = sum n n^T / |n|           (xx, yy, zz, xy, xz, yz) -> surface after any linear transform
    vol6: float = 0.0
    area2: float = 0.0
    nn: list = field(default_factory=lambda: [0.0] * 6)

    def add_triangle(self, i1: int, i2: int, i3: int) -> None:
        v = self.vertices
        n_verts = len(v) // 3
        if not (0 <= i1 < n_verts and 0 <= i2 < n_verts and 0 <= i3 < n_verts):
            return
        j1, j2, j3 = 3 * i1, 3 * i2, 3 * i3
        ax, ay, az = v[j1], v[j1 + 1], v[j1 + 2]
        bx, by, bz = v[j2], v[j2 + 1], v[j2 + 2]
        cx, cy, cz = v[j3], v[j3 + 1], v[j3 + 2]
        self.vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
        ux, uy, uz = bx - ax, by - ay, bz - az
        wx, wy, wz = cx - ax, cy - ay, cz - az
        nx = uy * wz - uz * wy
        ny = uz * wx - ux * wz
        nz = ux * wy - uy * wx
        mag = math.sqrt(nx * nx + ny * ny + nz * nz)
        if mag > 0.0:
            self.area2 += mag
            nn = self.nn
            inv = 1.0 / mag
            nn[0] += nx * nx * inv
            nn[1] += ny * ny * inv
            nn[2] += nz * nz * inv
            nn[3] += nx * ny * inv
            nn[4] += nx * nz * inv
            nn[5] += ny * nz * inv


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_transform(text: str | None) -> Transform:
    if not text:
        return IDENTITY
    try:
        values = tuple(float(v) for v in text.split())
    except ValueError:
        return IDENTITY
    return values if len(values) == 12 else IDENTITY


def compose(first: Transform, then: Transform) -> Transform:
    """Return the transform equivalent to applying ``first`` and then ``then``."""
    a = [first[0:3], first[3:6], first[6:9], first[9:12]]
    b = [then[0:3], then[3:6], then[6:9], then[9:12]]
    out = []
    for i in range(4):
        for j in range(3):
            value = sum(a[i][k] * b[k][j] for k in range(3))
            if i == 3:
                value += b[3][j]
            out.append(value)
    return tuple(out)


def _norm(path: str) -> str:
    return path.lstrip("/")


class _ModelParser:
    def __init__(self, zf: zipfile.ZipFile):
        self.zf = zf
        self.names = set(zf.namelist())
        self.cache: dict[str, dict[str, _Obj]] = {}
        self.build: list[tuple[str, Transform, bool]] = []
        self.painted_supports = False
        self.painted_colors = False

    def objects(self, path: str) -> dict[str, _Obj]:
        path = _norm(path)
        if path not in self.cache:
            self.cache[path] = self._parse(path) if path in self.names else {}
        return self.cache[path]

    def _parse(self, path: str) -> dict[str, _Obj]:
        objs: dict[str, _Obj] = {}
        current: _Obj | None = None
        container = None
        count = 0
        is_root = path == ROOT_MODEL
        with self.zf.open(path) as fh:
            for event, elem in ET.iterparse(fh, events=("start", "end")):
                tag = _local(elem.tag)
                if event == "start":
                    if tag == "object":
                        current = _Obj(elem.get("id", ""), elem.get("name", ""))
                    elif tag in ("vertices", "triangles"):
                        container, count = elem, 0
                    continue

                if tag == "vertex" and current is not None:
                    current.vertices.extend(
                        (float(elem.get("x", 0)), float(elem.get("y", 0)), float(elem.get("z", 0)))
                    )
                elif tag == "triangle":
                    if not self.painted_supports and elem.get("paint_supports"):
                        self.painted_supports = True
                    if not self.painted_colors and (elem.get("paint_color") or elem.get("mmu_segmentation")):
                        self.painted_colors = True
                    if current is not None:
                        current.triangle_count += 1
                        try:
                            v1 = int(elem.get("v1", 0))
                            v2 = int(elem.get("v2", 0))
                            v3 = int(elem.get("v3", 0))
                        except ValueError:
                            v1 = v2 = v3 = -1
                        if v1 >= 0:
                            current.add_triangle(v1, v2, v3)
                            if len(current.tri_sample) < 18000:  # up to 6,000 triangles sampled per object
                                current.tri_sample.extend((v1, v2, v3))
                elif tag == "component" and current is not None:
                    current.components.append(
                        (
                            _norm(elem.get(f"{{{PROD_NS}}}path") or path),
                            elem.get("objectid", ""),
                            parse_transform(elem.get("transform")),
                        )
                    )
                elif tag == "object" and current is not None:
                    objs[current.oid] = current
                    current = None
                elif tag == "item" and is_root:
                    self.build.append(
                        (
                            elem.get("objectid", ""),
                            parse_transform(elem.get("transform")),
                            elem.get("printable", "1") != "0",
                        )
                    )

                if tag in ("vertex", "triangle") and container is not None:
                    count += 1
                    if count % _FLUSH_EVERY == 0:
                        del container[:]  # keep memory flat on huge meshes
                elif tag in ("vertices", "triangles"):
                    elem.clear()
                    container = None
        return objs

    def meshes(self, path: str, oid: str, transform: Transform, depth: int = 0):
        obj = self.objects(path).get(oid)
        if obj is None or depth > 16:
            return
        if len(obj.vertices):
            yield obj, transform
        for cpath, cid, ctf in obj.components:
            yield from self.meshes(cpath, cid, compose(ctf, transform), depth + 1)


def _hull_area(points: set[tuple[float, float]]) -> float:
    pts = sorted(points)
    if len(pts) < 3:
        return 0.0

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    area = 0.0
    for i, (x1, y1) in enumerate(hull):
        x2, y2 = hull[(i + 1) % len(hull)]
        area += x1 * y2 - x2 * y1
    return abs(area) / 2.0


_TEXT_NAME_HINTS = (
    "text_shape", "text", "letter", "font", "nameplate", "logo", "emblem", "label",
    "sign", "plaque", "badge", "keychain", "coaster", "tag", "card", "token", "coin",
)
_MINI_NAME_HINTS = ("mini", "miniature", "figurine", "chibi", "bust", "statue")

FEATURE_LABELS = {
    "flat_card": "Flat Card / Plaque",
    "embossed_text": "Embossed Letters / Relief",
    "fine_detail": "Fine Detail",
    "miniature": "Miniature",
    "large_structural": "Large Structural",
}


def _classify_part(
    name: str,
    size_x: float,
    size_y: float,
    height: float,
    triangle_count: int,
    p25_edge_mm: float,
    fine_edge_ratio: float,
    has_top_relief: bool,
) -> list[str]:
    features: list[str] = []
    max_xy = max(size_x, size_y)
    max_dim = max(size_x, size_y, height)
    flatness = max_xy / max(height, 0.1)
    low_name = (name or "").lower()

    is_flat_card = height <= 10.5 and max_xy >= 25.0 and flatness >= 3.8
    if is_flat_card:
        features.append("flat_card")

    name_has_text = any(tok in low_name for tok in _TEXT_NAME_HINTS)
    is_embossed = (
        (has_top_relief and fine_edge_ratio >= 0.25 and triangle_count >= 40)
        or (is_flat_card and has_top_relief and p25_edge_mm > 0 and p25_edge_mm <= 0.9)
        or (name_has_text and (has_top_relief or (p25_edge_mm > 0 and p25_edge_mm <= 0.9)))
    )
    if is_embossed:
        features.append("embossed_text")

    is_fine = (
        (p25_edge_mm > 0 and p25_edge_mm <= 0.55 and fine_edge_ratio >= 0.45 and triangle_count >= 300)
        or (max_dim <= 55.0 and p25_edge_mm > 0 and p25_edge_mm <= 0.65 and triangle_count >= 200)
    )
    if is_fine:
        features.append("fine_detail")

    is_mini = max_dim <= 55.0 and not is_flat_card and (
        is_fine or triangle_count >= 1500 or any(tok in low_name for tok in _MINI_NAME_HINTS)
    )
    if is_mini:
        features.append("miniature")

    is_large_structural = (
        max_dim >= 120.0
        and not is_fine
        and not is_embossed
        and fine_edge_ratio < 0.15
        and (p25_edge_mm == 0.0 or p25_edge_mm >= 1.8)
    )
    if is_large_structural:
        features.append("large_structural")

    return features


def _footprint(meshes, object_id: str, name: str) -> PartFootprint | None:
    zmin, zmax = math.inf, -math.inf
    xmin = ymin = math.inf
    xmax = ymax = -math.inf
    world_meshes = []
    total_tris = 0
    total_volume = 0.0
    total_surface = 0.0

    for obj, t in meshes:
        v = obj.vertices
        n_verts = len(v) // 3
        total_tris += obj.triangle_count
        det = abs(
            t[0] * (t[4] * t[8] - t[5] * t[7])
            - t[1] * (t[3] * t[8] - t[5] * t[6])
            + t[2] * (t[3] * t[7] - t[4] * t[6])
        )
        if det > 0.0:
            total_volume += abs(obj.vol6 / 6.0) * det
            total_surface += (obj.area2 / 2.0) * (det ** (2.0 / 3.0))
        wverts: list[tuple[float, float, float]] = []
        for i in range(0, len(v), 3):
            x, y, z = v[i], v[i + 1], v[i + 2]
            wx = x * t[0] + y * t[3] + z * t[6] + t[9]
            wy = x * t[1] + y * t[4] + z * t[7] + t[10]
            wz = x * t[2] + y * t[5] + z * t[8] + t[11]
            wverts.append((wx, wy, wz))
            zmin = min(zmin, wz)
            zmax = max(zmax, wz)
            xmin, xmax = min(xmin, wx), max(xmax, wx)
            ymin, ymax = min(ymin, wy), max(ymax, wy)
        world_meshes.append((obj, wverts, n_verts))
    if zmin is math.inf:
        return None

    bottom: set[tuple[float, float]] = set()
    limit = zmin + _BOTTOM_TOLERANCE_MM
    min_edges: list[float] = []
    top_z_buckets: dict[int, float] = {}  # quantized 0.1mm z -> upward horizontal area
    height = zmax - zmin
    sampled_area = 0.0
    steep_overhang_area = 0.0
    island_bins: set[tuple[int, int, int]] = set()

    for obj, wverts, n_verts in world_meshes:
        for wx, wy, wz in wverts:
            if wz <= limit:
                bottom.add((round(wx, 2), round(wy, 2)))

        ts = obj.tri_sample
        min_nbr_z: dict[int, float] = {}
        down_verts: set[int] = set()
        for i in range(0, len(ts), 3):
            v1, v2, v3 = ts[i], ts[i + 1], ts[i + 2]
            if v1 >= n_verts or v2 >= n_verts or v3 >= n_verts:
                continue
            a, b, c = wverts[v1], wverts[v2], wverts[v3]
            e1 = math.dist(a, b)
            e2 = math.dist(b, c)
            e3 = math.dist(c, a)
            shortest = min(e1, e2, e3)
            if shortest > 1e-6:
                min_edges.append(shortest)

            # Track lowest neighbor Z for each vertex (to spot mid-air local minima / hanging tips)
            z1, z2, z3 = a[2], b[2], c[2]
            prev1 = min_nbr_z.get(v1, math.inf)
            mn1 = z2 if z2 < z3 else z3
            if mn1 < prev1:
                min_nbr_z[v1] = mn1
            prev2 = min_nbr_z.get(v2, math.inf)
            mn2 = z1 if z1 < z3 else z3
            if mn2 < prev2:
                min_nbr_z[v2] = mn2
            prev3 = min_nbr_z.get(v3, math.inf)
            mn3 = z1 if z1 < z2 else z2
            if mn3 < prev3:
                min_nbr_z[v3] = mn3

            # Detect stepped horizontal plateaus near the top (embossed text / relief)
            # and steep unsupported overhangs (>50° from vertical, nz/mag < -0.766)
            e1x, e1y, e1z = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            e2x, e2y, e2z = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            nx = e1y * e2z - e1z * e2y
            ny = e1z * e2x - e1x * e2z
            nz = e1x * e2y - e1y * e2x
            mag = math.sqrt(nx * nx + ny * ny + nz * nz)
            if mag > 1e-8:
                tri_area = 0.5 * mag
                sampled_area += tri_area
                cz = (z1 + z2 + z3) / 3.0
                nz_unit = nz / mag
                if nz_unit > 0.94:
                    if cz > zmin + 0.15 and cz >= zmax - max(3.5, height * 0.45):
                        zb = int(round(cz * 10.0))
                        top_z_buckets[zb] = top_z_buckets.get(zb, 0.0) + tri_area
                elif nz_unit < -0.766 and cz > zmin + 0.5:
                    steep_overhang_area += tri_area
                    if cz > zmin + 1.5:
                        down_verts.add(v1)
                        down_verts.add(v2)
                        down_verts.add(v3)

        # Any vertex on a steep downward overhang strictly lower than all its neighbors is a mid-air island/tip
        for vi in down_verts:
            vx, vy, vz = wverts[vi]
            if vz > zmin + 1.5 and vz < min_nbr_z.get(vi, -math.inf) - 0.02:
                island_bins.add((int(round(vx / 5.0)), int(round(vy / 5.0)), int(round(vz / 5.0))))

    p25_edge = 0.0
    fine_ratio = 0.0
    if min_edges:
        min_edges.sort()
        p25_edge = min_edges[len(min_edges) // 4]
        fine_count = sum(1 for e in min_edges if e < 0.75)
        fine_ratio = fine_count / len(min_edges)

    # Top relief exists when there are >= 2 meaningful upward plateaus separated by 0.2..3.0 mm
    significant_z = sorted(z for z, area in top_z_buckets.items() if area >= 0.5)
    has_top_relief = False
    if len(significant_z) >= 2:
        for idx in range(len(significant_z) - 1):
            gap_mm = (significant_z[-1] - significant_z[idx]) / 10.0
            if 0.2 <= gap_mm <= 3.5:
                has_top_relief = True
                break

    size_x = xmax - xmin
    size_y = ymax - ymin
    features = _classify_part(
        name=name,
        size_x=size_x,
        size_y=size_y,
        height=height,
        triangle_count=total_tris,
        p25_edge_mm=p25_edge,
        fine_edge_ratio=fine_ratio,
        has_top_relief=has_top_relief,
    )
    steep_pct = round(100.0 * steep_overhang_area / sampled_area, 1) if sampled_area > 0 else 0.0
    scale_area = (total_surface / sampled_area) if (sampled_area > 0 and total_surface > 0) else 1.0
    steep_mm2 = round(steep_overhang_area * scale_area, 1)

    return PartFootprint(
        object_id=object_id,
        name=name,
        height=height,
        contact_area=_hull_area(bottom),
        size_x=size_x,
        size_y=size_y,
        triangle_count=total_tris,
        p25_edge_mm=round(p25_edge, 3),
        fine_edge_ratio=round(fine_ratio, 3),
        has_top_relief=has_top_relief,
        features=features,
        volume_mm3=round(total_volume, 2),
        surface_mm2=round(total_surface, 2),
        min_z=round(zmin, 2),
        steep_overhang_pct=steep_pct,
        steep_overhang_mm2=steep_mm2,
        floating_islands=len(island_bins),
    )


def recommend_nozzle(
    parts: list[PartFootprint],
    current_nozzle: float = 0.4,
    wall_generator: str = "",
) -> dict:
    """Classify project geometry and recommend the optimal Bambu nozzle size + slicer tips."""
    all_features: list[str] = []
    for part in parts:
        for feat in part.features:
            if feat not in all_features:
                all_features.append(feat)

    labels = [FEATURE_LABELS[f] for f in all_features if f in FEATURE_LABELS]
    if not labels:
        labels = ["Standard Geometry"]

    has_text = "embossed_text" in all_features
    has_fine = "fine_detail" in all_features
    has_mini = "miniature" in all_features
    has_card = "flat_card" in all_features
    has_large = "large_structural" in all_features and not (has_text or has_fine or has_mini)

    tips: list[str] = []
    if has_text or has_fine or has_mini:
        rec = 0.2
        if current_nozzle > 0.25:
            headline = "Switch to a 0.2 mm nozzle for sharp letters & fine details"
            reason = (
                "Detected fine embossed text/relief or small-feature geometry that a "
                f"{current_nozzle:g} mm nozzle can blur or skip."
            )
        else:
            headline = f"{current_nozzle:g} mm nozzle is ideal for these fine details"
            reason = "Fine text/relief or miniature geometry matches your configured 0.2 mm nozzle."
        if wall_generator.lower() != "arachne":
            tips.append("Set Wall generator to Arachne so thin letter strokes and sharp corners print without gaps.")
        tips.append("Use a 0.08–0.12 mm layer height for crisp top letters and miniature surfaces.")
        if has_card:
            tips.append("Flat card/plaque detected: enable Top surface ironing (or print multicolor face-down on Textured PEI).")
    elif has_large:
        rec = 0.6
        if current_nozzle < 0.55:
            headline = "Consider a 0.6 mm nozzle for faster, stronger large prints"
            reason = (
                f"Detected large, low-detail structural geometry; upgrading from {current_nozzle:g} mm to 0.6 mm "
                "cuts print time by ~35–45% with stronger walls."
            )
        else:
            headline = f"{current_nozzle:g} mm nozzle is well suited for this large part"
            reason = "Large structural geometry pairs well with a wider nozzle."
        tips.append("With a 0.6 mm nozzle, 0.24–0.30 mm layers keep print time short and layer bonding strong.")
    else:
        rec = 0.4
        if abs(current_nozzle - 0.4) > 0.05:
            headline = "0.4 mm nozzle is the best all-around choice for this geometry"
            reason = f"Current nozzle is {current_nozzle:g} mm; standard geometry balances speed and detail best at 0.4 mm."
        else:
            headline = "0.4 mm nozzle is well suited for this geometry"
            reason = "Balanced part size and detail level — no nozzle change needed."
        if has_card:
            tips.append("Flat card/plaque detected: enable Top surface ironing (or print multicolor face-down on Textured PEI).")

    needs_change = abs(rec - current_nozzle) > 0.05
    return {
        "current_nozzle": round(float(current_nozzle), 2),
        "recommended_nozzle": rec,
        "status": "change" if needs_change else "optimal",
        "detected_features": all_features,
        "detected_labels": labels,
        "headline": headline,
        "reason": reason,
        "tips": tips,
    }


def analyze(zf: zipfile.ZipFile, names: dict[str, str] | None = None) -> GeometryReport:
    """Analyse every printable build item of an open 3MF archive."""
    names = names or {}
    parser = _ModelParser(zf)
    report = GeometryReport()
    root = parser.objects(ROOT_MODEL)
    for oid, transform, printable in parser.build:
        if not printable:
            continue
        meshes = list(parser.meshes(ROOT_MODEL, oid, transform))
        label = names.get(oid) or (root.get(oid).name if root.get(oid) else "") or f"object {oid}"
        fp = _footprint(meshes, oid, label)
        if fp is not None:
            report.parts.append(fp)
    # Make sure painting flags also cover object files referenced by components.
    for path in [n for n in parser.names if n.startswith("3D/") and n.endswith(".model")]:
        parser.objects(path)
    report.painted_supports = parser.painted_supports
    report.painted_colors = parser.painted_colors
    return report
