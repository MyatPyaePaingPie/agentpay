import { strict as assert } from 'node:assert';
import { PGlite } from '@electric-sql/pglite';
import { InMemoryStore } from '../src/store/store';
import { SqlStore } from '../src/store/sql';
import type { Store } from '../src/store/store';
import type { Agent, Transaction } from '../src/types';

/**
 * Contract test for the Store interface. Runs the SAME assertions against the
 * in-memory store and the SQL store (driven by PGlite — real Postgres in WASM,
 * identical SQL dialect to production node-postgres). Zero infrastructure.
 */

function sampleAgent(id: string): Agent {
  return {
    agent_id: id,
    name: `agent-${id}`,
    wallet_address: `r${id}Address`,
    wallet_seed: `s${id}Seed`,
    wallet_funded: true,
    policy_id: `pol_${id}`,
    policy: {
      daily_limit: 50,
      hard_limit_per_tx: 20,
      soft_limit_per_tx: 15,
      allowed_categories: ['data', 'compute'],
      velocity_max_tx: 8,
      velocity_window_sec: 60,
    },
    frozen: false,
    created_at: '2026-06-23T00:00:00.000Z',
  };
}

function sampleTx(id: string, agentId: string, ts: string, decision: Transaction['decision']): Transaction {
  return {
    tx_id: id,
    agent_id: agentId,
    vendor: 'openai.com',
    amount: 12.5,
    category: 'compute',
    task_context: 'ctx-1',
    decision,
    reason: decision === 'declined' ? 'daily_limit_exceeded' : undefined,
    escalated: false,
    tx_hash: decision === 'approved' ? 'ABC123' : undefined,
    ledger: decision === 'approved' ? 'xrpl-testnet' : 'none',
    audit_signer: decision === 'approved' ? 'agent' : 'none',
    timestamp: ts,
  };
}

async function runContract(name: string, store: Store): Promise<void> {
  await store.init();

  // create + read round-trip preserves every field
  const a = sampleAgent('a1');
  await store.createAgent(a);
  const got = await store.getAgent('a1');
  assert.deepEqual(got, a, `${name}: agent round-trip`);
  assert.equal(got?.policy.allowed_categories.length, 2, `${name}: policy jsonb round-trip`);
  assert.equal(typeof got?.policy.daily_limit, 'number', `${name}: numeric policy field`);

  // missing agent
  assert.equal(await store.getAgent('nope'), undefined, `${name}: missing agent`);

  // update (freeze)
  a.frozen = true;
  await store.updateAgent(a);
  assert.equal((await store.getAgent('a1'))?.frozen, true, `${name}: update persists`);

  // second agent + list
  await store.createAgent(sampleAgent('a2'));
  assert.equal((await store.listAgents()).length, 2, `${name}: list count`);

  // transactions: insertion-order stability even with identical timestamps
  const sameTs = '2026-06-23T01:00:00.000Z';
  await store.addTransaction(sampleTx('t1', 'a1', sameTs, 'approved'));
  await store.addTransaction(sampleTx('t2', 'a1', sameTs, 'declined'));
  await store.addTransaction(sampleTx('t3', 'a1', '2026-06-23T01:00:01.000Z', 'approved'));
  const txs = await store.listTransactions('a1');
  assert.deepEqual(txs.map((t) => t.tx_id), ['t1', 't2', 't3'], `${name}: tx order stable`);
  assert.equal(txs[0].amount, 12.5, `${name}: amount is a number`);
  assert.equal(txs[0].audit_signer, 'agent', `${name}: audit_signer round-trip`);
  assert.equal(txs[1].tx_hash, undefined, `${name}: null tx_hash -> undefined`);

  // transactions are scoped per-agent
  assert.equal((await store.listTransactions('a2')).length, 0, `${name}: per-agent scope`);

  await store.close();
  console.log(`  ✓ ${name} passed`);
}

async function main() {
  console.log('Store contract test');

  console.log('[1/2] InMemoryStore');
  await runContract('in-memory', new InMemoryStore());

  console.log('[2/2] SqlStore (PGlite — embedded Postgres)');
  const pg = new PGlite();
  const db = {
    query: <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
      pg.query<T>(text, params as unknown[]),
  };
  await runContract('sql/pglite', new SqlStore(db, async () => pg.close()));

  console.log('\nAll store contract tests passed.');
}

main().catch((err) => {
  console.error('store contract test FAILED:', err);
  process.exit(1);
});
