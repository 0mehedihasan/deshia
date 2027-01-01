import { describe, expect, it } from 'vitest';
import type { ImageSize } from '@/types/domain';
import type { RotatedBoxGeometry } from '@/core/geometry/types';
import { isValidRotatedBox, rotatedBoxBounds } from '@/core/geometry/rotated-box';

const SIZE: ImageSize = { width: 100, height: 100 };
const BOX: RotatedBoxGeometry = {
  kind: 'rotated_box',
  cx: 0.5,
  cy: 0.5,
  w: 0.4,
  h: 0.2,
  angle: 0,
};

describe('rotated-box geometry', () => {
  it('an unrotated box is its own bounds', () => {
    const r = BOX;
    const b = rotatedBoxBounds(r, SIZE);
    expect(b.xMin).toBeCloseTo(0.3, 6);
    expect(b.yMin).toBeCloseTo(0.4, 6);
    expect(b.xMax).toBeCloseTo(0.7, 6);
    expect(b.yMax).toBeCloseTo(0.6, 6);
  });

  it('rotates about the center and swaps extents at 90°', () => {
    const r = { ...BOX, angle: 90 };
    const b = rotatedBoxBounds(r, SIZE);
    expect(b.xMin).toBeCloseTo(0.4, 6);
    expect(b.xMax).toBeCloseTo(0.6, 6);
    expect(b.yMin).toBeCloseTo(0.3, 6);
    expect(b.yMax).toBeCloseTo(0.7, 6);
  });
});

describe('rotated-box validity', () => {
  it('validates structural integrity', () => {
    expect(isValidRotatedBox(BOX)).toBe(true);
    expect(
      isValidRotatedBox({ kind: 'rotated_box', cx: 0.5, cy: 0.5, w: 0, h: 0.2, angle: 0 }),
    ).toBe(false);
  });
});
