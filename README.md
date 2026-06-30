# AgentPay — POC

[![CI](https://github.com/MyatPyaePaingPie/agentpay/actions/workflows/ci.yml/badge.svg)](https://github.com/MyatPyaePaingPie/agentpay/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)
![XRPL](https://img.shields.io/badge/XRPL-Testnet-23292F?logo=xrp&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow)
![status](https://img.shields.io/badge/status-POC-orange)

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

`npm run typecheck` runs the compiler with no emit. `npm test` runs the store
contract + concurrency tests and the HTTP security suite (no network needed).

---

## API

Two credentials authenticate `/agents*` routes:
- **Operator** — `x-api-key: <API_KEY>` (maps to an org; manages only its own agents).
- **Agent** — `x-agent-token: <token>` (scoped to a single agent; can pay/read itself only).

Policy changes and the kill switch additionally require `x-human-auth: <HUMAN_AUTH_TOKEN>`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/agents` | operator | Provision an agent — funded XRPL wallet + scoped token + policy |
| `GET` | `/agents` | operator | List agents in your org |
| `GET` | `/agents/:id` | owner | Get one agent (seed + token hash never returned) |
| `POST` | `/agents/:id/pay` | owner or agent | Request a payment → policy check → approve/decline |
| `GET` | `/agents/:id/transactions` | owner or agent | Per-agent spend history |
| `PATCH` | `/agents/:id/policy` | operator + **human** | Update policy (validated) |
| `POST` | `/agents/:id/freeze` · `/unfreeze` | operator + **human** | Kill switch |

### Provision

```http
POST /agents          (x-api-key)
{ "name": "research-agent-01", "daily_limit": 50, "hard_limit_per_tx": 20,
  "soft_limit_per_tx": 15, "allowed_categories": ["data", "compute"],
  "velocity_max_tx": 8, "velocity_window_sec": 60 }
→ 201 { agent_id, wallet_address, wallet_funded, policy_id, agent_token, explorer }
```

`agent_token` is shown **once** — hand it to the agent runtime; never share the org key.

### Request a payment

```http
POST /agents/{agent_id}/pay     (x-api-key owner, or x-agent-token)
Idempotency-Key: <optional, dedupes retries>
{ "vendor": "openai.com", "amount": 12.00, "category": "compute",
  "task_context": "research-task-447" }
→ 200 { status: "approved", tx_hash, ledger, audit_signer, explorer }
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

The agent cannot change its own policy or lift its own freeze: `PATCH /policy`,
`/freeze` and `/unfreeze` all require the human-auth token. The policy engine
(`src/policy/engine.ts`) is a pure function over pre-aggregated context.

**Race-free enforcement.** The limit check and the spend reservation commit
together under a per-agent lock (`Store.reserveSpend`) — an in-memory mutex, and
on Postgres a transaction with `pg_advisory_xact_lock`, so concurrent requests
(even across multiple app instances) cannot both pass a limit. The slow on-chain
audit call happens *after* the lock; an `Idempotency-Key` header dedupes retries.
See `npm test` (`scripts/test-store.ts` + `scripts/test-api.ts`).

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

### Persistence (durable by default)

Three modes, selected by env:
- **Default** — durable **PGlite on disk** (`./.agentpay-data`). Zero setup,
  survives restarts.
- `AGENTPAY_STORE=memory` — ephemeral in-memory (tests / throwaway demos).
- `DATABASE_URL=…` — real PostgreSQL for multi-instance (production requires this).

The `SqlStore` runs the exact same SQL against `node-postgres` (prod) and PGlite
(disk + `npm run test:store`), so the data layer is verified with no infra:

```bash
docker compose up -d
DATABASE_URL=postgres://agentpay:agentpay@localhost:5432/agentpay npm run dev
```

Money is stored as **integer cents** (`bigint`) and only converted to/from
dollars at the API edge — limit math is exact.

### XRPL audit trail (agent-signed, hash-only)

Each agent gets its **own funded testnet wallet** and signs its **own** audit
entries — a 1-drop payment (agent → platform sink) whose memo contains only a
**sha256 hash** of the record (`agentpay:v1:<hash>`), so vendor/task context stay
off the public ledger. The full record lives in our DB and can be re-hashed to
verify against the on-chain fingerprint. `audit_signer: "agent"` when the agent
signed; the platform wallet is the fallback signer.

Audit outcome is explicit: `xrpl-testnet` (confirmed), `simulated` (XRPL
intentionally off), or `failed` (write attempted but couldn't — flagged for
reconciliation, never silently treated as confirmed).

### SDK & dashboard

- **`sdk/`** — `AgentPayClient` plus `createAgentPaySpendTool` (LangChain) and
  `agentPaySpendFunction` (OpenAI/AutoGen). See `sdk/README.md`.
- **`dashboard/`** — operator console (`npm run dev` in `dashboard/`, needs the
  API on `:4000`). See `dashboard/README.md`.

---

## POC scope & honest limits

**In scope:** provisioning, per-agent identity + ownership, race-free policy
enforcement, payment flow, on-chain audit, idempotency, freeze.

**Deliberately NOT in this POC** (matches the product plan):
- Real money movement — XRPL testnet only, no fiat settlement.
- Automated audit reconciliation — `failed` rows are flagged but the retry/
  reconcile worker isn't built.
- ⚠️ **Security:** agent wallet seeds and policy keys live in the app/DB for the
  POC. A real deployment must hold keys in a KMS/HSM. The advisory-lock spend
  path is verified against PGlite + the in-memory mutex; the *cross-connection*
  guarantee needs a real multi-connection Postgres (Docker) to exercise fully.

---

## Next steps

1. **Revenue-agent primitives (Phase 2)** — capital envelopes, P&L, drawdown.
2. **KMS-backed signing** — move agent keys out of process/DB into a KMS/HSM.
3. **Audit reconciliation worker** — retry `failed` on-chain writes; alert on backlog.
4. **Fiat rail** — Stripe test-mode settlement alongside the XRPL audit trail.
