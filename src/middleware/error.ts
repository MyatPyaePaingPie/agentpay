import { Request, Response, NextFunction } from 'express';

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ error: 'not_found' });
}

export function errorHandler(err: { status?: number; message?: string }, _req: Request, res: Response, _next: NextFunction) {
  console.error('[error]', err);
  res.status(err.status ?? 500).json({ error: err.message ?? 'internal_error' });
}
