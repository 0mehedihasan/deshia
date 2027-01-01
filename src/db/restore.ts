import { copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';
import { closeConnection, DB_PATH, sqlite } from './client';
import { MIGRATIONS_DIR, runMigrations } from './migrate';

const removeDatabase = (file: string) => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
};

/**
 * Replace the live database with a backup and return where the previous one was
 * kept. The backup is checked and upgraded as a copy first, so a bad file never
 * touches current work. Synchronous on purpose: no save can land halfway.
 */
export function replaceDatabase(backupFile: string): string {
  const incoming = `${DB_PATH}.restore`;
  removeDatabase(incoming);
  try {
    copyFileSync(backupFile, incoming);
    const copy = new Database(incoming);
    try {
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok') {
        throw new Error('The database in this backup is damaged.');
      }
      runMigrations(drizzle(copy, { schema }));
      const journal = JSON.parse(
        readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: Array<{ when: number }> };
      const applied = copy
        .prepare('SELECT max(created_at) AS latest FROM __drizzle_migrations')
        .get() as { latest: number };
      if (applied.latest > Math.max(...journal.entries.map((e) => e.when))) {
        throw new Error('This backup was made by a newer version of DeshiA. Update the app first.');
      }
      copy.pragma('journal_mode = DELETE'); // One file, so the swap below is one rename.
    } finally {
      copy.close();
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const previous = path.join(path.dirname(DB_PATH), `before-restore-${stamp}.db`);
    sqlite.prepare('VACUUM INTO ?').run(previous);
    closeConnection();
    // Old change files would otherwise be mixed into the restored data.
    rmSync(`${DB_PATH}-wal`, { force: true });
    rmSync(`${DB_PATH}-shm`, { force: true });
    renameSync(incoming, DB_PATH);
    return previous;
  } finally {
    removeDatabase(incoming);
  }
}
