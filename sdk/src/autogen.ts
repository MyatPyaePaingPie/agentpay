/**
 * Framework-agnostic spend tool for AutoGen / raw OpenAI tool-calling / CrewAI.
 *
 * Returns an OpenAI-style function-calling JSON schema plus a `fn` that
 * executes the payment. No third-party dependencies — works anywhere that
 * speaks the OpenAI tool/function schema.
 */
import type { AgentPayClient, PaymentResult } from "./client.js";

/** Arguments the model supplies when calling the spend function. */
export interface SpendFunctionArgs {
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
}

/**
 * OpenAI / AutoGen function-calling tool descriptor. Shape matches the
 * `tools[].function` object used by the OpenAI Chat Completions / Assistants
 * APIs (and consumed directly by AutoGen and CrewAI tool registries).
 */
export interface OpenAIFunctionSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: boolean;
    };
  };
}

export interface AgentPaySpendFunction {
  /** OpenAI/AutoGen-style function schema to register with the model. */
  schema: OpenAIFunctionSchema;
  /** Executes the payment and returns the full {@link PaymentResult}. */
  fn: (args: SpendFunctionArgs) => Promise<PaymentResult>;
}

export interface AgentPaySpendFunctionOptions {
  /** Override the function name. Default: `agentpay_spend`. */
  name?: string;
  /** Override the function description. */
  description?: string;
}

/**
 * Build a framework-agnostic spend function for a specific agent.
 *
 * @example
 * const { schema, fn } = agentPaySpendFunction(client, agentId);
 * // register `schema` with your model's tool list; on a tool call, run:
 * const result = await fn(JSON.parse(toolCall.function.arguments));
 */
export function agentPaySpendFunction(
  client: AgentPayClient,
  agentId: string,
  options: AgentPaySpendFunctionOptions = {},
): AgentPaySpendFunction {
  const name = options.name ?? "agentpay_spend";
  const description =
    options.description ??
    "Request a payment to a vendor through AgentPay. The payment is checked " +
      "against the agent's spending policy and may be approved or declined.";

  const schema: OpenAIFunctionSchema = {
    type: "function",
    function: {
      name,
      description,
      parameters: {
        type: "object",
        properties: {
          vendor: {
            type: "string",
            description:
              "The vendor / merchant domain or name to pay, e.g. 'openai.com'.",
          },
          amount: {
            type: "number",
            description: "Amount to spend, as a positive number.",
          },
          category: {
            type: "string",
            description:
              "Spend category, e.g. 'api', 'compute', 'saas'. Must be allowed by policy.",
          },
          task_context: {
            type: "string",
            description: "Short justification for why this spend is needed.",
          },
        },
        required: ["vendor", "amount", "category"],
        additionalProperties: false,
      },
    },
  };

  const fn = (args: SpendFunctionArgs): Promise<PaymentResult> =>
    client.pay(agentId, {
      vendor: args.vendor,
      amount: args.amount,
      category: args.category,
      task_context: args.task_context,
    });

  return { schema, fn };
}
