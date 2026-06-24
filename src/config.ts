import 'dotenv/config';

/** Central runtime configuration, resolved once from environment. */
export const config = {
  port: Number(process.env.PORT ?? 4000),
  apiKey: process.env.API_KEY ?? 'demo-key',
  humanAuthToken: process.env.HUMAN_AUTH_TOKEN ?? 'human-override',
  xrpl: {
    enabled: (process.env.XRPL_ENABLED ?? 'true').toLowerCase() === 'true',
    endpoint: process.env.XRPL_ENDPOINT ?? 'wss://s.altnet.rippletest.net:51233',
    auditSeed: process.env.XRPL_AUDIT_SEED || undefined,
    sinkSeed: process.env.XRPL_SINK_SEED || undefined,
    explorerTxBase: 'https://testnet.xrpl.org/transactions/',
    explorerAccountBase: 'https://testnet.xrpl.org/accounts/',
  },
};
