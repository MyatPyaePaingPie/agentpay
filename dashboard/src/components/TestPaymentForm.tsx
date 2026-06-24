import { useState } from 'react';
import {
  api,
  ApiError,
  txExplorerUrl,
  type Agent,
  type PayInput,
  type PayResponse,
} from '../api';
import { formatAmount, shortenHash } from '../format';

interface Props {
  agent: Agent;
  onPaid: () => void;
}

export function TestPaymentForm({ agent, onPaid }: Props) {
  const firstCategory = agent.policy.allowed_categories[0] ?? '';
  const [vendor, setVendor] = useState('Acme Cloud');
  const [amount, setAmount] = useState('25');
  const [category, setCategory] = useState(firstCategory);
  const [taskContext, setTaskContext] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PayResponse | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);

    const amt = Number(amount);
    if (!vendor.trim()) return setError('Vendor is required.');
    if (!Number.isFinite(amt)) return setError('Amount must be a number.');
    if (!category.trim()) return setError('Category is required.');

    const payload: PayInput = {
      vendor: vendor.trim(),
      amount: amt,
      category: category.trim(),
    };
    if (taskContext.trim()) payload.task_context = taskContext.trim();

    setSubmitting(true);
    try {
      const res = await api.pay(agent.agent_id, payload);
      setResult(res);
      onPaid();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Payment request failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="card">
      <h3 className="card-title">Test payment</h3>
      <form className="form" onSubmit={submit}>
        <div className="field-row">
          <label className="field grow">
            <span>Vendor</span>
            <input value={vendor} onChange={(e) => setVendor(e.target.value)} />
          </label>
          <label className="field">
            <span>Amount</span>
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
        </div>

        <label className="field">
          <span>Category</span>
          {agent.policy.allowed_categories.length > 0 ? (
            <input
              list="category-options"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          ) : (
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          )}
          <datalist id="category-options">
            {agent.policy.allowed_categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>

        <label className="field">
          <span>
            Task context <span className="muted">(optional)</span>
          </span>
          <input
            value={taskContext}
            onChange={(e) => setTaskContext(e.target.value)}
            placeholder="why is the agent spending?"
          />
        </label>

        <button className="btn btn-primary" type="submit" disabled={submitting}>
          {submitting ? 'Requesting…' : 'Request payment'}
        </button>
      </form>

      {error && <div className="alert alert-error mt">{error}</div>}

      {result && (
        <div
          className={
            'pay-result mt ' +
            (result.status === 'approved'
              ? 'pay-approved'
              : result.escalated
                ? 'pay-escalated'
                : 'pay-declined')
          }
        >
          <div className="pay-result-head">
            <span
              className={
                'badge ' +
                (result.status === 'approved'
                  ? 'badge-green'
                  : 'badge-red')
              }
            >
              {result.status.toUpperCase()}
            </span>
            {result.escalated && (
              <span className="badge badge-amber">ESCALATED</span>
            )}
            {result.frozen && (
              <span className="badge badge-amber">FROZEN</span>
            )}
            <span className="mono muted">
              {formatAmount(Number(amount))} → {vendor}
            </span>
          </div>
          {result.reason && <p className="pay-reason">{result.reason}</p>}
          <div className="kv-inline">
            <span className="muted">tx_id</span>
            <span className="mono">{result.tx_id}</span>
            <span className="muted">ledger</span>
            <span className="mono">{result.ledger}</span>
          </div>
          {result.tx_hash && (
            <a
              className="link mono"
              href={result.explorer ?? txExplorerUrl(result.tx_hash)}
              target="_blank"
              rel="noreferrer"
            >
              {shortenHash(result.tx_hash, 10, 8)} ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}
