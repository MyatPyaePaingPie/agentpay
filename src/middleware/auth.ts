import { Request, Response, NextFunction } from 'express';
import { config } from '../config';

/** Per-organization API key (POC: a single shared key from env). */
export function apiKeyAuth(req: Request, res: Response, next: NextFunction) {
  if (req.header('x-api-key') !== config.apiKey) {
    return res.status(401).json({ error: 'invalid_api_key' });
  }
  next();
}

/** Human-in-the-loop authorization for policy changes (cannot be done by the agent). */
export function humanAuth(req: Request, res: Response, next: NextFunction) {
  if (req.header('x-human-auth') !== config.humanAuthToken) {
    return res.status(403).json({ error: 'human_authorization_required' });
  }
  next();
}
