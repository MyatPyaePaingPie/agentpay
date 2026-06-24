import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { getStore } from '../store';
import { ledger } from '../xrpl/ledger';
import { evaluate } from '../policy/engine';
import { config } from '../config';
import { Transaction } from '../types';

export const paymentsRouter = Router();

/**
 * POST /agents/:id/pay — request a payment.
 * Runs policy on every request. Approved → logged on-chain. Declined → reason
 * returned and nothing moves.
 */
paymentsRouter.post('/:id/pay', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'agent_not_found' });

  const { vendor, amount, category, task_context } = req.body ?? {};
  if (!vendor || typeof amount !== 'number' || !category) {
    return res.status(400).json({ error: 'vendor_amount_category_required' });
  }

  const now = new Date();
  const history = await store.listTransactions(agent.agent_id);
  const result = evaluate(agent, { amount, category }, history, now);

  // Velocity breach auto-freezes the wallet pending human review (per safety model).
  if (result.reason === 'velocity_exceeded' && !agent.frozen) {
    agent.frozen = true;
    await store.updateAgent(agent);
  }

  let tx_hash: string | undefined;
  let ledgerKind: Transaction['ledger'] = 'none';
  let auditSigner: Transaction['audit_signer'] = 'none';
  if (result.decision === 'approved') {
    const rec = await ledger.record(
      { address: agent.wallet_address, seed: agent.wallet_seed, funded: agent.wallet_funded },
      { agent_id: agent.agent_id, vendor, amount, category, task_context },
    );
    tx_hash = rec.tx_hash;
    ledgerKind = rec.ledger;
    auditSigner = rec.signer;
  }

  const tx: Transaction = {
    tx_id: `tx_${randomUUID().slice(0, 8)}`,
    agent_id: agent.agent_id,
    vendor,
    amount,
    category,
    task_context,
    decision: result.decision,
    reason: result.reason,
    escalated: result.escalated,
    tx_hash,
    ledger: ledgerKind,
    audit_signer: auditSigner,
    timestamp: now.toISOString(),
  };
  await store.addTransaction(tx);

  // A decline is a valid policy outcome, not a transport error → still HTTP 200.
  return res.status(200).json({
    status: result.decision,
    reason: result.reason,
    escalated: result.escalated,
    tx_id: tx.tx_id,
    tx_hash,
    ledger: ledgerKind,
    audit_signer: auditSigner,
    explorer: tx_hash ? `${config.xrpl.explorerTxBase}${tx_hash}` : undefined,
    frozen: agent.frozen,
  });
});

/** GET /agents/:id/transactions — full per-agent spend history. */
paymentsRouter.get('/:id/transactions', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'agent_not_found' });

  const txs = (await store.listTransactions(agent.agent_id)).map((t) => ({
    ...t,
    explorer: t.tx_hash ? `${config.xrpl.explorerTxBase}${t.tx_hash}` : undefined,
  }));
  return res.json(txs);
});
