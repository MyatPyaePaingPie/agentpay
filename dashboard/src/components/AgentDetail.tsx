import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  accountExplorerUrl,
  type Agent,
  type Transaction,
} from '../api';
import { formatAmount } from '../format';
import { TestPaymentForm } from './TestPaymentForm';
import { TransactionsTable } from './TransactionsTable';

interface Props {
  agent: Agent;
  onAgentChanged: (agent: Agent) => void;
}

export function AgentDetail({ agent, onAgentChanged }: Props) {
  const [txns, setTxns] = useState<Transaction[]>([]);
  const [txLoading, setTxLoading] = useState(false);
  const [txError, setTxError] = useState<string | null>(null);
  const [freezing, setFreezing] = useState(false);
  const [freezeError, setFreezeError] = useState<string | null>(null);

  const loadTxns = useCallback(async () => {
    setTxLoading(true);
    setTxError(null);
    try {
      const data = await api.getTransactions(agent.agent_id);
      setTxns(data);
    } catch (err) {
      setTxError(
        err instanceof ApiError ? err.message : 'Failed to load transactions.',
      );
    } finally {
      setTxLoading(false);
    }
  }, [agent.agent_id]);

  useEffect(() => {
    void loadTxns();
  }, [loadTxns]);

  async function toggleFreeze() {
    setFreezing(true);
    setFreezeError(null);
    try {
      const res = agent.frozen
        ? await api.unfreeze(agent.agent_id)
        : await api.freeze(agent.agent_id);
      onAgentChanged({ ...agent, frozen: res.frozen });
    } catch (err) {
      setFreezeError(
        err instanceof ApiError ? err.message : 'Freeze action failed.',
      );
    } finally {
      setFreezing(false);
    }
  }

  const p = agent.policy;

  return (
    <section className="detail">
      <header className="detail-head">
        <div>
          <h2 className="detail-name">
            {agent.name}
            {agent.frozen && (
              <span className="badge badge-amber ml8">FROZEN</span>
            )}
          </h2>
          <span className="mono muted">{agent.agent_id}</span>
        </div>
        <button
          className={
            'btn ' + (agent.frozen ? 'btn-success' : 'btn-danger')
          }
          onClick={toggleFreeze}
          disabled={freezing}
        >
          {freezing
            ? 'Working…'
            : agent.frozen
              ? '▶ Unfreeze'
              : '⏸ Freeze (kill switch)'}
        </button>
      </header>

      {freezeError && <div className="alert alert-error">{freezeError}</div>}

      <div className="detail-grid">
        <div className="card">
          <h3 className="card-title">Policy</h3>
          <dl className="kv">
            <div>
              <dt>Daily limit</dt>
              <dd className="mono">{formatAmount(p.daily_limit)}</dd>
            </div>
            <div>
              <dt>Hard / tx</dt>
              <dd className="mono">{formatAmount(p.hard_limit_per_tx)}</dd>
            </div>
            <div>
              <dt>Soft / tx</dt>
              <dd className="mono">
                {p.soft_limit_per_tx !== undefined
                  ? formatAmount(p.soft_limit_per_tx)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>Velocity</dt>
              <dd className="mono">
                {p.velocity_max_tx !== undefined
                  ? `${p.velocity_max_tx} tx / ${p.velocity_window_sec ?? '?'}s`
                  : '—'}
              </dd>
            </div>
            <div className="kv-wide">
              <dt>Allowed categories</dt>
              <dd>
                <div className="chips">
                  {p.allowed_categories.length > 0 ? (
                    p.allowed_categories.map((c) => (
                      <span className="chip" key={c}>
                        {c}
                      </span>
                    ))
                  ) : (
                    <span className="muted">none</span>
                  )}
                </div>
              </dd>
            </div>
            <div className="kv-wide">
              <dt>State</dt>
              <dd>
                <span
                  className={
                    'badge ' +
                    (agent.frozen ? 'badge-amber' : 'badge-green')
                  }
                >
                  {agent.frozen ? 'FROZEN' : 'ACTIVE'}
                </span>
              </dd>
            </div>
          </dl>
        </div>

        <div className="card">
          <h3 className="card-title">Wallet</h3>
          <dl className="kv">
            <div className="kv-wide">
              <dt>XRPL address (testnet)</dt>
              <dd className="mono break">{agent.wallet_address}</dd>
            </div>
            <div className="kv-wide">
              <dt>Policy ID</dt>
              <dd className="mono break">{agent.policy_id}</dd>
            </div>
            <div className="kv-wide">
              <dt>Created</dt>
              <dd className="mono">{agent.created_at}</dd>
            </div>
          </dl>
          <a
            className="link mono"
            href={accountExplorerUrl(agent.wallet_address)}
            target="_blank"
            rel="noreferrer"
          >
            View on XRPL explorer ↗
          </a>
        </div>
      </div>

      <TestPaymentForm agent={agent} onPaid={loadTxns} />

      <div className="tx-head">
        <button
          className="btn btn-ghost btn-sm"
          onClick={loadTxns}
          disabled={txLoading}
        >
          {txLoading ? 'Refreshing…' : '↻ Refresh'}
        </button>
      </div>

      <TransactionsTable
        transactions={txns}
        loading={txLoading}
        error={txError}
      />
    </section>
  );
}
