import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';

/**
 * HTTP-level security tests. Boots the real app in-process with XRPL disabled
 * (audit simulated) and the in-memory store, then asserts the auth/identity and
 * spend-limit invariants the security DD called out (C1, C2, C3, velocity, PATCH).
 *
 * Env is set BEFORE importing app/config, then modules are loaded dynamically so
 * config picks up the test settings.
 */
process.env.NODE_ENV = 'test';
process.env.XRPL_ENABLED = 'false';
process.env.AGENTPAY_STORE = 'memory'; // fast, no disk state for tests
process.env.API_KEYS_JSON = JSON.stringify({ 'key-org1': 'org1', 'key-org2': 'org2', 'key-fit': 'org_fit' });
const HUMAN = 'human-override';

const { initStore } = await import('../src/store/index.js');
const { createApp } = await import('../src/app.js');

await initStore();
const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

interface CallOpts {
  key?: string;
  agentToken?: string;
  human?: string;
  idem?: string;
  body?: unknown;
}
async function call(method: string, path: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.key) headers['x-api-key'] = opts.key;
  if (opts.agentToken) headers['x-agent-token'] = opts.agentToken;
  if (opts.human) headers['x-human-auth'] = opts.human;
  if (opts.idem) headers['idempotency-key'] = opts.idem;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

const policy = {
  daily_limit: 50,
  hard_limit_per_tx: 20,
  soft_limit_per_tx: 15,
  allowed_categories: ['data', 'compute'],
  velocity_max_tx: 3,
  velocity_window_sec: 60,
};

let passed = 0;
function ok(cond: boolean, msg: string) {
  assert.ok(cond, msg);
  passed++;
  console.log(`  ✓ ${msg}`);
}

async function main() {
  // Provision: org1 gets agent A and B; org2 gets agent C.
  const provA = await call('POST', '/agents', { key: 'key-org1', body: { name: 'A', ...policy } });
  const provB = await call('POST', '/agents', { key: 'key-org1', body: { name: 'B', ...policy } });
  const provC = await call('POST', '/agents', { key: 'key-org2', body: { name: 'C', ...policy } });
  ok(provA.status === 201 && typeof provA.json.agent_token === 'string', 'provision returns a one-time agent token');
  const idA = provA.json.agent_id as string;
  const idB = provB.json.agent_id as string;
  const idC = provC.json.agent_id as string;
  const tokenA = provA.json.agent_token as string;

  // Custody boundary: the API never exposes the sealed key or token hash.
  const got = (await call('GET', `/agents/${idA}`, { key: 'key-org1' })).json;
  ok(!('wallet_seal' in got) && !('agent_token_hash' in got), 'GET agent never exposes wallet_seal or token hash');

  // Auth: no credential is rejected.
  ok((await call('GET', '/agents')).status === 401, 'no credential → 401');
  ok((await call('GET', '/agents', { key: 'nope' })).status === 401, 'bad api key → 401');

  // C2 / IDOR: org2 cannot see or act on org1's agent A.
  ok((await call('GET', `/agents/${idA}`, { key: 'key-org2' })).status === 404, 'cross-org GET agent → 404');
  const org2List = await call('GET', '/agents', { key: 'key-org2' });
  ok(Array.isArray(org2List.json) && (org2List.json as unknown[]).length === 1, 'listAgents is org-scoped (org2 sees only C)');
  ok((await call('POST', `/agents/${idA}/pay`, { key: 'key-org2', body: { vendor: 'v', amount: 1, category: 'compute' } })).status === 404, 'cross-org pay → 404');
  void idC;

  // C2 / agent-token scoping: agent A's token cannot act on agent B.
  ok((await call('POST', `/agents/${idB}/pay`, { agentToken: tokenA, body: { vendor: 'v', amount: 1, category: 'compute' } })).status === 403, 'agent token acting on another agent → 403');
  ok((await call('POST', `/agents/${idA}/pay`, { agentToken: tokenA, body: { vendor: 'v', amount: 1, category: 'compute' } })).status === 200, 'agent token acting on itself → 200');

  // C3: freeze/unfreeze require human auth (agent cannot lift its own freeze).
  ok((await call('POST', `/agents/${idA}/freeze`, { key: 'key-org1' })).status === 403, 'freeze without human auth → 403');
  ok((await call('POST', `/agents/${idA}/unfreeze`, { key: 'key-org1' })).status === 403, 'unfreeze without human auth → 403');
  ok((await call('POST', `/agents/${idA}/freeze`, { key: 'key-org1', human: HUMAN })).status === 200, 'freeze with human auth → 200');
  ok((await call('POST', `/agents/${idA}/pay`, { agentToken: tokenA, body: { vendor: 'v', amount: 1, category: 'compute' } })).json.status === 'declined', 'frozen wallet declines');
  await call('POST', `/agents/${idA}/unfreeze`, { key: 'key-org1', human: HUMAN });

  // PATCH validation: a non-numeric limit is rejected (cap can't be silently disabled).
  ok((await call('PATCH', `/agents/${idA}/policy`, { key: 'key-org1', human: HUMAN, body: { daily_limit: 'lots' } })).status === 400, 'PATCH daily_limit:"lots" → 400');
  ok((await call('PATCH', `/agents/${idA}/policy`, { key: 'key-org1', body: { daily_limit: 60 } })).status === 403, 'PATCH without human auth → 403');

  // Idempotency: a replayed key does not double-spend.
  const i1 = await call('POST', `/agents/${idB}/pay`, { key: 'key-org1', idem: 'k1', body: { vendor: 'v', amount: 5, category: 'data' } });
  const i2 = await call('POST', `/agents/${idB}/pay`, { key: 'key-org1', idem: 'k1', body: { vendor: 'v', amount: 5, category: 'data' } });
  ok(i1.json.status === 'approved' && i2.json.replayed === true && i2.json.tx_id === i1.json.tx_id, 'idempotency-key dedupes a replay');

  // Tier 3 — money & audit.
  const hist = (await call('GET', `/agents/${idB}/transactions`, { key: 'key-org1' })).json as unknown as Array<Record<string, unknown>>;
  ok(hist.find((t) => t.decision === 'approved')?.amount === 5, 'transactions serialize amount back to dollars');
  ok((await call('POST', `/agents/${idB}/pay`, { key: 'key-org1', body: { vendor: 'v', amount: 1.234, category: 'data' } })).status === 400, 'sub-cent amount (1.234) → 400');
  const ap = await call('POST', `/agents/${idB}/pay`, { key: 'key-org1', body: { vendor: 'v', amount: 1, category: 'data' } });
  ok(typeof ap.json.audit_hash === 'string' && ap.json.ledger === 'simulated', 'approved payment carries audit_hash; XRPL-off → simulated (not failed)');

  // Exact cents: three $0.10 must fit a $0.30 cap (a float sum would overshoot).
  const fProv = await call('POST', '/agents', { key: 'key-org1', body: { name: 'F', daily_limit: 0.3, hard_limit_per_tx: 0.3, allowed_categories: ['compute'] } });
  const idF = fProv.json.agent_id as string;
  let fApproved = 0;
  for (let i = 0; i < 4; i++) {
    const r = await call('POST', `/agents/${idF}/pay`, { key: 'key-org1', body: { vendor: 'v', amount: 0.1, category: 'compute' } });
    if (r.json.status === 'approved') fApproved++;
  }
  ok(fApproved === 3, `exact cents: three $0.10 fit a $0.30 cap, fourth declined (got ${fApproved})`);

  // Velocity: a burst approves at most velocity_max_tx, then freezes.
  const vProv = await call('POST', '/agents', { key: 'key-org1', body: { name: 'V', daily_limit: 1000, hard_limit_per_tx: 100, allowed_categories: ['compute'], velocity_max_tx: 3, velocity_window_sec: 60 } });
  const idV = vProv.json.agent_id as string;
  let vApproved = 0;
  for (let i = 0; i < 6; i++) {
    const r = await call('POST', `/agents/${idV}/pay`, { key: 'key-org1', body: { vendor: 'v', amount: 1, category: 'compute' } });
    if (r.json.status === 'approved') vApproved++;
  }
  ok(vApproved === 3, `velocity burst approved at most velocity_max_tx (got ${vApproved})`);
  ok((await call('GET', `/agents/${idV}`, { key: 'key-org1' })).json.frozen === true, 'velocity breach froze the wallet');

  // C1 end-to-end: concurrent over-limit pays through the HTTP route → exactly one approved.
  const cProv = await call('POST', '/agents', { key: 'key-org1', body: { name: 'C1', daily_limit: 100, hard_limit_per_tx: 100, allowed_categories: ['compute'] } });
  const idRace = cProv.json.agent_id as string;
  const races = await Promise.all(
    Array.from({ length: 8 }, () => call('POST', `/agents/${idRace}/pay`, { key: 'key-org1', body: { vendor: 'v', amount: 60, category: 'compute' } })),
  );
  const approvedRace = races.filter((r) => r.json.status === 'approved').length;
  ok(approvedRace === 1, `8 concurrent over-limit pays → exactly one approved (got ${approvedRace})`);

  // --- Phase 2: revenue agents (capital envelope, position size, returns, P&L) ---
  const rev = await call('POST', '/agents', { key: 'key-org1', body: { name: 'trader', agent_type: 'revenue', capital_envelope: 100, max_position_per_tx: 30, allowed_categories: ['trading'] } });
  ok(rev.status === 201 && rev.json.agent_type === 'revenue', 'provision revenue agent');
  const idR = rev.json.agent_id as string;
  const deploy = (amt: number) => call('POST', `/agents/${idR}/pay`, { key: 'key-org1', body: { vendor: 'binance', amount: amt, category: 'trading' } });

  ok((await deploy(30)).json.status === 'approved', 'revenue: deploy $30 within envelope → approved');
  await deploy(30); // outstanding 60
  ok((await deploy(50)).json.reason === 'position_size_exceeded', 'revenue: $50 > $30 position cap → declined');
  ok((await deploy(30)).json.status === 'approved', 'revenue: deploy to $90 outstanding → approved');
  ok((await deploy(30)).json.reason === 'capital_envelope_exhausted', 'revenue: $90+$30 > $100 envelope → declined');

  const ret = await call('POST', `/agents/${idR}/return`, { key: 'key-org1', body: { amount: 40, source: 'binance' } });
  ok(ret.status === 201 && ret.json.recorded === 40, 'revenue: record $40 return');
  ok((await deploy(30)).json.status === 'approved', 'revenue: envelope freed by return → deploy approved');

  const pnl = (await call('GET', `/agents/${idR}/pnl`, { key: 'key-org1' })).json.pnl as Record<string, number>;
  ok(pnl.deployed === 120 && pnl.returned === 40 && pnl.outstanding === 80 && pnl.realized_pnl === -80, 'revenue: P&L (deployed 120, returned 40, outstanding 80, realized -80)');
  ok(Math.abs((pnl.roi as number) + 0.6667) < 0.001, 'revenue: ROI ≈ -0.667');
  ok((await call('POST', `/agents/${idB}/return`, { key: 'key-org1', body: { amount: 5 } })).status === 400, 'returns rejected for a cost agent → 400');

  // --- Fitness rollup: fresh org, known numbers ---
  const cost = await call('POST', '/agents', { key: 'key-fit', body: { name: 'metabolism', agent_type: 'cost', daily_limit: 100, hard_limit_per_tx: 50, allowed_categories: ['compute'] } });
  const idCost = cost.json.agent_id as string;
  await call('POST', `/agents/${idCost}/pay`, { key: 'key-fit', body: { vendor: 'gpu', amount: 30, category: 'compute' } });
  await call('POST', `/agents/${idCost}/pay`, { key: 'key-fit', body: { vendor: 'gpu', amount: 20, category: 'compute' } }); // burn = 50

  const revA = await call('POST', '/agents', { key: 'key-fit', body: { name: 'resale-r1', agent_type: 'revenue', capital_envelope: 200, max_position_per_tx: 100, allowed_categories: ['resale'] } });
  const idRev = revA.json.agent_id as string;
  const revToken = revA.json.agent_token as string;
  await call('POST', `/agents/${idRev}/pay`, { key: 'key-fit', body: { vendor: 'mkt', amount: 80, category: 'resale' } });
  await call('POST', `/agents/${idRev}/pay`, { key: 'key-fit', body: { vendor: 'mkt', amount: 80, category: 'resale' } }); // deployed = 160
  await call('POST', `/agents/${idRev}/return`, { key: 'key-fit', body: { amount: 50, source: 'sold' } });                  // returned = 50, realized = -110

  const fit = (await call('GET', '/fitness', { key: 'key-fit' })).json;
  // fitness = revenue realized_pnl (-110) − cost burn (50) = -160
  ok(fit.fitness === -160 && fit.revenue_realized_pnl === -110 && fit.cost_burn === 50, `fitness rollup: -160 = -110 revenue − 50 burn (got fitness ${fit.fitness}, rev ${fit.revenue_realized_pnl}, burn ${fit.cost_burn})`);
  ok(Array.isArray(fit.agents) && fit.agents.length === 2, 'fitness includes per-agent breakdown (2 agents)');
  ok((await call('GET', '/fitness', { agentToken: revToken })).status === 403, 'agent token cannot read org fitness → 403');

  console.log(`\nAll ${passed} HTTP security + revenue + fitness checks passed.`);
}

main()
  .catch((err) => {
    console.error('API test FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => server.close());
