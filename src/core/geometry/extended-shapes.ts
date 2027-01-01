import type { ImageSize, NormalizedBox } from '@/types/domain';
import {
  MIN_NORMALIZED_EXTENT,
  type CuboidGeometry,
  type EllipseGeometry,
  type PointsGeometry,
} from './types';
import { moveVertices, vertexBounds } from './shapes';

/**
 * Pure helpers for the geometry kinds added for CVAT parity: POINTS, ELLIPSE
 * and the 2D-projected CUBOID. Coordinates stay normalized; all distance math
 * that must be isotropic runs in pixel space, exactly like rotated boxes.
 */

// ---- points (keypoint group) ------------------------------------------------

/** A POINTS group is valid with at least one finite keypoint. */
export function isValidPoints(pointsGeometry: PointsGeometry): boolean {
  return (
    pointsGeometry.points.length >= 1 &&
    pointsGeometry.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  );
}

/** Move every keypoint by a normalized delta. */
export function movePoints(g: PointsGeometry, dx: number, dy: number): PointsGeometry {
  return { kind: 'points', points: moveVertices(g.points, dx, dy) };
}

// ---- ellipse ----------------------------------------------------------------

/** Ellipse validity: finite center, positive radii, angle in [0,360). */
export function isValidEllipse(g: EllipseGeometry): boolean {
  return (
    Number.isFinite(g.cx) &&
    Number.isFinite(g.cy) &&
    Number.isFinite(g.rx) &&
    Number.isFinite(g.ry) &&
    Number.isFinite(g.angle) &&
    g.cx >= 0 &&
    g.cx <= 1 &&
    g.cy >= 0 &&
    g.cy <= 1 &&
    g.rx >= MIN_NORMALIZED_EXTENT &&
    g.ry >= MIN_NORMALIZED_EXTENT
  );
}

/** Axis-aligned bounds of an ellipse (rotation expanded conservatively). */
export function ellipseBounds(g: EllipseGeometry, size: ImageSize): NormalizedBox {
  const angle = ((g.angle % 360) + 360) % 360;
  const rad = (angle * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  // The rotation happens in pixels, so the radii must be scaled before mixing axes.
  const rx = g.rx * size.width;
  const ry = g.ry * size.height;
  const halfW = Math.hypot(rx * c, ry * s) / size.width;
  const halfH = Math.hypot(rx * s, ry * c) / size.height;
  return {
    xMin: g.cx - halfW,
    yMin: g.cy - halfH,
    xMax: g.cx + halfW,
    yMax: g.cy + halfH,
  };
}

/** Move an ellipse by a normalized delta. */
export function moveEllipse(g: EllipseGeometry, dx: number, dy: number): EllipseGeometry {
  return { ...g, cx: g.cx + dx, cy: g.cy + dy };
}

// ---- cuboid (2D-projected) --------------------------------------------------

/** CVAT cuboids have exactly eight corners. */
export const CUBOID_CORNER_COUNT = 8;

/** Front face 0..3, back face 4..7 (matching corners joined by depth edges). */
export const CUBOID_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

/** A cuboid is valid with eight finite, non-coincident corners. */
export function isValidCuboid(g: CuboidGeometry): boolean {
  const p = g.points;
  if (p.length !== CUBOID_CORNER_COUNT) return false;
  if (!p.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))) return false;
  const b = vertexBounds(p);
  return b.xMax - b.xMin >= MIN_NORMALIZED_EXTENT || b.yMax - b.yMin >= MIN_NORMALIZED_EXTENT;
}

/** Move every cuboid corner by a normalized delta. */
export function moveCuboid(g: CuboidGeometry, dx: number, dy: number): CuboidGeometry {
  return { kind: 'cuboid', points: moveVertices(g.points, dx, dy) };
}

/** Build the 8-corner cuboid from a rectangle and a depth fraction of its size. */
export function cuboidFromBox(
  xMin: number,
  yMin: number,
  xMax: number,
  yMax: number,
  depth = 0.28,
): CuboidGeometry {
  const dx = (xMax - xMin) * depth;
  const dy = (yMax - yMin) * depth;
  return {
    kind: 'cuboid',
    points: [
      { x: xMin, y: yMin },
      { x: xMax, y: yMin },
      { x: xMax, y: yMax },
      { x: xMin, y: yMax },
      { x: xMin + dx, y: yMin - dy },
      { x: xMax + dx, y: yMin - dy },
      { x: xMax + dx, y: yMax - dy },
      { x: xMin + dx, y: yMax - dy },
    ],
  };
}
