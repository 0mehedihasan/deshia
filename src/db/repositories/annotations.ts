import { isDeepStrictEqual } from 'node:util';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import {
  annotationEvents,
  annotations,
  boundingBoxes,
  images,
  type AnnotationRow,
  type BoundingBoxRow,
} from '@/db/schema';
import type {
  AnnotationBox,
  AnnotationObject,
  AnnotationState,
  AnnotationStatus,
  RedactionCircle,
  Visibility,
} from '@/types/domain';
import { clampRedaction } from '@/core/annotation/redaction';
import { markExportSucceeded } from './export-jobs';
import { newId } from './ids';
import { setImageStatus } from './images';
import { getObjectsForImage, writeObjects } from './objects';

/**
 * Annotation repository — the data-safety-critical path.
 *
 * Guarantees (see .claude/CLAUDE.md §2, §6, §11):
 *  - Every mutation is a single transaction (annotation + boxes + audit event).
 *  - `annotation_events` is append-only; history is never destroyed.
 *  - Marking an image ANNOTATED is done ONLY by completeSubmission, after files
 *    are verified — never on a draft save.
 */

export interface DraftInput {
  imageId: string;
  workspaceId: string;
  schemaId: string;
  schemaVersion: number;
  classKey: string | null;
  viewKey: string | null;
  componentVisibility: Record<string, Visibility>;
  boxes: Array<Pick<AnnotationBox, 'componentKey' | 'box' | 'visibility' | 'vehicleInstanceId'>>;
  /** Circular face/privacy regions to blur into exported copies. */
  redactions: RedactionCircle[];
  /** Independent objects, saved in the same transaction. */
  objects: readonly AnnotationObject[];
}

function parseVisibility(json: string): Record<string, Visibility> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, Visibility>;
    }
  } catch {
    /* fall through */
  }
  return {};
}

/**
 * Parse the persisted redactions JSON into a clean, validated array. Any
 * malformed entry is dropped (never throws) so a corrupt column can never lose
 * the rest of an annotation or wedge the workbench.
 */
function parseRedactions(json: string): RedactionCircle[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: RedactionCircle[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const { id, cx, cy, r } = item as Record<string, unknown>;
      if (typeof id !== 'string') continue;
      if (typeof cx !== 'number' || typeof cy !== 'number' || typeof r !== 'number') continue;
      const cleaned = clampRedaction({ id, cx, cy, r });
      if (cleaned) out.push(cleaned);
    }
    return out;
  } catch {
    return [];
  }
}

function rowToState(
  annotation: AnnotationRow,
  boxes: BoundingBoxRow[],
  objects: AnnotationObject[],
): AnnotationState {
  return {
    imageId: annotation.imageId,
    schemaId: annotation.schemaId,
    schemaVersion: annotation.schemaVersion,
    classKey: annotation.classKey,
    viewKey: annotation.viewKey,
    componentVisibility: parseVisibility(annotation.componentVisibility),
    objects,
    redactions: parseRedactions(annotation.redactions),
    status: annotation.status as AnnotationStatus,
    annotationVersion: annotation.annotationVersion,
    saveRevision: annotation.saveRevision,
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt,
    boxes: boxes.map((b) => ({
      id: b.id,
      componentKey: b.componentKey,
      vehicleInstanceId: b.vehicleInstanceId ?? null,
      visibility: b.visibility as Visibility,
      box: { xMin: b.xMin, yMin: b.yMin, xMax: b.xMax, yMax: b.yMax },
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    })),
  };
}

export function getAnnotationByImage(imageId: string): AnnotationState | undefined {
  const annotation = db.select().from(annotations).where(eq(annotations.imageId, imageId)).get();
  if (!annotation) return undefined;
  const boxes = db
    .select()
    .from(boundingBoxes)
    .where(eq(boundingBoxes.annotationId, annotation.id))
    .all();
  return rowToState(annotation, boxes, getObjectsForImage(imageId));
}

/** The user-editable part of an annotation, comparable across a JSON round trip. */
function contentOf(a: DraftInput | AnnotationState): unknown {
  return JSON.parse(
    JSON.stringify({
      schemaId: a.schemaId,
      schemaVersion: a.schemaVersion,
      classKey: a.classKey,
      viewKey: a.viewKey,
      componentVisibility: a.componentVisibility,
      redactions: a.redactions,
      boxes: a.boxes.map((b) => [
        b.componentKey,
        b.vehicleInstanceId ?? null,
        b.visibility,
        b.box.xMin,
        b.box.yMin,
        b.box.xMax,
        b.box.yMax,
      ]),
      objects: [...a.objects].sort((x, y) => (x.id < y.id ? -1 : 1)),
    }),
  );
}

/**
 * Persist a draft atomically: upsert the annotation, replace its boxes, append
 * a DRAFT_SAVED event, and move the image to IN_PROGRESS (never ANNOTATED).
 * An annotated image goes back to IN_PROGRESS too: its export is now out of date.
 * Saving what is already stored changes nothing.
 */
export function saveDraft(input: DraftInput): AnnotationState {
  return db.transaction((tx) => {
    const ts = Date.now();
    const existing = tx
      .select()
      .from(annotations)
      .where(eq(annotations.imageId, input.imageId))
      .get();

    if (existing) {
      const stored = getAnnotationByImage(input.imageId)!;
      if (isDeepStrictEqual(contentOf(stored), contentOf(input))) return stored;
    }

    let annotationId: string;
    if (existing) {
      annotationId = existing.id;
      tx.update(annotations)
        .set({
          classKey: input.classKey,
          viewKey: input.viewKey,
          schemaId: input.schemaId,
          schemaVersion: input.schemaVersion,
          componentVisibility: JSON.stringify(input.componentVisibility),
          redactions: JSON.stringify(input.redactions),
          status: 'DRAFT',
          saveRevision: existing.saveRevision + 1,
          updatedAt: ts,
        })
        .where(eq(annotations.id, annotationId))
        .run();
      tx.delete(boundingBoxes).where(eq(boundingBoxes.annotationId, annotationId)).run();
    } else {
      annotationId = newId('ann');
      tx.insert(annotations)
        .values({
          id: annotationId,
          imageId: input.imageId,
          workspaceId: input.workspaceId,
          classKey: input.classKey,
          viewKey: input.viewKey,
          schemaId: input.schemaId,
          schemaVersion: input.schemaVersion,
          annotationVersion: 1,
          status: 'DRAFT',
          componentVisibility: JSON.stringify(input.componentVisibility),
          redactions: JSON.stringify(input.redactions),
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
    }

    for (const b of input.boxes) {
      tx.insert(boundingBoxes)
        .values({
          id: newId('box'),
          annotationId,
          componentKey: b.componentKey,
          vehicleInstanceId: b.vehicleInstanceId ?? null,
          xMin: b.box.xMin,
          yMin: b.box.yMin,
          xMax: b.box.xMax,
          yMax: b.box.yMax,
          visibility: b.visibility,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
    }

    writeObjects(tx, input);

    // Append-only audit snapshot.
    tx.insert(annotationEvents)
      .values({
        id: newId('evt'),
        imageId: input.imageId,
        annotationId,
        kind: 'DRAFT_SAVED',
        payload: JSON.stringify({
          classKey: input.classKey,
          viewKey: input.viewKey,
          componentVisibility: input.componentVisibility,
          boxes: input.boxes,
          redactions: input.redactions,
        }),
        createdAt: ts,
      })
      .run();

    const img = tx.select().from(images).where(eq(images.id, input.imageId)).get();
    if (img && img.status !== 'ERROR') {
      tx.update(images)
        .set({ status: 'IN_PROGRESS', updatedAt: ts })
        .where(eq(images.id, input.imageId))
        .run();
    }

    const saved = tx.select().from(annotations).where(eq(annotations.id, annotationId)).get()!;
    const boxes = tx
      .select()
      .from(boundingBoxes)
      .where(eq(boundingBoxes.annotationId, annotationId))
      .all();
    return rowToState(saved, boxes, [...input.objects]);
  });
}

/**
 * Record a finished submission in one transaction: annotation SUBMITTED with a
 * bumped version, audit event, image ANNOTATED, export job SUCCEEDED. Call it
 * only after the exported files are verified on disk. Returns false, leaving the
 * image unfinished, when a newer draft than the exported `saveRevision` was stored.
 */
export function completeSubmission(
  imageId: string,
  saveRevision: number,
  exportJobId: string,
  outputs: string[],
): boolean {
  return db.transaction((tx) => {
    const ts = Date.now();
    const annotation = tx.select().from(annotations).where(eq(annotations.imageId, imageId)).get();
    if (!annotation) {
      throw new Error(`No annotation to submit for image ${imageId}`);
    }
    // Same connection, so this and setImageStatus join this transaction.
    markExportSucceeded(exportJobId, outputs);
    if (annotation.saveRevision !== saveRevision) return false;
    tx.update(annotations)
      .set({
        status: 'SUBMITTED',
        annotationVersion: annotation.annotationVersion + 1,
        updatedAt: ts,
      })
      .where(eq(annotations.id, annotation.id))
      .run();
    tx.insert(annotationEvents)
      .values({
        id: newId('evt'),
        imageId,
        annotationId: annotation.id,
        kind: 'SUBMITTED',
        payload: JSON.stringify({ annotationVersion: annotation.annotationVersion + 1 }),
        createdAt: ts,
      })
      .run();
    setImageStatus(imageId, 'ANNOTATED');
    return true;
  });
}
