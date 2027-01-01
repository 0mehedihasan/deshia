import { describe, expect, it } from 'vitest';
import {
  isValidPolygon,
  isValidPolyline,
  isValidPoint,
  moveVertices,
  polygonArea,
  vertexBounds,
} from '@/core/geometry/shapes';
import type { NormPoint } from '@/core/geometry/types';

const SQUARE: NormPoint[] = [
  { x: 0, y: 0 },
  { x: 0.5, y: 0 },
  { x: 0.5, y: 0.5 },
  { x: 0, y: 0.5 },
];

describe('polygon math', () => {
  it('computes shoelace area', () => {
    expect(polygonArea(SQUARE)).toBeCloseTo(0.25, 6);
  });

  it('rejects degenerate polygons', () => {
    expect(isValidPolygon(SQUARE)).toBe(true);
    expect(
      isValidPolygon([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ]),
    ).toBe(false);
    expect(
      isValidPolygon([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ]),
    ).toBe(false);
  });
});

describe('vertex editing', () => {
  it('moves every vertex', () => {
    expect(moveVertices(SQUARE, 0.1, 0.1)[0]!.x).toBeCloseTo(0.1, 6);
  });
  it('bounds enclose all vertices', () => {
    const b = vertexBounds(SQUARE);
    expect(b.xMin).toBe(0);
    expect(b.xMax).toBe(0.5);
  });
});

describe('polyline + point', () => {
  const line: NormPoint[] = [
    { x: 0, y: 0 },
    { x: 0.3, y: 0.4 },
  ];
  it('needs at least two points in a polyline', () => {
    expect(isValidPolyline(line)).toBe(true);
    expect(isValidPolyline([{ x: 0.2, y: 0.2 }])).toBe(false);
  });
  it('accepts only finite points', () => {
    expect(isValidPoint({ x: 0.1, y: 0.2 })).toBe(true);
    expect(isValidPoint({ x: NaN, y: 0 })).toBe(false);
  });
});
