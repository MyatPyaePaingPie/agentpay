import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { getStore } from '../store';
import { ledger } from '../xrpl/ledger';
import { callerMayAccess, accessDenialStatus } from '../middleware/auth';
import { config } from '../config';
import { Transaction } from '../types';
import { parseAmountToCents, toMajor } from '../util/money';
import type { Pnl } from '../store';

export const paymentsRouter = Router();

function explorerFor(hash?: string): string | undefined {
  return hash ? `${config.xrpl.explorerTxBase}${hash}` : undefined;
}

/** Serialize a stored transaction (cents internally) to the public shape (dollars). */
function serializeTx(t: Transaction) {
  return { ...t, amount: toMajor(t.amount), explorer: explorerFor(t.tx_hash) };
}

/** Serialize a P&L snapshot (cents → dollars; ROI stays a ratio). */
function serializePnl(p: Pnl) {
  return {
    deployed: toMajor(p.deployed),
    returned: toMajor(p.returned),
    outstanding: toMajor(p.outstanding),
    realized_pnl: toMajor(p.realized_pnl),
    roi: p.roi,
  };
}

/**
 * POST /agents/:id/pay — request a payment.
 *
 * 1. Atomically reserve (or decline) under a per-agent lock — the limit decision
 *    and the reservation commit together, so concurrent requests can't both pass.
 * 2. Only then make the slow on-chain audit call, OUTSIDE the lock.
 * 3. Write the audit result back onto the reserved row.
 */
paymentsRouter.post('/:id/pay', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(accessDenialStatus(res.locals.caller)).json({ error: 'agent_not_found' });
  }

  const { vendor, amount, category, task_context } = req.body ?? {};
  if (!vendor || typeof amount !== 'number' || !category) {
    return res.status(400).json({ error: 'vendor_amount_category_required' });
  }
  const amountCents = parseAmountToCents(amount);
  if (amountCents === null) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  const idempotencyKey = req.header('idempotency-key') || undefined;

  const reservation = await store.reserveSpend({
    agentId: agent.agent_id,
    tx_id: `tx_${randomUUID().slice(0, 8)}`,
    vendor,
    amount: amountCents,
    category,
    task_context,
    idempotencyKey,
    now: new Date(),
  });

  let tx: Transaction = reservation.tx;

  // Approved + freshly reserved → write the audit entry (hash on-chain), then persist.
  if (reservation.decision === 'approved' && !reservation.replayed) {
    const rec = await ledger.record(
      { address: agent.wallet_address, seal: agent.wallet_seal, funded: agent.wallet_funded },
      {
        tx_id: tx.tx_id,
        agent_id: agent.agent_id,
        vendor,
        amount: amountCents,
        category,
        task_context,
        timestamp: tx.timestamp,
      },
    );
    await store.finalizeAudit(tx.tx_id, {
      ledger: rec.ledger,
      tx_hash: rec.tx_hash,
      audit_hash: rec.audit_hash,
      audit_signer: rec.signer,
    });
    tx = { ...tx, ledger: rec.ledger, tx_hash: rec.tx_hash, audit_hash: rec.audit_hash, audit_signer: rec.signer };
  }

  const frozen = reservation.froze ? true : agent.frozen;
  return res.status(200).json({
    status: tx.decision,
    reason: tx.reason,
    escalated: tx.escalated,
    replayed: reservation.replayed,
    tx_id: tx.tx_id,
    tx_hash: tx.tx_hash,
    audit_hash: tx.audit_hash,
    ledger: tx.ledger,
    audit_signer: tx.audit_signer,
    explorer: explorerFor(tx.tx_hash),
    frozen,
  });
});

/** GET /agents/:id/transactions — full per-agent spend history. */
paymentsRouter.get('/:id/transactions', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(accessDenialStatus(res.locals.caller)).json({ error: 'agent_not_found' });
  }

  const txs = (await store.listTransactions(agent.agent_id)).map(serializeTx);
  return res.json(txs);
});

/**
 * POST /agents/:id/return — record a revenue inflow (capital return) for a
 * revenue agent. Replenishes the capital envelope and updates P&L.
 */
paymentsRouter.post('/:id/return', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(accessDenialStatus(res.locals.caller)).json({ error: 'agent_not_found' });
  }
  if (agent.agent_type !== 'revenue') {
    return res.status(400).json({ error: 'returns_only_for_revenue_agents' });
  }
  const { amount, source, task_context } = req.body ?? {};
  const amountCents = parseAmountToCents(amount);
  if (amountCents === null) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  const { tx, pnl } = await store.recordReturn({
    agentId: agent.agent_id,
    tx_id: `ret_${randomUUID().slice(0, 8)}`,
    amount: amountCents,
    source,
    task_context,
    now: new Date(),
  });
  return res.status(201).json({ tx_id: tx.tx_id, recorded: toMajor(tx.amount), pnl: serializePnl(pnl) });
});

/** GET /agents/:id/pnl — realized P&L / ROI snapshot for the agent. */
paymentsRouter.get('/:id/pnl', async (req, res) => {
  const store = getStore();
  const agent = await store.getAgent(req.params.id);
  if (!agent || !callerMayAccess(res.locals.caller, agent)) {
    return res.status(accessDenialStatus(res.locals.caller)).json({ error: 'agent_not_found' });
  }
  return res.json({ agent_id: agent.agent_id, agent_type: agent.agent_type, pnl: serializePnl(await store.getPnl(agent.agent_id)) });
});
