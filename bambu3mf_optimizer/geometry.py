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
    components: list = field(default_factory=list)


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


def _footprint(meshes, object_id: str, name: str) -> PartFootprint | None:
    zmin, zmax = math.inf, -math.inf
    xmin = ymin = math.inf
    xmax = ymax = -math.inf
    for obj, t in meshes:
        v = obj.vertices
        for i in range(0, len(v), 3):
            x, y, z = v[i], v[i + 1], v[i + 2]
            wx = x * t[0] + y * t[3] + z * t[6] + t[9]
            wy = x * t[1] + y * t[4] + z * t[7] + t[10]
            wz = x * t[2] + y * t[5] + z * t[8] + t[11]
            zmin = min(zmin, wz)
            zmax = max(zmax, wz)
            xmin, xmax = min(xmin, wx), max(xmax, wx)
            ymin, ymax = min(ymin, wy), max(ymax, wy)
    if zmin is math.inf:
        return None

    bottom: set[tuple[float, float]] = set()
    limit = zmin + _BOTTOM_TOLERANCE_MM
    for obj, t in meshes:
        v = obj.vertices
        for i in range(0, len(v), 3):
            x, y, z = v[i], v[i + 1], v[i + 2]
            if x * t[2] + y * t[5] + z * t[8] + t[11] <= limit:
                bottom.add(
                    (
                        round(x * t[0] + y * t[3] + z * t[6] + t[9], 2),
                        round(x * t[1] + y * t[4] + z * t[7] + t[10], 2),
                    )
                )
    return PartFootprint(
        object_id=object_id,
        name=name,
        height=zmax - zmin,
        contact_area=_hull_area(bottom),
        size_x=xmax - xmin,
        size_y=ymax - ymin,
    )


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
