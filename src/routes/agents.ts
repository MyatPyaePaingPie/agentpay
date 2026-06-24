import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { getStore } from '../store';
import { ledger } from '../xrpl/ledger';
import { humanAuth } from '../middleware/auth';
import { config } from '../config';
import { Agent, Policy } from '../types';

export const agentsRouter = Router();

/** POST /agents — provision an agent: generate funded identity wallet + attach policy. */
agentsRouter.post('/', async (req, res) => {
  const {
    name,
    daily_limit,
    hard_limit_per_tx,
    allowed_categories,
    soft_limit_per_tx,
    velocity_max_tx,
    velocity_window_sec,
  } = req.body ?? {};

  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: 'name_required' });
  }
  if (typeof daily_limit !== 'number' || typeof hard_limit_per_tx !== 'number') {
    return res.status(400).json({ error: 'daily_limit_and_hard_limit_per_tx_required' });
  }
  if (!Array.isArray(allowed_categories) || allowed_categories.length === 0) {
    return res.status(400).json({ error: 'allowed_categories_required' });
  }

  const wallet = await ledger.provisionAgentWallet();
  const policy: Policy = {
    daily_limit,
    hard_limit_per_tx,
    allowed_categories,
    soft_limit_per_tx,
    velocity_max_tx,
    velocity_window_sec,
  };
  const agent: Agent = {
    agent_id: `agt_${randomUUID().slice(0, 8)}`,
    name,
    wallet_address: wallet.address,
    wallet_seed: wallet.seed,
    wallet_funded: wallet.funded,
    policy_id: `pol_${randomUUID().slice(0, 8)}`,
    policy,
    frozen: false,
    created_at: new Date().toISOString(),
  };
  await getStore().createAgent(agent);

  return res.status(201).json({
    agent_id: agent.agent_id,
    wallet_address: agent.wallet_address,
    wallet_funded: agent.wallet_funded,
    policy_id: agent.policy_id,
    explorer: `${config.xrpl.explorerAccountBase}${agent.wallet_address}`,
  });
});

/** GET /agents — list all agents (seeds stripped). */
agentsRouter.get('/', async (_req, res) => {
  const agents = await getStore().listAgents();
  res.json(agents.map(publicAgent));
});

/** GET /agents/:id — fetch one agent. */
agentsRouter.get('/:id', async (req, res) => {
  const agent = await getStore().getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'agent_not_found' });
  return res.json(publicAgent(agent));
});

/** PATCH /agents/:id/policy — update policy. Requires human authorization. */
agentsRouter.patch('/:id/policy', humanAuth, async (req, res) => {
  const agent = await getStore().getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'agent_not_found' });

  const updatable = [
    'daily_limit',
    'hard_limit_per_tx',
    'soft_limit_per_tx',
    'allowed_categories',
    'velocity_max_tx',
    'velocity_window_sec',
  ] as const;
  const body = req.body ?? {};
  const target = agent.policy as unknown as Record<string, unknown>;
  for (const key of updatable) {
    if (key in body) target[key] = body[key];
  }
  await getStore().updateAgent(agent);
  return res.json(publicAgent(agent));
});

// Kill switch. Both directions require human authorization — an agent must not
// be able to lift its own freeze (the freeze is "pending human review").
agentsRouter.post('/:id/freeze', humanAuth, (req, res) => setFrozen(req.params.id, true, res));
agentsRouter.post('/:id/unfreeze', humanAuth, (req, res) => setFrozen(req.params.id, false, res));

async function setFrozen(id: string, frozen: boolean, res: import('express').Response) {
  const agent = await getStore().getAgent(id);
  if (!agent) return res.status(404).json({ error: 'agent_not_found' });
  agent.frozen = frozen;
  await getStore().updateAgent(agent);
  return res.json({ agent_id: agent.agent_id, frozen: agent.frozen });
}

/** Strip the wallet seed before returning an agent over the API. */
function publicAgent(a: Agent) {
  const { wallet_seed, ...safe } = a;
  return safe;
}
