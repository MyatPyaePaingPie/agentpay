import { Router, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { getStore } from '../store';
import { ledger } from '../xrpl/ledger';
import { humanAuth, requireOrg, callerMayAccess, accessDenialStatus } from '../middleware/auth';
import { generateAgentToken, hashToken } from '../util/tokens';
import { config } from '../config';
import { Agent, Policy } from '../types';

export const agentsRouter = Router();

const NUMERIC_POLICY_FIELDS = [
  'daily_limit',
  'hard_limit_per_tx',
  'soft_limit_per_tx',
  'velocity_max_tx',
  'velocity_window_sec',
  'capital_envelope',
  'max_position_per_tx',
] as const;

/** Validate a policy field value; returns an error code or null if valid. */
function validatePolicyField(key: string, value: unknown): string | null {
  if (key === 'allowed_categories') {
    if (!Array.isArray(value) || value.length === 0 || !value.every((c) => typeof c === 'string')) {
      return 'allowed_categories_must_be_nonempty_string_array';
    }
    return null;
  }
  if ((NUMERIC_POLICY_FIELDS as readonly string[]).includes(key)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return `${key}_must_be_a_nonnegative_number`;
    }
  }
  return null;
}

/** POST /agents — provision an agent: funded identity wallet + scoped token + policy. */
agentsRouter.post('/', requireOrg, async (req, res) => {
  const caller = res.locals.caller!;
  const body = req.body ?? {};
  const { name } = body;

  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: 'name_required' });
  }
  const agentType = body.agent_type ?? 'cost';
  if (agentType !== 'cost' && agentType !== 'revenue') {
    return res.status(400).json({ error: 'agent_type_must_be_cost_or_revenue' });
  }
  // Validate every provided policy field up front.
  for (const key of ['allowed_categories', ...NUMERIC_POLICY_FIELDS]) {
    if (key in body) {
      const err = validatePolicyField(key, body[key]);
      if (err) return res.status(400).json({ error: err });
    }
  }
  if (!Array.isArray(body.allowed_categories) || body.allowed_categories.length === 0) {
    return res.status(400).json({ error: 'allowed_categories_required' });
  }
  // Type-specific required controls.
  if (agentType === 'cost') {
    if (typeof body.daily_limit !== 'number' || typeof body.hard_limit_per_tx !== 'number') {
      return res.status(400).json({ error: 'daily_limit_and_hard_limit_per_tx_required' });
    }
  } else {
    if (typeof body.capital_envelope !== 'number' || typeof body.max_position_per_tx !== 'number') {
      return res.status(400).json({ error: 'capital_envelope_and_max_position_per_tx_required' });
    }
  }

  const wallet = await ledger.provisionAgentWallet();
  const agentToken = generateAgentToken();
  const policy: Policy = {
    // Cost controls (unused/0 for revenue agents).
    daily_limit: body.daily_limit ?? 0,
    hard_limit_per_tx: body.hard_limit_per_tx ?? 0,
    allowed_categories: body.allowed_categories,
    soft_limit_per_tx: body.soft_limit_per_tx,
    velocity_max_tx: body.velocity_max_tx,
    velocity_window_sec: body.velocity_window_sec,
    // Revenue controls.
    capital_envelope: body.capital_envelope,
    max_position_per_tx: body.max_position_per_tx,
  };
  const agent: Agent = {
    agent_id: `agt_${randomUUID().slice(0, 8)}`,
    org_id: caller.orgId,
    agent_type: agentType,
    name,
    wallet_address: wallet.address,
    wallet_seal: wallet.seal,
    wallet_funded: wallet.funded,
    agent_token_hash: hashToken(agentToken),
    policy_id: `pol_${randomUUID().slice(0, 8)}`,
    policy,
    frozen: false,
    created_at: new Date().toISOString(),
  };
  await getStore().createAgent(agent);

  return res.status(201).json({
    agent_id: agent.agent_id,
    agent_type: agent.agent_type,
    wallet_address: agent.wallet_address,
    wallet_funded: agent.wallet_funded,
    policy_id: agent.policy_id,
    // Shown ONCE. Give this scoped token to the agent runtime; never the org key.
    agent_token: agentToken,
    explorer: `${config.xrpl.explorerAccountBase}${agent.wallet_address}`,
  });
});

/** GET /agents — list agents in the caller's org (operators only). */
agentsRouter.get('/', requireOrg, async (_req, res) => {
  const caller = res.locals.caller!;
  const agents = await getStore().listAgents(caller.orgId);
  res.json(agents.map(publicAgent));
});

/** GET /agents/:id — fetch one agent the caller is allowed to see. */
agentsRouter.get('/:id', async (req, res) => {
  const agent = await getStore().getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(accessDenialStatus(res.locals.caller)).json({ error: 'agent_not_found' });
  }
  return res.json(publicAgent(agent));
});

/** PATCH /agents/:id/policy — operators only, human-authorized, validated. */
agentsRouter.patch('/:id/policy', requireOrg, humanAuth, async (req, res) => {
  const agent = await getStore().getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(404).json({ error: 'agent_not_found' });
  }

  const updatable = ['allowed_categories', ...NUMERIC_POLICY_FIELDS] as const;
  const body = req.body ?? {};
  for (const key of updatable) {
    if (key in body) {
      const err = validatePolicyField(key, body[key]);
      if (err) return res.status(400).json({ error: err });
    }
  }
  const target = agent.policy as unknown as Record<string, unknown>;
  for (const key of updatable) {
    if (key in body) target[key] = body[key];
  }
  await getStore().updateAgent(agent);
  return res.json(publicAgent(agent));
});

// Kill switch — operators only, human-authorized. An agent cannot lift its own freeze.
agentsRouter.post('/:id/freeze', requireOrg, humanAuth, (req, res) => setFrozen(req.params.id, true, res));
agentsRouter.post('/:id/unfreeze', requireOrg, humanAuth, (req, res) => setFrozen(req.params.id, false, res));

async function setFrozen(id: string, frozen: boolean, res: Response) {
  const agent = await getStore().getAgent(id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(404).json({ error: 'agent_not_found' });
  }
  agent.frozen = frozen;
  await getStore().updateAgent(agent);
  return res.json({ agent_id: agent.agent_id, frozen: agent.frozen });
}

/** Strip secrets (sealed wallet key, token hash) before returning an agent over the API. */
function publicAgent(a: Agent) {
  const { wallet_seal, agent_token_hash, ...safe } = a;
  return safe;
}
