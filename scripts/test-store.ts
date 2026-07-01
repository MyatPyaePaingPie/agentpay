import { strict as assert } from 'node:assert';
import { rm } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { InMemoryStore } from '../src/store/store';
import { SqlStore, Queryable } from '../src/store/sql';
import { createPgliteStore } from '../src/store/pglite';
import type { Store } from '../src/store/store';
import type { Agent } from '../src/types';

/**
 * Contract test for the Store interface, run against the in-memory store AND the
 * SQL store (PGlite — real Postgres in WASM). Covers persistence round-trips,
 * idempotency, and — most importantly — the atomic spend invariant: concurrent
 * over-limit reservations must approve exactly one.
 */

function sampleAgent(id: string, over: Partial<Agent['policy']> = {}): Agent {
  return {
    agent_id: id,
    org_id: 'org_test',
    agent_type: 'cost',
    name: `agent-${id}`,
    wallet_address: `r${id}Address`,
    wallet_seal: `s${id}Seed`,
    wallet_funded: true,
    agent_token_hash: `hash-${id}`,
    policy_id: `pol_${id}`,
    policy: {
      daily_limit: 100,
      hard_limit_per_tx: 100,
      soft_limit_per_tx: 1000,
      allowed_categories: ['data', 'compute'],
      velocity_max_tx: 1000,
      velocity_window_sec: 60,
      ...over,
    },
    frozen: false,
    created_at: '2026-06-23T00:00:00.000Z',
  };
}

async function runContract(name: string, store: Store): Promise<void> {
  await store.init();

  // create + read round-trip preserves every field
  const a = sampleAgent('a1');
  await store.createAgent(a);
  assert.deepEqual(await store.getAgent('a1'), a, `${name}: agent round-trip`);
  assert.equal((await store.getAgentByTokenHash('hash-a1'))?.agent_id, 'a1', `${name}: lookup by token hash`);
  assert.equal(await store.getAgent('nope'), undefined, `${name}: missing agent`);

  // org scoping
  await store.createAgent({ ...sampleAgent('b1'), org_id: 'org_other' });
  const mine = await store.listAgents('org_test');
  assert.deepEqual(mine.map((x) => x.agent_id), ['a1'], `${name}: listAgents scoped by org`);

  // a single approved spend reserves correctly
  const r1 = await store.reserveSpend({
    agentId: 'a1', tx_id: 't1', vendor: 'v', amount: 40, category: 'compute', now: new Date('2026-06-23T01:00:00Z'),
  });
  assert.equal(r1.decision, 'approved', `${name}: first spend approved`);
  assert.equal(r1.tx.ledger, 'pending', `${name}: reserved row is pending`);

  // finalizeAudit writes the on-chain result back
  await store.finalizeAudit('t1', { ledger: 'xrpl-testnet', tx_hash: 'HASH1', audit_signer: 'agent' });
  const after = await store.listTransactions('a1');
  assert.equal(after[0].ledger, 'xrpl-testnet', `${name}: finalizeAudit persisted`);
  assert.equal(after[0].tx_hash, 'HASH1', `${name}: tx_hash persisted`);

  // idempotency: same key returns the original outcome, no second reservation
  const k = 'idem-xyz';
  const i1 = await store.reserveSpend({ agentId: 'a1', tx_id: 't2', vendor: 'v', amount: 10, category: 'data', idempotencyKey: k, now: new Date('2026-06-23T01:01:00Z') });
  const i2 = await store.reserveSpend({ agentId: 'a1', tx_id: 't3', vendor: 'v', amount: 10, category: 'data', idempotencyKey: k, now: new Date('2026-06-23T01:02:00Z') });
  assert.equal(i1.replayed, false, `${name}: first idempotent call is fresh`);
  assert.equal(i2.replayed, true, `${name}: replay detected`);
  assert.equal(i2.tx.tx_id, 't2', `${name}: replay returns original tx`);
  assert.equal((await store.listTransactions('a1')).length, 2, `${name}: replay did not insert a row`);

  // orgLedgerSummary: scoped to org, sums approved spend (40 + 10 cents), no returns
  const summary = await store.orgLedgerSummary('org_test');
  assert.deepEqual(summary.map((s) => s.agent_id), ['a1'], `${name}: orgLedgerSummary scoped by org`);
  assert.equal(summary[0].deployedCents, 50, `${name}: orgLedgerSummary sums approved spend`);
  assert.equal(summary[0].returnedCents, 0, `${name}: orgLedgerSummary returns 0 for cost agent`);

  await store.close();
  console.log(`  ✓ ${name} contract passed`);
}

/** The critical test: N concurrent over-limit spends → exactly one approval. */
async function runConcurrency(name: string, store: Store): Promise<void> {
  await store.init();
  // Policy limits are dollars; reserveSpend amounts are cents. daily_limit $1 =
  // 100c, each tx 60c → at most ONE of the concurrent reservations fits.
  await store.createAgent(sampleAgent('race', { daily_limit: 1, hard_limit_per_tx: 1 }));

  const now = new Date('2026-06-23T02:00:00Z');
  const N = 8;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      store.reserveSpend({ agentId: 'race', tx_id: `r${i}`, vendor: 'v', amount: 60, category: 'compute', now }),
    ),
  );
  const approved = results.filter((r) => r.decision === 'approved').length;
  assert.equal(approved, 1, `${name}: exactly one of ${N} concurrent over-limit spends approved (got ${approved})`);

  await store.close();
  console.log(`  ✓ ${name} concurrency passed (1/${N} approved)`);
}

/**
 * Wrap a PGlite instance as a Queryable. PGlite has ONE connection, so a single
 * real connection's transactions are serialized — we model that with a mutex
 * around BEGIN/COMMIT. (Note: this verifies the SqlStore SQL logic under
 * serialized transactions; the *cross-connection* pg_advisory_xact_lock can only
 * be exercised against real multi-connection Postgres — see README.)
 */
function pgliteQueryable(pg: PGlite): Queryable {
  let tail: Promise<unknown> = Promise.resolve();
  const base: Queryable = {
    query: <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
      pg.query<T>(text, params as unknown[]) as Promise<{ rows: T[] }>,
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
  return base;
}

/** Durability: data written by the on-disk PGlite store survives a restart. */
async function runPersistence(): Promise<void> {
  const dir = './.agentpay-test-data';
  await rm(dir, { recursive: true, force: true });

  const s1 = createPgliteStore(dir);
  await s1.init();
  await s1.createAgent(sampleAgent('persist'));
  await s1.reserveSpend({ agentId: 'persist', tx_id: 'pt1', vendor: 'v', amount: 500, category: 'compute', now: new Date('2026-06-23T03:00:00Z') });
  await s1.close();

  const s2 = createPgliteStore(dir); // reopen same dir = restart
  await s2.init();
  assert.ok(await s2.getAgent('persist'), 'persistence: agent survived restart');
  assert.equal((await s2.listTransactions('persist')).length, 1, 'persistence: transaction survived restart');
  await s2.close();

  await rm(dir, { recursive: true, force: true });
  console.log('  ✓ pglite persistence passed (survived restart)');
}

async function main() {
  console.log('Store contract + concurrency + persistence test\n');

  console.log('[1/3] InMemoryStore');
  await runContract('in-memory', new InMemoryStore());
  await runConcurrency('in-memory', new InMemoryStore());

  console.log('[2/3] SqlStore (PGlite — embedded Postgres)');
  await runContract('sql/pglite', new SqlStore(pgliteQueryable(new PGlite()), async () => {}));
  await runConcurrency('sql/pglite', new SqlStore(pgliteQueryable(new PGlite()), async () => {}));

  console.log('[3/3] PGlite on-disk durability');
  await runPersistence();

  console.log('\nAll store tests passed.');
}

main().catch((err) => {
  console.error('store test FAILED:', err);
  process.exit(1);
});
