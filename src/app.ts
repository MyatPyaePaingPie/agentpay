import express from 'express';
import cors from 'cors';
import { config } from './config';
import { apiKeyAuth } from './middleware/auth';
import { notFound, errorHandler } from './middleware/error';
import { agentsRouter } from './routes/agents';
import { paymentsRouter } from './routes/payments';

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ ok: true, service: 'agentpay' }));

  // Every agent + payment route requires an organization API key.
  app.use('/agents', apiKeyAuth, agentsRouter);
  app.use('/agents', apiKeyAuth, paymentsRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
