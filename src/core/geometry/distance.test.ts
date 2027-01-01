import { describe, expect, it } from 'vitest';
import type { ImageSize } from '@/types/domain';
import { distanceToSegmentPx } from '@/core/geometry/distance';
import type { NormPoint } from '@/core/geometry/types';

const SIZE: ImageSize = { width: 100, height: 100 };

describe('distance', () => {
  it('distance to a segment clamps to the endpoints', () => {
    const a: NormPoint = { x: 0, y: 0 };
    const b: NormPoint = { x: 0.1, y: 0 }; // 10px long
    expect(distanceToSegmentPx({ x: 0.05, y: 0.05 }, a, b, SIZE)).toBeCloseTo(5, 6);
    expect(distanceToSegmentPx({ x: -0.1, y: 0 }, a, b, SIZE)).toBeCloseTo(10, 6);
  });
});
