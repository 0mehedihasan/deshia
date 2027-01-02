import type { AttributeDef } from '@/schemas/attributes';
import { describe, expect, it } from 'vitest';
import {
  importCoco,
  importCvat,
  importNativeProject,
  importVoc,
  importYolo,
  resolveLabel,
  toAnnotationObject,
  typedAttributes,
} from './import-annotations';
import { createObject, serializeObjects } from '@/core/annotation/objects';
import { generateCvatXmlForObjects } from '@/core/exporter/object-formats';
import { generateVocXml } from '@/core/exporter/voc';
import { cuboidFromBox } from '@/core/geometry/extended-shapes';
import { GEOMETRY_KINDS, type Geometry } from '@/core/geometry/types';
import { createEmptyRecursiveSchema, createLabel } from '@/schemas/nodes';

const size = { width: 1000, height: 500 };

describe('annotation importers', () => {
  it('imports YOLO boxes in normalized coordinates', () => {
    const items = importYolo('0 0.5 0.5 0.2 0.4\n1 0.25 0.25 0.1 0.1\n', ['car', 'bus']);
    expect(items).toHaveLength(2);
    expect(items[0]?.labelRef).toBe('car');
    expect(items[0]?.geometry).toEqual({
      kind: 'box',
      box: { xMin: 0.4, yMin: 0.3, xMax: 0.6, yMax: 0.7 },
    });
  });

  it('imports COCO boxes and polygon segmentation', () => {
    const json = JSON.stringify({
      categories: [{ id: 1, name: 'car' }],
      annotations: [
        {
          category_id: 1,
          bbox: [100, 100, 200, 100],
          segmentation: [[100, 100, 300, 100, 300, 200]],
          attributes: { color: 'red' },
        },
      ],
    });
    const items = importCoco(json, size);
    expect(items[0]?.geometry.kind).toBe('polygon');
    expect(items[0]?.attributes.color).toBe('red');
  });

  it('imports Pascal VOC XML with occlusion', () => {
    const xml = `<annotation><object><name>car</name><occluded>1</occluded><bndbox><xmin>101</xmin><ymin>51</ymin><xmax>300</xmax><ymax>250</ymax></bndbox></object></annotation>`;
    const items = importVoc(xml, size);
    expect(items).toHaveLength(1);
    expect(items[0]?.occluded).toBe(true);
    expect(items[0]?.geometry).toEqual({
      kind: 'box',
      box: { xMin: 0.1, yMin: 0.1, xMax: 0.3, yMax: 0.5 },
    });
  });

  it('round-trips our own Pascal VOC boxes, down to one pixel', () => {
    const boxes = [
      { xMin: 0, yMin: 0, xMax: 1, yMax: 1 },
      { xMin: 0.1, yMin: 0.2, xMax: 0.101, yMax: 0.202 },
    ];
    const xml = generateVocXml({
      folder: '',
      filename: '',
      path: '',
      size,
      objects: boxes.map((b) => ({ name: 'car', box: b })),
    });
    expect(importVoc(xml, size).map((o) => o.geometry)).toEqual(
      boxes.map((b) => ({ kind: 'box', box: b })),
    );
  });

  it('round-trips every geometry kind through CVAT 1.1 XML', () => {
    const schema = createEmptyRecursiveSchema('Test');
    schema.roots = [createLabel('A & "B"', [...GEOMETRY_KINDS], { id: 'lbl' })];
    const p = (x: number, y: number) => ({ x, y });
    const geometries: Geometry[] = [
      box(),
      { kind: 'rotated_box', cx: 0.5, cy: 0.5, w: 0.2, h: 0.1, angle: 30 },
      { kind: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.1, angle: 15 },
      { kind: 'polygon', points: [p(0, 0), p(0.1, 0), p(0.1, 0.2)] },
      { kind: 'polyline', points: [p(0, 0), p(0.1, 0.2)] },
      { kind: 'point', point: p(0.4, 0.4) },
      { kind: 'points', points: [p(0.1, 0.1), p(0.2, 0.2)] },
      cuboidFromBox(0.1, 0.3, 0.5, 0.7),
    ];
    const objects = geometries.map((geometry, i) => ({
      ...createObject({ id: `o${i}`, labelId: 'lbl', labelName: 'x', geometry, zOrder: i }),
      occluded: true,
      attributes: { note: '<1>' },
    }));
    const items = importCvat(
      generateCvatXmlForObjects({ fileName: 'a.jpg', size, objects, schema }),
      size,
    );
    expect(items).toHaveLength(geometries.length);
    items.forEach((item, i) => {
      const got = JSON.stringify(item.geometry, (_k, v: unknown) =>
        typeof v === 'number' ? Math.round(v * 1000) / 1000 : v,
      );
      const want = JSON.stringify(geometries[i], (_k, v: unknown) =>
        typeof v === 'number' ? Math.round(v * 1000) / 1000 : v,
      );
      expect(JSON.parse(got)).toEqual(JSON.parse(want));
      expect(item).toMatchObject({
        labelRef: 'A & "B"',
        occluded: true,
        attributes: { note: '<1>' },
      });
    });
  });

  it('round-trips the native project format and resolves labels', () => {
    const original = createObject({
      id: 'a',
      labelId: 'car',
      labelName: 'Car',
      geometry: box(),
      zOrder: 0,
      now: 1,
    });
    const project = JSON.stringify({
      format: 'deshia-object-project',
      version: 1,
      objects: [original],
    });
    const restored = importNativeProject(project);
    expect(restored[0]?.id).toBe('a');
    expect(resolveLabel('Car', [{ id: 'car', name: 'Car' }])).toBe('car');
    expect(resolveLabel('unknown', [{ id: 'car', name: 'Car' }])).toBeNull();
    const made = toAnnotationObject(
      { labelRef: 'car', geometry: box(), attributes: {}, occluded: true, trackId: 't1' },
      'car',
      'Car',
      'new',
      3,
    );
    expect(made.occluded).toBe(true);
    expect(made.trackId).toBe('t1');
    expect(serializeObjects([made])).toContain('"id":"new"');
  });

  it('gives text attributes the type the schema declares', () => {
    const def = (key: string, type: AttributeDef['type']): AttributeDef => ({
      id: key,
      key,
      label: key,
      type,
    });
    expect(
      typedAttributes(
        [def('n', 'integer'), def('b', 'boolean'), def('m', 'multi_choice'), def('t', 'text')],
        { n: '4', b: 'false', m: 'x, y', t: '5' },
      ),
    ).toEqual({ n: 4, b: false, m: ['x', 'y'], t: '5' });
  });
});

function box() {
  return { kind: 'box' as const, box: { xMin: 0, yMin: 0, xMax: 0.5, yMax: 0.5 } };
}
