import type { NormalizedBox } from '@/types/domain';
import { MIN_NORMALIZED_EXTENT, type NormPoint } from './types';

// ---- polygons --------------------------------------------------------------

/** Shoelace area in normalized units (fraction of the unit square). */
export function polygonArea(points: readonly NormPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Normalized AABB of a vertex list (shared by polygon/polyline). */
export function vertexBounds(points: readonly NormPoint[]): NormalizedBox {
  if (points.length === 0) return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    xMin: Math.min(...xs),
    yMin: Math.min(...ys),
    xMax: Math.max(...xs),
    yMax: Math.max(...ys),
  };
}

/** Move every vertex by a normalized delta (whole-shape move). */
export function moveVertices(points: readonly NormPoint[], dx: number, dy: number): NormPoint[] {
  return points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** A polygon is valid with >= 3 finite vertices and non-degenerate area. */
export function isValidPolygon(points: readonly NormPoint[]): boolean {
  if (points.length < 3) return false;
  if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  return polygonArea(points) >= MIN_NORMALIZED_EXTENT * MIN_NORMALIZED_EXTENT;
}

/** A polyline is valid with >= 2 finite vertices spanning a non-zero extent. */
export function isValidPolyline(points: readonly NormPoint[]): boolean {
  if (points.length < 2) return false;
  if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  const b = vertexBounds(points);
  return b.xMax - b.xMin >= MIN_NORMALIZED_EXTENT || b.yMax - b.yMin >= MIN_NORMALIZED_EXTENT;
}

/** Degenerate (zero-area) normalized bounds at a point — handy for selection. */
export function pointBounds(point: NormPoint): NormalizedBox {
  return { xMin: point.x, yMin: point.y, xMax: point.x, yMax: point.y };
}

/** A point is valid when both coordinates are finite. */
export function isValidPoint(point: NormPoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}
