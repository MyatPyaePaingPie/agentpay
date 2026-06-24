import { Agent, Transaction } from '../types';

/**
 * Storage abstraction. Async so the same interface backs both the in-memory
 * POC store and the PostgreSQL store (see ./sql.ts and ./postgres.ts). Routes
 * and the policy engine depend only on this interface.
 */
export interface Store {
  init(): Promise<void>;
  createAgent(agent: Agent): Promise<Agent>;
  getAgent(id: string): Promise<Agent | undefined>;
  listAgents(): Promise<Agent[]>;
  updateAgent(agent: Agent): Promise<Agent>;
  addTransaction(tx: Transaction): Promise<Transaction>;
  listTransactions(agentId: string): Promise<Transaction[]>;
  close(): Promise<void>;
}

export class InMemoryStore implements Store {
  private agents = new Map<string, Agent>();
  private txs = new Map<string, Transaction[]>();

  async init(): Promise<void> {
    /* nothing to set up */
  }

  async createAgent(agent: Agent): Promise<Agent> {
    this.agents.set(agent.agent_id, agent);
    this.txs.set(agent.agent_id, []);
    return agent;
  }

  async getAgent(id: string): Promise<Agent | undefined> {
    return this.agents.get(id);
  }

  async listAgents(): Promise<Agent[]> {
    return [...this.agents.values()];
  }

  async updateAgent(agent: Agent): Promise<Agent> {
    this.agents.set(agent.agent_id, agent);
    return agent;
  }

  async addTransaction(tx: Transaction): Promise<Transaction> {
    const arr = this.txs.get(tx.agent_id) ?? [];
    arr.push(tx);
    this.txs.set(tx.agent_id, arr);
    return tx;
  }

  async listTransactions(agentId: string): Promise<Transaction[]> {
    return this.txs.get(agentId) ?? [];
  }

  async close(): Promise<void> {
    /* nothing to tear down */
  }
}
