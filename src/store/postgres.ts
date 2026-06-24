import pg from 'pg';
import { SqlStore, Queryable } from './sql';

/**
 * Production store: a real PostgreSQL connection pool behind the shared SqlStore.
 * `transaction` pins one client for BEGIN/COMMIT so the advisory-locked spend
 * critical section runs on a single connection. The same SQL is exercised in
 * tests via PGlite (see scripts/test-store.ts).
 */
export function createPostgresStore(databaseUrl: string): SqlStore {
  const pool = new pg.Pool({ connectionString: databaseUrl });

  const db: Queryable = {
    query: <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
      pool.query(text, params as unknown[]) as unknown as Promise<{ rows: T[] }>,
    transaction: async (fn) => {
      const client = await pool.connect();
      const txq: Queryable = {
        query: <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
          client.query(text, params as unknown[]) as unknown as Promise<{ rows: T[] }>,
      };
      try {
        await client.query('BEGIN');
        const result = await fn(txq);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };

  return new SqlStore(db, async () => {
    await pool.end();
  });
}
