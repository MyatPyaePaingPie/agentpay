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
| `POST` | `/agents` | operator | Provision an agent (`cost` or `revenue`) — funded XRPL wallet + scoped token + policy |
| `GET` | `/agents` | operator | List agents in your org |
| `GET` | `/agents/:id` | owner | Get one agent (seed + token hash never returned) |
| `POST` | `/agents/:id/pay` | owner or agent | Request a payment / capital deployment → policy check → approve/decline |
| `GET` | `/agents/:id/transactions` | owner or agent | Per-agent transaction history |
| `POST` | `/agents/:id/return` | owner or agent | **(revenue)** Record a capital return; replenishes the envelope, updates P&L |
| `GET` | `/agents/:id/pnl` | owner or agent | **(revenue)** Realized P&L / ROI snapshot |
| `GET` | `/fitness` | operator | Org-wide net-of-burn rollup: Σ revenue realized_pnl − Σ cost burn |
| `PATCH` | `/agents/:id/policy` | operator + **human** | Update policy (validated) |
| `POST` | `/agents/:id/freeze` · `/unfreeze` | operator + **human** | Kill switch |

### Two agent types

- **Cost agents** (default) — *spend to complete tasks*. Governed by daily limit,
  hard per-tx limit, category lock, soft-limit escalation, and velocity.
- **Revenue agents** (Phase 2) — *deploy capital to make money*. Governed by a
  **capital envelope** (max outstanding = deployed − returned) and a **per-deployment
  size cap**; capital returns are recorded via `/return` and tracked as
  realized **P&L / ROI** (cash-flow basis: `returned − deployed`).

```http
POST /agents          (x-api-key)
{ "name": "trader-01", "agent_type": "revenue",
  "capital_envelope": 1000, "max_position_per_tx": 200,
  "allowed_categories": ["trading"] }
```

### Fitness (org rollup)

One call for `fitness = Σ(revenue agents' realized_pnl) − Σ(cost agents' approved
spend)`, so a treasury/orchestration layer gets net-of-burn in one place instead
of aggregating per agent client-side. Operator credential only.

```http
GET /fitness          (x-api-key)
→ { org_id, fitness, revenue_realized_pnl, cost_burn,
    agents: [ { agent_id, name, agent_type, deployed, returned,
                outstanding, realized_pnl, roi, contribution } ] }
```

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
enforcement, payment flow, on-chain audit, idempotency, freeze, and revenue
agents (capital envelope + position size + P&L/ROI).

**Deliberately NOT in this POC** (matches the product plan):
- Real money movement — XRPL testnet only, no fiat settlement.
- Revenue-agent P&L is **cash-flow basis** (`returned − deployed`), not
  mark-to-market; drawdown/stop-loss is deferred to Phase 2.1 (needs
  position-level tracking to be meaningful).
- Automated audit reconciliation — `failed` rows are flagged but the retry/
  reconcile worker isn't built.
- 🔒 **Key custody:** agent wallet seeds are **encrypted at rest** (AES-256-GCM)
  behind a `KeyVault`; the DB stores only sealed blobs, opened transiently in
  memory at signing time. The dev master key comes from `MASTER_KEY` (hashed);
  production sources it from a KMS (the app never holds it) and prod refuses to
  boot without it. Remaining gap: **KMS-native signing** (key never leaves the
  HSM) is the Phase 3.1 upgrade.
- ⚠️ The advisory-lock spend path's *cross-connection* guarantee is exercised in
  CI against real multi-connection Postgres; locally it runs on PGlite + the
  in-memory mutex.

---

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| **1 — POC core** | Identity, race-free spend limits, on-chain audit, freeze | ✅ shipped |
| **1.5 — Platform** | Per-agent identity/ownership, Postgres + durable default, SDK, dashboard, CI | ✅ shipped |
| **2 — Revenue agents** | Capital envelope, position size, capital returns, P&L / ROI | ✅ shipped |
| **2.1 — Risk** | Mark-to-market drawdown + auto stop-loss (needs position-level tracking) | ⬜ |
| **3 — Key custody** | Wallet seeds **encrypted at rest** behind a KeyVault (envelope encryption) | ✅ shipped |
| **3.1 — Hardening** | KMS-native signing · audit-reconciliation worker · rate limiting + key rotation | ⬜ next |
| **4 — Rails & scale** | Fiat settlement (Stripe test mode) · multi-instance ops | ⬜ |
| **5 — Validation / GTM** | Design-partner pilots; confirm the policy primitives partners will pay for | ⬜ |

### Immediate next steps
1. **KMS-native signing (Phase 3.1)** — keep the key inside the HSM (KMS secp256k1
   sign) so it never enters process memory, even transiently.
2. **Audit reconciliation worker** — retry `failed` on-chain writes; alert on backlog.
3. **Drawdown / stop-loss (Phase 2.1)** — deferred until positions are tracked, so
   the risk metric is honest rather than cash-flow-only.
