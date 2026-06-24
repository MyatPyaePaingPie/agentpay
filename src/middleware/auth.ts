import { Request, Response, NextFunction } from 'express';
import { config } from '../config';
import { getStore } from '../store';
import { hashToken, safeEqual } from '../util/tokens';
import { Agent } from '../types';

/** Who is calling: an operator (org API key) or a single scoped agent. */
export type Caller =
  | { kind: 'org'; orgId: string }
  | { kind: 'agent'; orgId: string; agentId: string };

declare module 'express-serve-static-core' {
  interface Locals {
    caller?: Caller;
  }
}

function resolveOrgKey(presented: string): string | undefined {
  // Constant-time compare against each configured key.
  for (const [key, orgId] of Object.entries(config.apiKeys)) {
    if (safeEqual(presented, key)) return orgId;
  }
  return undefined;
}

/**
 * Authenticate the caller. An `x-api-key` resolves to an org operator; an
 * `x-agent-token` resolves (by hash) to a single agent scoped to its own id.
 * Exactly one credential is expected.
 */
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const apiKey = req.header('x-api-key');
  const agentToken = req.header('x-agent-token');

  if (apiKey) {
    const orgId = resolveOrgKey(apiKey);
    if (!orgId) return res.status(401).json({ error: 'invalid_api_key' });
    res.locals.caller = { kind: 'org', orgId };
    return next();
  }

  if (agentToken) {
    const agent = await getStore().getAgentByTokenHash(hashToken(agentToken));
    if (!agent) return res.status(401).json({ error: 'invalid_agent_token' });
    res.locals.caller = { kind: 'agent', orgId: agent.org_id, agentId: agent.agent_id };
    return next();
  }

  return res.status(401).json({ error: 'authentication_required' });
}

/** Restrict a route to org operators (management actions). */
export function requireOrg(_req: Request, res: Response, next: NextFunction) {
  if (res.locals.caller?.kind !== 'org') {
    return res.status(403).json({ error: 'operator_credential_required' });
  }
  next();
}

/**
 * True if the caller may act on this agent: an org operator that owns it, or the
 * agent itself (its own scoped token). This is the check that closes the IDOR —
 * an org key is NOT root over agents it does not own, and an agent token is
 * bound to a single agent id.
 */
export function callerMayAccess(caller: Caller | undefined, agent: Agent): boolean {
  if (!caller) return false;
  if (caller.kind === 'org') return caller.orgId === agent.org_id;
  return caller.agentId === agent.agent_id;
}

/**
 * Status for an access denial: 403 when an agent token reaches outside its own
 * id (the caller knows its identity), 404 for an org operator referencing an
 * agent outside its tenant (avoid cross-tenant existence enumeration).
 */
export function accessDenialStatus(caller: Caller | undefined): number {
  return caller?.kind === 'agent' ? 403 : 404;
}

/** Human-in-the-loop authorization for policy changes and the kill switch. */
export function humanAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.header('x-human-auth');
  if (!token || !safeEqual(token, config.humanAuthToken)) {
    return res.status(403).json({ error: 'human_authorization_required' });
  }
  next();
}
