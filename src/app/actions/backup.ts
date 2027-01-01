'use server';

import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { sqlite } from '@/db/client';
import { replaceDatabase } from '@/db/restore';
import { imageRepo, workspaceRepo } from '@/db/repositories';
import { isInside, outputRoot } from '@/core/filesystem/paths';
import { sha256OfFile } from '@/core/scanner/checksum';
import { requireUser } from '@/core/auth/session';

const backupManifest = z.object({
  format: z.literal('deshia-workspace-backup'),
  createdAt: z.number(),
  workspace: z.object({ name: z.string() }),
  counts: z.object({ total: z.number(), annotated: z.number() }),
  database: z.object({ sha256: z.string() }),
});

/**
 * Local snapshot export. A single-user desktop app has no server to back up,
 * so we produce a portable folder: the SQLite database,
 * the workspace output tree, and a manifest with checksums. Restoring replaces
 * the whole database (every workspace) and keeps the previous one beside it.
 */

export interface BackupResult {
  ok: boolean;
  path?: string;
  error?: string;
}

export async function backupWorkspaceAction(
  workspaceId: string,
  targetDir: string,
): Promise<BackupResult> {
  try {
    await requireUser();
    ensureDatabaseReady();
    const ws = workspaceRepo.getWorkspace(workspaceId);
    if (!ws) return { ok: false, error: 'Workspace not found.' };
    if (!path.isAbsolute(targetDir)) return { ok: false, error: 'Choose an absolute folder path.' };
    const info = await stat(targetDir).catch(() => null);
    if (!info?.isDirectory()) return { ok: false, error: 'The chosen folder does not exist.' };
    if (isInside(ws.sourceDir, targetDir) || targetDir === ws.sourceDir) {
      return {
        ok: false,
        error: 'A snapshot cannot be written inside the read-only source folder.',
      };
    }
    const outputs = outputRoot(ws.outputDir);
    if (isInside(outputs, targetDir) || targetDir === outputs) {
      return { ok: false, error: 'Choose a folder outside the workspace output tree.' };
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(targetDir, `deshia-backup-${stamp}`);
    await mkdir(backupDir, { recursive: true });

    // SQLite's own backup is a complete, consistent copy even while the app saves.
    const dbCopy = path.join(backupDir, 'deshia.db');
    await sqlite.backup(dbCopy);

    let outputsCopied = false;
    const outputInfo = await stat(outputs).catch(() => null);
    if (outputInfo?.isDirectory()) {
      await cp(outputs, path.join(backupDir, 'DeshiA_Output'), { recursive: true });
      outputsCopied = true;
    }

    const manifest = {
      format: 'deshia-workspace-backup',
      version: 1,
      createdAt: Date.now(),
      workspace: {
        id: ws.id,
        name: ws.name,
        schemaId: ws.schemaId,
        schemaVersion: ws.schemaVersion,
      },
      counts: imageRepo.statusCounts(ws.id),
      database: { file: 'deshia.db', sha256: await sha256OfFile(dbCopy) },
      outputs: outputsCopied ? { directory: 'DeshiA_Output' } : { directory: null },
      restore:
        'In DeshiA, use “Restore a backup” on the start screen. By hand: close DeshiA. Next to the application database, delete deshia.db-wal and deshia.db-shm if they exist; otherwise SQLite mixes old changes into the restored data. Then copy deshia.db over the application database and restore DeshiA_Output into the workspace output folder.',
    };
    await writeFile(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
    return { ok: true, path: backupDir };
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'Backup failed.' };
  }
}

export type RestoreResult =
  | {
      ok: true;
      backup: { workspace: string; createdAt: number; images: number; annotated: number };
      /** Set once restored: the copy of the database that was replaced. */
      previousDatabase?: string;
    }
  | { ok: false; error: string };

/** Check a backup folder; with `confirm`, also make it the live database. */
export async function restoreBackupAction(
  backupDir: string,
  confirm: boolean,
): Promise<RestoreResult> {
  try {
    await requireUser(['ADMIN']);
    ensureDatabaseReady();
    const dir = backupDir.trim();
    if (!path.isAbsolute(dir)) return { ok: false, error: 'Choose a full folder path.' };

    const manifest = await readFile(path.join(dir, 'manifest.json'), 'utf8')
      .then((text) => backupManifest.parse(JSON.parse(text)))
      .catch(() => null);
    if (!manifest) {
      return {
        ok: false,
        error: 'This is not a DeshiA backup. Choose a folder named “deshia-backup-…”.',
      };
    }
    const file = path.join(dir, 'deshia.db');
    const checksum = await sha256OfFile(file).catch(() => null);
    if (checksum !== manifest.database.sha256) {
      return { ok: false, error: 'The database in this backup is missing or was changed.' };
    }

    const backup = {
      workspace: manifest.workspace.name,
      createdAt: manifest.createdAt,
      images: manifest.counts.total,
      annotated: manifest.counts.annotated,
    };
    if (!confirm) return { ok: true, backup };
    const previousDatabase = replaceDatabase(file);
    revalidatePath('/', 'layout');
    return { ok: true, backup, previousDatabase };
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'Restore failed.' };
  }
}
