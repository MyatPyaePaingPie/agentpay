import { useState } from 'react';
import { api, ApiError, type CreateAgentInput } from '../api';

interface Props {
  onCreated: (agentId: string) => void;
}

const EMPTY = {
  name: '',
  daily_limit: '1000',
  hard_limit_per_tx: '250',
  soft_limit_per_tx: '',
  allowed_categories: 'saas, compute, data',
  velocity_max_tx: '',
  velocity_window_sec: '',
};

export function ProvisionForm({ onCreated }: Props) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update(field: keyof typeof EMPTY, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function parseNum(v: string): number | undefined {
    if (v.trim() === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const name = form.name.trim();
    const daily = parseNum(form.daily_limit);
    const hard = parseNum(form.hard_limit_per_tx);
    const categories = form.allowed_categories
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (!name) return setError('Name is required.');
    if (daily === undefined) return setError('Daily limit must be a number.');
    if (hard === undefined)
      return setError('Hard limit per tx must be a number.');
    if (categories.length === 0)
      return setError('At least one allowed category is required.');

    const payload: CreateAgentInput = {
      name,
      daily_limit: daily,
      hard_limit_per_tx: hard,
      allowed_categories: categories,
    };
    const soft = parseNum(form.soft_limit_per_tx);
    if (soft !== undefined) payload.soft_limit_per_tx = soft;
    const vMax = parseNum(form.velocity_max_tx);
    if (vMax !== undefined) payload.velocity_max_tx = vMax;
    const vWin = parseNum(form.velocity_window_sec);
    if (vWin !== undefined) payload.velocity_window_sec = vWin;

    setSubmitting(true);
    try {
      const res = await api.createAgent(payload);
      setForm({ ...EMPTY });
      setOpen(false);
      onCreated(res.agent_id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create agent.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="provision">
      <button
        className="btn btn-primary btn-block"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {open ? '× Cancel' : '+ Provision agent'}
      </button>

      {open && (
        <form className="form" onSubmit={submit}>
          {error && <div className="alert alert-error">{error}</div>}

          <label className="field">
            <span>Name</span>
            <input
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
              placeholder="research-bot"
              autoFocus
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Daily limit</span>
              <input
                inputMode="decimal"
                value={form.daily_limit}
                onChange={(e) => update('daily_limit', e.target.value)}
              />
            </label>
            <label className="field">
              <span>Hard / tx</span>
              <input
                inputMode="decimal"
                value={form.hard_limit_per_tx}
                onChange={(e) => update('hard_limit_per_tx', e.target.value)}
              />
            </label>
          </div>

          <label className="field">
            <span>
              Soft / tx <span className="muted">(optional)</span>
            </span>
            <input
              inputMode="decimal"
              value={form.soft_limit_per_tx}
              onChange={(e) => update('soft_limit_per_tx', e.target.value)}
              placeholder="escalation threshold"
            />
          </label>

          <label className="field">
            <span>Allowed categories</span>
            <input
              value={form.allowed_categories}
              onChange={(e) => update('allowed_categories', e.target.value)}
              placeholder="comma,separated"
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>
                Velocity max <span className="muted">(opt)</span>
              </span>
              <input
                inputMode="numeric"
                value={form.velocity_max_tx}
                onChange={(e) => update('velocity_max_tx', e.target.value)}
                placeholder="tx count"
              />
            </label>
            <label className="field">
              <span>
                Window <span className="muted">(sec)</span>
              </span>
              <input
                inputMode="numeric"
                value={form.velocity_window_sec}
                onChange={(e) => update('velocity_window_sec', e.target.value)}
                placeholder="seconds"
              />
            </label>
          </div>

          <button
            className="btn btn-primary btn-block"
            type="submit"
            disabled={submitting}
          >
            {submitting ? 'Provisioning…' : 'Create agent'}
          </button>
        </form>
      )}
    </div>
  );
}
