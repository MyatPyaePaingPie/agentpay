import { config } from '../config';
import { Store, InMemoryStore } from './store';
import { createPostgresStore } from './postgres';

let active: Store | undefined;

/**
 * Create and initialize the active store. PostgreSQL when DATABASE_URL is set,
 * otherwise the in-memory store (zero-setup demo). Call once at bootstrap.
 */
export async function initStore(): Promise<Store> {
  active = config.databaseUrl ? createPostgresStore(config.databaseUrl) : new InMemoryStore();
  await active.init();
  console.log(`[store] using ${config.databaseUrl ? 'postgres' : 'in-memory'} store`);
  return active;
}

export function getStore(): Store {
  if (!active) throw new Error('store not initialized — call initStore() first');
  return active;
}

export type { Store };
