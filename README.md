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
  index.ts            bootstrap (connect XRPL, start server)
  app.ts              express wiring + API-key gate
  config.ts           env-resolved config
  types.ts            Agent / Policy / Transaction
  policy/engine.ts    pure policy evaluation (the cage)
  store/store.ts      Store interface + in-memory impl (swap in Postgres)
  xrpl/ledger.ts      testnet audit trail (fallback-first)
  routes/             agents + payments
  middleware/         auth (api key + human auth), error handling
scripts/demo.ts       end-to-end demo of every safety layer
```

### XRPL audit trail

Each agent gets its own keypair (its identity). Each **approved** payment writes
an immutable record on the XRPL testnet — a 1-drop payment from a funded `audit`
wallet to a `sink` wallet, with the payment details in a memo — returning a real
tx hash you can open on the testnet explorer. If XRPL is disabled or the testnet
is unreachable, the trail degrades to a simulated record so the API never fails.

---

## POC scope & honest limits

**In scope:** provisioning, policy engine, payment flow, on-chain audit, freeze.

**Deliberately NOT in this POC** (matches the product plan):
- Real money movement — XRPL testnet only, no fiat settlement.
- Persistence — in-memory store; restart clears state. Postgres adapter is the
  next step (implement the `Store` interface).
- Multi-tenant auth — a single shared API key, not per-org key management.
- Agent-signed audit — records are written by a shared audit wallet, not each
  agent's own key (avoids per-agent faucet funding). Production should have the
  agent's wallet sign its own audit entry.
- ⚠️ **Security:** agent wallet seeds are generated and held in memory for the
  POC. They are never returned by the API, but a real deployment must store keys
  in a KMS/HSM, not in process memory.

---

## Next steps

1. **Postgres adapter** — implement `Store` against PostgreSQL; wire via env.
2. **Agent-signed audit** — fund agent wallets, have each sign its own record.
3. **Revenue-agent primitives (Phase 2)** — capital envelopes, P&L tracking.
4. **Runtime SDKs** — thin LangChain / AutoGen / CrewAI wrappers over `/pay`.
