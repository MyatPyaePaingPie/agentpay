import pg from 'pg';
import { SqlStore } from './sql';

/**
 * Production store: a real PostgreSQL connection pool behind the shared SqlStore.
 * The same SQL is exercised in tests via PGlite (see scripts/test-store.ts).
 */
export function createPostgresStore(databaseUrl: string): SqlStore {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const db = {
    query: (text: string, params?: unknown[]) => pool.query(text, params as unknown[]),
  };
  return new SqlStore(db, async () => {
    await pool.end();
  });
}
