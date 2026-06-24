import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, API_BASE, ApiError, type Agent } from './api';
import { Sidebar } from './components/Sidebar';
import { ProvisionForm } from './components/ProvisionForm';
import { AgentDetail } from './components/AgentDetail';

export default function App() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.listAgents();
      setAgents(data);
      // Keep selection valid; auto-select first if nothing selected.
      setSelectedId((prev) => {
        if (prev && data.some((a) => a.agent_id === prev)) return prev;
        return data.length > 0 ? data[0].agent_id : null;
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to load agents from the AgentPay API.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.agent_id === selectedId) ?? null,
    [agents, selectedId],
  );

  const handleCreated = useCallback(
    async (agentId: string) => {
      await loadAgents();
      setSelectedId(agentId);
    },
    [loadAgents],
  );

  // Patch a single agent in place (e.g. after freeze toggle) without a full refetch.
  const handleAgentChanged = useCallback((updated: Agent) => {
    setAgents((prev) =>
      prev.map((a) => (a.agent_id === updated.agent_id ? updated : a)),
    );
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◈</span>
          <span className="brand-name">AgentPay</span>
          <span className="brand-sub">operator console</span>
        </div>
        <div className="topbar-meta mono">
          API <span className="api-base">{API_BASE}</span>
        </div>
      </header>

      <div className="layout">
        <div className="sidebar-col">
          <ProvisionForm onCreated={handleCreated} />
          <Sidebar
            agents={agents}
            selectedId={selectedId}
            loading={loading}
            error={error}
            onSelect={setSelectedId}
            onRefresh={loadAgents}
          />
        </div>

        <main className="main-col">
          {selectedAgent ? (
            <AgentDetail
              key={selectedAgent.agent_id}
              agent={selectedAgent}
              onAgentChanged={handleAgentChanged}
            />
          ) : (
            <div className="empty-state">
              <div className="empty-mark">◈</div>
              <h2>No agent selected</h2>
              <p className="muted">
                {error
                  ? 'Could not reach the AgentPay API. Check that it is running on the configured base URL, then refresh.'
                  : 'Select an agent from the list, or provision a new one to get started.'}
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
