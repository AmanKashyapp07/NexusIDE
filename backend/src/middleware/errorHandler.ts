import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/errors.js';
import { logError, logWarn } from '../services/logger.service.js';
import { captureBackendException } from '../config/sentry.js';

interface PgErrorShape {
   code?: string;
   message?: string;
   detail?: string;
}

export function errorHandler(
   err: unknown,
   req: Request,
   res: Response,
   _next: NextFunction
): void {
   if (res.headersSent) {
      return;
   }

   if (err instanceof AppError) {
      if (err.statusCode >= 500) {
         logError('[HTTP Error]', `${req.method} ${req.originalUrl}`, err.message);
         captureBackendException(err, { method: req.method, path: req.originalUrl, statusCode: err.statusCode });
      } else {
         logWarn('[HTTP ClientError]', `${req.method} ${req.originalUrl} -> ${err.statusCode} ${err.code}: ${err.message}`);
      }
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
   }

   // Body parser SyntaxError on malformed JSON
   if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: 'Invalid JSON payload', code: 'INVALID_JSON' });
      return;
   }

   const pgErr = err as PgErrorShape;
   if (pgErr?.code === '23505') {
      res.status(409).json({ error: 'Resource already exists', code: 'CONFLICT' });
      return;
   }
   if (pgErr?.code === '23503') {
      res.status(400).json({ error: 'Referenced resource does not exist', code: 'INVALID_REFERENCE' });
      return;
   }
   if (pgErr?.code === '22P02') {
      res.status(400).json({ error: 'Invalid identifier format', code: 'INVALID_SYNTAX' });
      return;
   }

   const message = err instanceof Error ? err.message : String(err);
   logError('[HTTP Unhandled]', `${req.method} ${req.originalUrl}:`, message);
   captureBackendException(err, { method: req.method, path: req.originalUrl });
   res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
}
