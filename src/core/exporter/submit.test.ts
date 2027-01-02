import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createObject } from '@/core/annotation/objects';
import { RICKSHAW_SCHEMA } from '@/schemas';
import { createEmptyRecursiveSchema, createLabel, type RecursiveSchema } from '@/schemas/nodes';
import type { AnnotationState } from '@/types/domain';
import { exportImage } from './submit';

const recursiveSchema: RecursiveSchema = {
  ...createEmptyRecursiveSchema('Custom'),
  roots: [createLabel('Car', ['box'], { id: 'car', redactOnExport: true })],
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'deshia-submit-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Submit one object on a 60×40 file, optionally tagged "rotate 90° to display". */
async function submit(orientation: number) {
  const originalPath = path.join(dir, 'photo.jpg');
  // Noise, so that a blurred region measurably differs from the original.
  await sharp({
    create: {
      width: 60,
      height: 40,
      channels: 3,
      background: '#808080',
      noise: { type: 'gaussian', mean: 128, sigma: 60 },
    },
  })
    .withMetadata({ orientation })
    .jpeg()
    .toFile(originalPath);
  const before = await readFile(originalPath);
  const object = createObject({
    id: 'o',
    labelId: 'car',
    labelName: 'Car',
    geometry: { kind: 'box', box: { xMin: 0, yMin: 0, xMax: 0.5, yMax: 0.5 } },
    zOrder: 0,
    now: 1,
  });
  const state = {
    imageId: 'img',
    schemaId: 'custom',
    schemaVersion: 1,
    classKey: null,
    viewKey: null,
    componentVisibility: {},
    boxes: [],
    objects: [object],
    redactions: [],
    saveRevision: 1,
  } as unknown as AnnotationState;
  const result = await exportImage({
    schema: RICKSHAW_SCHEMA,
    recursiveSchema,
    outputDir: dir,
    image: { id: 'img', datasetIndex: 1, originalPath, extension: '.jpg', width: 60, height: 40 },
    state,
    mode: 'objects',
  });
  expect(await readFile(originalPath)).toEqual(before);
  return result;
}

/** The one written file whose path ends with `suffix`. */
const written = (paths: string[], suffix: string) =>
  path.join(dir, paths.find((p) => p.endsWith(suffix))!);

describe('exportImage in Objects mode', () => {
  it('writes upright images and coordinates for a rotated photo', async () => {
    const res = await submit(6);
    if (!res.ok) throw new Error(res.errors.join());
    const image = await sharp(
      written(res.relativePaths, path.join('images', 'annotated_objects_all_001.jpg')),
    ).metadata();
    expect([image.width, image.height]).toEqual([40, 60]);
    const voc = await readFile(written(res.relativePaths, 'annotated_objects_all_001.xml'), 'utf8');
    expect(voc).toContain('<xmax>20</xmax>');
    expect(voc).toContain('<ymax>30</ymax>');
  });

  it('puts the redacted copy in the archive, never the original', async () => {
    const res = await submit(1);
    if (!res.ok) throw new Error(res.errors.join());
    const archive = await readFile(written(res.relativePaths, '_cvat.zip'));
    expect(
      archive.includes(
        await readFile(
          written(res.relativePaths, path.join('images', 'annotated_objects_all_001.jpg')),
        ),
      ),
    ).toBe(true);
    expect(archive.includes(await readFile(path.join(dir, 'photo.jpg')))).toBe(false);
  });
});
