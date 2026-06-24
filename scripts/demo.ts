import { config } from '../src/config';

/**
 * End-to-end demo of the AgentPay POC. Start the server first (`npm run dev`),
 * then run `npm run demo`. Walks every safety layer in one flow.
 */
const BASE = `http://localhost:${config.port}`;
const baseHeaders = { 'content-type': 'application/json', 'x-api-key': config.apiKey };

async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...baseHeaders, ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return json as Record<string, unknown>;
}

function step(title: string) {
  console.log(`\n=== ${title} ===`);
}

async function main() {
  step('1. Provision agent (daily 50, hard 20/tx, soft 15/tx, categories [data, compute])');
  const prov = await call('POST', '/agents', {
    name: 'research-agent-01',
    daily_limit: 50,
    hard_limit_per_tx: 20,
    soft_limit_per_tx: 15,
    allowed_categories: ['data', 'compute'],
    velocity_max_tx: 8,
    velocity_window_sec: 60,
  });
  console.log(prov);
  const id = prov.agent_id as string;

  step('2. Pay $12 compute — APPROVED, logged on-chain');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'openai.com', amount: 12, category: 'compute', task_context: 'research-task-447' }));

  step('3. Pay $8 data — APPROVED (daily total now 20)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'scale.com', amount: 8, category: 'data' }));

  step('4. Pay $18 compute — APPROVED but ESCALATED (above $15 soft limit)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'anthropic.com', amount: 18, category: 'compute' }));

  step('5. Pay $25 compute — DECLINED (above $20 hard per-tx limit)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'openai.com', amount: 25, category: 'compute' }));

  step('6. Pay $15 compute — DECLINED (daily limit: 38 + 15 > 50)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'openai.com', amount: 15, category: 'compute' }));

  step('7. Pay $5 marketing — DECLINED (category not allowed)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'facebook.com', amount: 5, category: 'marketing' }));

  step('8. Spend history (with on-chain explorer links)');
  console.log(await call('GET', `/agents/${id}/transactions`));

  step('9. Freeze wallet (kill switch — requires human authorization)');
  console.log(await call('POST', `/agents/${id}/freeze`, undefined, { 'x-human-auth': config.humanAuthToken }));

  step('10. Pay $5 compute while frozen — DECLINED (wallet_frozen)');
  console.log(await call('POST', `/agents/${id}/pay`, { vendor: 'openai.com', amount: 5, category: 'compute' }));
}

main().catch((err) => {
  console.error('demo failed:', err);
  process.exit(1);
});
