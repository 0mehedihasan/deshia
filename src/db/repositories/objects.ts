import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db/client';
import {
  annotationEvents,
  annotationObjects,
  type AnnotationObjectRow,
  type NewAnnotationObjectRow,
} from '@/db/schema';
import { geometryTypeOf, parseGeometry, serializeObjects } from '@/core/annotation/objects';
import type { AnnotationObject } from '@/types/domain';
import { newId } from './ids';

/**
 * Repository for the generalized (many-objects-per-image) annotation model.
 *
 * Draft saves replace the whole object set for one image in a single
 * transaction and append an audit row — the same append-only discipline as the
 * component-box model. Failed transactions leave the previous set intact.
 */

function rowToObject(row: AnnotationObjectRow): AnnotationObject | null {
  let geometry: ReturnType<typeof parseGeometry> = null;
  let attributes: Record<string, string | number | boolean | string[] | null> = {};
  try {
    geometry = parseGeometry(JSON.parse(row.geometryJson));
    const parsedAttributes: unknown = JSON.parse(row.attributesJson);
    if (
      parsedAttributes &&
      typeof parsedAttributes === 'object' &&
      !Array.isArray(parsedAttributes)
    ) {
      attributes = parsedAttributes as typeof attributes;
    }
  } catch {
    // Corrupt rows are skipped rather than crashing the whole annotation view.
    return null;
  }
  if (!geometry) return null;
  return {
    id: row.id,
    labelId: row.labelId,
    labelName: row.labelName,
    geometry,
    attributes,
    occluded: row.occluded,
    zOrder: row.zOrder,
    visible: row.visible,
    locked: row.locked,
    trackId: row.trackId,
    frameNumber: row.frameNumber,
    outside: row.outside,
    source: row.source === 'AI' ? 'AI' : 'MANUAL',
    score: row.score,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Read all objects of one image, in stable stacking order. */
export function getObjectsForImage(imageId: string): AnnotationObject[] {
  const rows = db
    .select()
    .from(annotationObjects)
    .where(eq(annotationObjects.imageId, imageId))
    .orderBy(annotationObjects.zOrder, annotationObjects.id)
    .all();
  return rows.flatMap((row) => {
    const obj = rowToObject(row);
    return obj ? [obj] : [];
  });
}

/** Read objects for multiple images in one query (used by exports/reports). */
export function getObjectsForImages(imageIds: readonly string[]): Map<string, AnnotationObject[]> {
  const result = new Map<string, AnnotationObject[]>();
  if (imageIds.length === 0) return result;
  for (const imageId of imageIds) result.set(imageId, []);
  // SQLite parameter limit is high, but chunk to stay safe for large exports.
  for (let i = 0; i < imageIds.length; i += 200) {
    const chunk = imageIds.slice(i, i + 200);
    const rows = db
      .select()
      .from(annotationObjects)
      .where(inArray(annotationObjects.imageId, chunk))
      .all();
    for (const row of rows) {
      const obj = rowToObject(row);
      if (!obj) continue;
      const list = result.get(row.imageId);
      if (list) list.push(obj);
    }
  }
  return result;
}

/**
 * Replace all objects for one image. Objects are persisted verbatim; validation
 * happens in the domain layer before this call (and again on submit).
 */
export interface SaveObjectsInput {
  imageId: string;
  workspaceId: string;
  schemaId: string;
  schemaVersion: number;
  objects: readonly AnnotationObject[];
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function saveObjects(input: SaveObjectsInput): void {
  db.transaction((tx) => writeObjects(tx, input));
}

/** `saveObjects` inside a caller's transaction, so a draft saves all or nothing. */
export function writeObjects(tx: Tx, input: SaveObjectsInput): void {
  const previous = tx
    .delete(annotationObjects)
    .where(eq(annotationObjects.imageId, input.imageId))
    .run();
  // Nothing before, nothing now: a component-only save adds no empty revision.
  if (previous.changes === 0 && input.objects.length === 0) return;
  for (const obj of input.objects) {
    const row: NewAnnotationObjectRow = {
      id: obj.id,
      imageId: input.imageId,
      workspaceId: input.workspaceId,
      schemaId: input.schemaId,
      schemaVersion: input.schemaVersion,
      labelId: obj.labelId,
      labelName: obj.labelName,
      geometryType: geometryTypeOf(obj.geometry),
      geometryJson: JSON.stringify(obj.geometry),
      attributesJson: JSON.stringify(obj.attributes),
      occluded: obj.occluded,
      zOrder: obj.zOrder,
      visible: obj.visible,
      locked: obj.locked,
      trackId: obj.trackId,
      frameNumber: obj.frameNumber,
      outside: obj.outside,
      source: obj.source,
      score: obj.score,
      createdAt: obj.createdAt,
      updatedAt: obj.updatedAt,
    };
    tx.insert(annotationObjects).values(row).run();
  }
  tx.insert(annotationEvents)
    .values({
      id: newId('evt'),
      imageId: input.imageId,
      annotationId: null,
      kind: 'OBJECTS_SAVED',
      payload: JSON.stringify({
        count: input.objects.length,
        objects: serializeObjects(input.objects),
      }),
    })
    .run();
}
