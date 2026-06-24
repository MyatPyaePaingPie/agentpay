import { Request, Response, NextFunction } from 'express';

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ error: 'not_found' });
}

export function errorHandler(err: { status?: number; message?: string }, _req: Request, res: Response, _next: NextFunction) {
  const status = err.status ?? 500;
  console.error('[error]', err); // full detail server-side only
  // Never leak internal error detail to clients on 5xx; client errors may carry a safe message.
  const body = status >= 500 ? { error: 'internal_error' } : { error: err.message ?? 'error' };
  res.status(status).json(body);
}
