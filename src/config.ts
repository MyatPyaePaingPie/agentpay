import 'dotenv/config';
import { createHash } from 'node:crypto';

// Published example defaults. Allowed for local/dev convenience, refused in prod.
const DEFAULT_API_KEY = 'demo-key';
const DEFAULT_HUMAN_AUTH = 'human-override';

// 32-byte key for sealing agent wallet seeds at rest. Derived from MASTER_KEY;
// a fixed dev key is used when unset (refused in production).
function loadMasterKey(): { key: Buffer; isDev: boolean } {
  const raw = process.env.MASTER_KEY;
  const key = createHash('sha256').update(raw ?? 'agentpay-dev-only-master-key').digest();
  return { key, isDev: !raw };
}
const master = loadMasterKey();

/**
 * Map of organization API key -> org id. One org by default; add more via
 * API_KEYS_JSON (a JSON object of { "<key>": "<org_id>" }). Each key authorizes
 * an operator over only its own org's agents.
 */
function loadApiKeys(): Record<string, string> {
  const map: Record<string, string> = {};
  map[process.env.API_KEY ?? DEFAULT_API_KEY] = process.env.ORG_ID ?? 'org_demo';
  if (process.env.API_KEYS_JSON) {
    try {
      Object.assign(map, JSON.parse(process.env.API_KEYS_JSON) as Record<string, string>);
    } catch {
      throw new Error('API_KEYS_JSON is not valid JSON');
    }
  }
  return map;
}

/** Central runtime configuration, resolved once from environment. */
export const config = {
  port: Number(process.env.PORT ?? 4000),
  apiKey: process.env.API_KEY ?? DEFAULT_API_KEY,
  apiKeys: loadApiKeys(),
  humanAuthToken: process.env.HUMAN_AUTH_TOKEN ?? DEFAULT_HUMAN_AUTH,
  // CORS origin for the dashboard. '*' is fine for the POC.
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  // When set, persist to PostgreSQL; otherwise use the in-memory store.
  databaseUrl: process.env.DATABASE_URL || undefined,
  // Master key for the key vault (seals agent wallet seeds at rest).
  masterKey: master.key,
  masterKeyIsDev: master.isDev,
  xrpl: {
    enabled: (process.env.XRPL_ENABLED ?? 'true').toLowerCase() === 'true',
    endpoint: process.env.XRPL_ENDPOINT ?? 'wss://s.altnet.rippletest.net:51233',
    auditSeed: process.env.XRPL_AUDIT_SEED || undefined,
    sinkSeed: process.env.XRPL_SINK_SEED || undefined,
    explorerTxBase: 'https://testnet.xrpl.org/transactions/',
    explorerAccountBase: 'https://testnet.xrpl.org/accounts/',
  },
};

/**
 * Fail closed: refuse to boot in production with missing or published-default
 * secrets. Outside production these defaults are allowed for zero-setup demos.
 */
export function assertSecretsOk(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const weak: string[] = [];
  if (!process.env.API_KEY || process.env.API_KEY === DEFAULT_API_KEY) weak.push('API_KEY');
  if (!process.env.HUMAN_AUTH_TOKEN || process.env.HUMAN_AUTH_TOKEN === DEFAULT_HUMAN_AUTH) {
    weak.push('HUMAN_AUTH_TOKEN');
  }
  if (master.isDev) weak.push('MASTER_KEY');
  if (weak.length) {
    throw new Error(
      `refusing to start in production with missing/default secrets: ${weak.join(', ')}`,
    );
  }
}
