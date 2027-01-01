import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnotationStore, type AnnotationDraft } from './annotation';

const blank: AnnotationDraft = {
  imageId: 'img',
  schemaId: 's',
  schemaVersion: 1,
  classKey: null,
  viewKey: null,
  componentVisibility: {},
  boxes: [],
  objects: [],
  redactions: [],
};
const box = { kind: 'box', box: { xMin: 0.8, yMin: 0.8, xMax: 1, yMax: 1 } } as const;
const state = () => useAnnotationStore.getState();
const objects = () => state().draft!.objects;

describe('annotation store', () => {
  beforeEach(() => state().loadDraft(blank));

  it('keeps objects when the class or view changes', () => {
    state().addObject('l', 'Label', box, 0);
    state().setClass('c');
    state().setView('v', { part: 'VISIBLE' });
    expect(objects()).toHaveLength(1);
    expect(state().draft!.componentVisibility).toEqual({ part: 'VISIBLE' });
  });

  it('gives objects drawn at the same moment in two windows different ids', async () => {
    vi.useFakeTimers();
    try {
      const ids = [];
      for (let i = 0; i < 2; i += 1) {
        vi.resetModules();
        const store = (await import('./annotation')).useAnnotationStore.getState();
        store.loadDraft(blank);
        ids.push(store.addObject('l', 'Label', box, 0));
      }
      expect(ids[0]).not.toBe(ids[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies a component visibility to the boxes already drawn for it', () => {
    state().addBox('part', box.box);
    state().addBox('other', box.box);
    state().setVisibility('part', 'NOT_VISIBLE');
    expect(state().draft!.boxes.map((b) => b.visibility)).toEqual(['NOT_VISIBLE', 'VISIBLE']);
  });

  it('removes several objects in one undo step', () => {
    const ids = [state().addObject('l', 'A', box, 0), state().addObject('l', 'B', box, 1)];
    state().removeObjects(ids);
    expect(objects()).toHaveLength(0);
    state().undo();
    expect(objects()).toHaveLength(2);
  });

  it('pastes copies inside the image with distinct stacking order', () => {
    state().addObject('l', 'A', box, 0);
    state().addObject('l', 'B', box, 1);
    state().selectObjects(objects().map((o) => o.id));
    state().duplicateSelected();
    expect(new Set(objects().map((o) => o.zOrder)).size).toBe(4);
    for (const o of objects()) {
      expect(o.geometry.kind === 'box' && o.geometry.box.xMax <= 1).toBe(true);
    }
  });

  it('makes a reset undoable and unsaved', () => {
    state().addObject('l', 'A', box, 0);
    state().replaceDraft(blank);
    expect(objects()).toHaveLength(0);
    expect(state().autosave).toBe('dirty');
    state().undo();
    expect(objects()).toHaveLength(1);
  });
});
