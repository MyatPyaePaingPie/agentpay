import { PGlite } from '@electric-sql/pglite';
import { SqlStore, Queryable } from './sql';

/**
 * Durable, zero-setup default store: embedded Postgres (PGlite) persisted to a
 * directory on disk. Single-process — for multi-instance deployments set
 * DATABASE_URL to a real Postgres. PGlite has one connection, so transactions
 * are serialized with a mutex (a single connection can't have two open at once).
 */
export function createPgliteStore(dataDir: string): SqlStore {
  const pg = new PGlite(dataDir);
  let tail: Promise<unknown> = Promise.resolve();

  const base: Queryable = {
    query: <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
      pg.query<T>(text, params as unknown[]) as unknown as Promise<{ rows: T[] }>,
    transaction: (fn) => {
      const run = tail.then(async () => {
        await pg.query('BEGIN');
        try {
          const r = await fn(base);
          await pg.query('COMMIT');
          return r;
        } catch (e) {
          await pg.query('ROLLBACK');
          throw e;
        }
      });
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };

  return new SqlStore(base, async () => {
    await pg.close();
  });
}
