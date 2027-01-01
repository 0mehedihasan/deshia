import { describe, expect, it } from 'vitest';
import type { AnnotationDraft } from '@/stores/annotation';
import { draftDiffers } from './browser-drafts';

const draft: AnnotationDraft = {
  imageId: 'img',
  schemaId: 's',
  schemaVersion: 1,
  classKey: 'c',
  viewKey: null,
  componentVisibility: {},
  boxes: [],
  objects: [],
  redactions: [],
};

describe('draftDiffers', () => {
  it('offers recovery only when the content changed', () => {
    expect(draftDiffers({ ...draft }, draft)).toBe(false);
    expect(draftDiffers({ ...draft, classKey: 'other' }, draft)).toBe(true);
    expect(
      draftDiffers({ ...draft, redactions: [{ id: 'r', cx: 0.5, cy: 0.5, r: 0.1 }] }, draft),
    ).toBe(true);
  });
});
