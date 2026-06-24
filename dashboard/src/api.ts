/**
 * Typed AgentPay API client.
 *
 * All HTTP access to the AgentPay backend goes through this module.
 * Config is read from Vite env vars at build/runtime:
 *   VITE_API_BASE   (default http://localhost:4000)
 *   VITE_API_KEY    (default demo-key)        -> x-api-key header
 *   VITE_HUMAN_AUTH (default human-override)  -> x-human-auth header (policy mutations)
 */

export const API_BASE: string =
  import.meta.env.VITE_API_BASE ?? 'http://localhost:4000';
const API_KEY: string = import.meta.env.VITE_API_KEY ?? 'demo-key';
const HUMAN_AUTH: string = import.meta.env.VITE_HUMAN_AUTH ?? 'human-override';

// ---- Domain types (mirror the documented HTTP contract) ----

export interface Policy {
  daily_limit: number;
  hard_limit_per_tx: number;
  soft_limit_per_tx?: number;
  allowed_categories: string[];
  velocity_max_tx?: number;
  velocity_window_sec?: number;
}

export interface Agent {
  agent_id: string;
  name: string;
  wallet_address: string;
  policy_id: string;
  policy: Policy;
  frozen: boolean;
  created_at: string;
}

export interface CreateAgentInput {
  name: string;
  daily_limit: number;
  hard_limit_per_tx: number;
  soft_limit_per_tx?: number;
  allowed_categories: string[];
  velocity_max_tx?: number;
  velocity_window_sec?: number;
}

export interface CreateAgentResponse {
  agent_id: string;
  wallet_address: string;
  policy_id: string;
  explorer: string;
}

export type Decision = 'approved' | 'declined';

export interface PayInput {
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
}

export interface PayResponse {
  status: Decision;
  reason?: string;
  escalated: boolean;
  tx_id: string;
  tx_hash?: string;
  ledger: string;
  explorer?: string;
  frozen: boolean;
}

export interface Transaction {
  tx_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
  decision: Decision;
  reason?: string;
  escalated: boolean;
  tx_hash?: string;
  ledger: string;
  timestamp: string;
  explorer?: string;
}

export interface FreezeResponse {
  agent_id: string;
  frozen: boolean;
}

// ---- Error type ----

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

// ---- Core request helper ----

interface RequestOptions {
  method?: string;
  body?: unknown;
  humanAuth?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, humanAuth = false } = opts;

  const headers: Record<string, string> = {
    'x-api-key': API_KEY,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (humanAuth) headers['x-human-auth'] = HUMAN_AUTH;

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError(
      `Network error reaching ${API_BASE}. Is the AgentPay API running?`,
      0,
      e instanceof Error ? e.message : String(e),
    );
  }

  // Parse JSON defensively (some responses may be empty / non-JSON on error).
  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    let msg = `Request failed: ${res.status} ${res.statusText}`;
    if (
      data &&
      typeof data === 'object' &&
      'error' in data &&
      typeof (data as { error: unknown }).error === 'string'
    ) {
      msg = (data as { error: string }).error;
    }
    throw new ApiError(msg, res.status, data);
  }

  return data as T;
}

// ---- Public API surface ----

export const api = {
  listAgents(): Promise<Agent[]> {
    return request<Agent[]>('/agents');
  },

  getAgent(id: string): Promise<Agent> {
    return request<Agent>(`/agents/${encodeURIComponent(id)}`);
  },

  createAgent(input: CreateAgentInput): Promise<CreateAgentResponse> {
    return request<CreateAgentResponse>('/agents', {
      method: 'POST',
      body: input,
    });
  },

  pay(id: string, input: PayInput): Promise<PayResponse> {
    return request<PayResponse>(`/agents/${encodeURIComponent(id)}/pay`, {
      method: 'POST',
      body: input,
    });
  },

  getTransactions(id: string): Promise<Transaction[]> {
    return request<Transaction[]>(
      `/agents/${encodeURIComponent(id)}/transactions`,
    );
  },

  // Kill switch is human-authorized server-side, so send x-human-auth.
  freeze(id: string): Promise<FreezeResponse> {
    return request<FreezeResponse>(`/agents/${encodeURIComponent(id)}/freeze`, {
      method: 'POST',
      humanAuth: true,
    });
  },

  unfreeze(id: string): Promise<FreezeResponse> {
    return request<FreezeResponse>(
      `/agents/${encodeURIComponent(id)}/unfreeze`,
      { method: 'POST', humanAuth: true },
    );
  },
};

// ---- Explorer helpers ----

export function accountExplorerUrl(address: string): string {
  return `https://testnet.xrpl.org/accounts/${address}`;
}

export function txExplorerUrl(hash: string): string {
  return `https://testnet.xrpl.org/transactions/${hash}`;
}
