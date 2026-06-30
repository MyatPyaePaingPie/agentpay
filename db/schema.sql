-- AgentPay schema (PostgreSQL).
-- Applied automatically on boot by SqlStore.init(); kept here as the canonical
-- reference and for manual provisioning (psql -f db/schema.sql).

CREATE TABLE IF NOT EXISTS agents (
  agent_id         text PRIMARY KEY,
  org_id           text NOT NULL,                 -- owning tenant (from API key)
  agent_type       text NOT NULL DEFAULT 'cost',  -- 'cost' | 'revenue'
  name             text NOT NULL,
  wallet_address   text NOT NULL,
  wallet_seal      text,                          -- SEALED (AES-256-GCM) wallet seed; master key via KMS in prod
  wallet_funded    boolean NOT NULL DEFAULT false,
  agent_token_hash text NOT NULL,                 -- sha256 of the agent's scoped token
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
  kind            text NOT NULL DEFAULT 'spend',  -- 'spend' (outflow) | 'return' (revenue inflow)
  vendor          text NOT NULL,
  amount          double precision NOT NULL,
  category        text NOT NULL,
  task_context    text,
  decision        text NOT NULL,                  -- 'approved' | 'declined'
  reason          text,
  escalated       boolean NOT NULL DEFAULT false,
  idempotency_key text,
  tx_hash         text,                           -- XRPL on-chain audit hash
  ledger          text NOT NULL,                  -- 'pending'|'xrpl-testnet'|'simulated'|'none'
  audit_signer    text,                           -- 'agent' | 'platform' | 'none'
  timestamp       text NOT NULL
);

CREATE INDEX IF NOT EXISTS transactions_agent_seq ON transactions (agent_id, seq);
CREATE INDEX IF NOT EXISTS transactions_agent_decision_ts ON transactions (agent_id, decision, timestamp);
-- Backstop for the idempotency check performed inside the spend lock.
CREATE UNIQUE INDEX IF NOT EXISTS transactions_idem ON transactions (agent_id, idempotency_key);
