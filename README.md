# AgentPay — POC

**The policy and identity layer for AI agent spending.**

AgentPay sits between an AI agent runtime and existing payment rails. It gives
every agent three things it doesn't have today: **identity** (its own wallet and
credentials), **policy** (spend rules enforced at the infrastructure level), and
**verifiability** (an on-chain audit trail). We never hold funds — we decide
whether money moves and log that it moved.

This repo is the Week 1–4 POC: agent provisioning + a JSON policy engine +
payment request flow + an XRPL-testnet audit trail, behind an API-key gate.

---

## Quickstart

```bash
cd agentpay
cp .env.example .env          # optional — sane defaults work out of the box
npm install

# Fastest, fully offline (audit trail simulated):
#   set XRPL_ENABLED=false in .env
# Real, explorer-verifiable tx hashes (default): leave XRPL_ENABLED=true

npm run dev                   # terminal 1 — starts server on :4000
npm run demo                  # terminal 2 — runs the full 10-step flow
```

`npm run typecheck` runs the TypeScript compiler with no emit.

---

## API

All `/agents*` routes require the header `x-api-key: <API_KEY>` (default `demo-key`).

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/agents` | Provision an agent — creates an XRPL identity wallet + policy |
| `GET` | `/agents` | List agents |
| `GET` | `/agents/:id` | Get one agent (wallet seed never returned) |
| `POST` | `/agents/:id/pay` | Request a payment → policy check → approve/decline |
| `GET` | `/agents/:id/transactions` | Per-agent spend history with on-chain tx hashes |
| `PATCH` | `/agents/:id/policy` | Update policy — **requires** `x-human-auth` header |
| `POST` | `/agents/:id/freeze` · `/unfreeze` | Kill switch |

### Provision

```http
POST /agents
{ "name": "research-agent-01", "daily_limit": 50, "hard_limit_per_tx": 20,
  "soft_limit_per_tx": 15, "allowed_categories": ["data", "compute"],
  "velocity_max_tx": 8, "velocity_window_sec": 60 }
→ 201 { agent_id, wallet_address, policy_id, explorer }
```

### Request a payment

```http
POST /agents/{agent_id}/pay
{ "vendor": "openai.com", "amount": 12.00, "category": "compute",
  "task_context": "research-task-447" }
→ 200 { status: "approved", tx_hash, ledger, explorer }
   or  { status: "declined", reason: "daily_limit_exceeded" }
```

---

## Safety model (all enforced at the infrastructure layer)

| Layer | Decline reason / behavior |
|---|---|
| Hard per-tx limit | `hard_limit_per_tx_exceeded` |
| Daily limit | `daily_limit_exceeded` (sum of today's approved spend) |
| Category lock | `category_not_allowed` |
| Soft limit + escalation | approved with `escalated: true` |
| Velocity control | `velocity_exceeded` → **auto-freezes** the wallet |
| Kill switch | `wallet_frozen` while frozen |

The agent cannot change its own policy: `PATCH /policy` requires a human
authorization token. The policy engine (`src/policy/engine.ts`) is a pure
function — trivially unit-testable.

---

## Architecture

```
src/
  index.ts            bootstrap (init store, connect XRPL, start server)
  app.ts              express wiring + CORS + API-key gate
  config.ts           env-resolved config
  types.ts            Agent / Policy / Transaction
  policy/engine.ts    pure policy evaluation (the cage)
  store/store.ts      async Store interface + in-memory impl
  store/sql.ts        SqlStore over a Postgres-compatible Queryable
  store/postgres.ts   production store (node-postgres pool)
  store/index.ts      store factory (Postgres if DATABASE_URL, else in-memory)
  xrpl/ledger.ts      testnet audit trail, agent-signed (fallback-first)
  routes/             agents + payments
  middleware/         auth (api key + human auth), error handling
db/schema.sql         canonical Postgres schema
docker-compose.yml    local Postgres
scripts/demo.ts       end-to-end demo of every safety layer
scripts/test-store.ts store contract test (in-memory + PGlite)
sdk/                  runtime SDK: typed client + LangChain + AutoGen adapters
dashboard/            React operator console (Vite + TS)
```

### Persistence

In-memory by default (zero setup). Set `DATABASE_URL` to use PostgreSQL — the
`SqlStore` runs the exact SQL against `node-postgres` in production and against
PGlite in `npm run test:store`, so the data layer is verified with no infra:

```bash
docker compose up -d
DATABASE_URL=postgres://agentpay:agentpay@localhost:5432/agentpay npm run dev
```

### XRPL audit trail (agent-signed)

Each agent gets its **own funded testnet wallet** and signs its **own** audit
entries — a 1-drop payment (agent → platform sink) with the payment details in a
memo, returning a real explorer-verifiable tx hash (`audit_signer: "agent"`). If
an agent wallet couldn't be funded, the platform wallet signs the entry instead
(still on-chain); if XRPL is unreachable, the entry degrades to a simulated
record so the API never fails.

### SDK & dashboard

- **`sdk/`** — `AgentPayClient` plus `createAgentPaySpendTool` (LangChain) and
  `agentPaySpendFunction` (OpenAI/AutoGen). See `sdk/README.md`.
- **`dashboard/`** — operator console (`npm run dev` in `dashboard/`, needs the
  API on `:4000`). See `dashboard/README.md`.

---

## POC scope & honest limits

**In scope:** provisioning, policy engine, payment flow, on-chain audit, freeze.

**Deliberately NOT in this POC** (matches the product plan):
- Real money movement — XRPL testnet only, no fiat settlement.
- Multi-tenant auth — a single shared API key, not per-org key management.
- ⚠️ **Security:** agent wallet seeds are generated and stored (in memory or the
  `agents` table) for the POC. They are never returned by the API, but a real
  deployment must hold keys in a KMS/HSM, not in the app or its database.

---

## Next steps

1. **Revenue-agent primitives (Phase 2)** — capital envelopes, P&L tracking, risk
   parameters (max drawdown, position size, stop-loss).
2. **Per-org key management** — real multi-tenant API keys + rate limits.
3. **KMS-backed signing** — move agent keys out of process/DB into a KMS/HSM.
4. **Fiat rail** — Stripe test-mode settlement alongside the XRPL audit trail.
