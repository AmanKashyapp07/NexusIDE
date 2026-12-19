import { describe, it, expect, vi, afterEach } from 'vitest';

describe('Frontend Feature Flags (DEMO_LIGHT)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('defaults to DEMO_LIGHT=true with wow-factor UI enabled and noisy telemetry off', async () => {
    const flags = await import('../../frontend/src/config/featureFlags');
    expect(flags.isDemoLight).toBe(true);
    expect(flags.ENABLE_TIMELAPSE).toBe(true);
    expect(flags.ENABLE_WEB_PREVIEW).toBe(true);
    expect(flags.ENABLE_CONFLICT_RESOLVER).toBe(false);
    expect(flags.ENABLE_CONTAINER_LSP).toBe(false);
    expect(flags.ENABLE_LATENCY_TELEMETRY).toBe(false);
  });

  it('enables full mode flags when VITE_DEMO_LIGHT=false', async () => {
    vi.stubEnv('VITE_DEMO_LIGHT', 'false');
    vi.resetModules();
    const flags = await import('../../frontend/src/config/featureFlags');
    expect(flags.isDemoLight).toBe(false);
    expect(flags.ENABLE_CONFLICT_RESOLVER).toBe(true);
    expect(flags.ENABLE_CONTAINER_LSP).toBe(true);
    expect(flags.ENABLE_LATENCY_TELEMETRY).toBe(true);
  });
});
