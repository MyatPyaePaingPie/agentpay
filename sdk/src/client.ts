/**
 * AgentPay SDK — core HTTP client.
 *
 * Zero third-party runtime dependencies. Uses Node's global `fetch` (Node 18+).
 * Framework adapters (LangChain, AutoGen) live in separate modules so this
 * file stays dependency-free.
 */

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

/** Ledger backend that ultimately settled (or would have settled) a payment. */
export type Ledger = "xrpl-testnet" | "simulated" | "none";

/** Outcome of a payment request after the policy engine runs. */
export type PaymentStatus = "approved" | "declined";

/**
 * A spending policy attached to an agent. All monetary fields share the same
 * (server-defined) currency unit. Velocity fields cap transaction frequency.
 */
export interface Policy {
  daily_limit: number;
  hard_limit_per_tx: number;
  soft_limit_per_tx?: number;
  allowed_categories: string[];
  velocity_max_tx?: number;
  velocity_window_sec?: number;
}

/** Input for provisioning a new agent + wallet + policy. */
export interface ProvisionAgentInput {
  name: string;
  daily_limit: number;
  hard_limit_per_tx: number;
  soft_limit_per_tx?: number;
  allowed_categories: string[];
  velocity_max_tx?: number;
  velocity_window_sec?: number;
}

/** Response from `POST /agents`. */
export interface ProvisionAgentResult {
  agent_id: string;
  wallet_address: string;
  wallet_funded?: boolean;
  policy_id: string;
  /**
   * The agent's scoped token, returned ONCE. Hand THIS to the agent runtime
   * (via an agent-scoped client / spend tool) — never the org API key.
   */
  agent_token: string;
  explorer: string;
}

/** A fully-hydrated agent record as returned by `GET /agents` and `GET /agents/:id`. */
export interface Agent {
  agent_id: string;
  name: string;
  wallet_address: string;
  policy_id: string;
  policy: Policy;
  frozen: boolean;
  created_at: string;
}

/** Input for `POST /agents/:id/pay`. */
export interface PaymentRequest {
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
}

/** Response from `POST /agents/:id/pay`. A `declined` result is still HTTP 200. */
export interface PaymentResult {
  status: PaymentStatus;
  reason?: string;
  escalated: boolean;
  tx_id: string;
  tx_hash?: string;
  ledger: Ledger;
  explorer?: string;
  frozen: boolean;
}

/** A persisted transaction record from `GET /agents/:id/transactions`. */
export interface Transaction {
  tx_id: string;
  agent_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
  decision: PaymentStatus;
  reason?: string;
  escalated: boolean;
  tx_hash?: string;
  ledger: Ledger;
  timestamp: string;
  explorer?: string;
}

/** Partial policy patch for `PATCH /agents/:id/policy` (requires human auth). */
export type PolicyPatch = Partial<Policy>;

/** Response from freeze/unfreeze endpoints. */
export interface FreezeResult {
  agent_id: string;
  frozen: boolean;
}

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

/**
 * Thrown when the AgentPay API responds with a non-2xx status. Carries the
 * HTTP status and the parsed response body (JSON if parseable, else raw text).
 *
 * NOTE: a `declined` payment is a successful HTTP 200 and is NOT an error —
 * it is returned normally as a {@link PaymentResult}.
 */
export class AgentPayError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? AgentPayError.deriveMessage(status, body));
    this.name = "AgentPayError";
    this.status = status;
    this.body = body;
    // Restore prototype chain for `instanceof` across transpile targets.
    Object.setPrototypeOf(this, AgentPayError.prototype);
  }

  private static deriveMessage(status: number, body: unknown): string {
    if (body && typeof body === "object") {
      const maybe = body as Record<string, unknown>;
      const detail = maybe.error ?? maybe.message ?? maybe.reason;
      if (typeof detail === "string") {
        return `AgentPay request failed (${status}): ${detail}`;
      }
    }
    if (typeof body === "string" && body.length > 0) {
      return `AgentPay request failed (${status}): ${body}`;
    }
    return `AgentPay request failed (${status})`;
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface AgentPayClientOptions {
  /** Base URL of the AgentPay server. Default: `http://localhost:4000`. */
  baseUrl?: string;
  /**
   * Operator API key, sent as `x-api-key`. Use for management (provision, list,
   * policy, freeze). Provide either this or {@link AgentPayClientOptions.agentToken}.
   */
  apiKey?: string;
  /**
   * Agent-scoped token, sent as `x-agent-token`. Least-privilege credential to
   * give an agent runtime: it can only pay/read for its OWN agent and cannot
   * manage policy or the kill switch. Hand the spend tool a client built with
   * this — never the org API key.
   */
  agentToken?: string;
  /**
   * Human-authorization token sent as `x-human-auth` on policy PATCH requests.
   * Required only if you call {@link AgentPayClient.updatePolicy}.
   */
  humanAuthToken?: string;
  /**
   * Optional fetch implementation override (mainly for testing). Defaults to
   * the global `fetch`.
   */
  fetch?: typeof fetch;
}

const DEFAULT_BASE_URL = "http://localhost:4000";

export class AgentPayClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly agentToken?: string;
  private readonly humanAuthToken?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgentPayClientOptions) {
    if (!options || (!options.apiKey && !options.agentToken)) {
      throw new Error("AgentPayClient requires an `apiKey` or an `agentToken`.");
    }
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.agentToken = options.agentToken;
    this.humanAuthToken = options.humanAuthToken;

    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== "function") {
      throw new Error(
        "Global `fetch` is not available. Use Node 18+ or pass `fetch` in options.",
      );
    }
    this.fetchImpl = f;
  }

  // --- Agents -------------------------------------------------------------

  /** Provision a new agent with a wallet and policy. `POST /agents`. */
  async provisionAgent(
    input: ProvisionAgentInput,
  ): Promise<ProvisionAgentResult> {
    return this.request<ProvisionAgentResult>("POST", "/agents", {
      body: input,
    });
  }

  /** List all agents. `GET /agents`. */
  async listAgents(): Promise<Agent[]> {
    return this.request<Agent[]>("GET", "/agents");
  }

  /** Fetch a single agent by id. `GET /agents/:id`. */
  async getAgent(agentId: string): Promise<Agent> {
    return this.request<Agent>("GET", `/agents/${encodeURIComponent(agentId)}`);
  }

  /**
   * Request a payment on behalf of an agent. `POST /agents/:id/pay`.
   *
   * A declined payment is returned normally (HTTP 200) — inspect
   * `result.status === "declined"` and `result.reason`.
   */
  async pay(agentId: string, request: PaymentRequest): Promise<PaymentResult> {
    return this.request<PaymentResult>(
      "POST",
      `/agents/${encodeURIComponent(agentId)}/pay`,
      { body: request },
    );
  }

  /** List an agent's transactions. `GET /agents/:id/transactions`. */
  async getTransactions(agentId: string): Promise<Transaction[]> {
    return this.request<Transaction[]>(
      "GET",
      `/agents/${encodeURIComponent(agentId)}/transactions`,
    );
  }

  /**
   * Update an agent's policy. `PATCH /agents/:id/policy`.
   * Sends the `x-human-auth` header; requires `humanAuthToken` to be set.
   */
  async updatePolicy(agentId: string, patch: PolicyPatch): Promise<Agent> {
    if (!this.humanAuthToken) {
      throw new Error(
        "updatePolicy requires `humanAuthToken` to be set on the client.",
      );
    }
    return this.request<Agent>(
      "PATCH",
      `/agents/${encodeURIComponent(agentId)}/policy`,
      { body: patch, humanAuth: true },
    );
  }

  /** Freeze an agent (blocks all spending). `POST /agents/:id/freeze`. */
  async freeze(agentId: string): Promise<FreezeResult> {
    return this.request<FreezeResult>(
      "POST",
      `/agents/${encodeURIComponent(agentId)}/freeze`,
    );
  }

  /** Unfreeze an agent. `POST /agents/:id/unfreeze`. */
  async unfreeze(agentId: string): Promise<FreezeResult> {
    return this.request<FreezeResult>(
      "POST",
      `/agents/${encodeURIComponent(agentId)}/unfreeze`,
    );
  }

  // --- Internals ----------------------------------------------------------

  private async request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; humanAuth?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    // Prefer the operator key; fall back to the agent-scoped token.
    if (this.apiKey) headers["x-api-key"] = this.apiKey;
    else if (this.agentToken) headers["x-agent-token"] = this.agentToken;
    if (opts.humanAuth && this.humanAuthToken) {
      headers["x-human-auth"] = this.humanAuthToken;
    }

    const init: RequestInit = { method, headers };
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, init);
    const parsed = await parseBody(res);

    if (!res.ok) {
      throw new AgentPayError(res.status, parsed);
    }
    return parsed as T;
  }
}

/** Parse a response body as JSON, falling back to text, then to undefined. */
async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
