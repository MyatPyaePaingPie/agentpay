import { createApp } from './app';
import { config } from './config';
import { ledger } from './xrpl/ledger';

async function main() {
  await ledger.connect();
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[agentpay] listening on http://localhost:${config.port}`);
    console.log(`[agentpay] api key: "${config.apiKey}"  (send as x-api-key header)`);
  });

  const shutdown = async () => {
    console.log('\n[agentpay] shutting down…');
    server.close();
    await ledger.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
