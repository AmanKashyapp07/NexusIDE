import * as Sentry from '@sentry/react';

let initialized = false;

export function initSentry(): boolean {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn || initialized) {
    return initialized;
  }

  const parsedRate = Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE);
  const tracesSampleRate = Number.isFinite(parsedRate) ? Math.min(1, Math.max(0, parsedRate)) : 0.1;

  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT?.trim() || import.meta.env.MODE,
    tracesSampleRate,
  });

  initialized = true;
  return true;
}

export { Sentry };
