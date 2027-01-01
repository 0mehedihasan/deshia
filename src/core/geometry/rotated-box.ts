import type { ImageSize, NormalizedBox } from '@/types/domain';
import { MIN_NORMALIZED_EXTENT, type NormPoint, type RotatedBoxGeometry } from './types';

/**
 * Rotated-box geometry — a FIRST-CLASS citizen, not an afterthought.
 *
 * Canonical model (see `types.ts`): `{ cx, cy, w, h, angle }`, normalized, with
 * `angle` in degrees, clockwise-positive, pivot at the center, range [0,360).
 * Because `w`/`h` are normalized against different axes, all rotation math runs
 * in PIXEL space (normalized × `ImageSize`) and is converted back, so the stored
 * geometry stays resolution-independent while the math stays isotropic.
 *
 * The SAME functions here are intended for rendering, pointer transforms,
 * hit-testing, validation, persistence and export, so rotation can never be
 * represented inconsistently across modules.
 */

const DEG2RAD = Math.PI / 180;

interface Vec {
  x: number;
  y: number;
}

/** Rotate a vector by `deg` (clockwise-positive, y-down). */
function rotateVec(v: Vec, deg: number): Vec {
  const r = deg * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

/**
 * The four corners in PIXEL space, order [TL, TR, BR, BL] in the box's own
 * (pre-rotation) frame. This ordering is stable and is what resize-handle math
 * and polygon conversion rely on.
 */
export function rotatedBoxCornersPx(g: RotatedBoxGeometry, size: ImageSize): Vec[] {
  const cxPx = g.cx * size.width;
  const cyPx = g.cy * size.height;
  const hw = (g.w * size.width) / 2;
  const hh = (g.h * size.height) / 2;
  const locals: Vec[] = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
  return locals.map((l) => {
    const r = rotateVec(l, g.angle);
    return { x: cxPx + r.x, y: cyPx + r.y };
  });
}

/** The four corners as normalized points, order [TL, TR, BR, BL]. */
export function rotatedBoxCorners(g: RotatedBoxGeometry, size: ImageSize): NormPoint[] {
  if (size.width <= 0 || size.height <= 0) return [];
  return rotatedBoxCornersPx(g, size).map((p) => ({ x: p.x / size.width, y: p.y / size.height }));
}

/** Axis-aligned normalized bounds (the enclosing AABB) of a rotated box. */
export function rotatedBoxBounds(g: RotatedBoxGeometry, size: ImageSize): NormalizedBox {
  const corners = rotatedBoxCorners(g, size);
  if (corners.length === 0) return { xMin: g.cx, yMin: g.cy, xMax: g.cx, yMax: g.cy };
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return {
    xMin: Math.min(...xs),
    yMin: Math.min(...ys),
    xMax: Math.max(...xs),
    yMax: Math.max(...ys),
  };
}

/** Translate a rotated box by a normalized delta. No image size needed. */
export function moveRotatedBox(g: RotatedBoxGeometry, dx: number, dy: number): RotatedBoxGeometry {
  return { ...g, cx: g.cx + dx, cy: g.cy + dy };
}

/** Structural validity: finite fields and non-degenerate extents. */
export function isValidRotatedBox(g: RotatedBoxGeometry): boolean {
  const vals = [g.cx, g.cy, g.w, g.h, g.angle];
  if (!vals.every((n) => Number.isFinite(n))) return false;
  return g.w >= MIN_NORMALIZED_EXTENT && g.h >= MIN_NORMALIZED_EXTENT;
}
