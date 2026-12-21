/**
 * Centralized feature flags for NexusIDE backend.
 *
 * DEMO_LIGHT defaults to `true` in non-production environments (unless explicitly
 * set to `'false'`), keeping local/interview demos fast and deterministic while
 * preserving all core architecture code paths behind explicit opt-in flags.
 */

const isProd = process.env.NODE_ENV === 'production';

export const isDemoLight =
  process.env.DEMO_LIGHT === 'true' ||
  (!isProd && process.env.DEMO_LIGHT !== 'false');

function flag(envKey: string, defaultInFull: boolean): boolean {
  const raw = process.env[envKey];
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return isDemoLight ? false : defaultInFull;
}

export type WorkerMode = 'all' | 'api' | 'worker';

function parseWorkerMode(): WorkerMode {
  const raw = process.env.WORKER_MODE?.toLowerCase();
  if (raw === 'api' || raw === 'worker' || raw === 'all') return raw;
  return 'all';
}

export const featureFlags = {
  isDemoLight,
  /** Process role: 'all' (single-process default), 'api' (HTTP/WS only), or 'worker' (flush/GC only) */
  workerMode: parseWorkerMode(),
  /** Pre-warm Docker container pool on boot and auto-replenish in background */
  enableWarmPool: flag('ENABLE_WARM_POOL', true),
  /** Linux cgroups v2 / HostConfig resource limits (MemorySwap, NanoCpus, PidsLimit, Tmpfs) */
  enableDockerCgroups: flag('ENABLE_DOCKER_CGROUPS', true),
  /** Background CRDT delta compaction on room close & scheduled cleanup */
  enableMerkleCompaction: flag('ENABLE_MERKLE_COMPACTION', true),
  /** Offload SHA-256 Merkle hashing / Yjs merges to Node worker_threads */
  enableWorkerPool: flag('ENABLE_WORKER_POOL', true),
  /** Periodic 1s Redis write-behind flush worker */
  enableWriteBehind: flag('ENABLE_WRITE_BEHIND', true),
  /** Event-loop lag monitor & Prometheus metrics collector */
  enableMetrics: flag('ENABLE_METRICS', true),
} as const;
