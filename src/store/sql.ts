import { Agent, Policy, Transaction } from '../types';
import { Store } from './store';

/**
 * Minimal query surface shared by node-postgres (`pg.Pool`) and PGlite. Both
 * expose `.query(text, params) -> { rows }` with `$1` placeholders, so the same
 * SQL store runs in production (real Postgres) and in tests (embedded WASM PG).
 */
export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** Canonical schema. Stored timestamps are ISO text for lossless round-tripping. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agents (
  agent_id      text PRIMARY KEY,
  name          text NOT NULL,
  wallet_address text NOT NULL,
  wallet_seed   text,
  wallet_funded boolean NOT NULL DEFAULT false,
  policy_id     text NOT NULL,
  policy        jsonb NOT NULL,
  frozen        boolean NOT NULL DEFAULT false,
  created_at    text NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  tx_id        text PRIMARY KEY,
  agent_id     text NOT NULL REFERENCES agents(agent_id),
  vendor       text NOT NULL,
  amount       double precision NOT NULL,
  category     text NOT NULL,
  task_context text,
  decision     text NOT NULL,
  reason       text,
  escalated    boolean NOT NULL DEFAULT false,
  tx_hash      text,
  ledger       text NOT NULL,
  audit_signer text,
  timestamp    text NOT NULL
);

CREATE INDEX IF NOT EXISTS transactions_agent_seq ON transactions (agent_id, seq);
`;

interface AgentRow {
  agent_id: string;
  name: string;
  wallet_address: string;
  wallet_seed: string | null;
  wallet_funded: boolean;
  policy_id: string;
  policy: Policy | string;
  frozen: boolean;
  created_at: string;
}

interface TxRow {
  tx_id: string;
  agent_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context: string | null;
  decision: 'approved' | 'declined';
  reason: string | null;
  escalated: boolean;
  tx_hash: string | null;
  ledger: Transaction['ledger'];
  audit_signer: Transaction['audit_signer'] | null;
  timestamp: string;
}

function toAgent(r: AgentRow): Agent {
  // jsonb comes back parsed from pg, but as text from some drivers — handle both.
  const policy = typeof r.policy === 'string' ? (JSON.parse(r.policy) as Policy) : r.policy;
  return {
    agent_id: r.agent_id,
    name: r.name,
    wallet_address: r.wallet_address,
    wallet_seed: r.wallet_seed ?? undefined,
    wallet_funded: r.wallet_funded,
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
    amount: r.amount,
    category: r.category,
    task_context: r.task_context ?? undefined,
    decision: r.decision,
    reason: r.reason ?? undefined,
    escalated: r.escalated,
    tx_hash: r.tx_hash ?? undefined,
    ledger: r.ledger,
    audit_signer: r.audit_signer ?? undefined,
    timestamp: r.timestamp,
  };
}

/** Store implementation backed by any Postgres-compatible Queryable. */
export class SqlStore implements Store {
  constructor(
    private db: Queryable,
    private onClose?: () => Promise<void>,
  ) {}

  async init(): Promise<void> {
    // Run statements one at a time: the extended query protocol (used by PGlite
    // and prepared statements) rejects multiple commands in a single query.
    for (const stmt of SCHEMA_SQL.split(';')) {
      const sql = stmt.trim();
      if (sql) await this.db.query(sql);
    }
  }

  async createAgent(agent: Agent): Promise<Agent> {
    await this.db.query(
      `INSERT INTO agents
         (agent_id, name, wallet_address, wallet_seed, wallet_funded, policy_id, policy, frozen, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        agent.agent_id,
        agent.name,
        agent.wallet_address,
        agent.wallet_seed ?? null,
        agent.wallet_funded,
        agent.policy_id,
        JSON.stringify(agent.policy),
        agent.frozen,
        agent.created_at,
      ],
    );
    return agent;
  }

  async getAgent(id: string): Promise<Agent | undefined> {
    const { rows } = await this.db.query<AgentRow>('SELECT * FROM agents WHERE agent_id = $1', [id]);
    return rows[0] ? toAgent(rows[0]) : undefined;
  }

  async listAgents(): Promise<Agent[]> {
    const { rows } = await this.db.query<AgentRow>('SELECT * FROM agents ORDER BY created_at ASC');
    return rows.map(toAgent);
  }

  async updateAgent(agent: Agent): Promise<Agent> {
    await this.db.query(
      `UPDATE agents
          SET name=$2, wallet_address=$3, wallet_seed=$4, wallet_funded=$5,
              policy_id=$6, policy=$7, frozen=$8, created_at=$9
        WHERE agent_id=$1`,
      [
        agent.agent_id,
        agent.name,
        agent.wallet_address,
        agent.wallet_seed ?? null,
        agent.wallet_funded,
        agent.policy_id,
        JSON.stringify(agent.policy),
        agent.frozen,
        agent.created_at,
      ],
    );
    return agent;
  }

  async addTransaction(tx: Transaction): Promise<Transaction> {
    await this.db.query(
      `INSERT INTO transactions
         (tx_id, agent_id, vendor, amount, category, task_context, decision, reason, escalated, tx_hash, ledger, audit_signer, timestamp)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        tx.tx_id,
        tx.agent_id,
        tx.vendor,
        tx.amount,
        tx.category,
        tx.task_context ?? null,
        tx.decision,
        tx.reason ?? null,
        tx.escalated,
        tx.tx_hash ?? null,
        tx.ledger,
        tx.audit_signer ?? null,
        tx.timestamp,
      ],
    );
    return tx;
  }

  async listTransactions(agentId: string): Promise<Transaction[]> {
    const { rows } = await this.db.query<TxRow>(
      'SELECT * FROM transactions WHERE agent_id = $1 ORDER BY seq ASC',
      [agentId],
    );
    return rows.map(toTx);
  }

  async close(): Promise<void> {
    if (this.onClose) await this.onClose();
  }
}
