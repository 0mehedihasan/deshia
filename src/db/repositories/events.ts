import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { annotationEvents, type AnnotationEventRow } from '@/db/schema';
import { newId } from './ids';

/**
 * Append-only annotation-event repository. This is the recovery/audit trail —
 * rows are only ever inserted or read, never updated or deleted. Read them in
 * insertion order: some timestamps only have whole seconds.
 */

export function appendEvent(input: {
  imageId: string;
  annotationId?: string | null;
  kind: string;
  payload?: unknown;
}): AnnotationEventRow {
  return db
    .insert(annotationEvents)
    .values({
      id: newId('evt'),
      imageId: input.imageId,
      annotationId: input.annotationId ?? null,
      kind: input.kind,
      payload: JSON.stringify(input.payload ?? {}),
    })
    .returning()
    .get();
}

/** The newest events of one kind, newest first. */
export function listEventsOfKind(
  imageId: string,
  kind: string,
  limit: number,
): AnnotationEventRow[] {
  return db
    .select()
    .from(annotationEvents)
    .where(and(eq(annotationEvents.imageId, imageId), eq(annotationEvents.kind, kind)))
    .orderBy(desc(sql`rowid`))
    .limit(limit)
    .all();
}

export function getEvent(id: string): AnnotationEventRow | undefined {
  return db.select().from(annotationEvents).where(eq(annotationEvents.id, id)).get();
}
