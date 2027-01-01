'use server';

import path from 'node:path';
import { revalidatePath } from 'next/cache';
import { ensureDatabaseReady } from '@/db/bootstrap';
import {
  annotationRepo,
  eventRepo,
  exportJobRepo,
  imageRepo,
  schemaRepo,
  workspaceRepo,
} from '@/db/repositories';
import { exportImage } from '@/core/exporter/submit';
import { exportVideo } from '@/core/exporter/video';
import { annotatedRoot, isDirectory } from '@/core/filesystem/paths';
import { sha256OfFile } from '@/core/scanner/checksum';
import { computeOrphanPaths, removeOrphanOutputs } from '@/core/exporter/cleanup';
import { nextImageToPresent } from '@/core/recovery/detect';
import { analyzeSourceImage } from '@/core/scanner/metadata';
import { rebuildAggregateCoco } from '@/core/exporter/coco-aggregate';
import { getBuiltInSchema, RICKSHAW_SCHEMA } from '@/schemas';
import { migrateFlatToRecursive } from '@/schemas/migrate';
import type { AnnotationSchema } from '@/schemas/types';
import type { RecursiveSchema } from '@/schemas/nodes';
import type { ImageRow, WorkspaceRow } from '@/db/schema';
import type {
  AnnotationObject,
  AnnotationState,
  NormalizedBox,
  RedactionCircle,
  Visibility,
} from '@/types/domain';
import { requireUser } from '@/core/auth/session';

/**
 * Annotation application service — the data-safety-critical path.
 *
 * The UI (client store) hands us a serializable draft payload. We persist it
 * through the repository layer (never raw SQL in the UI) and, for submission,
 * run the strict transaction in .claude/CLAUDE.md §11: an image is marked
 * ANNOTATED only after every output file is written and verified on disk.
 */

export interface DraftPayload {
  imageId: string;
  workspaceId: string;
  classKey: string | null;
  viewKey: string | null;
  componentVisibility: Record<string, Visibility>;
  boxes: Array<{
    componentKey: string;
    box: NormalizedBox;
    visibility: Visibility;
    vehicleInstanceId?: string | null;
  }>;
  /** Independent schema-driven objects (many per image). */
  objects: AnnotationObject[];
  /** Client's last accepted save revision; mismatch means another writer won. */
  expectedRevision?: number;
  /** Circular face/privacy regions to blur into every exported copy. */
  redactions: RedactionCircle[];
}

type Conflict = { conflict?: boolean; state?: AnnotationState };

export type SaveDraftResult =
  | { ok: true; savedAt: number; revision: number }
  | ({ ok: false; error: string } & Conflict);

/** The stored annotation when another writer saved after this client last did. */
function conflictingState(payload: DraftPayload): AnnotationState | null {
  const current = annotationRepo.getAnnotationByImage(payload.imageId);
  return typeof payload.expectedRevision === 'number' &&
    current &&
    current.saveRevision !== payload.expectedRevision
    ? current
    : null;
}

const CONFLICT_MESSAGE = 'This annotation was saved elsewhere. Choose which version to keep.';

function persistDraft(payload: DraftPayload, ws: WorkspaceRow): AnnotationState {
  return annotationRepo.saveDraft({
    imageId: payload.imageId,
    workspaceId: payload.workspaceId,
    schemaId: ws.schemaId,
    schemaVersion: ws.schemaVersion,
    classKey: payload.classKey,
    viewKey: payload.viewKey,
    componentVisibility: payload.componentVisibility,
    boxes: payload.boxes,
    redactions: payload.redactions,
    objects: payload.objects,
  });
}

export async function saveDraftAction(payload: DraftPayload): Promise<SaveDraftResult> {
  try {
    await requireUser();
    ensureDatabaseReady();
    const ws = workspaceRepo.getWorkspace(payload.workspaceId);
    if (!ws) return { ok: false, error: 'Workspace not found.' };
    const newer = conflictingState(payload);
    if (newer) return { ok: false, error: CONFLICT_MESSAGE, conflict: true, state: newer };
    const saved = persistDraft(payload, ws);
    return { ok: true, savedAt: Date.now(), revision: saved.saveRevision };
  } catch (err) {
    // Draft is preserved in memory by the client; surface the failure instead
    // of letting the promise reject (which would freeze the autosave UI).
    return { ok: false, error: (err as Error).message };
  }
}

type ExportMode = 'components' | 'objects';

/**
 * Steps 3–8 for a stored annotation: write and verify the files, then mark the
 * image ANNOTATED. Used by Submit and by "Export all again".
 */
async function exportAndComplete(input: {
  ws: WorkspaceRow;
  image: ImageRow;
  state: AnnotationState;
  schema: AnnotationSchema;
  recursiveSchema: RecursiveSchema;
  mode: ExportMode;
}): Promise<{ ok: true; outputs: string[] } | { ok: false; errors: string[] }> {
  const { ws, image, state } = input;
  // Creating it silently could rebuild the dataset beside a moved or unplugged one.
  if (!(await isDirectory(ws.outputDir))) {
    return {
      ok: false,
      errors: [
        `Output folder not found: ${ws.outputDir}. Your annotations are saved. Choose the folder again in Settings.`,
      ],
    };
  }

  // Shapes were drawn on the imported bytes; exporting others would misplace them.
  try {
    if (image.mediaKind === 'VIDEO') {
      if ((await sha256OfFile(image.originalPath)) !== image.checksum) {
        throw new Error('The source video changed after import.');
      }
    } else await analyzeSourceImage(image.originalPath, image.checksum);
  } catch (err) {
    return {
      ok: false,
      errors: [
        `${(err as Error).message} Your annotations are saved. Put the original file back, or choose the source folder again in Settings.`,
      ],
    };
  }

  // Read BEFORE writing new files: these may be stale copies in another folder.
  const prevExport = exportJobRepo.latestSucceededExportForImage(image.id);
  const job = exportJobRepo.createExportJob({ workspaceId: ws.id, imageId: image.id });

  // 3–6. Filesystem export + verification (no DB mutation inside).
  const result =
    image.mediaKind === 'VIDEO'
      ? await exportVideo({
          outputDir: ws.outputDir,
          video: image,
          objects: state.objects,
          schema: input.recursiveSchema,
        })
      : await exportImage({
          schema: input.schema,
          outputDir: ws.outputDir,
          image,
          state,
          recursiveSchema: input.recursiveSchema,
          mode: input.mode,
        });
  if (!result.ok) {
    exportJobRepo.markExportFailed(job.id, result.errors.join('; '));
    eventRepo.appendEvent({
      imageId: image.id,
      kind: 'EXPORT_FAILED',
      payload: { errors: result.errors },
    });
    return { ok: false, errors: result.errors };
  }
  const outputs = 'relativePaths' in result ? result.relativePaths : result.outputs.relativePaths;

  // 7–8. Only now — files verified on disk — commit the ANNOTATED status.
  try {
    annotationRepo.completeSubmission(image.id, job.id, outputs);
  } catch (err) {
    exportJobRepo.markExportFailed(job.id, (err as Error).message);
    return {
      ok: false,
      errors: [`Files written but DB update failed: ${(err as Error).message}`],
    };
  }

  // Post-commit bookkeeping: a failure here must not turn a good export into an
  // error. Filenames key off datasetIndex, so the same class/view overwrites in
  // place; only a folder change strands old copies. The deletion is audited.
  try {
    const orphans = prevExport ? computeOrphanPaths(prevExport.outputs, outputs) : [];
    const removed = orphans.length > 0 ? await removeOrphanOutputs(ws.outputDir, orphans) : [];
    if (removed.length > 0) {
      // The aggregate was built while the stale per-image file still existed.
      await rebuildAggregateCoco(ws.outputDir);
      eventRepo.appendEvent({ imageId: image.id, kind: 'ORPHANS_REMOVED', payload: { removed } });
    }
    workspaceRepo.touchWorkspace(ws.id);
  } catch {
    // Best effort.
  }
  return { ok: true, outputs };
}

/** Both schema forms: Components mode uses the flat one, Objects mode the recursive one. */
function schemasFor(ws: WorkspaceRow) {
  const schema = getBuiltInSchema(ws.schemaId) ?? RICKSHAW_SCHEMA;
  return {
    schema,
    recursiveSchema: schemaRepo.getDefinition(ws.schemaId) ?? migrateFlatToRecursive(schema),
  };
}

/**
 * Write one finished image's files again from its stored annotation, e.g. after
 * the output folder was lost. Unfinished edits are left for a normal Submit.
 */
export async function reexportImageAction(
  workspaceId: string,
  imageId: string,
): Promise<{ ok: boolean; errors: string[] }> {
  try {
    await requireUser();
    ensureDatabaseReady();
    const ws = workspaceRepo.getWorkspace(workspaceId);
    const image = imageRepo.getImage(imageId);
    const state = annotationRepo.getAnnotationByImage(imageId);
    if (!ws || !image || image.workspaceId !== ws.id || !state) {
      return { ok: false, errors: ['Image not found.'] };
    }
    if (image.status !== 'ANNOTATED') {
      return { ok: false, errors: ['This image has unfinished edits. Submit it instead.'] };
    }
    const objectsDir = path.join(annotatedRoot(''), 'objects', path.sep);
    const previous = exportJobRepo.latestSucceededExportForImage(imageId)?.outputs ?? [];
    const mode = previous.some((p) => path.normalize(p).startsWith(objectsDir))
      ? 'objects'
      : 'components';
    const result = await exportAndComplete({ ws, image, state, ...schemasFor(ws), mode });
    return { ok: result.ok, errors: result.ok ? [] : result.errors };
  } catch (err) {
    return { ok: false, errors: [(err as Error).message] };
  }
}

export type SubmitResult =
  | { ok: true; outputs: string[]; nextImageId: string | null; revision: number }
  /** `revision` is set once the draft was stored, even though the export failed. */
  | ({ ok: false; errors: string[]; revision?: number } & Conflict);

/**
 * Submit an image. Order (strict): persist draft → generate XML → copy RAW →
 * copy annotated (clean) → verify files → mark SUBMITTED + ANNOTATED. Any
 * failure preserves the draft and leaves the image un-annotated for retry.
 */
export async function submitImageAction(
  payload: DraftPayload,
  mode: ExportMode,
): Promise<SubmitResult> {
  let revision: number | undefined;
  try {
    await requireUser();
    ensureDatabaseReady();

    const ws = workspaceRepo.getWorkspace(payload.workspaceId);
    if (!ws) return { ok: false, errors: ['Workspace not found.'] };
    const { schema, recursiveSchema } = schemasFor(ws);
    const image = imageRepo.getImage(payload.imageId);
    if (!image) return { ok: false, errors: ['Image not found.'] };
    const newer = conflictingState(payload);
    if (newer) return { ok: false, errors: [CONFLICT_MESSAGE], conflict: true, state: newer };

    // 1–2. Persist the draft first so nothing is lost even if export fails.
    let state: AnnotationState;
    try {
      state = persistDraft(payload, ws);
      revision = state.saveRevision;
    } catch (err) {
      return { ok: false, errors: [`Could not persist draft: ${(err as Error).message}`] };
    }

    const result = await exportAndComplete({ ws, image, state, schema, recursiveSchema, mode });
    if (!result.ok) return { ok: false, revision, errors: result.errors };

    // The submission already succeeded, so a failure here degrades to "no next".
    let nextImageId: string | null = null;
    try {
      revalidatePath(`/workspace/${payload.workspaceId}`);
      nextImageId = nextImageToPresent(payload.workspaceId)?.image.id ?? null;
    } catch {
      nextImageId = null;
    }
    return { ok: true, outputs: result.outputs, nextImageId, revision: state.saveRevision };
  } catch (err) {
    // Last-resort guard: a server action that rejects makes the client fetch
    // fail ("Load failed") and can wedge the UI. Always resolve with a result.
    return {
      ok: false,
      revision,
      errors: [(err as Error).message || 'Submit failed unexpectedly.'],
    };
  }
}

export async function skipImageAction(
  workspaceId: string,
  imageId: string,
): Promise<{ ok: boolean; nextImageId: string | null; error?: string }> {
  try {
    await requireUser();
    ensureDatabaseReady();
    const image = imageRepo.getImage(imageId);
    if (!image) return { ok: false, nextImageId: null, error: 'Image not found.' };
    // Its exported files are on disk, so calling it skipped would be false.
    if (exportJobRepo.latestSucceededExportForImage(imageId)) {
      return {
        ok: false,
        nextImageId: null,
        error: 'This image is already exported. Submit it again to update the export.',
      };
    }
    imageRepo.setImageStatus(imageId, 'SKIPPED');
    eventRepo.appendEvent({ imageId, kind: 'SKIPPED', payload: {} });
    revalidatePath(`/workspace/${workspaceId}`);
    const next = nextImageToPresent(workspaceId);
    return { ok: true, nextImageId: next?.image.id ?? null };
  } catch (err) {
    return { ok: false, nextImageId: null, error: (err as Error).message };
  }
}
