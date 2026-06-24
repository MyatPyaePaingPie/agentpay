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
  name: string;
  wallet_address: string;       // XRPL classic address — the agent's identity
  wallet_seed?: string;         // POC ONLY: kept in store, never returned by the API
  wallet_funded: boolean;       // funded on the testnet → can sign its own audit entries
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
  amount: number;
  category: Category;
  task_context?: string;
  decision: Decision;
  reason?: string;              // decline reason or escalation note
  escalated: boolean;
  tx_hash?: string;             // XRPL on-chain audit hash (approved only)
  ledger: 'xrpl-testnet' | 'simulated' | 'none';
  audit_signer?: 'agent' | 'platform' | 'none'; // who signed the on-chain entry
  timestamp: string;
}
