import { Agent } from '../types';

export interface PolicyRequest {
  amount: number;
  category: string;
}

/**
 * Pre-aggregated spend context, computed atomically inside the spend lock so the
 * decision can never race a concurrent approval. `approvedTodaySum` and
 * `recentApprovedCount` include in-flight reservations (approved rows not yet
 * confirmed on-chain), so reserved spend counts against the limit immediately.
 */
export interface SpendContext {
  approvedTodaySum: number;
  recentApprovedCount: number;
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

  // Amount must be a positive, finite number. Guards against NaN/strings that
  // could slip past a corrupted policy comparison.
  if (typeof req.amount !== 'number' || !Number.isFinite(req.amount) || req.amount <= 0) {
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

  // Hard per-transaction ceiling.
  if (req.amount > p.hard_limit_per_tx) {
    return { decision: 'declined', reason: 'hard_limit_per_tx_exceeded', escalated: false };
  }

  // Daily limit — reserved + confirmed spend today, plus this request.
  if (ctx.approvedTodaySum + req.amount > p.daily_limit) {
    return { decision: 'declined', reason: 'daily_limit_exceeded', escalated: false };
  }

  // Velocity control — anomalous approved-transaction rate is itself a red flag.
  if (p.velocity_max_tx && p.velocity_window_sec) {
    if (ctx.recentApprovedCount + 1 > p.velocity_max_tx) {
      return { decision: 'declined', reason: 'velocity_exceeded', escalated: false };
    }
  }

  // Soft limit — within hard limit but above threshold: proceed, but flag for review.
  if (p.soft_limit_per_tx && req.amount > p.soft_limit_per_tx) {
    return { decision: 'approved', reason: 'soft_limit_exceeded_escalated', escalated: true };
  }

  return { decision: 'approved', escalated: false };
}
