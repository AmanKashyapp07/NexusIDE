/**
 * Centralized feature flags for NexusIDE frontend.
 *
 * VITE_DEMO_LIGHT defaults to `true` unless explicitly set to `'false'`,
 * hiding secondary/experimental UI drawers and noisy telemetry during demos.
 */

const env = import.meta.env as Record<string, string | boolean | undefined>;

export const isDemoLight = env.VITE_DEMO_LIGHT !== 'false';

function uiFlag(key: string, defaultInFull = true): boolean {
  if (env[key] === 'true') return true;
  if (env[key] === 'false') return false;
  return isDemoLight ? false : defaultInFull;
}

export const ENABLE_WEB_PREVIEW = env.VITE_ENABLE_WEB_PREVIEW !== 'false';
export const ENABLE_CONFLICT_RESOLVER = uiFlag('VITE_ENABLE_CONFLICT_RESOLVER');
export const ENABLE_TIMELAPSE = env.VITE_ENABLE_TIMELAPSE !== 'false';
export const ENABLE_CONTAINER_LSP = uiFlag('VITE_ENABLE_CONTAINER_LSP');
export const ENABLE_LATENCY_TELEMETRY = uiFlag('VITE_ENABLE_LATENCY_TELEMETRY');
