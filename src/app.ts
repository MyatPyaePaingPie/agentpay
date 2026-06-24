import express from 'express';
import cors from 'cors';
import { config } from './config';
import { authenticate } from './middleware/auth';
import { notFound, errorHandler } from './middleware/error';
import { agentsRouter } from './routes/agents';
import { paymentsRouter } from './routes/payments';

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ ok: true, service: 'agentpay' }));

  // Every agent + payment route authenticates the caller (org key or agent token).
  app.use('/agents', authenticate, agentsRouter);
  app.use('/agents', authenticate, paymentsRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
