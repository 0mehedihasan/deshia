import { describe, expect, it } from 'vitest';
import {
  buildObjectLabelMap,
  generateCvatVideoXml,
  generateCvatXmlForObjects,
  nativeObjectProject,
  objectsToBoxes,
} from './object-formats';
import { createObject } from '@/core/annotation/objects';
import { createEmptyRecursiveSchema, createGroup, createLabel } from '@/schemas/nodes';

const size = { width: 1000, height: 500 };

function object(
  id: string,
  labelId: string,
  geometry: Parameters<typeof createObject>[0]['geometry'],
) {
  return createObject({ id, labelId, labelName: labelId, geometry, zOrder: 1, now: 1 });
}

function carSchema() {
  const schema = createEmptyRecursiveSchema('Test');
  schema.roots = [createLabel('Car', ['box', 'polygon'], { id: 'car' })];
  return schema;
}

const box = { kind: 'box' as const, box: { xMin: 0.1, yMin: 0.2, xMax: 0.5, yMax: 0.8 } };

describe('generalized object exporters', () => {
  it('builds a deterministic label map from recursive schema labels', () => {
    const schema = createEmptyRecursiveSchema('Test');
    schema.roots = [
      createLabel('Car', ['box'], { id: 'car' }),
      createLabel('Bus', ['box'], { id: 'bus' }),
    ];
    const map = buildObjectLabelMap(schema);
    expect(map.keys).toEqual(['Car', 'Bus']);
    expect(map.index.get('Bus')).toBe(1);

    // Archiving must not shift later class ids; repeated names use their path.
    schema.roots[0]!.archived = true;
    schema.roots.push(
      createGroup('Side', { children: [createLabel('Bus', ['box'], { id: 'bus2' })] }),
    );
    expect(buildObjectLabelMap(schema).keys).toEqual(['Car', 'Bus', 'Side/Bus']);
  });

  it('converts objects to boxes and reports every loss', () => {
    const objects = [
      object('a', 'car', box),
      object('b', 'car', { kind: 'point', point: { x: 0.5, y: 0.5 } }),
      object('c', 'car', {
        kind: 'polygon',
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 0.1 },
          { x: 0.2, y: 0.2 },
        ],
      }),
    ];
    const result = objectsToBoxes(objects, size);
    expect(result.objects).toHaveLength(2);
    expect(result.losses.map((l) => l.code)).toContain('SKIPPED_SHAPE');
    expect(result.losses.map((l) => l.code)).toContain('AABB_FALLBACK');
  });

  it('writes CVAT XML with geometry, occlusion and z-order', () => {
    const obj = object('a', 'car', {
      kind: 'polygon',
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.1 },
        { x: 0.2, y: 0.2 },
      ],
    });
    obj.occluded = true;
    const xml = generateCvatXmlForObjects({
      fileName: 'annotated_car_all_001.jpg',
      size,
      objects: [obj],
      schema: carSchema(),
    });
    expect(xml).toContain('<polygon label="Car"');
    expect(xml).toContain('occluded="1"');
    expect(xml).toContain('z_order="1"');
  });

  it('writes video tracks that end where the editor ends them', () => {
    const at = (id: string, frame: number, xMin: number, change = {}) => ({
      ...object(id, 'car', { kind: 'box', box: { xMin, yMin: 0.2, xMax: xMin + 0.2, yMax: 0.4 } }),
      trackId: 't1',
      frameNumber: frame,
      ...change,
    });
    const xml = (objects: ReturnType<typeof at>[]) =>
      generateCvatVideoXml({
        fileName: 'a&b.mp4',
        size,
        frameCount: 10,
        objects,
        schema: carSchema(),
      });
    const frames = (text: string) =>
      [
        ...text.matchAll(
          /frame="(\d+)" keyframe="(\d)" outside="(\d)" occluded="0" xtl="([\d.]+)"/g,
        ),
      ].map((m) => m.slice(1).join(' '));

    // Unsorted input: interpolated between keyframes, closed after the last one.
    const moving = xml([at('b', 4, 0.3), at('a', 2, 0.1)]);
    expect(frames(moving)).toEqual([
      '2 1 0 100.00',
      '3 0 0 200.00',
      '4 1 0 300.00',
      '5 1 1 300.00',
    ]);
    expect(moving).toContain('<track id="0" label="Car"');
    expect(moving).toContain('<stop_frame>9</stop_frame>');
    expect(moving).toContain('<source>a&amp;b.mp4</source>');

    // An outside keyframe hides the gap before it too; the last frame needs no closing.
    const gap = xml([
      at('a', 0, 0.1),
      at('b', 4, 0.1, { outside: true }),
      at('c', 9, 0.3, { trackId: null }),
    ]);
    expect(frames(gap)).toEqual(['0 1 0 100.00', '1 1 1 100.00', '9 1 0 300.00']);
    expect(xml([at('a', 0, 0.1, { visible: false })])).not.toContain('<track');
  });

  it('round-trips objects through the native project format', () => {
    const obj = object('a', 'car', box);
    obj.attributes.color = 'red';
    const json = nativeObjectProject({
      schema: carSchema(),
      objects: [obj],
      mediaId: 'img1',
      width: size.width,
      height: size.height,
    });
    const parsed = JSON.parse(json) as {
      objects: Array<{ id: string; attributes: Record<string, string> }>;
    };
    expect(parsed.objects[0]?.id).toBe('a');
    expect(parsed.objects[0]?.attributes.color).toBe('red');
  });
});
