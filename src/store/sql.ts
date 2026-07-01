import { Agent, AgentType, Policy, Transaction } from '../types';
import { decide, computePnl, Pnl, startOfUtcDay, velocityWindowStart } from '../policy/engine';
import {
  Store,
  ReserveSpendInput,
  ReserveSpendResult,
  RecordReturnInput,
  AuditUpdate,
  AgentLedger,
  buildReservedTx,
} from './store';

/**
 * Minimal query surface shared by node-postgres (`pg.Pool`) and PGlite. Both
 * expose `.query(text, params) -> { rows }` with `$1` placeholders. `transaction`
 * runs a callback on a single pinned connection inside BEGIN/COMMIT — required
 * for the advisory-locked critical section in reserveSpend().
 */
export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction?<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

/** Canonical schema. Stored timestamps are ISO text for lossless round-tripping. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agents (
  agent_id         text PRIMARY KEY,
  org_id           text NOT NULL,
  agent_type       text NOT NULL DEFAULT 'cost',
  name             text NOT NULL,
  wallet_address   text NOT NULL,
  wallet_seal      text,
  wallet_funded    boolean NOT NULL DEFAULT false,
  agent_token_hash text NOT NULL,
  policy_id        text NOT NULL,
  policy           jsonb NOT NULL,
  frozen           boolean NOT NULL DEFAULT false,
  created_at       text NOT NULL
);

CREATE INDEX IF NOT EXISTS agents_org ON agents (org_id);
CREATE INDEX IF NOT EXISTS agents_token ON agents (agent_token_hash);

CREATE TABLE IF NOT EXISTS transactions (
  seq             bigint GENERATED ALWAYS AS IDENTITY,
  tx_id           text PRIMARY KEY,
  agent_id        text NOT NULL REFERENCES agents(agent_id),
  kind            text NOT NULL DEFAULT 'spend',
  vendor          text NOT NULL,
  amount          bigint NOT NULL,            -- integer minor units (cents)
  category        text NOT NULL,
  task_context    text,
  decision        text NOT NULL,
  reason          text,
  escalated       boolean NOT NULL DEFAULT false,
  idempotency_key text,
  tx_hash         text,
  audit_hash      text,
  ledger          text NOT NULL,
  audit_signer    text,
  timestamp       text NOT NULL
);

CREATE INDEX IF NOT EXISTS transactions_agent_seq ON transactions (agent_id, seq);
CREATE INDEX IF NOT EXISTS transactions_agent_decision_ts ON transactions (agent_id, decision, timestamp);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_idem ON transactions (agent_id, idempotency_key);
`;

interface AgentRow {
  agent_id: string;
  org_id: string;
  agent_type: AgentType;
  name: string;
  wallet_address: string;
  wallet_seal: string | null;
  wallet_funded: boolean;
  agent_token_hash: string;
  policy_id: string;
  policy: Policy | string;
  frozen: boolean;
  created_at: string;
}

interface TxRow {
  tx_id: string;
  agent_id: string;
  kind: 'spend' | 'return';
  vendor: string;
  amount: number | string; // bigint comes back as a string from node-postgres
  category: string;
  task_context: string | null;
  decision: 'approved' | 'declined';
  reason: string | null;
  escalated: boolean;
  idempotency_key: string | null;
  tx_hash: string | null;
  audit_hash: string | null;
  ledger: Transaction['ledger'];
  audit_signer: Transaction['audit_signer'] | null;
  timestamp: string;
}

function toAgent(r: AgentRow): Agent {
  const policy = typeof r.policy === 'string' ? (JSON.parse(r.policy) as Policy) : r.policy;
  return {
    agent_id: r.agent_id,
    org_id: r.org_id,
    agent_type: r.agent_type,
    name: r.name,
    wallet_address: r.wallet_address,
    wallet_seal: r.wallet_seal ?? undefined,
    wallet_funded: r.wallet_funded,
    agent_token_hash: r.agent_token_hash,
    policy_id: r.policy_id,
    policy,
    frozen: r.frozen,
    created_at: r.created_at,
  };
}

function toTx(r: TxRow): Transaction {
  return {
    tx_id: r.tx_id,
    agent_id: r.agent_id,
    kind: r.kind,
    vendor: r.vendor,
    amount: Number(r.amount), // bigint cents → number (exact within 2^53)
    category: r.category,
    task_context: r.task_context ?? undefined,
    decision: r.decision,
    reason: r.reason ?? undefined,
    escalated: r.escalated,
    idempotency_key: r.idempotency_key ?? undefined,
    tx_hash: r.tx_hash ?? undefined,
    audit_hash: r.audit_hash ?? undefined,
    ledger: r.ledger,
    audit_signer: r.audit_signer ?? undefined,
    timestamp: r.timestamp,
  };
}

const INSERT_TX = `INSERT INTO transactions
  (tx_id, agent_id, kind, vendor, amount, category, task_context, decision, reason, escalated, idempotency_key, tx_hash, ledger, audit_signer, timestamp)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`;

function insertParams(tx: Transaction): unknown[] {
  return [
    tx.tx_id, tx.agent_id, tx.kind, tx.vendor, tx.amount, tx.category, tx.task_context ?? null,
    tx.decision, tx.reason ?? null, tx.escalated, tx.idempotency_key ?? null,
    tx.tx_hash ?? null, tx.ledger, tx.audit_signer ?? null, tx.timestamp,
  ];
}

/** Store implementation backed by any Postgres-compatible Queryable. */
export class SqlStore implements Store {
  constructor(
    private db: Queryable,
    private onClose?: () => Promise<void>,
  ) {}

  async init(): Promise<void> {
    // Statements one at a time: the extended query protocol rejects multi-command queries.
    for (const stmt of SCHEMA_SQL.split(';')) {
      const sql = stmt.trim();
      if (sql) await this.db.query(sql);
    }
  }

  async createAgent(agent: Agent): Promise<Agent> {
    await this.db.query(
      `INSERT INTO agents
         (agent_id, org_id, agent_type, name, wallet_address, wallet_seal, wallet_funded, agent_token_hash, policy_id, policy, frozen, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        agent.agent_id, agent.org_id, agent.agent_type, agent.name, agent.wallet_address, agent.wallet_seal ?? null,
        agent.wallet_funded, agent.agent_token_hash, agent.policy_id, JSON.stringify(agent.policy),
        agent.frozen, agent.created_at,
      ],
    );
    return agent;
  }

  async getAgent(id: string): Promise<Agent | undefined> {
    const { rows } = await this.db.query<AgentRow>('SELECT * FROM agents WHERE agent_id = $1', [id]);
    return rows[0] ? toAgent(rows[0]) : undefined;
  }

  async getAgentByTokenHash(hash: string): Promise<Agent | undefined> {
    const { rows } = await this.db.query<AgentRow>('SELECT * FROM agents WHERE agent_token_hash = $1', [hash]);
    return rows[0] ? toAgent(rows[0]) : undefined;
  }

  async listAgents(orgId: string): Promise<Agent[]> {
    const { rows } = await this.db.query<AgentRow>(
      'SELECT * FROM agents WHERE org_id = $1 ORDER BY created_at ASC',
      [orgId],
    );
    return rows.map(toAgent);
  }

  async updateAgent(agent: Agent): Promise<Agent> {
    await this.db.query(
      `UPDATE agents
          SET org_id=$2, agent_type=$3, name=$4, wallet_address=$5, wallet_seal=$6, wallet_funded=$7,
              agent_token_hash=$8, policy_id=$9, policy=$10, frozen=$11, created_at=$12
        WHERE agent_id=$1`,
      [
        agent.agent_id, agent.org_id, agent.agent_type, agent.name, agent.wallet_address, agent.wallet_seal ?? null,
        agent.wallet_funded, agent.agent_token_hash, agent.policy_id, JSON.stringify(agent.policy),
        agent.frozen, agent.created_at,
      ],
    );
    return agent;
  }

  async listTransactions(agentId: string): Promise<Transaction[]> {
    const { rows } = await this.db.query<TxRow>(
      'SELECT * FROM transactions WHERE agent_id = $1 ORDER BY seq ASC',
      [agentId],
    );
    return rows.map(toTx);
  }

  async reserveSpend(input: ReserveSpendInput): Promise<ReserveSpendResult> {
    if (!this.db.transaction) {
      throw new Error('SqlStore requires a transactional Queryable for race-free spends');
    }
    return this.db.transaction(async (tx) => {
      // Serialize per-agent across ALL app instances sharing this database.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.agentId]);

      if (input.idempotencyKey) {
        const ex = await tx.query<TxRow>(
          'SELECT * FROM transactions WHERE agent_id=$1 AND idempotency_key=$2',
          [input.agentId, input.idempotencyKey],
        );
        if (ex.rows[0]) {
          const t = toTx(ex.rows[0]);
          return { decision: t.decision, reason: t.reason, escalated: t.escalated, froze: false, replayed: true, tx: t };
        }
      }

      const agentRes = await tx.query<AgentRow>('SELECT * FROM agents WHERE agent_id=$1', [input.agentId]);
      const agent = toAgent(agentRes.rows[0]);

      const dayStartIso = new Date(startOfUtcDay(input.now)).toISOString();
      const sumRes = await tx.query<{ s: number }>(
        "SELECT COALESCE(SUM(amount),0) AS s FROM transactions WHERE agent_id=$1 AND kind='spend' AND decision='approved' AND timestamp >= $2",
        [input.agentId, dayStartIso],
      );
      const approvedTodaySum = Number(sumRes.rows[0].s);

      const windowStartIso = agent.policy.velocity_window_sec
        ? new Date(velocityWindowStart(input.now, agent.policy.velocity_window_sec)).toISOString()
        : new Date(0).toISOString();
      const cntRes = await tx.query<{ c: number }>(
        "SELECT COUNT(*) AS c FROM transactions WHERE agent_id=$1 AND kind='spend' AND decision='approved' AND timestamp >= $2",
        [input.agentId, windowStartIso],
      );
      const recentApprovedCount = Number(cntRes.rows[0].c);

      // Revenue-agent aggregates (cheap; only consulted for revenue agents).
      const { deployedCents, returnedCents } = await this.deployedReturned(tx, input.agentId);

      const verdict = decide(
        agent,
        { amount: input.amount, category: input.category },
        { approvedTodaySum, recentApprovedCount, deployedCents, returnedCents },
      );

      let froze = false;
      if (verdict.reason === 'velocity_exceeded' && !agent.frozen) {
        await tx.query('UPDATE agents SET frozen=true WHERE agent_id=$1', [input.agentId]);
        froze = true;
      }

      const row = buildReservedTx(input, verdict.decision, verdict.reason, verdict.escalated);
      await tx.query(INSERT_TX, insertParams(row));

      return { ...verdict, froze, replayed: false, tx: row };
    });
  }

  async finalizeAudit(txId: string, update: AuditUpdate): Promise<void> {
    await this.db.query(
      'UPDATE transactions SET ledger=$2, tx_hash=$3, audit_hash=$4, audit_signer=$5 WHERE tx_id=$1',
      [txId, update.ledger, update.tx_hash ?? null, update.audit_hash ?? null, update.audit_signer ?? null],
    );
  }

  /** Deployed (approved spends) and returned (revenue inflows), in cents. */
  private async deployedReturned(q: Queryable, agentId: string): Promise<{ deployedCents: number; returnedCents: number }> {
    const res = await q.query<{ deployed: number; returned: number }>(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE kind='spend' AND decision='approved'), 0) AS deployed,
         COALESCE(SUM(amount) FILTER (WHERE kind='return'), 0) AS returned
       FROM transactions WHERE agent_id=$1`,
      [agentId],
    );
    return { deployedCents: Number(res.rows[0].deployed), returnedCents: Number(res.rows[0].returned) };
  }

  async recordReturn(input: RecordReturnInput): Promise<{ tx: Transaction; pnl: Pnl }> {
    if (!this.db.transaction) {
      throw new Error('SqlStore requires a transactional Queryable');
    }
    return this.db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.agentId]);
      const row: Transaction = {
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
      await tx.query(INSERT_TX, insertParams(row));
      const { deployedCents, returnedCents } = await this.deployedReturned(tx, input.agentId);
      return { tx: row, pnl: computePnl(deployedCents, returnedCents) };
    });
  }

  async getPnl(agentId: string): Promise<Pnl> {
    const { deployedCents, returnedCents } = await this.deployedReturned(this.db, agentId);
    return computePnl(deployedCents, returnedCents);
  }

  async orgLedgerSummary(orgId: string): Promise<AgentLedger[]> {
    const { rows } = await this.db.query<{
      agent_id: string; name: string; agent_type: AgentType; deployed: number | string; returned: number | string;
    }>(
      `SELECT a.agent_id, a.name, a.agent_type,
         COALESCE(SUM(t.amount) FILTER (WHERE t.kind='spend' AND t.decision='approved'), 0) AS deployed,
         COALESCE(SUM(t.amount) FILTER (WHERE t.kind='return'), 0) AS returned
       FROM agents a LEFT JOIN transactions t ON t.agent_id = a.agent_id
       WHERE a.org_id = $1
       GROUP BY a.agent_id, a.name, a.agent_type
       ORDER BY a.agent_id`,
      [orgId],
    );
    return rows.map((r) => ({
      agent_id: r.agent_id,
      name: r.name,
      agent_type: r.agent_type,
      deployedCents: Number(r.deployed),
      returnedCents: Number(r.returned),
    }));
  }

  async close(): Promise<void> {
    if (this.onClose) await this.onClose();
  }
}
