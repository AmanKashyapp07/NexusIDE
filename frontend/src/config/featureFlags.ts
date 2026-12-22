/**
 * Centralized feature flags for NexusIDE frontend.
 *
 * VITE_DEMO_LIGHT defaults to `true` unless explicitly set to `'false'`,
 * hiding secondary/experimental UI drawers and noisy telemetry during demos.
 */

const env = import.meta.env as Record<string, string | boolean | undefined>;

export const isDemoLight = env.VITE_DEMO_LIGHT !== 'false';

export const ENABLE_WEB_PREVIEW = env.VITE_ENABLE_WEB_PREVIEW !== 'false';
export const ENABLE_TIMELAPSE = env.VITE_ENABLE_TIMELAPSE !== 'false';
