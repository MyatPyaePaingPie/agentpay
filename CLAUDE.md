# agentpay (AgentPay)

The policy and identity layer for AI agent spending. POC. Sits between an AI
agent runtime and payment rails, giving each agent identity (its own wallet and
credentials), policy (spend rules enforced at the infra level), and
verifiability (an on-chain audit trail). It never holds funds. It decides whether
money moves and logs that it moved.

## Stack
- TypeScript 5.x, ESM (`"type": "module"`), Node >= 18.
- Express API on `PORT` (default 4000), API-key gated.
- Storage: Postgres via `pg`, or embedded `@electric-sql/pglite` for offline/local.
- Audit trail: XRPL testnet via `xrpl`, toggled by `XRPL_ENABLED`.
- `tsx` for run/watch (no build step in dev).
- `sdk/` is a separate client SDK with a LangChain integration.

## Run
- `npm install`, then copy `.env.example` to `.env` (defaults work offline).
- `npm run dev` starts the server (terminal 1). `npm run demo` runs the 10-step flow (terminal 2).
- `npm run typecheck` is `tsc --noEmit`. `npm test` runs the store + API suites (no network).
- Fully offline: set `XRPL_ENABLED=false` (audit trail simulated). Default `true`
  produces real testnet tx hashes.

## Layout
- `src/{routes,policy,store,middleware,xrpl,util}` is the server. `scripts/` has the
  demo and tests. `sdk/` is the client SDK. `dashboard/` is the UI. `db/` is schema.

## Conventions
- TypeScript strict. Run `npm run typecheck` before committing.
- Secrets stay in `.env` (gitignored): `API_KEY`, `XRPL_AUDIT_SEED`,
  `XRPL_SINK_SEED`, `DATABASE_URL`, `HUMAN_AUTH_TOKEN`. Never commit XRPL seeds.
- Core invariant: we never custody funds. Decide and log, do not hold.
- Policy rules are JSON, enforced server-side at the infra layer.
