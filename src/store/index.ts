import { config } from '../config';
import { Store, InMemoryStore } from './store';
import { createPostgresStore } from './postgres';
import { createPgliteStore } from './pglite';

let active: Store | undefined;

/**
 * Create and initialize the active store. Selection:
 *   1. DATABASE_URL set            → real PostgreSQL (multi-instance capable)
 *   2. AGENTPAY_STORE=memory       → in-memory (tests / ephemeral demos)
 *   3. otherwise (default)         → durable PGlite-on-disk (zero setup)
 *
 * Production refuses the non-durable in-memory store unless asked explicitly.
 */
export async function initStore(): Promise<Store> {
  let label: string;
  if (config.databaseUrl) {
    active = createPostgresStore(config.databaseUrl);
    label = 'postgres';
  } else if (process.env.AGENTPAY_STORE === 'memory') {
    active = new InMemoryStore();
    label = 'in-memory';
  } else if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'production requires a durable store: set DATABASE_URL (or AGENTPAY_STORE=memory to opt out explicitly)',
    );
  } else {
    active = createPgliteStore(process.env.PGLITE_DIR ?? './.agentpay-data');
    label = 'pglite (durable, on disk)';
  }
  await active.init();
  console.log(`[store] using ${label} store`);
  return active;
}

export function getStore(): Store {
  if (!active) throw new Error('store not initialized — call initStore() first');
  return active;
}

export type { Store, Pnl } from './store';
