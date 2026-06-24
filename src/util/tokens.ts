import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Mint a per-agent scoped token (shown to the caller once, never stored raw). */
export function generateAgentToken(): string {
  return `agt_sk_${randomBytes(24).toString('hex')}`;
}

/** Stable hash stored in place of the raw token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Constant-time string comparison to avoid leaking secrets via timing. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
