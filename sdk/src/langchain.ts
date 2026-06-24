/**
 * LangChain adapter for AgentPay.
 *
 * Kept in its own module so the core client (`./client`) carries zero
 * LangChain / zod dependency. Import this only when you actually use LangChain.
 */
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import type { AgentPayClient } from "./client.js";

/** Zod schema describing the arguments the LLM must supply to spend. */
export const spendToolSchema = z.object({
  vendor: z
    .string()
    .describe("The vendor / merchant domain or name to pay, e.g. 'openai.com'."),
  amount: z
    .number()
    .positive()
    .describe("Amount to spend, as a positive number."),
  category: z
    .string()
    .describe(
      "Spend category, e.g. 'api', 'compute', 'saas'. Must be allowed by policy.",
    ),
  task_context: z
    .string()
    .optional()
    .describe("Short justification for why this spend is needed."),
});

export interface CreateAgentPaySpendToolOptions {
  /** Override the tool name exposed to the LLM. Default: `agentpay_spend`. */
  name?: string;
  /** Override the tool description shown to the LLM. */
  description?: string;
}

/**
 * Build a LangChain {@link DynamicStructuredTool} that lets an LLM request a
 * payment through AgentPay's policy engine for a specific agent.
 *
 * The tool returns a concise human/LLM-readable string, e.g.:
 *   - `"APPROVED $12 to openai.com (tx abc123)"`
 *   - `"DECLINED: daily_limit_exceeded"`
 */
export function createAgentPaySpendTool(
  client: AgentPayClient,
  agentId: string,
  options: CreateAgentPaySpendToolOptions = {},
): DynamicStructuredTool<typeof spendToolSchema> {
  return new DynamicStructuredTool({
    name: options.name ?? "agentpay_spend",
    description:
      options.description ??
      "Request a payment to a vendor through AgentPay. The payment is checked " +
        "against the agent's spending policy and may be approved or declined. " +
        "Returns the outcome as a short string.",
    schema: spendToolSchema,
    func: async (input): Promise<string> => {
      const result = await client.pay(agentId, {
        vendor: input.vendor,
        amount: input.amount,
        category: input.category,
        task_context: input.task_context,
      });
      return formatSpendResult(
        input.amount,
        input.vendor,
        result.status,
        result.reason,
        result.tx_id,
        result.escalated,
      );
    },
  });
}

function formatSpendResult(
  amount: number,
  vendor: string,
  status: "approved" | "declined",
  reason: string | undefined,
  txId: string,
  escalated: boolean,
): string {
  if (status === "approved") {
    return `APPROVED $${amount} to ${vendor} (tx ${txId})`;
  }
  const suffix = escalated ? " (escalated for human review)" : "";
  return `DECLINED: ${reason ?? "policy_violation"}${suffix}`;
}
