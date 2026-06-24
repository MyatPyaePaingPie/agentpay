/**
 * AgentPay SDK quickstart.
 *
 * Run with: npx tsx examples/quickstart.ts
 *
 * Requires a live AgentPay server (default http://localhost:4000). Configure
 * via env vars — set them in a `.env` file or your shell:
 *   AGENTPAY_BASE_URL   (default http://localhost:4000)
 *   AGENTPAY_API_KEY    (default demo-key)
 *   AGENTPAY_HUMAN_AUTH (default human-override)
 */
import { AgentPayClient } from "../src/index.js";

const client = new AgentPayClient({
  baseUrl: process.env.AGENTPAY_BASE_URL ?? "http://localhost:4000",
  apiKey: process.env.AGENTPAY_API_KEY ?? "demo-key",
  humanAuthToken: process.env.AGENTPAY_HUMAN_AUTH ?? "human-override",
});

async function main(): Promise<void> {
  // 1. Provision an agent with a tight policy.
  const provisioned = await client.provisionAgent({
    name: "research-bot",
    daily_limit: 50,
    hard_limit_per_tx: 20,
    soft_limit_per_tx: 10,
    allowed_categories: ["api", "compute"],
    velocity_max_tx: 5,
    velocity_window_sec: 60,
  });
  console.log("Provisioned agent:", provisioned);

  const agentId = provisioned.agent_id;

  // 2. An in-policy payment — should be approved.
  const approved = await client.pay(agentId, {
    vendor: "openai.com",
    amount: 12,
    category: "api",
    task_context: "Summarize quarterly report",
  });
  console.log("Payment #1:", approved.status, approved.reason ?? "", approved.tx_id);

  // 3. An over-limit payment — should be declined (still HTTP 200).
  const declined = await client.pay(agentId, {
    vendor: "aws.amazon.com",
    amount: 9999,
    category: "compute",
    task_context: "Spin up a GPU cluster",
  });
  console.log("Payment #2:", declined.status, declined.reason ?? "", declined.tx_id);

  // 4. Inspect the ledger.
  const txs = await client.getTransactions(agentId);
  console.log(`Recorded ${txs.length} transaction(s).`);
}

main().catch((err) => {
  console.error("Quickstart failed:", err);
  process.exitCode = 1;
});
