import { Agent, Policy, Transaction } from '../types';
import { evaluate, startOfUtcDay, velocityWindowStart } from '../policy/engine';
import {
  Store,
  ReserveSpendInput,
  ReserveSpendResult,
  AuditUpdate,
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
  name             text NOT NULL,
  wallet_address   text NOT NULL,
  wallet_seed      text,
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
  name: string;
  wallet_address: string;
  wallet_seed: string | null;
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
    name: r.name,
    wallet_address: r.wallet_address,
    wallet_seed: r.wallet_seed ?? undefined,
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
  (tx_id, agent_id, vendor, amount, category, task_context, decision, reason, escalated, idempotency_key, tx_hash, ledger, audit_signer, timestamp)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`;

function insertParams(tx: Transaction): unknown[] {
  return [
    tx.tx_id, tx.agent_id, tx.vendor, tx.amount, tx.category, tx.task_context ?? null,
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
         (agent_id, org_id, name, wallet_address, wallet_seed, wallet_funded, agent_token_hash, policy_id, policy, frozen, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        agent.agent_id, agent.org_id, agent.name, agent.wallet_address, agent.wallet_seed ?? null,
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
          SET org_id=$2, name=$3, wallet_address=$4, wallet_seed=$5, wallet_funded=$6,
              agent_token_hash=$7, policy_id=$8, policy=$9, frozen=$10, created_at=$11
        WHERE agent_id=$1`,
      [
        agent.agent_id, agent.org_id, agent.name, agent.wallet_address, agent.wallet_seed ?? null,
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
        "SELECT COALESCE(SUM(amount),0) AS s FROM transactions WHERE agent_id=$1 AND decision='approved' AND timestamp >= $2",
        [input.agentId, dayStartIso],
      );
      const approvedTodaySum = Number(sumRes.rows[0].s);

      const windowStartIso = agent.policy.velocity_window_sec
        ? new Date(velocityWindowStart(input.now, agent.policy.velocity_window_sec)).toISOString()
        : new Date(0).toISOString();
      const cntRes = await tx.query<{ c: number }>(
        "SELECT COUNT(*) AS c FROM transactions WHERE agent_id=$1 AND decision='approved' AND timestamp >= $2",
        [input.agentId, windowStartIso],
      );
      const recentApprovedCount = Number(cntRes.rows[0].c);

      const verdict = evaluate(
        agent,
        { amount: input.amount, category: input.category },
        { approvedTodaySum, recentApprovedCount },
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

  async close(): Promise<void> {
    if (this.onClose) await this.onClose();
  }
}
