import { Agent, Transaction } from '../types';

export interface PolicyRequest {
  amount: number;
  category: string;
}

export interface PolicyResult {
  decision: 'approved' | 'declined';
  reason?: string;
  escalated: boolean;
}

function startOfUtcDay(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/**
 * Pure policy evaluation — the cage every agent operates inside.
 *
 * Checks run in order of severity so the returned reason is the most
 * fundamental violation. The agent never bypasses this; it cannot self-modify
 * the policy (that requires a separate human-authorized PATCH).
 */
export function evaluate(
  agent: Agent,
  req: PolicyRequest,
  history: Transaction[],
  now: Date,
): PolicyResult {
  const p = agent.policy;

  // Kill switch / freeze — nothing moves on a frozen wallet.
  if (agent.frozen) {
    return { decision: 'declined', reason: 'wallet_frozen', escalated: false };
  }

  if (!(req.amount > 0) || !Number.isFinite(req.amount)) {
    return { decision: 'declined', reason: 'invalid_amount', escalated: false };
  }

  // Category lock — spend only in pre-approved categories.
  if (!p.allowed_categories.includes(req.category)) {
    return { decision: 'declined', reason: 'category_not_allowed', escalated: false };
  }

  // Hard per-transaction ceiling.
  if (req.amount > p.hard_limit_per_tx) {
    return { decision: 'declined', reason: 'hard_limit_per_tx_exceeded', escalated: false };
  }

  // Daily limit — sum of today's approved spend plus this request.
  const dayStart = startOfUtcDay(now);
  const approvedToday = history
    .filter((t) => t.decision === 'approved' && Date.parse(t.timestamp) >= dayStart)
    .reduce((sum, t) => sum + t.amount, 0);
  if (approvedToday + req.amount > p.daily_limit) {
    return { decision: 'declined', reason: 'daily_limit_exceeded', escalated: false };
  }

  // Velocity control — anomalous transaction rate is itself a red flag.
  if (p.velocity_max_tx && p.velocity_window_sec) {
    const windowStart = now.getTime() - p.velocity_window_sec * 1000;
    const recent = history.filter(
      (t) => t.decision === 'approved' && Date.parse(t.timestamp) >= windowStart,
    ).length;
    if (recent + 1 > p.velocity_max_tx) {
      return { decision: 'declined', reason: 'velocity_exceeded', escalated: false };
    }
  }

  // Soft limit — within hard limit but above threshold: proceed, but flag for review.
  if (p.soft_limit_per_tx && req.amount > p.soft_limit_per_tx) {
    return { decision: 'approved', reason: 'soft_limit_exceeded_escalated', escalated: true };
  }

  return { decision: 'approved', escalated: false };
}
