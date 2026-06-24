import { Agent, Transaction } from '../types';

/**
 * Storage abstraction. The POC ships an in-memory implementation so the demo
 * runs with zero external setup. A PostgreSQL adapter implements this same
 * interface for production without touching routes or the policy engine.
 */
export interface Store {
  createAgent(agent: Agent): Agent;
  getAgent(id: string): Agent | undefined;
  listAgents(): Agent[];
  updateAgent(agent: Agent): Agent;
  addTransaction(tx: Transaction): Transaction;
  listTransactions(agentId: string): Transaction[];
}

export class InMemoryStore implements Store {
  private agents = new Map<string, Agent>();
  private txs = new Map<string, Transaction[]>();

  createAgent(agent: Agent): Agent {
    this.agents.set(agent.agent_id, agent);
    this.txs.set(agent.agent_id, []);
    return agent;
  }

  getAgent(id: string): Agent | undefined {
    return this.agents.get(id);
  }

  listAgents(): Agent[] {
    return [...this.agents.values()];
  }

  updateAgent(agent: Agent): Agent {
    this.agents.set(agent.agent_id, agent);
    return agent;
  }

  addTransaction(tx: Transaction): Transaction {
    const arr = this.txs.get(tx.agent_id) ?? [];
    arr.push(tx);
    this.txs.set(tx.agent_id, arr);
    return tx;
  }

  listTransactions(agentId: string): Transaction[] {
    return this.txs.get(agentId) ?? [];
  }
}

export const store: Store = new InMemoryStore();
