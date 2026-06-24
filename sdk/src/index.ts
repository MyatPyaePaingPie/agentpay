/**
 * @agentpay/sdk — public entry point.
 *
 * Re-exports the core client and all types. Framework adapters are re-exported
 * here too for convenience, but they can also be imported from their own
 * subpaths (`@agentpay/sdk/langchain`, `@agentpay/sdk/autogen`) if you want to
 * avoid pulling in their optional peer deps.
 */
export {
  AgentPayClient,
  AgentPayError,
  type AgentPayClientOptions,
  type Agent,
  type Policy,
  type PolicyPatch,
  type ProvisionAgentInput,
  type ProvisionAgentResult,
  type PaymentRequest,
  type PaymentResult,
  type PaymentStatus,
  type Transaction,
  type FreezeResult,
  type Ledger,
} from "./client.js";

export {
  createAgentPaySpendTool,
  spendToolSchema,
  type CreateAgentPaySpendToolOptions,
} from "./langchain.js";

export {
  agentPaySpendFunction,
  type AgentPaySpendFunction,
  type AgentPaySpendFunctionOptions,
  type OpenAIFunctionSchema,
  type SpendFunctionArgs,
} from "./autogen.js";
