import * as Sentry from '@sentry/node';

let initialized = false;

export function initSentry(): boolean {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn || initialized) {
    return initialized;
  }

  const parsedRate = Number(process.env.SENTRY_TRACES_SAMPLE_RATE);
  const tracesSampleRate = Number.isFinite(parsedRate) ? Math.min(1, Math.max(0, parsedRate)) : 0.1;

  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || 'development',
    tracesSampleRate,
  });

  initialized = true;
  return true;
}

export function captureBackendException(err: unknown, context?: Record<string, unknown>): void {
  if (!initialized) return;

  if (context) {
    Sentry.withScope((scope) => {
      scope.setContext('request', context);
      Sentry.captureException(err);
    });
    return;
  }

  Sentry.captureException(err);
}
