# @agentpay/sdk

Runtime SDK for **AgentPay** — a policy & identity layer that sits between an AI
agent runtime and payment rails. An agent calls AgentPay *before* spending money;
AgentPay runs a policy engine (spend limits, category locks, velocity caps, …)
and approves or declines the request.

This SDK makes it trivial for an AI agent (LangChain / AutoGen / CrewAI / custom)
to:

1. **Provision** itself a wallet + spending policy, and
2. **Request a payment** that the policy engine approves or declines.

- Zero runtime dependencies in the core client (uses Node 18+ global `fetch`).
- Optional, dependency-isolated adapters for LangChain and OpenAI-style tool calling.
- Full TypeScript types for every request and response.

---

## Install

```bash
npm install @agentpay/sdk
```

Requires **Node 18+** (for global `fetch`).

The framework adapters declare `langchain`, `@langchain/core`, and `zod` as
**optional** peer dependencies. Install them only if you use the LangChain
adapter:

```bash
npm install langchain @langchain/core zod
```

The plain client and the AutoGen/OpenAI adapter need none of those.

---

## Quick start (plain client)

```ts
import { AgentPayClient } from "@agentpay/sdk";

const client = new AgentPayClient({
  baseUrl: "http://localhost:4000", // optional, this is the default
  apiKey: "demo-key",               // sent as x-api-key
  humanAuthToken: "human-override", // only needed for updatePolicy()
});

// 1. Provision an agent with a policy.
const { agent_id } = await client.provisionAgent({
  name: "research-bot",
  daily_limit: 50,
  hard_limit_per_tx: 20,
  soft_limit_per_tx: 10,
  allowed_categories: ["api", "compute"],
  velocity_max_tx: 5,
  velocity_window_sec: 60,
});

// 2. Request a payment. A DECLINE is a normal HTTP 200 response,
//    NOT a thrown error — inspect result.status.
const result = await client.pay(agent_id, {
  vendor: "openai.com",
  amount: 12,
  category: "api",
  task_context: "Summarize quarterly report",
});

if (result.status === "approved") {
  console.log(`Paid. tx=${result.tx_id} hash=${result.tx_hash ?? "n/a"}`);
} else {
  console.log(`Declined: ${result.reason}`);
}
```

### Client methods

| Method | HTTP | Notes |
| --- | --- | --- |
| `provisionAgent(input)` | `POST /agents` | Returns `{ agent_id, wallet_address, policy_id, explorer }` |
| `listAgents()` | `GET /agents` | Array of agents |
| `getAgent(id)` | `GET /agents/:id` | One agent |
| `pay(id, req)` | `POST /agents/:id/pay` | Decline is HTTP 200, returned normally |
| `getTransactions(id)` | `GET /agents/:id/transactions` | Array of transactions |
| `updatePolicy(id, patch)` | `PATCH /agents/:id/policy` | Sends `x-human-auth`; requires `humanAuthToken` |
| `freeze(id)` | `POST /agents/:id/freeze` | |
| `unfreeze(id)` | `POST /agents/:id/unfreeze` | |

### Errors

Any non-2xx response throws an `AgentPayError` carrying the HTTP `status` and the
parsed `body`:

```ts
import { AgentPayError } from "@agentpay/sdk";

try {
  await client.getAgent("does-not-exist");
} catch (err) {
  if (err instanceof AgentPayError) {
    console.error(err.status, err.body);
  }
}
```

> A **declined payment is not an error.** It comes back as a normal
> `PaymentResult` with `status: "declined"` and a `reason`.

---

## Two credentials: operator vs agent (least privilege)

There are two kinds of caller. Keep them in separate clients:

- **Operator** — holds the org `apiKey` (and optional `humanAuthToken`). Use for
  management: provision, list, policy, freeze.
- **Agent** — holds only its own scoped `agentToken` (returned once from
  `provisionAgent`). It can pay and read its OWN transactions and nothing else —
  no other agents, no policy changes, no kill switch.

Never give an agent runtime the org key or the human-auth token.

```ts
// Operator provisions and gets the agent's one-time token.
const operator = new AgentPayClient({ apiKey: "demo-key", humanAuthToken: "human-override" });
const { agent_id, agent_token } = await operator.provisionAgent({ name: "research-bot", daily_limit: 50, hard_limit_per_tx: 20, allowed_categories: ["compute"] });

// The AGENT gets a scoped client — token only.
const agent = new AgentPayClient({ agentToken: agent_token });
await agent.pay(agent_id, { vendor: "openai.com", amount: 12, category: "compute" });
```

## LangChain

`createAgentPaySpendTool` returns a `DynamicStructuredTool` you can drop into a
LangChain agent. Build it from an **agent-scoped** client so the LLM can only
spend within its own cage.

```ts
import { AgentPayClient } from "@agentpay/sdk";
import { createAgentPaySpendTool } from "@agentpay/sdk/langchain";

// Scoped to one agent — no org key in the LLM's reach.
const client = new AgentPayClient({ agentToken: "agt_sk_..." });
const agentId = "agent_123";

const spendTool = createAgentPaySpendTool(client, agentId);

// Add `spendTool` to your agent's tool list. When the LLM calls it:
//   -> "APPROVED $12 to openai.com (tx abc123)"
//   -> "DECLINED: daily_limit_exceeded"
```

The tool's input schema (also exported as `spendToolSchema`):

```ts
{ vendor: string, amount: number, category: string, task_context?: string }
```

---

## AutoGen / OpenAI tool-calling / CrewAI

`agentPaySpendFunction` returns a framework-agnostic `{ schema, fn }` pair. The
`schema` is an OpenAI-style function-calling descriptor you register with your
model; `fn` executes the payment and returns the full `PaymentResult`.

```ts
import { AgentPayClient } from "@agentpay/sdk";
import { agentPaySpendFunction } from "@agentpay/sdk/autogen";

const client = new AgentPayClient({ apiKey: "demo-key" });
const { schema, fn } = agentPaySpendFunction(client, "agent_123");

// 1. Register `schema` with the model's tool list:
//    e.g. OpenAI:  tools: [schema]
//    e.g. AutoGen / CrewAI: register the same function descriptor.

// 2. When the model emits a tool call, run the payment:
const toolCall = /* the model's tool call */ {
  function: { arguments: '{"vendor":"openai.com","amount":12,"category":"api"}' },
};
const result = await fn(JSON.parse(toolCall.function.arguments));
console.log(result.status, result.tx_id);
```

`schema` shape:

```jsonc
{
  "type": "function",
  "function": {
    "name": "agentpay_spend",
    "description": "...",
    "parameters": {
      "type": "object",
      "properties": {
        "vendor":       { "type": "string" },
        "amount":       { "type": "number" },
        "category":     { "type": "string" },
        "task_context": { "type": "string" }
      },
      "required": ["vendor", "amount", "category"],
      "additionalProperties": false
    }
  }
}
```

---

## Configuration

The client takes config via its constructor — no env vars are read by the SDK
itself. The bundled example reads these (set them in a `.env` file or your shell):

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENTPAY_BASE_URL` | `http://localhost:4000` | Server base URL |
| `AGENTPAY_API_KEY` | `demo-key` | `x-api-key` header |
| `AGENTPAY_HUMAN_AUTH` | `human-override` | `x-human-auth` header for policy PATCH |

---

## Development

```bash
npm install        # install deps
npm run typecheck  # tsc --noEmit, zero errors expected
npm run build      # emit dist/
npx tsx examples/quickstart.ts   # run against a live server
```

## License

MIT
