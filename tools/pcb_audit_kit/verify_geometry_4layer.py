#!/usr/bin/env python3
"""Universal 4-layer PCB geometry, clearance, routing, via, and G5 slot verifier.

Fixes all blind spots from ad-hoc Stage A3 / Stage B scripts:
- Accurate ELLIPSE / OVAL / RECT / POLYGON pad bounding boxes (no square collapse).
- Proper Bottom-side X/Y mirror transform helper (tested in --self-test).
- Optional library silkscreen courtyard expansion margin (default 0.30 mm).
- Bot SMD <-> ANY TH pad clearance check (default 2.50 mm ERROR / 3.00 mm WARN).
- Full Via-in-Pad & Ring-in-Pad checks including TH pads (never skips layer == 12).
- Track-to-Pad (explicitly including NC / empty-net pads), Track-to-Track, Track-to-Via.
- Track angle checks (non-0/45/90 deg, 90 deg bends, free acute forks < 90 deg).
- Single-layer orphan via detection (must connect >= 2 distinct copper layers).
- Isolation band, circular keepout (mounting holes), G5 layer-12 slot lock checks.
- Board-edge pad clearance check and pour narrow-neck heuristic.
- Strict non-zero exit code (1) whenever any ERROR is found.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

MIL2MM = 0.0254
COPPER_LAYERS = {1, 2, 15, 16}

DEFAULT_RULES: dict[str, Any] = {
    "library_silk_expansion_mm": 0.30,
    "pad_to_pad_same_net_min_mm": 0.15,
    "pad_to_pad_diff_net_min_mm": 0.20,
    "courtyard_gap_min_mm": 0.10,
    "bot_smd_to_th_error_mm": 2.50,
    "bot_smd_to_th_warn_mm": 3.00,
    "via_ring_same_net_warn_mm": 0.15,
    "via_ring_diff_net_min_mm": 0.254,
    "via_to_via_center_min_mm": 1.00,
    "track_to_pad_diff_net_min_mm": 0.152,
    "track_to_pad_nc_min_mm": 0.152,
    "track_to_track_diff_net_min_mm": 0.102,
    "track_to_via_diff_net_min_mm": 0.152,
    "board_edge_pad_error_mm": 0.60,
    "board_edge_pad_warn_mm": 1.00,
    "min_slot_count": 0,
    "require_slot_lock": False,
    "non_soldered_th_regex": r"^(MH|SCREW|MTG|H\d+)$",
    "courtyard_ignore_designators": [],
    "board_bounds_mm": None,
    "isolation_bands_mm": [],
    "circular_keepouts_mm": [],
    "check_90_bend_warn": False,
    "check_line_width_vs_pad_warn": True,
    "pour_min_neck_warn_mm": 1.20,
}


def parse_pad_size_mm(pad_spec: Any, unit_scale: float = MIL2MM) -> tuple[float, float, str]:
    """Return (width_mm, height_mm, shape) from EasyEDA pad spec array."""
    if not isinstance(pad_spec, (list, tuple)) or len(pad_spec) < 2:
        return (1.0, 1.0, "UNKNOWN")
    shape = str(pad_spec[0]).upper()
    if shape in ("RECT", "OVAL", "ELLIPSE") and len(pad_spec) >= 3:
        w = float(pad_spec[1]) * unit_scale
        h = float(pad_spec[2]) * unit_scale
        if w <= 0 and h > 0:
            w = h
        if h <= 0 and w > 0:
            h = w
        return (w, h, shape)
    if shape in ("CIRCLE", "NGON") and len(pad_spec) >= 2:
        d = float(pad_spec[1]) * unit_scale
        return (d, d, shape)
    if shape == "POLYGON" and len(pad_spec) >= 2 and isinstance(pad_spec[1], list):
        poly_pts = parse_polygon_source_mm(pad_spec[1], unit_scale=unit_scale)
        if poly_pts:
            xs = [p[0] for p in poly_pts]
            ys = [p[1] for p in poly_pts]
            return (max(xs) - min(xs), max(ys) - min(ys), shape)
    try:
        w = float(pad_spec[1]) * unit_scale
        h = float(pad_spec[2]) * unit_scale if len(pad_spec) >= 3 else w
        return (max(w, 0.2), max(h, 0.2), shape)
    except (TypeError, ValueError):
        return (1.0, 1.0, shape)


def mirror_bottom_local_point(
    lx: float, ly: float, mirror_axis: str = "x"
) -> tuple[float, float]:
    """Mirror a local component-frame point when flipped Top <-> Bottom.

    EasyEDA Pro mirrors footprints horizontally across the local Y axis (lx -> -lx)
    by default when flipping a component from Top (layer=1) to Bottom (layer=2).
    """
    if mirror_axis.lower() == "x":
        return (-lx, ly)
    return (lx, -ly)


def transform_pad_world_mm(
    comp_x: float,
    comp_y: float,
    comp_rot_deg: float,
    lx: float,
    ly: float,
    layer: int,
    pad_rot_rel_deg: float = 0.0,
    mirror_axis: str = "x",
) -> tuple[float, float, float]:
    """Transform local pad coordinates into world coordinates with proper bottom mirror."""
    if layer == 2:
        lx, ly = mirror_bottom_local_point(lx, ly, mirror_axis=mirror_axis)
        pad_rot_rel_deg = -pad_rot_rel_deg
    rad = math.radians(comp_rot_deg)
    ca, sa = math.cos(rad), math.sin(rad)
    wx = comp_x + lx * ca - ly * sa
    wy = comp_y + lx * sa + ly * ca
    return (wx, wy, (comp_rot_deg + pad_rot_rel_deg) % 360.0)


def _rotate_pt(x: float, y: float, ox: float, oy: float, deg: float) -> tuple[float, float]:
    rad = math.radians(deg)
    ca, sa = math.cos(rad), math.sin(rad)
    dx, dy = x - ox, y - oy
    return (ox + dx * ca - dy * sa, oy + dx * sa + dy * ca)


def _sample_cubic_bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int = 4,
) -> list[tuple[float, float]]:
    out = []
    for k in range(1, steps + 1):
        t = k / steps
        mt = 1.0 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        out.append((x, y))
    return out


def parse_polygon_contours_mm(
    poly_obj: Any, unit_scale: float = MIL2MM
) -> list[list[tuple[float, float]]]:
    """Parse EasyEDA ComplexPolygon / Polygon source into list of mm vertex contours."""
    arr = None
    if isinstance(poly_obj, dict):
        for key in ("polygon", "source", "pts", "polygonSource"):
            if key in poly_obj and poly_obj[key] is not None:
                arr = poly_obj[key]
                break
    elif isinstance(poly_obj, (list, tuple)):
        arr = poly_obj

    if not isinstance(arr, (list, tuple)) or not arr:
        return []

    first = arr[0]
    if isinstance(first, (list, tuple)):
        if len(first) == 2 and all(isinstance(v, (int, float)) for v in first):
            return [[(float(p[0]) * unit_scale, float(p[1]) * unit_scale) for p in arr]]
        # Multi-contour ComplexPolygon: preserve ALL contours!
        contours: list[list[tuple[float, float]]] = []
        for sub in arr:
            contours.extend(parse_polygon_contours_mm(sub, unit_scale=unit_scale))
        return contours

    if isinstance(first, str) and first.upper() == "R" and len(arr) >= 5:
        x0 = float(arr[1]) * unit_scale
        y_top = float(arr[2]) * unit_scale
        w = float(arr[3]) * unit_scale
        h = float(arr[4]) * unit_scale
        rot = float(arr[5]) if len(arr) >= 6 and isinstance(arr[5], (int, float)) else 0.0
        corners = [
            (x0, y_top),
            (x0 + w, y_top),
            (x0 + w, y_top - h),
            (x0, y_top - h),
        ]
        if abs(rot) > 1e-6:
            corners = [_rotate_pt(px, py, x0, y_top, rot) for px, py in corners]
        return [corners]

    if isinstance(first, str) and first.upper() == "CIRCLE" and len(arr) >= 4:
        cx = float(arr[1]) * unit_scale
        cy = float(arr[2]) * unit_scale
        r = float(arr[3]) * unit_scale
        return [
            [
                (cx + r * math.cos(2 * math.pi * k / 16), cy + r * math.sin(2 * math.pi * k / 16))
                for k in range(16)
            ]
        ]

    # Parse EasyEDA path commands (L, ARC, CARC, C)
    pts: list[tuple[float, float]] = []
    i = 0
    while i < len(arr):
        tok = arr[i]
        if isinstance(tok, str):
            cmd = tok.upper()
            if cmd == "L" and i + 2 < len(arr):
                pts.append((float(arr[i + 1]) * unit_scale, float(arr[i + 2]) * unit_scale))
                i += 3
                continue
            if cmd == "ARC" and i + 3 < len(arr):
                pts.append((float(arr[i + 2]) * unit_scale, float(arr[i + 3]) * unit_scale))
                i += 4
                continue
            if cmd == "CARC":
                j = i + 1
                nums: list[float] = []
                while j < len(arr) and isinstance(arr[j], (int, float)):
                    nums.append(float(arr[j]))
                    j += 1
                if len(nums) >= 2:
                    pts.append((nums[-2] * unit_scale, nums[-1] * unit_scale))
                i = j
                continue
            if cmd == "C" and i + 6 < len(arr):
                p0 = pts[-1] if pts else (0.0, 0.0)
                c1 = (float(arr[i + 1]) * unit_scale, float(arr[i + 2]) * unit_scale)
                c2 = (float(arr[i + 3]) * unit_scale, float(arr[i + 4]) * unit_scale)
                p3 = (float(arr[i + 5]) * unit_scale, float(arr[i + 6]) * unit_scale)
                pts.extend(_sample_cubic_bezier(p0, c1, c2, p3, steps=4))
                i += 7
                continue
            if cmd == "R" and i + 4 < len(arr):
                x0 = float(arr[i + 1]) * unit_scale
                y_top = float(arr[i + 2]) * unit_scale
                w = float(arr[i + 3]) * unit_scale
                h = float(arr[i + 4]) * unit_scale
                rot = float(arr[i + 5]) if i + 5 < len(arr) and isinstance(arr[i + 5], (int, float)) else 0.0
                corners = [(x0, y_top), (x0 + w, y_top), (x0 + w, y_top - h), (x0, y_top - h)]
                if abs(rot) > 1e-6:
                    corners = [_rotate_pt(px, py, x0, y_top, rot) for px, py in corners]
                pts.extend(corners)
                num_count = 0
                while i + 1 + num_count < len(arr) and num_count < 6 and isinstance(arr[i + 1 + num_count], (int, float)):
                    num_count += 1
                i += 1 + max(4, num_count)
                continue
            i += 1
            continue
        if i + 1 < len(arr) and isinstance(arr[i + 1], (int, float)):
            pts.append((float(tok) * unit_scale, float(arr[i + 1]) * unit_scale))
            i += 2
        else:
            i += 1
    return [pts] if pts else []


def parse_polygon_source_mm(
    poly_obj: Any, unit_scale: float = MIL2MM
) -> list[tuple[float, float]]:
    """Backward-compatible single-contour wrapper."""
    contours = parse_polygon_contours_mm(poly_obj, unit_scale=unit_scale)
    return contours[0] if contours else []


def point_in_poly_tol(
    x: float, y: float, poly: list[tuple[float, float]], tol: float = 0.02
) -> bool:
    if point_in_poly(x, y, poly):
        return True
    n = len(poly)
    if n < 2 or tol <= 0:
        return False
    for i in range(n):
        if point_to_seg_dist(x, y, poly[i][0], poly[i][1], poly[(i + 1) % n][0], poly[(i + 1) % n][1]) <= tol:
            return True
    return False


def point_in_contours(
    x: float, y: float, contours: list[list[tuple[float, float]]], tol: float = 0.02
) -> bool:
    return any(point_in_poly_tol(x, y, c, tol=tol) for c in contours if len(c) >= 3)


def rect_contains(
    outer: tuple[float, float, float, float], inner: tuple[float, float, float, float]
) -> bool:
    return (
        outer[0] <= inner[0]
        and outer[1] <= inner[1]
        and outer[2] >= inner[2]
        and outer[3] >= inner[3]
    )


def tessellate_arc_mm(
    sx: float,
    sy: float,
    ex: float,
    ey: float,
    arc_angle_deg: float,
    steps: int = 8,
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Tessellate a circular arc defined by endpoints and included sweep angle into segments."""
    if abs(arc_angle_deg) < 1e-3:
        return [((sx, sy), (ex, ey))]
    dx, dy = ex - sx, ey - sy
    chord = math.hypot(dx, dy)
    if chord < 1e-6:
        return []
    theta = math.radians(arc_angle_deg)
    sin_half = math.sin(abs(theta) / 2.0)
    if abs(sin_half) < 1e-6:
        return [((sx, sy), (ex, ey))]
    radius = chord / (2.0 * sin_half)
    mx, my = (sx + ex) / 2.0, (sy + ey) / 2.0
    # Distance from chord midpoint to center
    h = math.sqrt(max(0.0, radius * radius - (chord / 2.0) ** 2))
    sign = 1.0 if theta > 0 else -1.0
    if abs(theta) > math.pi:
        sign = -sign
    nx, ny = -dy / chord, dx / chord
    cx, cy = mx + sign * h * nx, my + sign * h * ny
    a0 = math.atan2(sy - cy, sx - cx)
    pts = [(sx, sy)]
    for k in range(1, steps):
        ang = a0 + theta * (k / steps)
        pts.append((cx + radius * math.cos(ang), cy + radius * math.sin(ang)))
    pts.append((ex, ey))
    return [(pts[k], pts[k + 1]) for k in range(len(pts) - 1)]


def estimate_poly_min_neck_mm(pts: list[tuple[float, float]]) -> float:
    """Detect genuine local narrow necks in L/C/arbitrary polygons via interior orthogonal scanlines.

    Skips small 45-deg chamfer/bevel corner tips at the outer bounding-box extrema so chamfered
    large copper pours do not trigger false POUR_NARROW warnings.
    """
    n = len(pts)
    if n < 4:
        return float("inf")
    edges = [(pts[i], pts[(i + 1) % n]) for i in range(n)]
    xs = sorted({round(p[0], 4) for p in pts})
    ys = sorted({round(p[1], 4) for p in pts})
    if len(xs) < 2 or len(ys) < 2:
        return float("inf")
    min_x, max_x = xs[0], xs[-1]
    min_y, max_y = ys[0], ys[-1]

    def _is_chamfer_tip_edge(p1: tuple[float, float], p2: tuple[float, float]) -> bool:
        dx, dy = abs(p2[0] - p1[0]), abs(p2[1] - p1[1])
        length = math.hypot(dx, dy)
        return dx > 1e-4 and dy > 1e-4 and length < 2.0

    def _scan_axis(coords: list[float], c_min: float, c_max: float, horizontal: bool) -> float:
        best = float("inf")
        for k in range(len(coords) - 1):
            lo, hi = coords[k], coords[k + 1]
            span_band = hi - lo
            probe = (lo + hi) / 2.0
            hits: list[tuple[float, tuple[float, float], tuple[float, float]]] = []
            for p1, p2 in edges:
                a1, b1 = (p1[1], p1[0]) if horizontal else (p1[0], p1[1])
                a2, b2 = (p2[1], p2[0]) if horizontal else (p2[0], p2[1])
                if (a1 <= probe < a2) or (a2 <= probe < a1):
                    t = (probe - a1) / ((a2 - a1) or 1e-12)
                    hits.append((b1 + t * (b2 - b1), p1, p2))
            hits.sort(key=lambda h: h[0])
            for m in range(0, len(hits) - 1, 2):
                pos_l, lp1, lp2 = hits[m]
                pos_r, rp1, rp2 = hits[m + 1]
                width = pos_r - pos_l
                if width <= 1e-4:
                    continue
                # Skip tiny triangular corner slices cut by short diagonal chamfers at bbox extrema
                at_extrema = abs(lo - c_min) < 1e-3 or abs(hi - c_max) < 1e-3
                if at_extrema and span_band < 2.0 and (_is_chamfer_tip_edge(lp1, lp2) or _is_chamfer_tip_edge(rp1, rp2)):
                    continue
                if width < best:
                    best = width
        return best

    scan_x = _scan_axis(xs, min_x, max_x, horizontal=False)
    scan_y = _scan_axis(ys, min_y, max_y, horizontal=True)
    return min(scan_x, scan_y)


def poly_bbox(pts: list[tuple[float, float]]) -> tuple[float, float, float, float] | None:
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


def point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    if len(poly) < 3:
        return False
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (
            x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-12) + x1
        ):
            inside = not inside
    return inside


def rect_gap(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> float:
    """Signed Euclidean gap between two AABBs (negative = overlap depth)."""
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    dx = max(bx1 - ax2, ax1 - bx2, 0.0)
    dy = max(by1 - ay2, ay1 - by2, 0.0)
    if dx > 0.0 or dy > 0.0:
        return math.hypot(dx, dy)
    # Overlap: negative minimum penetration
    ox = min(ax2, bx2) - max(ax1, bx1)
    oy = min(ay2, by2) - max(ay1, by1)
    return -min(ox, oy)


def point_to_rect_signed_dist(
    px: float, py: float, r: tuple[float, float, float, float]
) -> float:
    """Signed distance from point to AABB (negative inside)."""
    x1, y1, x2, y2 = r
    dx = max(x1 - px, 0.0, px - x2)
    dy = max(y1 - py, 0.0, py - y2)
    if dx > 0.0 or dy > 0.0:
        return math.hypot(dx, dy)
    return -min(px - x1, x2 - px, py - y1, y2 - py)


def point_to_seg_dist(
    px: float, py: float, x1: float, y1: float, x2: float, y2: float
) -> float:
    vx, vy = x2 - x1, y2 - y1
    l2 = vx * vx + vy * vy
    if l2 <= 1e-12:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * vx + (py - y1) * vy) / l2))
    return math.hypot(px - (x1 + t * vx), py - (y1 + t * vy))


def seg_intersects(
    a1: tuple[float, float],
    a2: tuple[float, float],
    b1: tuple[float, float],
    b2: tuple[float, float],
) -> bool:
    def cross(o: tuple[float, float], p: tuple[float, float], q: tuple[float, float]) -> float:
        return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])

    def on_seg(
        p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]
    ) -> bool:
        return (
            min(p[0], r[0]) - 1e-9 <= q[0] <= max(p[0], r[0]) + 1e-9
            and min(p[1], r[1]) - 1e-9 <= q[1] <= max(p[1], r[1]) + 1e-9
        )

    d1 = cross(a1, a2, b1)
    d2 = cross(a1, a2, b2)
    d3 = cross(b1, b2, a1)
    d4 = cross(b1, b2, a2)
    if (d1 > 0) != (d2 > 0) and (d3 > 0) != (d4 > 0):
        return True
    if abs(d1) < 1e-9 and on_seg(a1, b1, a2):
        return True
    if abs(d2) < 1e-9 and on_seg(a1, b2, a2):
        return True
    if abs(d3) < 1e-9 and on_seg(b1, a1, b2):
        return True
    if abs(d4) < 1e-9 and on_seg(b1, a2, b2):
        return True
    return False


def seg_to_seg_dist(
    a1: tuple[float, float],
    a2: tuple[float, float],
    b1: tuple[float, float],
    b2: tuple[float, float],
) -> float:
    if seg_intersects(a1, a2, b1, b2):
        return 0.0
    return min(
        point_to_seg_dist(a1[0], a1[1], b1[0], b1[1], b2[0], b2[1]),
        point_to_seg_dist(a2[0], a2[1], b1[0], b1[1], b2[0], b2[1]),
        point_to_seg_dist(b1[0], b1[1], a1[0], a1[1], a2[0], a2[1]),
        point_to_seg_dist(b2[0], b2[1], a1[0], a1[1], a2[0], a2[1]),
    )


def seg_to_rect_dist(
    s1: tuple[float, float],
    s2: tuple[float, float],
    r: tuple[float, float, float, float],
) -> float:
    x1, y1, x2, y2 = r
    if (x1 <= s1[0] <= x2 and y1 <= s1[1] <= y2) or (
        x1 <= s2[0] <= x2 and y1 <= s2[1] <= y2
    ):
        return 0.0
    edges = [
        ((x1, y1), (x2, y1)),
        ((x2, y1), (x2, y2)),
        ((x2, y2), (x1, y2)),
        ((x1, y2), (x1, y1)),
    ]
    return min(seg_to_seg_dist(s1, s2, e1, e2) for e1, e2 in edges)


def normalize_snapshot(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize either run_eda_audit.mjs snapshot OR legacy _pcb2_final_live_audit.json."""
    pcb = raw.get("pcb", raw)
    comps_raw = pcb.get("components") or pcb.get("pcbComps") or []
    lines_raw = pcb.get("lines") or []
    arcs_raw = pcb.get("arcs") or []
    vias_raw = pcb.get("vias") or []
    pours_raw = pcb.get("pours") or []
    fills_raw = pcb.get("fills") or []
    regions_raw = pcb.get("regions") or []
    outlines_raw = pcb.get("outlines") or []

    unit_scale = 1.0 if raw.get("units") == "mm" else MIL2MM

    components: list[dict[str, Any]] = []
    pads: list[dict[str, Any]] = []
    for c in comps_raw:
        des = str(c.get("des") or c.get("designator") or "?")
        clayer = int(c.get("layer", 1))
        cx = float(c.get("x", 0.0)) * unit_scale
        cy = float(c.get("y", 0.0)) * unit_scale
        crot = float(c.get("rot", c.get("rotation", 0.0)))
        comp_pads = []
        for p in c.get("pins") or c.get("pads") or []:
            px = float(p.get("x", 0.0)) * unit_scale
            py = float(p.get("y", 0.0)) * unit_scale
            player = int(p.get("layer", clayer))
            pnet = str(p.get("net") or "").strip()
            pnum = str(p.get("num") or p.get("padNumber") or "")
            if "wMm" in p and "hMm" in p:
                pw, ph, pshape = float(p["wMm"]), float(p["hMm"]), str(p.get("shape", "RECT"))
                pad_bbox = None
                pad_poly = None
            else:
                pw, ph, pshape = parse_pad_size_mm(p.get("pad"), unit_scale=unit_scale)
                pad_bbox = None
                pad_poly = None
                if pshape == "POLYGON" and isinstance(p.get("pad"), (list, tuple)) and len(p["pad"]) >= 2:
                    ppts = parse_polygon_source_mm(p["pad"][1], unit_scale=unit_scale)
                    if ppts:
                        pb = poly_bbox(ppts)
                        # Check if polygon coordinates are already in world space (near px, py)
                        if pb and abs((pb[0] + pb[2]) / 2 - px) < 5.0 and abs((pb[1] + pb[3]) / 2 - py) < 5.0:
                            pad_bbox = pb
                            pad_poly = ppts
                            pw, ph = pb[2] - pb[0], pb[3] - pb[1]
            if pad_bbox is not None:
                bw, bh = pw, ph
                bbox = pad_bbox
            else:
                # NOTE: Never read pad[3] as rotation — in EasyEDA RECT format pad[3] is corner roundness!
                pad_rot = float(p.get("rot", 0.0))
                rad = math.radians((crot + pad_rot) % 360.0)
                ca, sa = abs(math.cos(rad)), abs(math.sin(rad))
                bw = pw * ca + ph * sa
                bh = pw * sa + ph * ca
                bbox = (px - bw / 2, py - bh / 2, px + bw / 2, py + bh / 2)
            pad_entry = {
                "des": des,
                "num": pnum,
                "net": pnet,
                "layer": player,
                "is_th": player == 12,
                "x": px,
                "y": py,
                "w": pw,
                "h": ph,
                "bw": bw,
                "bh": bh,
                "shape": pshape,
                "bbox": bbox,
                "poly": pad_poly,
            }
            pads.append(pad_entry)
            comp_pads.append(pad_entry)

        cbbox = None
        if comp_pads:
            cbbox = (
                min(p["bbox"][0] for p in comp_pads),
                min(p["bbox"][1] for p in comp_pads),
                max(p["bbox"][2] for p in comp_pads),
                max(p["bbox"][3] for p in comp_pads),
            )
        components.append(
            {
                "des": des,
                "uid": str(c.get("uid") or c.get("uniqueId") or ""),
                "channel_id": str(c.get("channelId") or ""),
                "layer": clayer,
                "x": cx,
                "y": cy,
                "rot": crot,
                "bbox": cbbox,
                "pads": comp_pads,
            }
        )

    lines = []
    for ln in lines_raw:
        if int(ln.get("layer", 0)) not in COPPER_LAYERS:
            continue
        lines.append(
            {
                "id": str(ln.get("id") or ln.get("primitiveId") or ""),
                "net": str(ln.get("net") or "").strip(),
                "layer": int(ln["layer"]),
                "sx": float(ln["sx"]) * unit_scale,
                "sy": float(ln["sy"]) * unit_scale,
                "ex": float(ln["ex"]) * unit_scale,
                "ey": float(ln["ey"]) * unit_scale,
                "w": float(ln.get("w", ln.get("width", 10.0))) * unit_scale,
                "is_arc": False,
            }
        )
    for idx_a, ar in enumerate(arcs_raw):
        if int(ar.get("layer", 0)) not in COPPER_LAYERS:
            continue
        asx = float(ar["sx"]) * unit_scale
        asy = float(ar["sy"]) * unit_scale
        aex = float(ar["ex"]) * unit_scale
        aey = float(ar["ey"]) * unit_scale
        aw = float(ar.get("w", ar.get("width", 10.0))) * unit_scale
        aang = float(ar.get("arcAngle", 0.0))
        aid = str(ar.get("id") or ar.get("primitiveId") or f"ARC{idx_a}")
        anet = str(ar.get("net") or "").strip()
        alayer = int(ar["layer"])
        for seg_i, (s1, s2) in enumerate(tessellate_arc_mm(asx, asy, aex, aey, aang, steps=8)):
            lines.append(
                {
                    "id": f"{aid}#{seg_i}",
                    "net": anet,
                    "layer": alayer,
                    "sx": s1[0],
                    "sy": s1[1],
                    "ex": s2[0],
                    "ey": s2[1],
                    "w": aw,
                    "is_arc": True,
                }
            )

    vias = []
    for v in vias_raw:
        vias.append(
            {
                "id": str(v.get("id") or v.get("primitiveId") or ""),
                "net": str(v.get("net") or "").strip(),
                "x": float(v["x"]) * unit_scale,
                "y": float(v["y"]) * unit_scale,
                "d": float(v.get("d", v.get("diameter", 24.0))) * unit_scale,
                "hd": float(v.get("hd", v.get("holeDiameter", 12.0))) * unit_scale,
            }
        )

    def convert_poly_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for it in items:
            contours = parse_polygon_contours_mm(it.get("poly") or it.get("polygon"), unit_scale=unit_scale)
            if unit_scale == 1.0 and "ptsMm" in it:
                contours = [[(float(p[0]), float(p[1])) for p in it["ptsMm"]]]
            all_pts = [pt for c in contours for pt in c]
            pts = contours[0] if contours else []
            raw_rt = it.get("ruleTypes") if "ruleTypes" in it else it.get("ruleType")
            rule_types = [int(x) for x in raw_rt] if isinstance(raw_rt, (list, tuple)) and len(raw_rt) > 0 else None
            out.append(
                {
                    "id": str(it.get("id") or it.get("primitiveId") or ""),
                    "net": str(it.get("net") or "").strip(),
                    "layer": int(it.get("layer", 0)),
                    "locked": it.get("locked"),
                    "rule_types": rule_types,
                    "pts": pts,
                    "contours": contours,
                    "bbox": poly_bbox(all_pts),
                }
            )
        return out

    pours = convert_poly_items(pours_raw)
    fills = convert_poly_items(fills_raw)
    regions = convert_poly_items(regions_raw)
    outlines = convert_poly_items(outlines_raw)

    # Infer board bounds if not provided explicitly
    board_bounds = None
    if outlines and outlines[0]["bbox"]:
        xs = [o["bbox"][0] for o in outlines if o["bbox"]]
        ys = [o["bbox"][1] for o in outlines if o["bbox"]]
        x2s = [o["bbox"][2] for o in outlines if o["bbox"]]
        y2s = [o["bbox"][3] for o in outlines if o["bbox"]]
        board_bounds = (min(xs), min(ys), max(x2s), max(y2s))
    elif pours:
        # Approximate from all pours + pads when outline is absent in legacy JSON
        all_boxes = [p["bbox"] for p in pads] + [po["bbox"] for po in pours if po["bbox"]]
        board_bounds = (
            min(b[0] for b in all_boxes) - 0.5,
            min(b[1] for b in all_boxes) - 0.5,
            max(b[2] for b in all_boxes) + 0.5,
            max(b[3] for b in all_boxes) + 0.5,
        )

    return {
        "components": components,
        "pads": pads,
        "lines": lines,
        "vias": vias,
        "pours": pours,
        "fills": fills,
        "regions": regions,
        "outlines": outlines,
        "board_bounds": board_bounds,
    }


def add_finding(
    findings: list[dict[str, Any]],
    severity: str,
    code: str,
    msg: str,
    **extra: Any,
) -> None:
    item = {"severity": severity, "code": code, "message": msg}
    item.update(extra)
    findings.append(item)


def point_to_pad_signed_dist(px: float, py: float, pad: dict[str, Any]) -> float:
    """Exact signed distance to polygon pad when available, else AABB."""
    poly = pad.get("poly")
    if poly and len(poly) >= 3:
        d = min(
            point_to_seg_dist(px, py, poly[i][0], poly[i][1], poly[(i + 1) % len(poly)][0], poly[(i + 1) % len(poly)][1])
            for i in range(len(poly))
        )
        return -d if point_in_poly(px, py, poly) else d
    return point_to_rect_signed_dist(px, py, pad["bbox"])


def seg_to_pad_dist(
    s1: tuple[float, float], s2: tuple[float, float], pad: dict[str, Any]
) -> float:
    """Exact segment-to-polygon distance when polygon pad vertices exist, else AABB."""
    poly = pad.get("poly")
    if poly and len(poly) >= 3:
        if point_in_poly(s1[0], s1[1], poly) or point_in_poly(s2[0], s2[1], poly):
            return 0.0
        n = len(poly)
        return min(seg_to_seg_dist(s1, s2, poly[i], poly[(i + 1) % n]) for i in range(n))
    return seg_to_rect_dist(s1, s2, pad["bbox"])


def check_geometry(
    data: dict[str, Any], rules: dict[str, Any]
) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    comps = data["components"]
    pads = data["pads"]
    lines = data["lines"]
    vias = data["vias"]
    pours = data["pours"]
    fills = data["fills"]
    regions = data["regions"]
    board_bounds = rules.get("board_bounds_mm") or data.get("board_bounds")

    mounting_re = re.compile(str(rules.get("non_soldered_th_regex") or r"^(MH|SCREW|MTG|H\d+)$"), re.I)
    mh_designators: set[str] = set()
    for c in comps:
        cp = c["pads"]
        if len(cp) == 1 and not cp[0]["net"] and mounting_re.match(c["des"]):
            mh_designators.add(c["des"])
    courtyard_ignore = {str(d) for d in (rules.get("courtyard_ignore_designators") or [])}

    # 1. Pad-to-pad & Bot SMD <-> TH pad clearance
    for i in range(len(pads)):
        a = pads[i]
        for j in range(i + 1, len(pads)):
            b = pads[j]
            if a["des"] == b["des"]:
                continue
            gap = rect_gap(a["bbox"], b["bbox"])
            # Bot SMD <-> soldered TH pad check (skip non-soldered mechanical mounting holes!)
            if (a["layer"] == 2 and b["is_th"] and b["des"] not in mh_designators) or (
                b["layer"] == 2 and a["is_th"] and a["des"] not in mh_designators
            ):
                if gap < rules["bot_smd_to_th_error_mm"]:
                    add_finding(
                        findings,
                        "ERROR",
                        "BOT_SMD_TO_TH",
                        f"{a['des']}.{a['num']} <-> {b['des']}.{b['num']} gap {gap:.3f} mm < {rules['bot_smd_to_th_error_mm']:.2f} mm",
                        gapMm=round(gap, 3),
                    )
                elif gap < rules["bot_smd_to_th_warn_mm"]:
                    add_finding(
                        findings,
                        "WARN",
                        "BOT_SMD_TO_TH",
                        f"{a['des']}.{a['num']} <-> {b['des']}.{b['num']} gap {gap:.3f} mm < preferred {rules['bot_smd_to_th_warn_mm']:.2f} mm",
                        gapMm=round(gap, 3),
                    )
            # Same-layer pad-to-pad clearance
            same_layer = a["layer"] == b["layer"] or a["is_th"] or b["is_th"]
            if same_layer:
                same_net = bool(a["net"]) and a["net"] == b["net"]
                limit = (
                    rules["pad_to_pad_same_net_min_mm"]
                    if same_net
                    else rules["pad_to_pad_diff_net_min_mm"]
                )
                if gap < limit:
                    add_finding(
                        findings,
                        "ERROR",
                        "PAD_CLEARANCE",
                        f"{a['des']}.{a['num']}({a['net'] or 'NC'}) <-> {b['des']}.{b['num']}({b['net'] or 'NC'}) gap {gap:.3f} mm < {limit:.3f} mm",
                        gapMm=round(gap, 3),
                    )

    # 2. Expanded courtyard check (proactively catches EasyEDA silkscreen Device-to-Device)
    exp = float(rules["library_silk_expansion_mm"])
    if exp > 0:
        for i in range(len(comps)):
            ca = comps[i]
            if not ca["bbox"] or ca["layer"] not in (1, 2):
                continue
            if ca["des"] in mh_designators or ca["des"] in courtyard_ignore:
                continue
            ba = (
                ca["bbox"][0] - exp,
                ca["bbox"][1] - exp,
                ca["bbox"][2] + exp,
                ca["bbox"][3] + exp,
            )
            for j in range(i + 1, len(comps)):
                cb = comps[j]
                if not cb["bbox"] or cb["layer"] != ca["layer"]:
                    continue
                if cb["des"] in mh_designators or cb["des"] in courtyard_ignore:
                    continue
                # Ignore large module / carrier sockets strictly enclosing child component bboxes
                if rect_contains(ca["bbox"], cb["bbox"]) or rect_contains(cb["bbox"], ca["bbox"]):
                    continue
                bb = (
                    cb["bbox"][0] - exp,
                    cb["bbox"][1] - exp,
                    cb["bbox"][2] + exp,
                    cb["bbox"][3] + exp,
                )
                gap = rect_gap(ba, bb)
                if gap < rules["courtyard_gap_min_mm"]:
                    add_finding(
                        findings,
                        "WARN",
                        "COURTYARD_EXPANSION",
                        f"L{ca['layer']} {ca['des']} <-> {cb['des']} expanded-courtyard gap {gap:.3f} mm < {rules['courtyard_gap_min_mm']:.2f} mm (exp={exp:.2f} mm)",
                        gapMm=round(gap, 3),
                    )

    # 3. Via checks: Via-in-Pad / Ring-in-Pad (including TH pads!) & via-to-via spacing
    for i, v in enumerate(vias):
        r = v["d"] / 2.0
        for p in pads:
            # Through-hole pads share ALL copper layers, SMD pads share their own layer
            # Free 4-layer vias penetrate every copper layer, so check every pad on layer 1/2/12
            dist = point_to_pad_signed_dist(v["x"], v["y"], p)
            ring_gap = dist - r
            same_net = bool(v["net"]) and v["net"] == p["net"]
            if p["is_th"]:
                if ring_gap <= 0.0:
                    add_finding(
                        findings,
                        "ERROR",
                        "VIA_IN_TH_PAD",
                        f"Via {v['id']}({v['net']}) overlaps TH pad {p['des']}.{p['num']}({p['net'] or 'NC'}) by {ring_gap:.3f} mm",
                        gapMm=round(ring_gap, 3),
                    )
                elif not same_net and ring_gap < rules["via_ring_diff_net_min_mm"]:
                    add_finding(
                        findings,
                        "ERROR",
                        "VIA_TO_TH_PAD",
                        f"Via {v['id']}({v['net']}) -> TH {p['des']}.{p['num']}({p['net'] or 'NC'}) gap {ring_gap:.3f} mm < {rules['via_ring_diff_net_min_mm']:.3f} mm",
                        gapMm=round(ring_gap, 3),
                    )
            else:
                if ring_gap <= 0.0:
                    code = "VIA_IN_PAD" if dist <= 0.0 else "RING_IN_PAD"
                    add_finding(
                        findings,
                        "ERROR",
                        code,
                        f"Via {v['id']}({v['net']}) overlaps {p['des']}.{p['num']}({p['net'] or 'NC'}) ring_gap={ring_gap:.3f} mm",
                        gapMm=round(ring_gap, 3),
                    )
                elif not same_net and ring_gap < rules["via_ring_diff_net_min_mm"]:
                    add_finding(
                        findings,
                        "ERROR",
                        "VIA_TO_PAD_DIFF",
                        f"Via {v['id']}({v['net']}) -> {p['des']}.{p['num']}({p['net'] or 'NC'}) ring_gap={ring_gap:.3f} mm < {rules['via_ring_diff_net_min_mm']:.3f} mm",
                        gapMm=round(ring_gap, 3),
                    )
                elif same_net and ring_gap < rules["via_ring_same_net_warn_mm"] - 0.002:
                    add_finding(
                        findings,
                        "WARN",
                        "VIA_SOLDER_BRIDGE_NARROW",
                        f"Via {v['id']}({v['net']}) -> same-net {p['des']}.{p['num']} ring_gap={ring_gap:.3f} mm < {rules['via_ring_same_net_warn_mm']:.2f} mm",
                        gapMm=round(ring_gap, 3),
                    )
        for j in range(i + 1, len(vias)):
            v2 = vias[j]
            cdist = math.hypot(v["x"] - v2["x"], v["y"] - v2["y"])
            if cdist < rules["via_to_via_center_min_mm"]:
                sev = "ERROR" if cdist <= (v["d"] + v2["d"]) / 2.0 else "WARN"
                add_finding(
                    findings,
                    sev,
                    "VIA_SPACING",
                    f"Via {v['id']} <-> {v2['id']} center dist {cdist:.3f} mm < {rules['via_to_via_center_min_mm']:.2f} mm",
                    distMm=round(cdist, 3),
                )

    # 4. Track-to-Pad (explicitly including NC!), Track-to-Via, Track-to-Track
    for idx, ln in enumerate(lines):
        s1, s2 = (ln["sx"], ln["sy"]), (ln["ex"], ln["ey"])
        hw = ln["w"] / 2.0
        # Track angle check (skip tessellated circular arc chords)
        if not ln.get("is_arc"):
            dx, dy = s2[0] - s1[0], s2[1] - s1[1]
            seg_len = math.hypot(dx, dy)
            if seg_len > 0.02:
                ang = math.degrees(math.atan2(abs(dy), abs(dx))) % 90.0
                if not (ang <= 2.0 or abs(ang - 45.0) <= 2.0 or ang >= 88.0):
                    add_finding(
                        findings,
                        "WARN",
                        "TRACK_NON_ORTHO_45",
                        f"Line {ln['id']}({ln['net']}, L{ln['layer']}) angle={ang:.1f} deg len={seg_len:.3f} mm",
                    )
        # Track-to-Pad
        for p in pads:
            if not p["is_th"] and p["layer"] != ln["layer"]:
                continue
            same_net = bool(ln["net"]) and ln["net"] == p["net"]
            if same_net:
                if rules["check_line_width_vs_pad_warn"] and not p["is_th"]:
                    # Check endpoint touching pad center
                    if point_to_rect_signed_dist(s1[0], s1[1], p["bbox"]) <= 0.0 or point_to_rect_signed_dist(s2[0], s2[1], p["bbox"]) <= 0.0:
                        short_edge = min(p["w"], p["h"])
                        if ln["w"] > short_edge + 0.02:
                            add_finding(
                                findings,
                                "WARN",
                                "TRACK_WIDER_THAN_PAD",
                                f"Line {ln['id']}({ln['net']}, w={ln['w']:.3f}) > pad {p['des']}.{p['num']} short edge {short_edge:.3f} mm",
                            )
                continue
            dist = seg_to_pad_dist(s1, s2, p) - hw
            limit = (
                rules["track_to_pad_nc_min_mm"]
                if not p["net"]
                else rules["track_to_pad_diff_net_min_mm"]
            )
            if dist < limit:
                code = "TRACK_TO_NC_PAD" if not p["net"] else "TRACK_TO_PAD_DIFF"
                add_finding(
                    findings,
                    "ERROR",
                    code,
                    f"Line {ln['id']}({ln['net']}, L{ln['layer']}) -> {p['des']}.{p['num']}({p['net'] or 'NC'}) gap={dist:.3f} mm < {limit:.3f} mm",
                    gapMm=round(dist, 3),
                )
        # Track-to-Via (different net)
        for v in vias:
            if bool(ln["net"]) and ln["net"] == v["net"]:
                continue
            dist = point_to_seg_dist(v["x"], v["y"], s1[0], s1[1], s2[0], s2[1]) - hw - v["d"] / 2.0
            if dist < rules["track_to_via_diff_net_min_mm"]:
                add_finding(
                    findings,
                    "ERROR",
                    "TRACK_TO_VIA_DIFF",
                    f"Line {ln['id']}({ln['net']}, L{ln['layer']}) -> Via {v['id']}({v['net']}) gap={dist:.3f} mm < {rules['track_to_via_diff_net_min_mm']:.3f} mm",
                    gapMm=round(dist, 3),
                )
        # Track-to-Track (same layer, different net)
        for j in range(idx + 1, len(lines)):
            ln2 = lines[j]
            if ln2["layer"] != ln["layer"]:
                continue
            if bool(ln["net"]) and ln["net"] == ln2["net"]:
                continue
            dist = seg_to_seg_dist(s1, s2, (ln2["sx"], ln2["sy"]), (ln2["ex"], ln2["ey"])) - hw - ln2["w"] / 2.0
            if dist < rules["track_to_track_diff_net_min_mm"]:
                add_finding(
                    findings,
                    "ERROR",
                    "TRACK_TO_TRACK_DIFF",
                    f"L{ln['layer']} {ln['id']}({ln['net']}) <-> {ln2['id']}({ln2['net']}) gap={dist:.3f} mm < {rules['track_to_track_diff_net_min_mm']:.3f} mm",
                    gapMm=round(dist, 3),
                )

    # 5. Free acute forks (< 90 deg) & optional 90-deg bend warnings on same-net segments
    node_map: dict[tuple[int, str, int, int], list[tuple[float, float, str]]] = {}
    for ln in lines:
        if ln.get("is_arc"):
            continue
        dx, dy = ln["ex"] - ln["sx"], ln["ey"] - ln["sy"]
        slen = math.hypot(dx, dy)
        if slen < 0.05:
            continue
        ux, uy = dx / slen, dy / slen
        k1 = (ln["layer"], ln["net"], round(ln["sx"] * 50), round(ln["sy"] * 50))
        k2 = (ln["layer"], ln["net"], round(ln["ex"] * 50), round(ln["ey"] * 50))
        node_map.setdefault(k1, []).append((ux, uy, ln["id"]))
        node_map.setdefault(k2, []).append((-ux, -uy, ln["id"]))

    for (layer, net, qx, qy), vecs in node_map.items():
        if len(vecs) < 2:
            continue
        nx, ny = qx / 50.0, qy / 50.0
        inside_pad_or_fill = any(
            (p["is_th"] or p["layer"] == layer)
            and p["net"] == net
            and point_to_rect_signed_dist(nx, ny, p["bbox"]) <= 0.05
            for p in pads
        ) or any(
            f["layer"] == layer and f["net"] == net and point_in_contours(nx, ny, f.get("contours") or [], tol=0.02)
            for f in fills
        )
        for i in range(len(vecs)):
            for j in range(i + 1, len(vecs)):
                dot = max(-1.0, min(1.0, vecs[i][0] * vecs[j][0] + vecs[i][1] * vecs[j][1]))
                ang = math.degrees(math.acos(dot))
                if ang < 85.0 and not inside_pad_or_fill:
                    add_finding(
                        findings,
                        "WARN",
                        "ACUTE_TRACE_FORK",
                        f"L{layer} {net} @ ({nx:.2f},{ny:.2f}) mm acute angle {ang:.1f} deg ({vecs[i][2]}/{vecs[j][2]})",
                    )
                elif rules["check_90_bend_warn"] and 88.0 <= ang <= 92.0 and not inside_pad_or_fill:
                    add_finding(
                        findings,
                        "WARN",
                        "BEND_90_DEG",
                        f"L{layer} {net} @ ({nx:.2f},{ny:.2f}) mm 90-deg corner ({vecs[i][2]}/{vecs[j][2]})",
                    )

    # 6. Orphan via check (must touch >= 2 distinct copper layers; subtract Region cutouts & Layer 12 slots!)
    slot_fills_for_cut = [f for f in fills if f["layer"] == 12 and f.get("contours")]
    for v in vias:
        touched: set[int] = set()
        vr = v["d"] / 2.0 + 0.05
        for ln in lines:
            if ln["net"] != v["net"]:
                continue
            d = point_to_seg_dist(v["x"], v["y"], ln["sx"], ln["sy"], ln["ex"], ln["ey"])
            if d <= vr + ln["w"] / 2.0:
                touched.add(ln["layer"])
        for p in pads:
            if p["net"] != v["net"]:
                continue
            d = point_to_pad_signed_dist(v["x"], v["y"], p)
            if d <= vr:
                if p["is_th"]:
                    touched.update(COPPER_LAYERS)
                else:
                    touched.add(p["layer"])
        for po in pours:
            if po["net"] == v["net"] and po["layer"] in COPPER_LAYERS:
                if point_in_contours(v["x"], v["y"], po.get("contours") or [], tol=0.02):
                    cut_out = any(
                        r["layer"] in (po["layer"], 12)
                        and (not r.get("rule_types") or bool(set(r["rule_types"]) & {6, 7, 8}))
                        and point_in_contours(v["x"], v["y"], r.get("contours") or [], tol=0.0)
                        for r in regions
                    ) or any(
                        point_in_contours(v["x"], v["y"], sf.get("contours") or [], tol=0.0)
                        for sf in slot_fills_for_cut
                    )
                    if not cut_out:
                        touched.add(po["layer"])
        for fl in fills:
            if fl["net"] == v["net"] and fl["layer"] in COPPER_LAYERS:
                if point_in_contours(v["x"], v["y"], fl.get("contours") or [], tol=0.02):
                    touched.add(fl["layer"])
        if len(touched) < 2:
            add_finding(
                findings,
                "ERROR",
                "ORPHAN_VIA",
                f"Via {v['id']}({v['net']}) @ ({v['x']:.2f},{v['y']:.2f}) mm connects only {sorted(touched)}",
            )

    # 7. G5 layer-12 physical slot fills check
    slot_fills = [f for f in fills if f["layer"] == 12]
    if len(slot_fills) < int(rules["min_slot_count"]):
        add_finding(
            findings,
            "ERROR",
            "G5_SLOT_MISSING",
            f"Layer 12 MULTI slot fills = {len(slot_fills)} < required {rules['min_slot_count']}",
        )
    if rules["require_slot_lock"]:
        for sf in slot_fills:
            if sf["locked"] is False:
                add_finding(
                    findings,
                    "WARN",
                    "G5_SLOT_UNLOCKED",
                    f"Slot fill {sf['id']} on layer 12 is not locked (primitiveLock=false)",
                )

    # 8. Board-edge pad clearance
    if board_bounds and len(board_bounds) == 4:
        bx1, by1, bx2, by2 = board_bounds
        for p in pads:
            px1, py1, px2, py2 = p["bbox"]
            edge_gap = min(px1 - bx1, bx2 - px2, py1 - by1, by2 - py2)
            if edge_gap < rules["board_edge_pad_error_mm"]:
                add_finding(
                    findings,
                    "WARN" if data["outlines"] == [] else "ERROR",
                    "BOARD_EDGE_PAD",
                    f"{p['des']}.{p['num']} pad edge gap {edge_gap:.3f} mm < {rules['board_edge_pad_error_mm']:.2f} mm",
                    gapMm=round(edge_gap, 3),
                )
            elif edge_gap < rules["board_edge_pad_warn_mm"]:
                add_finding(
                    findings,
                    "WARN",
                    "BOARD_EDGE_PAD",
                    f"{p['des']}.{p['num']} pad edge gap {edge_gap:.3f} mm < {rules['board_edge_pad_warn_mm']:.2f} mm",
                    gapMm=round(edge_gap, 3),
                )

    # 9. Configured isolation bands & circular keepouts (ALL primitive types!)
    def poly_intersects_rect(pts: list[tuple[float, float]], rect: tuple[float, float, float, float]) -> bool:
        if not pts:
            return False
        if any(rect[0] <= px <= rect[2] and rect[1] <= py <= rect[3] for px, py in pts):
            return True
        if any(point_in_poly(rx, ry, pts) for rx, ry in [(rect[0], rect[1]), (rect[2], rect[1]), (rect[2], rect[3]), (rect[0], rect[3])]):
            return True
        n = len(pts)
        return any(seg_to_rect_dist(pts[k], pts[(k + 1) % n], rect) <= 0.0 for k in range(n))

    def poly_intersects_circle(pts: list[tuple[float, float]], cx: float, cy: float, cr: float) -> bool:
        if not pts:
            return False
        if any(math.hypot(px - cx, py - cy) < cr for px, py in pts):
            return True
        if point_in_poly(cx, cy, pts):
            return True
        n = len(pts)
        return any(point_to_seg_dist(cx, cy, pts[k][0], pts[k][1], pts[(k + 1) % n][0], pts[(k + 1) % n][1]) < cr for k in range(n))

    for band in rules.get("isolation_bands_mm") or []:
        x1, x2 = float(band["x1"]), float(band["x2"])
        y1 = float(band.get("y1", -1e6))
        y2 = float(band.get("y2", 1e6))
        bname = band.get("name", "ISO_BAND")
        rect = (x1, y1, x2, y2)
        for v in vias:
            if point_to_rect_signed_dist(v["x"], v["y"], rect) < v["d"] / 2.0:
                add_finding(findings, "ERROR", "ISO_BAND_VIA", f"Via {v['id']} violates {bname}")
        for ln in lines:
            if seg_to_rect_dist((ln["sx"], ln["sy"]), (ln["ex"], ln["ey"]), rect) < ln["w"] / 2.0:
                add_finding(findings, "ERROR", "ISO_BAND_TRACK", f"Line {ln['id']} violates {bname}")
        for p in pads:
            if rect_gap(p["bbox"], rect) < 0.0:
                add_finding(findings, "ERROR", "ISO_BAND_PAD", f"Pad {p['des']}.{p['num']} violates {bname}")
        for po in pours:
            if po["layer"] in COPPER_LAYERS and any(poly_intersects_rect(c, rect) for c in po.get("contours") or []):
                add_finding(findings, "ERROR", "ISO_BAND_POUR", f"Pour {po['id']}({po['net']}, L{po['layer']}) violates {bname}")
        for fl in fills:
            if fl["layer"] in COPPER_LAYERS and any(poly_intersects_rect(c, rect) for c in fl.get("contours") or []):
                add_finding(findings, "ERROR", "ISO_BAND_FILL", f"Fill {fl['id']}({fl['net']}, L{fl['layer']}) violates {bname}")

    for circ in rules.get("circular_keepouts_mm") or []:
        cx, cy, cr = float(circ["cx"]), float(circ["cy"]), float(circ["r"])
        cname = circ.get("name", "KEEPOUT_CIRCLE")
        for v in vias:
            if math.hypot(v["x"] - cx, v["y"] - cy) - v["d"] / 2.0 < cr:
                add_finding(findings, "ERROR", "KEEPOUT_CIRCLE_VIA", f"Via {v['id']} violates {cname}")
        for ln in lines:
            if point_to_seg_dist(cx, cy, ln["sx"], ln["sy"], ln["ex"], ln["ey"]) - ln["w"] / 2.0 < cr:
                add_finding(findings, "ERROR", "KEEPOUT_CIRCLE_TRACK", f"Line {ln['id']} violates {cname}")
        for p in pads:
            if math.hypot(p["x"] - cx, p["y"] - cy) < 0.5 and p["des"] in mh_designators:
                continue
            if point_to_pad_signed_dist(cx, cy, p) < cr:
                add_finding(findings, "ERROR", "KEEPOUT_CIRCLE_PAD", f"Pad {p['des']}.{p['num']} violates {cname}")
        for po in pours:
            if po["layer"] in COPPER_LAYERS and any(poly_intersects_circle(c, cx, cy, cr) for c in po.get("contours") or []):
                add_finding(findings, "ERROR", "KEEPOUT_CIRCLE_POUR", f"Pour {po['id']}({po['net']}, L{po['layer']}) violates {cname}")
        for fl in fills:
            if fl["layer"] in COPPER_LAYERS and any(poly_intersects_circle(c, cx, cy, cr) for c in fl.get("contours") or []):
                add_finding(findings, "ERROR", "KEEPOUT_CIRCLE_FILL", f"Fill {fl['id']}({fl['net']}, L{fl['layer']}) violates {cname}")

    # 10. Pour narrow-neck detector (outer bbox AND local interior scanline neck width!)
    for po in pours:
        if po["bbox"] and len(po["pts"]) >= 4:
            w = po["bbox"][2] - po["bbox"][0]
            h = po["bbox"][3] - po["bbox"][1]
            neck = min(w, h)
            local_neck = estimate_poly_min_neck_mm(po["pts"])
            if local_neck < neck:
                neck = local_neck
            if neck < rules["pour_min_neck_warn_mm"]:
                add_finding(
                    findings,
                    "WARN",
                    "POUR_NARROW",
                    f"Pour {po['id']}({po['net']}, L{po['layer']}) min neck {neck:.2f} mm < {rules['pour_min_neck_warn_mm']:.2f} mm",
                )

    errors = [f for f in findings if f["severity"] == "ERROR"]
    warns = [f for f in findings if f["severity"] == "WARN"]
    return {
        "summary": {
            "components": len(comps),
            "pads": len(pads),
            "lines": len(lines),
            "vias": len(vias),
            "pours": len(pours),
            "fills": len(fills),
            "slotFillsLayer12": len(slot_fills),
            "errors": len(errors),
            "warnings": len(warns),
        },
        "findings": findings,
    }


def run_self_test() -> int:
    """Verify every critical blind spot is caught deterministically."""
    # Test 1: ELLIPSE pad parsing (must NOT collapse to square!)
    ew, eh, eshape = parse_pad_size_mm(["ELLIPSE", 80, 40, 0])
    assert eshape == "ELLIPSE" and abs(ew - 80 * MIL2MM) < 1e-6 and abs(eh - 40 * MIL2MM) < 1e-6, (
        f"ELLIPSE failed: {(ew, eh, eshape)}"
    )

    # Test 2: Bottom mirror flips X coordinate & relative rotation
    wx, wy, wrot = transform_pad_world_mm(10.0, 20.0, 0.0, 1.5, 0.2, layer=2, pad_rot_rel_deg=30.0)
    assert abs(wx - 8.5) < 1e-6 and abs(wy - 20.2) < 1e-6 and abs(wrot - 330.0) < 1e-6, (
        f"Mirror failed: {(wx, wy, wrot)}"
    )

    # Test 3: Rounded RECT pad[3] must NOT be mistaken for rotation!
    rect_snap = {
        "units": "mm",
        "pcb": {
            "components": [
                {
                    "des": "R_ROUND",
                    "layer": 1,
                    "x": 5,
                    "y": 5,
                    "rot": 0,
                    "pads": [
                        {"num": "1", "net": "A", "layer": 1, "x": 5, "y": 5, "pad": ["RECT", 2.0, 1.0, 50]},
                        {"num": "2", "net": "B", "layer": 1, "x": 10, "y": 5, "pad": ["NGON", 1.5, 6]},
                    ],
                }
            ],
            "pours": [
                # C-shaped pour with 0.8 mm local neck inside a 10x10 mm outer bbox
                {
                    "id": "POUR_NECK",
                    "net": "G",
                    "layer": 15,
                    "poly": [0, 0, "L", 10, 0, 10, 10, 0, 10, 0, 6, 9.2, 6, 9.2, 4, 0, 4],
                }
            ],
            "regions": [
                # Keepout cutout covering via at (2, 2)
                {"id": "REG_CUT", "layer": 15, "poly": ["R", 1, 3, 2, 2, 0, 0]}
            ],
            "vias": [
                {"id": "V_CUT", "net": "G", "x": 2, "y": 2, "d": 0.6, "hd": 0.3},
            ],
        },
    }
    rn = normalize_snapshot(rect_snap)
    rp1 = rn["pads"][0]
    rp2 = rn["pads"][1]
    assert abs(rp1["bw"] - 2.0) < 1e-4 and abs(rp1["bh"] - 1.0) < 1e-4, f"Rounded RECT swapped dims: {rp1}"
    assert abs(rp2["bw"] - 1.5) < 1e-4 and abs(rp2["bh"] - 1.5) < 1e-4, f"NGON wrong dims: {rp2}"
    rrep = check_geometry(
        rn,
        {
            **DEFAULT_RULES,
            "isolation_bands_mm": [{"name": "ISO_TEST", "x1": 4.5, "x2": 5.5, "y1": 0, "y2": 10}],
            "circular_keepouts_mm": [{"name": "CIRC_TEST", "cx": 1, "cy": 1, "r": 2.0}],
        },
    )
    rcodes = {f["code"] for f in rrep["findings"]}
    for need in ("ORPHAN_VIA", "POUR_NARROW", "ISO_BAND_PAD", "ISO_BAND_POUR", "KEEPOUT_CIRCLE_POUR"):
        assert need in rcodes, f"Extended self-test missing {need}; got {sorted(rcodes)}"

    # Test 3b: [9] FOLLOW_REGION_RULE must NOT falsely cause ORPHAN_VIA, and 0.5mm 45-deg chamfer must NOT falsely trigger POUR_NARROW
    chamfer_snap = {
        "units": "mm",
        "pcb": {
            "pours": [
                # 10x10 mm pour with a 0.5 mm 45-deg chamfer at top-right corner
                {
                    "id": "POUR_CHAMFER",
                    "net": "G",
                    "layer": 15,
                    "poly": [0, 0, "L", 10, 0, 10, 9.5, 9.5, 10, 0, 10],
                }
            ],
            "regions": [
                # Constraint-only region [9] must NOT cut out the pour
                {"id": "REG_RULE9", "layer": 15, "ruleTypes": [9], "poly": ["R", 1, 3, 2, 2, 0, 0]}
            ],
            "lines": [
                {"id": "L_TOP", "net": "G", "layer": 1, "sx": 2, "sy": 2, "ex": 4, "ey": 2, "w": 0.3}
            ],
            "vias": [
                {"id": "V_RULE9", "net": "G", "x": 2, "y": 2, "d": 0.6, "hd": 0.3},
            ],
        },
    }
    cn = normalize_snapshot(chamfer_snap)
    crep = check_geometry(cn, dict(DEFAULT_RULES))
    ccodes = {f["code"] for f in crep["findings"]}
    assert "ORPHAN_VIA" not in ccodes, f"[9] region falsely caused ORPHAN_VIA: {crep['findings']}"
    assert "POUR_NARROW" not in ccodes, f"0.5mm chamfer falsely caused POUR_NARROW: {crep['findings']}"

    # Test 4: Synthetic PCB with ALL historical traps injected
    synthetic = {
        "units": "mm",
        "pcb": {
            "outlines": [{"id": "OL", "layer": 11, "ptsMm": [(0, 0), (40, 0), (40, 20), (0, 20)]}],
            "components": [
                {
                    "des": "U3",
                    "layer": 1,
                    "x": 10,
                    "y": 10,
                    "rot": 0,
                    "pads": [
                        {"num": "4", "net": "OUT", "layer": 1, "x": 10, "y": 9, "wMm": 0.6, "hMm": 0.6},
                        {"num": "5", "net": "", "layer": 1, "x": 10, "y": 10, "wMm": 0.6, "hMm": 0.6},
                        {"num": "6", "net": "OUT", "layer": 1, "x": 10, "y": 11, "wMm": 0.6, "hMm": 0.6},
                    ],
                },
                {
                    "des": "H1",
                    "layer": 1,
                    "x": 30,
                    "y": 10,
                    "rot": 0,
                    "pads": [
                        {"num": "1", "net": "G", "layer": 12, "x": 30, "y": 10, "wMm": 1.6, "hMm": 1.6},
                    ],
                },
                {
                    "des": "R7",
                    "layer": 2,
                    "x": 28,
                    "y": 10,
                    "rot": 0,
                    "pads": [
                        {"num": "1", "net": "G", "layer": 2, "x": 28.4, "y": 10, "wMm": 1.0, "hMm": 1.2},
                    ],
                },
            ],
            "lines": [
                # Trap A: Track directly crosses NC pad U3.5
                {"id": "L_NC", "net": "OUT", "layer": 1, "sx": 10, "sy": 9, "ex": 10, "ey": 11, "w": 0.6},
                # Trap B: GND_PRI track collides with VIN_PRI via
                {"id": "L_SHORT", "net": "GND_PRI", "layer": 2, "sx": 15, "sy": 5, "ex": 22, "ey": 5, "w": 0.6},
            ],
            "vias": [
                # Trap C: VIN_PRI via hit by L_SHORT and orphan (only 1 layer)
                {"id": "V_HIT", "net": "VIN_PRI", "x": 18, "y": 5.2, "d": 0.6, "hd": 0.3},
                # Trap D: Ring-in-Pad into TH pad H1.1
                {"id": "V_TH", "net": "G", "x": 30.9, "y": 10, "d": 0.6, "hd": 0.3},
            ],
            "pours": [],
            # Trap E: Missing Layer 12 slot fill (G5)
            "fills": [],
            "regions": [],
        },
    }
    norm = normalize_snapshot(synthetic)
    report = check_geometry(norm, {**DEFAULT_RULES, "min_slot_count": 1})
    codes = {f["code"] for f in report["findings"]}
    required_codes = {
        "TRACK_TO_NC_PAD",
        "TRACK_TO_VIA_DIFF",
        "VIA_IN_TH_PAD",
        "BOT_SMD_TO_TH",
        "G5_SLOT_MISSING",
        "ORPHAN_VIA",
    }
    missing = required_codes - codes
    if missing:
        print(f"SELF-TEST FAILED: missing expected codes {sorted(missing)}; got {sorted(codes)}")
        return 1
    print("SELF-TEST PASS: all 6 historical traps + ELLIPSE + bottom mirror + rounded RECT + NGON + mm scale + region cutout + local pour neck + full isolation/keepout caught!")
    print(json.dumps(report["summary"], indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Universal 4-layer PCB geometry verifier")
    parser.add_argument("--snapshot", help="Path to PCB JSON snapshot")
    parser.add_argument("--rules", help="Optional JSON rules override file")
    parser.add_argument("--json-out", help="Optional path to write full JSON report")
    parser.add_argument("--self-test", action="store_true", help="Run built-in trap self-tests")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    if not args.snapshot:
        parser.error("--snapshot is required unless --self-test is given")

    raw = json.loads(Path(args.snapshot).read_text(encoding="utf-8"))
    rules = dict(DEFAULT_RULES)
    if args.rules:
        rules.update(json.loads(Path(args.rules).read_text(encoding="utf-8")))

    norm = normalize_snapshot(raw)
    report = check_geometry(norm, rules)

    print("=== 4-Layer PCB Geometry Audit Summary ===")
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
    for f in report["findings"][:40]:
        print(f"[{f['severity']}] {f['code']}: {f['message']}")
    if len(report["findings"]) > 40:
        print(f"... ({len(report['findings']) - 40} more findings omitted; use --json-out)")

    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return 1 if report["summary"]["errors"] > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
