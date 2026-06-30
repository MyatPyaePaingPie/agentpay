import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { createPostgresStore } from '../src/store/postgres';
import type { Agent } from '../src/types';

/**
 * The cross-connection proof for C5. PGlite (single connection) can't model
 * multiple app instances contending on shared Postgres; this test fires N
 * concurrent reserveSpend calls through a real node-postgres POOL (each on its
 * own connection) and asserts the pg_advisory_xact_lock serializes them so
 * exactly one over-limit spend is approved.
 *
 * Requires DATABASE_URL (a real Postgres). Skips cleanly when unset so it's a
 * no-op locally and a real gate in CI (Postgres service container).
 */
const url = process.env.DATABASE_URL;
if (!url) {
  console.log('test:pg skipped — no DATABASE_URL (runs in CI against a Postgres service)');
  process.exit(0);
}

function sampleAgent(id: string): Agent {
  return {
    agent_id: id,
    org_id: 'org_test',
    agent_type: 'cost',
    name: id,
    wallet_address: `r${id}`,
    wallet_seal: `s${id}`,
    wallet_funded: false,
    agent_token_hash: `h${id}`,
    policy_id: `pol_${id}`,
    // $1 cap = 100 cents; each spend 60c → at most ONE of the concurrent calls fits.
    policy: { daily_limit: 1, hard_limit_per_tx: 1, allowed_categories: ['compute'] },
    frozen: false,
    created_at: '2026-06-24T00:00:00.000Z',
  };
}

async function main() {
  const store = createPostgresStore(url!);
  await store.init();

  const id = `race_${randomUUID().slice(0, 8)}`;
  await store.createAgent(sampleAgent(id));

  const now = new Date('2026-06-24T02:00:00Z');
  const N = 12;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      store.reserveSpend({ agentId: id, tx_id: `r${i}_${id}`, vendor: 'v', amount: 60, category: 'compute', now }),
    ),
  );
  const approved = results.filter((r) => r.decision === 'approved').length;
  assert.equal(approved, 1, `cross-connection: exactly one of ${N} concurrent over-limit spends approved (got ${approved})`);

  await store.close();
  console.log(`  ✓ real-postgres concurrency passed (1/${N} approved across pooled connections)`);
}

main().catch((err) => {
  console.error('test:pg FAILED:', err);
  process.exit(1);
});
