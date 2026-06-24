# AgentPay Dashboard

Operator console for **AgentPay** — the policy & identity layer between AI agents
and payment rails. Each agent gets a wallet and a spending policy; a policy engine
approves or declines payment requests (spend limits, category locks, velocity, kill
switch), and approved payments get an on-chain (XRPL testnet) audit hash.

This dashboard is the operator's window: list every agent, inspect its policy and
spend history with on-chain links, and control it (freeze/unfreeze, provision, test
a payment).

## Stack

Vite + React 18 + TypeScript. Plain CSS, no UI frameworks. Minimal dependencies.

## Prerequisites

The dashboard talks to the **AgentPay API**, which must be running (default
`http://localhost:4000`). The API server lives in the parent directory — start it
there before using the live features of the dashboard. The dashboard itself builds
and runs without the backend, but list/provision/pay actions require it.

## Run

```bash
npm install
npm run dev      # dev server on http://localhost:5173
```

Build for production:

```bash
npm run build    # tsc + vite build -> dist/
npm run preview  # serve the built dist/ locally
```

## Environment variables

Copy `.env.example` to `.env` (or `.env.local`) and adjust as needed. All are
optional; defaults match the documented AgentPay contract.

| Variable          | Default                  | Purpose                                              |
| ----------------- | ------------------------ | ---------------------------------------------------- |
| `VITE_API_BASE`   | `http://localhost:4000`  | AgentPay API base URL                                |
| `VITE_API_KEY`    | `demo-key`               | Sent as `x-api-key` on all `/agents*` routes         |
| `VITE_HUMAN_AUTH` | `human-override`         | Sent as `x-human-auth` on policy-mutating routes     |

> Vite env vars are read at build time. After changing `.env`, restart the dev
> server (or rebuild) for changes to take effect.

## Features

- **Agent list** (sidebar): every agent from `GET /agents`, with frozen badge;
  click to select.
- **Provision** a new agent (`POST /agents`): name, limits, comma-separated allowed
  categories, optional velocity. On success the list refreshes and the new agent is
  selected.
- **Agent detail**: policy summary, wallet address with a link to its XRPL explorer
  page, freeze/unfreeze kill switch, a **test payment** form (`POST /agents/:id/pay`)
  that shows the approve/decline result inline (reason, escalation, explorer link),
  and a **transactions table** (`GET /agents/:id/transactions`), newest first, with
  color-coded decisions and explorer-linked tx hashes.

## Project layout

```
src/
  api.ts                     typed API client (single source of HTTP truth)
  format.ts                  display helpers (hash shortening, time, amounts)
  App.tsx                    root: layout + agent selection state
  styles.css                 single stylesheet (dark fintech-infra theme)
  components/
    Sidebar.tsx
    ProvisionForm.tsx
    AgentDetail.tsx
    TestPaymentForm.tsx
    TransactionsTable.tsx
```
