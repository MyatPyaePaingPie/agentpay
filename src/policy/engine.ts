import { Agent } from '../types';
import { toCents } from '../util/money';

export interface PolicyRequest {
  amount: number; // integer cents
  category: string;
}

/**
 * Pre-aggregated spend context (all amounts in integer cents), computed
 * atomically inside the spend lock so the decision can never race a concurrent
 * approval. `approvedTodaySum` includes in-flight reservations (approved rows
 * not yet confirmed on-chain), so reserved spend counts against the limit
 * immediately.
 */
export interface SpendContext {
  approvedTodaySum: number;     // cents (cost agents)
  recentApprovedCount: number;  // cost agents
  deployedCents: number;        // Σ approved capital deployed (revenue agents)
  returnedCents: number;        // Σ capital returned (revenue agents)
}

/** Realized P&L snapshot for a revenue agent (all cents until serialized). */
export interface Pnl {
  deployed: number;
  returned: number;
  outstanding: number;          // deployed − returned (capital currently at risk)
  realized_pnl: number;         // returned − deployed (cash-flow basis)
  roi: number | null;           // realized_pnl / deployed, or null if nothing deployed
}

export function computePnl(deployedCents: number, returnedCents: number): Pnl {
  return {
    deployed: deployedCents,
    returned: returnedCents,
    outstanding: deployedCents - returnedCents,
    realized_pnl: returnedCents - deployedCents,
    roi: deployedCents > 0 ? (returnedCents - deployedCents) / deployedCents : null,
  };
}

export interface PolicyResult {
  decision: 'approved' | 'declined';
  reason?: string;
  escalated: boolean;
}

export function startOfUtcDay(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function velocityWindowStart(now: Date, windowSec: number): number {
  return now.getTime() - windowSec * 1000;
}

/**
 * Pure policy evaluation — the cage every agent operates inside. Takes
 * pre-aggregated context (not raw history) so it stays O(1) and so the caller
 * can compute those aggregates under a lock for race-free enforcement.
 *
 * Checks run in order of severity so the returned reason is the most
 * fundamental violation.
 */
export function evaluate(
  agent: Agent,
  req: PolicyRequest,
  ctx: SpendContext,
): PolicyResult {
  const p = agent.policy;

  // Kill switch / freeze — nothing moves on a frozen wallet.
  if (agent.frozen) {
    return { decision: 'declined', reason: 'wallet_frozen', escalated: false };
  }

  // Amount (cents) must be a positive integer. Guards against NaN/strings that
  // could slip past a corrupted comparison.
  if (!Number.isInteger(req.amount) || req.amount <= 0) {
    return { decision: 'declined', reason: 'invalid_amount', escalated: false };
  }

  // Policy limits must themselves be valid numbers (defends against a bad PATCH).
  if (!Number.isFinite(p.hard_limit_per_tx) || !Number.isFinite(p.daily_limit)) {
    return { decision: 'declined', reason: 'policy_misconfigured', escalated: false };
  }

  // Category lock — spend only in pre-approved categories.
  if (!p.allowed_categories.includes(req.category)) {
    return { decision: 'declined', reason: 'category_not_allowed', escalated: false };
  }

  // Hard per-transaction ceiling (compare in cents).
  if (req.amount > toCents(p.hard_limit_per_tx)) {
    return { decision: 'declined', reason: 'hard_limit_per_tx_exceeded', escalated: false };
  }

  // Daily limit — reserved + confirmed spend today, plus this request.
  if (ctx.approvedTodaySum + req.amount > toCents(p.daily_limit)) {
    return { decision: 'declined', reason: 'daily_limit_exceeded', escalated: false };
  }

  // Velocity control — anomalous approved-transaction rate is itself a red flag.
  if (p.velocity_max_tx && p.velocity_window_sec) {
    if (ctx.recentApprovedCount + 1 > p.velocity_max_tx) {
      return { decision: 'declined', reason: 'velocity_exceeded', escalated: false };
    }
  }

  // Soft limit — within hard limit but above threshold: proceed, but flag for review.
  if (p.soft_limit_per_tx && req.amount > toCents(p.soft_limit_per_tx)) {
    return { decision: 'approved', reason: 'soft_limit_exceeded_escalated', escalated: true };
  }

  return { decision: 'approved', escalated: false };
}

/**
 * Revenue-agent capital deployment (Phase 2). The cage here is a capital
 * envelope (how much may be outstanding at once) plus a per-deployment size cap.
 * P&L is tracked separately; this only governs whether capital may be deployed.
 */
export function evaluateRevenue(
  agent: Agent,
  req: PolicyRequest,
  ctx: SpendContext,
): PolicyResult {
  const p = agent.policy;

  if (agent.frozen) {
    return { decision: 'declined', reason: 'wallet_frozen', escalated: false };
  }
  if (!Number.isInteger(req.amount) || req.amount <= 0) {
    return { decision: 'declined', reason: 'invalid_amount', escalated: false };
  }
  if (p.capital_envelope == null || p.max_position_per_tx == null
      || !Number.isFinite(p.capital_envelope) || !Number.isFinite(p.max_position_per_tx)) {
    return { decision: 'declined', reason: 'policy_misconfigured', escalated: false };
  }
  // Category lock still applies (e.g. ['trading', 'arbitrage']).
  if (!p.allowed_categories.includes(req.category)) {
    return { decision: 'declined', reason: 'category_not_allowed', escalated: false };
  }
  // Per-deployment size cap.
  if (req.amount > toCents(p.max_position_per_tx)) {
    return { decision: 'declined', reason: 'position_size_exceeded', escalated: false };
  }
  // Capital envelope — outstanding (deployed − returned) plus this deployment.
  const outstanding = ctx.deployedCents - ctx.returnedCents;
  if (outstanding + req.amount > toCents(p.capital_envelope)) {
    return { decision: 'declined', reason: 'capital_envelope_exhausted', escalated: false };
  }
  return { decision: 'approved', escalated: false };
}

/** Dispatch to the right policy based on agent type. */
export function decide(agent: Agent, req: PolicyRequest, ctx: SpendContext): PolicyResult {
  return agent.agent_type === 'revenue'
    ? evaluateRevenue(agent, req, ctx)
    : evaluate(agent, req, ctx);
}
