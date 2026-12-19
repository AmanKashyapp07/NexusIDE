import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('Backend Feature Flags (DEMO_LIGHT)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    delete process.env.DEMO_LIGHT;
    delete process.env.ENABLE_WARM_POOL;
    delete process.env.ENABLE_DOCKER_CGROUPS;
    delete process.env.ENABLE_MERKLE_COMPACTION;
    delete process.env.ENABLE_WORKER_POOL;
    delete process.env.ENABLE_WRITE_BEHIND;
    delete process.env.ENABLE_METRICS;
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('defaults to DEMO_LIGHT=true in non-production environments', async () => {
    const { featureFlags } = await import('../../backend/src/config/featureFlags.js');
    expect(featureFlags.isDemoLight).toBe(true);
    expect(featureFlags.enableWarmPool).toBe(false);
    expect(featureFlags.enableDockerCgroups).toBe(false);
    expect(featureFlags.enableMerkleCompaction).toBe(false);
    expect(featureFlags.enableWorkerPool).toBe(false);
    expect(featureFlags.enableWriteBehind).toBe(false);
    expect(featureFlags.enableMetrics).toBe(false);
  });

  it('enables full features when DEMO_LIGHT=false', async () => {
    process.env.DEMO_LIGHT = 'false';
    const { featureFlags } = await import('../../backend/src/config/featureFlags.js');
    expect(featureFlags.isDemoLight).toBe(false);
    expect(featureFlags.enableWarmPool).toBe(true);
    expect(featureFlags.enableDockerCgroups).toBe(true);
    expect(featureFlags.enableMerkleCompaction).toBe(true);
    expect(featureFlags.enableWorkerPool).toBe(true);
  });

  it('allows per-flag overrides inside DEMO_LIGHT=true', async () => {
    process.env.DEMO_LIGHT = 'true';
    process.env.ENABLE_WORKER_POOL = 'true';
    const { featureFlags } = await import('../../backend/src/config/featureFlags.js');
    expect(featureFlags.isDemoLight).toBe(true);
    expect(featureFlags.enableWorkerPool).toBe(true);
    expect(featureFlags.enableWarmPool).toBe(false);
  });
});
