import type { Agent } from '../api';

interface Props {
  agents: Agent[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
}

export function Sidebar({
  agents,
  selectedId,
  loading,
  error,
  onSelect,
  onRefresh,
}: Props) {
  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <h2 className="section-title">Agents</h2>
        <button
          className="btn btn-ghost btn-sm"
          onClick={onRefresh}
          disabled={loading}
          title="Refresh agent list"
        >
          {loading ? '…' : '↻'}
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {!error && loading && agents.length === 0 && (
        <div className="muted pad">Loading agents…</div>
      )}

      {!error && !loading && agents.length === 0 && (
        <div className="muted pad">No agents yet. Provision one →</div>
      )}

      <ul className="agent-list">
        {agents.map((a) => (
          <li key={a.agent_id}>
            <button
              className={
                'agent-item' + (a.agent_id === selectedId ? ' is-active' : '')
              }
              onClick={() => onSelect(a.agent_id)}
            >
              <div className="agent-item-row">
                <span className="agent-name">{a.name}</span>
                {a.frozen && <span className="badge badge-amber">FROZEN</span>}
              </div>
              <span className="mono agent-id">{a.agent_id}</span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
