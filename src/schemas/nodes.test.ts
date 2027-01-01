import { describe, expect, it } from 'vitest';
import {
  createEmptyRecursiveSchema,
  createGroup,
  createLabel,
  type SchemaNode,
} from '@/schemas/nodes';
import {
  collectIds,
  findDuplicateIds,
  flattenLabels,
  isAnnotatable,
  nodePath,
} from '@/schemas/traverse';

function sampleForest(): SchemaNode[] {
  // Arbitrary, non-domain hierarchy to prove generality (any depth, any names).
  return [
    createGroup('Vehicle', {
      id: 'g_vehicle',
      children: [
        createGroup('Rickshaw', {
          id: 'g_rickshaw',
          children: [
            createLabel('Body', ['box', 'polygon'], { id: 'l_body' }),
            createLabel('Wheel', ['box'], { id: 'l_wheel', archived: true }),
          ],
        }),
      ],
    }),
    createLabel('Standalone', ['point'], { id: 'l_alone', enabled: false }),
  ];
}

describe('schema node constructors', () => {
  it('creates sensible group/label defaults', () => {
    const g = createGroup('G');
    expect(g.kind).toBe('group');
    expect(g.enabled && g.visible && !g.archived).toBe(true);
    const l = createLabel('L');
    expect(l.kind).toBe('label');
    expect(l.geometryTypes).toEqual(['box']);
    expect(l.attributes).toEqual([]);
  });
  it('starts empty (no domain ontology baked in)', () => {
    expect(createEmptyRecursiveSchema().roots).toHaveLength(0);
  });
});

describe('recursive traversal', () => {
  const roots = sampleForest();
  it('finds breadcrumb paths at any depth', () => {
    expect(nodePath(roots, 'l_body').map((n) => n.id)).toEqual([
      'g_vehicle',
      'g_rickshaw',
      'l_body',
    ]);
  });
  it('flattens annotatable labels, excluding archived/disabled by default', () => {
    expect(flattenLabels(roots).map((n) => n.id)).toEqual(['l_body']);
    expect(
      flattenLabels(roots, { includeArchived: true, includeDisabled: true }).map((n) => n.id),
    ).toEqual(['l_body', 'l_wheel', 'l_alone']);
  });
  it('reports annotatability and detects duplicate ids', () => {
    expect(isAnnotatable(nodePath(roots, 'l_body').at(-1)!)).toBe(true);
    expect(isAnnotatable(nodePath(roots, 'l_wheel').at(-1)!)).toBe(false); // archived
    expect(isAnnotatable(nodePath(roots, 'g_vehicle').at(-1)!)).toBe(false); // group
    expect(collectIds(roots)).toHaveLength(5);
    expect(findDuplicateIds(roots)).toEqual([]);
  });
});
