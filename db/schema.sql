-- AgentPay schema (PostgreSQL).
-- Applied automatically on boot by SqlStore.init(); kept here as the canonical
-- reference and for manual provisioning (psql -f db/schema.sql).

CREATE TABLE IF NOT EXISTS agents (
  agent_id      text PRIMARY KEY,
  name          text NOT NULL,
  wallet_address text NOT NULL,
  wallet_seed   text,                         -- POC ONLY: use a KMS/HSM in production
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
  decision     text NOT NULL,                 -- 'approved' | 'declined'
  reason       text,
  escalated    boolean NOT NULL DEFAULT false,
  tx_hash      text,                           -- XRPL on-chain audit hash
  ledger       text NOT NULL,                  -- 'xrpl-testnet' | 'simulated' | 'none'
  audit_signer text,                           -- 'agent' | 'platform' | 'none'
  timestamp    text NOT NULL
);

CREATE INDEX IF NOT EXISTS transactions_agent_seq ON transactions (agent_id, seq);
