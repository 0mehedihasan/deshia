import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';
import { db, sqlite } from './client';

/**
 * Apply Drizzle migrations to the local SQLite database.
 *
 * Run via `pnpm db:migrate` (tsx) or programmatically at app startup before the
 * first DB access. Idempotent: Drizzle tracks applied migrations.
 */

export const MIGRATIONS_DIR = resolve(process.env.DESHIA_MIGRATIONS_DIR ?? './src/db/migrations');

export function runMigrations(target: typeof db = db): void {
  migrate(target, { migrationsFolder: MIGRATIONS_DIR });
}

// Allow direct execution: `tsx src/db/migrate.ts`. Package type is "module",
// so `require.main` is unavailable — compare the entrypoint URL instead.
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isDirectRun) {
  try {
    runMigrations();
    // eslint-disable-next-line no-console
    console.log(`Migrations applied from ${MIGRATIONS_DIR}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Migration failed:', err);
    process.exitCode = 1;
  } finally {
    sqlite.close();
  }
}
