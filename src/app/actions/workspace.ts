'use server';

import { access, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { revalidatePath } from 'next/cache';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { exportJobRepo, imageRepo, workspaceRepo } from '@/db/repositories';
import { getBuiltInSchema, RICKSHAW_SCHEMA } from '@/schemas';
import { ensureWorkspaceOutputScaffold } from '@/core/exporter/output-tree';
import { isDirectory, isInside, outputRoot } from '@/core/filesystem/paths';
import { scanDirectory } from '@/core/scanner/scan';
import { requireUser } from '@/core/auth/session';
import { DELETE_CONFIRM_WORD } from './workspace-constants';

/** Returns an error string when multi-user mode has no valid session. */
async function authError(): Promise<string | null> {
  try {
    await requireUser();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * Workspace application service (server actions).
 *
 * Orchestrates workspace creation and listing. Validation of the source/output
 * directories happens here (the UI never touches the filesystem directly);
 * persistence goes through the repository layer only.
 */

export interface CreateWorkspaceFormInput {
  name: string;
  sourceDir: string;
  outputDir: string;
  schemaId?: string;
}

export type CreateWorkspaceResult =
  | { ok: true; workspaceId: string }
  | { ok: false; error: string };

/**
 * Why these two folders cannot be used together, or null when they can. A folder
 * the user is not changing (`keep`) may be missing, so each can be fixed alone.
 */
async function folderError(
  sourceDir: string,
  outputDir: string,
  keep: { source?: boolean; output?: boolean } = {},
): Promise<string | null> {
  if (!path.isAbsolute(sourceDir) || !path.isAbsolute(outputDir)) {
    return 'Use full folder paths, starting from the root.';
  }
  if (!keep.source && !(await isDirectory(sourceDir))) {
    return `Source folder does not exist or is not a directory:\n${sourceDir}`;
  }
  if (!keep.output && !(await isDirectory(outputDir))) {
    return `Output folder does not exist or is not a directory:\n${outputDir}`;
  }
  const [source, output] = await Promise.all(
    [sourceDir, outputDir].map((dir) => realpath(dir).catch(() => path.resolve(dir))),
  );
  return isInside(source!, output!)
    ? 'The output folder must be outside the source folder (source is read-only).'
    : null;
}

async function belongsToWorkspace(outputDir: string, exceptId?: string): Promise<boolean> {
  const real = await realpath(outputDir);
  for (const ws of workspaceRepo.listWorkspaces()) {
    if (ws.id === exceptId) continue;
    if ((await realpath(ws.outputDir).catch(() => ws.outputDir)) === real) return true;
  }
  return false;
}

async function holdsExports(outputDir: string): Promise<boolean> {
  const real = await realpath(outputDir);
  const entries = await readdir(outputRoot(real), { recursive: true, withFileTypes: true }).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    },
  );
  return entries.some((e) => e.isFile() && !e.name.startsWith('.'));
}

export async function createWorkspaceAction(
  input: CreateWorkspaceFormInput,
): Promise<CreateWorkspaceResult> {
  const denied = await authError();
  if (denied) return { ok: false, error: denied };
  ensureDatabaseReady();

  const name = input.name.trim();
  const sourceDir = input.sourceDir.trim();
  const outputDir = input.outputDir.trim();

  if (!name) return { ok: false, error: 'Workspace name is required.' };
  if (!sourceDir) return { ok: false, error: 'A source image folder is required.' };
  if (!outputDir) return { ok: false, error: 'An output folder is required.' };

  const unusable = await folderError(sourceDir, outputDir);
  if (unusable) return { ok: false, error: unusable };

  // Export names repeat in every workspace, so a shared folder would overwrite files.
  try {
    if ((await belongsToWorkspace(outputDir)) || (await holdsExports(outputDir))) {
      return {
        ok: false,
        error: `This output folder already belongs to a workspace or contains exported files. Choose another folder:\n${outputDir}`,
      };
    }
  } catch (err) {
    return { ok: false, error: `Could not read the output folder: ${(err as Error).message}` };
  }

  const schema = getBuiltInSchema(input.schemaId ?? RICKSHAW_SCHEMA.id) ?? RICKSHAW_SCHEMA;

  // Auto-create the DeshiA_Output tree now so the target layout is visible in
  // the chosen folder immediately (CLAUDE.md §10) — not only after the first
  // export. If we cannot write here, fail before creating the workspace row so
  // the user gets an actionable error instead of a broken workspace.
  try {
    await ensureWorkspaceOutputScaffold(outputDir, schema);
  } catch (err) {
    return {
      ok: false,
      error: `Could not create the output folder structure under:\n${outputDir}\n\n${(err as Error).message}`,
    };
  }

  try {
    const ws = workspaceRepo.createWorkspace({
      name,
      sourceDir,
      outputDir,
      schemaId: schema.id,
      schemaVersion: schema.version,
    });
    revalidatePath('/');
    return { ok: true, workspaceId: ws.id };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface RenameWorkspaceFormInput {
  id: string;
  name: string;
}

export type RenameWorkspaceResult = { ok: true } | { ok: false; error: string };

export async function renameWorkspaceAction(
  input: RenameWorkspaceFormInput,
): Promise<RenameWorkspaceResult> {
  try {
    await requireUser();
    ensureDatabaseReady();
    const id = input.id.trim();
    const name = input.name.trim();
    if (!id) return { ok: false, error: 'Missing workspace id.' };
    if (!name) return { ok: false, error: 'Workspace name is required.' };

    const updated = workspaceRepo.renameWorkspace(id, name);
    if (!updated) return { ok: false, error: 'Workspace not found.' };
    revalidatePath('/');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface DeleteWorkspaceFormInput {
  id: string;
  /** Must equal DELETE_CONFIRM_WORD (case-insensitive) — a type-to-confirm guard. */
  confirmText: string;
}

export type DeleteWorkspaceResult = { ok: true } | { ok: false; error: string };

export async function deleteWorkspaceAction(
  input: DeleteWorkspaceFormInput,
): Promise<DeleteWorkspaceResult> {
  try {
    await requireUser(['ADMIN']);
    ensureDatabaseReady();
    const id = input.id.trim();
    if (!id) return { ok: false, error: 'Missing workspace id.' };

    // Re-check the type-to-confirm guard on the server too — never trust the
    // client to have enforced it (a mistyped/scripted call must still be safe).
    if (input.confirmText.trim().toLowerCase() !== DELETE_CONFIRM_WORD) {
      return { ok: false, error: `Type "${DELETE_CONFIRM_WORD}" to confirm deletion.` };
    }

    // DB-only delete: on-disk source images and the DeshiA_Output folder are
    // deliberately preserved (CLAUDE.md golden rule #2). FK cascade removes all
    // of this workspace's images/annotations/boxes/events/export jobs.
    const removed = workspaceRepo.deleteWorkspace(id);
    if (!removed) return { ok: false, error: 'Workspace not found.' };
    revalidatePath('/');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export type ChangeFoldersResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Follow a workspace whose folders moved. Photos are matched by content, so a
 * wrong source folder is refused and no annotation can end up on another photo.
 */
export async function changeWorkspaceFoldersAction(input: {
  id: string;
  sourceDir: string;
  outputDir: string;
}): Promise<ChangeFoldersResult> {
  try {
    await requireUser(['ADMIN']);
    ensureDatabaseReady();
    const ws = workspaceRepo.getWorkspace(input.id);
    if (!ws) return { ok: false, error: 'Workspace not found.' };
    const sourceDir = input.sourceDir.trim();
    const outputDir = input.outputDir.trim();
    const sourceChanged = sourceDir !== ws.sourceDir;
    const outputChanged = outputDir !== ws.outputDir;
    if (!sourceChanged && !outputChanged) return { ok: true, message: 'Nothing changed.' };

    const unusable = await folderError(sourceDir, outputDir, {
      source: !sourceChanged,
      output: !outputChanged,
    });
    if (unusable) return { ok: false, error: unusable };

    if (outputChanged) {
      if (await belongsToWorkspace(outputDir, ws.id)) {
        return { ok: false, error: 'This output folder already belongs to another workspace.' };
      }
      if ((await holdsExports(outputDir)) && !(await holdsOwnExports(ws.id, outputDir))) {
        return {
          ok: false,
          error:
            'This folder contains exported files that are not a full copy of this workspace’s export. Choose an empty folder, then use “Export all again” on the dashboard.',
        };
      }
    }

    const moved: workspaceRepo.MovedSource[] = [];
    const duplicates: workspaceRepo.MovedSource[] = [];
    let message = 'Folders updated.';
    if (sourceChanged) {
      const byPath = new Map<string, string>();
      const byChecksum = new Map<string, string>();
      for (const entry of (await scanDirectory(sourceDir)).entries) {
        if (!entry.checksum) continue;
        byPath.set(entry.absolutePath, entry.checksum);
        if (!byChecksum.has(entry.checksum)) byChecksum.set(entry.checksum, entry.absolutePath);
      }
      const samePlace = (row: { originalPath: string; checksum: string }) => {
        const file = path.join(sourceDir, path.relative(ws.sourceDir, row.originalPath));
        return byPath.get(file) === row.checksum ? file : undefined;
      };
      const images = imageRepo.listImages(ws.id);
      for (const image of images) {
        const file = samePlace(image) ?? byChecksum.get(image.checksum);
        if (file) moved.push({ id: image.id, path: file, filename: path.basename(file) });
      }
      if (images.length > 0 && moved.length === 0) {
        return {
          ok: false,
          error: 'None of this workspace’s photos are in that source folder. Nothing was changed.',
        };
      }
      for (const row of imageRepo.listSourceImageDuplicates(ws.id)) {
        const file = samePlace(row);
        if (file) duplicates.push({ id: row.id, path: file, filename: path.basename(file) });
      }
      if (images.length > 0) message += ` Found ${moved.length} of ${images.length} photos.`;
    }

    workspaceRepo.moveWorkspaceFolders(ws.id, { sourceDir, outputDir, images: moved, duplicates });
    if (outputChanged && !(await holdsExports(outputDir))) {
      message += ' The new output folder is empty: use “Export all again” on the dashboard.';
    }
    revalidatePath(`/workspace/${ws.id}`);
    return { ok: true, message };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** True when every file this workspace last exported is under `outputDir`. */
async function holdsOwnExports(workspaceId: string, outputDir: string): Promise<boolean> {
  const files = new Set(
    imageRepo
      .listImages(workspaceId)
      .flatMap((i) => exportJobRepo.latestSucceededExportForImage(i.id)?.outputs ?? []),
  );
  if (files.size === 0) return false;
  try {
    for (const file of files) await access(path.join(outputDir, file));
    return true;
  } catch {
    return false;
  }
}
