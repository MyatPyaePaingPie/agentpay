import { Router } from 'express';
import { getStore } from '../store';
import { requireOrg } from '../middleware/auth';
import { computePnl } from '../policy/engine';
import { toMajor } from '../util/money';

export const fitnessRouter = Router();

/**
 * GET /fitness — org-wide net-of-burn rollup (operator only).
 *
 *   fitness = Σ(revenue agents' realized_pnl) − Σ(cost agents' approved spend)
 *
 * Realized P&L is cash-flow basis (returned − deployed). Cost burn is gross
 * approved spend. All amounts serialized to dollars. Scoped to the caller's org.
 */
fitnessRouter.get('/', requireOrg, async (_req, res) => {
  const caller = res.locals.caller!;
  const ledger = await getStore().orgLedgerSummary(caller.orgId);

  let revenueRealizedCents = 0;
  let costBurnCents = 0;

  const agents = ledger.map((l) => {
    const pnl = computePnl(l.deployedCents, l.returnedCents);
    let contributionCents: number;
    if (l.agent_type === 'revenue') {
      revenueRealizedCents += pnl.realized_pnl;
      contributionCents = pnl.realized_pnl;
    } else {
      costBurnCents += l.deployedCents;
      contributionCents = -l.deployedCents; // burn drags fitness down
    }
    return {
      agent_id: l.agent_id,
      name: l.name,
      agent_type: l.agent_type,
      deployed: toMajor(pnl.deployed),
      returned: toMajor(pnl.returned),
      outstanding: toMajor(pnl.outstanding),
      realized_pnl: toMajor(pnl.realized_pnl),
      roi: pnl.roi,
      contribution: toMajor(contributionCents),
    };
  });

  const fitnessCents = revenueRealizedCents - costBurnCents;
  return res.json({
    org_id: caller.orgId,
    fitness: toMajor(fitnessCents),
    revenue_realized_pnl: toMajor(revenueRealizedCents),
    cost_burn: toMajor(costBurnCents),
    agents,
  });
});
