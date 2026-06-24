export type Category = string;

/** Spending rules enforced at the infrastructure layer, not in agent code. */
export interface Policy {
  daily_limit: number;          // max total approved spend per UTC day
  hard_limit_per_tx: number;    // absolute ceiling for a single transaction
  soft_limit_per_tx?: number;   // above this: approved but escalated for human review
  allowed_categories: Category[];
  velocity_max_tx?: number;     // max approved tx within velocity_window_sec
  velocity_window_sec?: number;
}

/** An agent is a distinct economic actor with its own wallet and policy. */
export interface Agent {
  agent_id: string;
  org_id: string;               // owning tenant (resolved from the caller's API key)
  name: string;
  wallet_address: string;       // XRPL classic address — the agent's identity
  wallet_seed?: string;         // POC ONLY: kept in store, never returned by the API
  wallet_funded: boolean;       // funded on the testnet → can sign its own audit entries
  agent_token_hash: string;     // sha256 of the agent's scoped token (for /pay); raw token shown once
  policy_id: string;
  policy: Policy;
  frozen: boolean;              // kill switch / velocity freeze
  created_at: string;
}

export type Decision = 'approved' | 'declined';

/** An immutable record of one payment request and its policy outcome. */
export interface Transaction {
  tx_id: string;
  agent_id: string;
  vendor: string;
  amount: number;               // INTERNAL: integer cents. Serialized to dollars at the API edge.
  category: Category;
  task_context?: string;
  decision: Decision;
  reason?: string;              // decline reason or escalation note
  escalated: boolean;
  idempotency_key?: string;     // dedupes client retries within an agent
  tx_hash?: string;             // XRPL transaction hash (approved + confirmed)
  audit_hash?: string;          // sha256 of the audit record (what goes on-chain; PII stays off)
  // 'pending'      = approved + reserved, on-chain write in flight
  // 'xrpl-testnet' = confirmed on-chain
  // 'simulated'    = XRPL intentionally disabled (dev/offline)
  // 'failed'       = on-chain write attempted but failed → needs reconciliation
  // 'none'         = declined (nothing written)
  ledger: 'pending' | 'xrpl-testnet' | 'simulated' | 'failed' | 'none';
  audit_signer?: 'agent' | 'platform' | 'none'; // who signed the on-chain entry
  timestamp: string;
}
