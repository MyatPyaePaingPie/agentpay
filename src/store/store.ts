import { Agent, AgentType, Transaction } from '../types';
import { decide, computePnl, Pnl, startOfUtcDay, velocityWindowStart } from '../policy/engine';

export type { Pnl };

/** Per-agent capital aggregate used to roll up org fitness. Amounts in cents. */
export interface AgentLedger {
  agent_id: string;
  name: string;
  agent_type: AgentType;
  deployedCents: number;   // Σ approved spend (revenue: deployed capital; cost: burn)
  returnedCents: number;   // Σ returns (revenue only)
}

/** Input to recording a revenue inflow (a capital return). */
export interface RecordReturnInput {
  agentId: string;
  tx_id: string;
  amount: number;        // integer cents
  source?: string;
  task_context?: string;
  now: Date;
}

/** Input to an atomic spend reservation. */
export interface ReserveSpendInput {
  agentId: string;
  tx_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
  idempotencyKey?: string;
  now: Date;
}

/** Result of an atomic spend reservation. */
export interface ReserveSpendResult {
  decision: 'approved' | 'declined';
  reason?: string;
  escalated: boolean;
  froze: boolean;        // velocity breach froze the wallet
  replayed: boolean;     // idempotent hit — no new reservation made
  tx: Transaction;       // persisted row (approved → ledger 'pending'; declined → 'none')
}

/** Audit outcome written back after the (slow) on-chain call completes. */
export interface AuditUpdate {
  ledger: Transaction['ledger'];
  tx_hash?: string;
  audit_hash?: string;
  audit_signer?: Transaction['audit_signer'];
}

/**
 * Storage abstraction. Async so the same interface backs both the in-memory POC
 * store and the PostgreSQL store. The spend decision lives in `reserveSpend`,
 * which MUST be atomic per agent (no two concurrent calls may both approve past
 * a limit) — that invariant is what makes the limits real.
 */
export interface Store {
  init(): Promise<void>;
  createAgent(agent: Agent): Promise<Agent>;
  getAgent(id: string): Promise<Agent | undefined>;
  getAgentByTokenHash(hash: string): Promise<Agent | undefined>;
  listAgents(orgId: string): Promise<Agent[]>;
  updateAgent(agent: Agent): Promise<Agent>;
  listTransactions(agentId: string): Promise<Transaction[]>;
  /** Atomic, race-free spend decision + reservation. */
  reserveSpend(input: ReserveSpendInput): Promise<ReserveSpendResult>;
  /** Write the on-chain audit outcome onto a previously reserved transaction. */
  finalizeAudit(txId: string, update: AuditUpdate): Promise<void>;
  /** Record a revenue inflow (capital return) for a revenue agent. */
  recordReturn(input: RecordReturnInput): Promise<{ tx: Transaction; pnl: Pnl }>;
  /** Realized P&L snapshot for an agent. */
  getPnl(agentId: string): Promise<Pnl>;
  /** Per-agent capital aggregates for every agent in an org (for the fitness rollup). */
  orgLedgerSummary(orgId: string): Promise<AgentLedger[]>;
  close(): Promise<void>;
}

/** Build the persisted transaction row from a reservation decision. */
export function buildReservedTx(
  input: ReserveSpendInput,
  decision: 'approved' | 'declined',
  reason: string | undefined,
  escalated: boolean,
): Transaction {
  return {
    tx_id: input.tx_id,
    agent_id: input.agentId,
    kind: 'spend',
    vendor: input.vendor,
    amount: input.amount,
    category: input.category,
    task_context: input.task_context,
    decision,
    reason,
    escalated,
    idempotency_key: input.idempotencyKey,
    // Approved rows start 'pending' (reserved); the on-chain call resolves them.
    ledger: decision === 'approved' ? 'pending' : 'none',
    audit_signer: decision === 'approved' ? undefined : 'none',
    timestamp: input.now.toISOString(),
  };
}

export class InMemoryStore implements Store {
  private agents = new Map<string, Agent>();
  private txs = new Map<string, Transaction[]>();
  /** Per-agent serialization tail — gives reserveSpend an atomic critical section. */
  private locks = new Map<string, Promise<void>>();

  async init(): Promise<void> {
    /* nothing to set up */
  }

  private runExclusive<T>(agentId: string, fn: () => Promise<T> | T): Promise<T> {
    const tail = this.locks.get(agentId) ?? Promise.resolve();
    const run = tail.then(() => fn());
    this.locks.set(agentId, run.then(
      () => undefined,
      () => undefined,
    ));
    return run;
  }

  async createAgent(agent: Agent): Promise<Agent> {
    this.agents.set(agent.agent_id, agent);
    this.txs.set(agent.agent_id, []);
    return agent;
  }

  async getAgent(id: string): Promise<Agent | undefined> {
    return this.agents.get(id);
  }

  async getAgentByTokenHash(hash: string): Promise<Agent | undefined> {
    for (const a of this.agents.values()) if (a.agent_token_hash === hash) return a;
    return undefined;
  }

  async listAgents(orgId: string): Promise<Agent[]> {
    return [...this.agents.values()].filter((a) => a.org_id === orgId);
  }

  async updateAgent(agent: Agent): Promise<Agent> {
    this.agents.set(agent.agent_id, agent);
    return agent;
  }

  async listTransactions(agentId: string): Promise<Transaction[]> {
    return this.txs.get(agentId) ?? [];
  }

  async reserveSpend(input: ReserveSpendInput): Promise<ReserveSpendResult> {
    return this.runExclusive(input.agentId, () => {
      const history = this.txs.get(input.agentId) ?? [];

      // Idempotency: a replayed key returns the original outcome, no new spend.
      if (input.idempotencyKey) {
        const existing = history.find((t) => t.idempotency_key === input.idempotencyKey);
        if (existing) {
          return {
            decision: existing.decision,
            reason: existing.reason,
            escalated: existing.escalated,
            froze: false,
            replayed: true,
            tx: existing,
          };
        }
      }

      const agent = this.agents.get(input.agentId)!;
      const dayStart = startOfUtcDay(input.now);
      const spends = history.filter((t) => t.kind === 'spend' && t.decision === 'approved');
      const approvedTodaySum = spends
        .filter((t) => Date.parse(t.timestamp) >= dayStart)
        .reduce((s, t) => s + t.amount, 0);
      const windowStart = agent.policy.velocity_window_sec
        ? velocityWindowStart(input.now, agent.policy.velocity_window_sec)
        : 0;
      const recentApprovedCount = spends.filter((t) => Date.parse(t.timestamp) >= windowStart).length;
      const deployedCents = spends.reduce((s, t) => s + t.amount, 0);
      const returnedCents = history.filter((t) => t.kind === 'return').reduce((s, t) => s + t.amount, 0);

      const verdict = decide(
        agent,
        { amount: input.amount, category: input.category },
        { approvedTodaySum, recentApprovedCount, deployedCents, returnedCents },
      );

      let froze = false;
      if (verdict.reason === 'velocity_exceeded' && !agent.frozen) {
        agent.frozen = true;
        froze = true;
      }

      const tx = buildReservedTx(input, verdict.decision, verdict.reason, verdict.escalated);
      history.push(tx);
      this.txs.set(input.agentId, history);

      return { ...verdict, froze, replayed: false, tx };
    });
  }

  async finalizeAudit(txId: string, update: AuditUpdate): Promise<void> {
    for (const list of this.txs.values()) {
      const tx = list.find((t) => t.tx_id === txId);
      if (tx) {
        tx.ledger = update.ledger;
        tx.tx_hash = update.tx_hash;
        tx.audit_hash = update.audit_hash;
        tx.audit_signer = update.audit_signer;
        return;
      }
    }
  }

  async recordReturn(input: RecordReturnInput): Promise<{ tx: Transaction; pnl: Pnl }> {
    return this.runExclusive(input.agentId, () => {
      const history = this.txs.get(input.agentId) ?? [];
      const tx: Transaction = {
        tx_id: input.tx_id,
        agent_id: input.agentId,
        kind: 'return',
        vendor: input.source ?? 'return',
        amount: input.amount,
        category: 'return',
        task_context: input.task_context,
        decision: 'approved',
        escalated: false,
        ledger: 'none',
        audit_signer: 'none',
        timestamp: input.now.toISOString(),
      };
      history.push(tx);
      this.txs.set(input.agentId, history);
      return { tx, pnl: this.pnlFrom(history) };
    });
  }

  async getPnl(agentId: string): Promise<Pnl> {
    return this.pnlFrom(this.txs.get(agentId) ?? []);
  }

  async orgLedgerSummary(orgId: string): Promise<AgentLedger[]> {
    return [...this.agents.values()]
      .filter((a) => a.org_id === orgId)
      .map((a) => {
        const txs = this.txs.get(a.agent_id) ?? [];
        return {
          agent_id: a.agent_id,
          name: a.name,
          agent_type: a.agent_type,
          deployedCents: txs
            .filter((t) => t.kind === 'spend' && t.decision === 'approved')
            .reduce((s, t) => s + t.amount, 0),
          returnedCents: txs.filter((t) => t.kind === 'return').reduce((s, t) => s + t.amount, 0),
        };
      });
  }

  private pnlFrom(history: Transaction[]): Pnl {
    const deployed = history
      .filter((t) => t.kind === 'spend' && t.decision === 'approved')
      .reduce((s, t) => s + t.amount, 0);
    const returned = history.filter((t) => t.kind === 'return').reduce((s, t) => s + t.amount, 0);
    return computePnl(deployed, returned);
  }

  async close(): Promise<void> {
    /* nothing to tear down */
  }
}
