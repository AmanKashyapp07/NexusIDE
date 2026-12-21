import { performance } from 'perf_hooks';
import path from 'path';
import { fileURLToPath } from 'url';
import * as net from 'net';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../backend/.env'), quiet: true });

// Ensure full warm pool + Linux cgroups configuration BEFORE importing pool/featureFlags
process.env.DEMO_LIGHT = 'false';
process.env.ENABLE_WARM_POOL = 'true';
process.env.ENABLE_DOCKER_CGROUPS = 'true';

import fs from 'fs';
import { Statistics } from '../common/statistics.mjs';
import { CleanupManager } from '../common/cleanup.mjs';
import { Assertions } from '../common/assertions.mjs';
import { BenchmarkLogger } from '../common/logger.mjs';
import { detectEnvironment } from '../common/environment.mjs';
import { writeResultEnvelope } from '../common/envelope.mjs';
import { getIterations } from '../config/benchmark.config.mjs';

const TERMINAL_IMAGE = 'sandbox-dev-env:latest';
const BENCHMARK_RUN_ID = `nexus-bench-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;
const trackedContainerIds: string[] = [];

// Lazily initialized inside run() after env overrides are locked
let warmPoolManager: any;
let docker: any;
let WORKSPACE_DATA_DIR: string;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/**
 * Helper to provision container using equivalent production pool parameters.
 * NOTE: This uses equivalent configuration (cgroups, RAM, nanoCPUs, tmpfs, binds)
 * to measure baseline cold-start container initialization outside of warmPoolManager.
 */
async function createEquivalentProductionContainer(namePrefix: string) {
  const hostPort = await getFreePort();
  const HISTORY_DIR = path.join(WORKSPACE_DATA_DIR, '..', 'terminal_history');
  if (!fs.existsSync(HISTORY_DIR)) fs.mkdirSync(HISTORY_DIR, { recursive: true });
  if (!fs.existsSync(WORKSPACE_DATA_DIR)) fs.mkdirSync(WORKSPACE_DATA_DIR, { recursive: true });

  const container = await docker.createContainer({
    Image: TERMINAL_IMAGE,
    Cmd: ['sh', '-c', 'sleep infinity'],
    name: `${namePrefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    ExposedPorts: { '3000/tcp': {} },
    HostConfig: {
      PortBindings: { '3000/tcp': [{ HostPort: String(hostPort) }] },
      Memory: 1024 * 1024 * 1024,
      MemorySwap: 1024 * 1024 * 1024,
      NanoCpus: 1_500_000_000,
      PidsLimit: 500,
      ReadonlyRootfs: false,
      Tmpfs: { '/tmp': 'rw,exec,size=256m' },
      Binds: [
        `${HISTORY_DIR}:/history`,
        `${WORKSPACE_DATA_DIR}:/workspaces`
      ]
    },
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: true,
    StdinOnce: true,
    Tty: true
  });

  await container.start();
  return container;
}

// Helper to wait until background replenishment finishes
async function waitForReplenishmentComplete(manager: any, timeoutMs = 15000) {
  const start = performance.now();
  while (manager.replenishingTerminal) {
    if (performance.now() - start > timeoutMs) {
      throw new Error(`Timeout waiting for pool replenishment to complete (${timeoutMs} ms)`);
    }
    await new Promise(r => setTimeout(r, 50));
  }
}

async function run() {
  BenchmarkLogger.header('Benchmark 7: Docker Container Pool (Production Lifecycle Audit)');
  const { featureFlags } = await import('../../backend/src/config/featureFlags.js');
  Assertions.assert(
    featureFlags.enableWarmPool && featureFlags.enableDockerCgroups,
    'bench-container-pool requires ENABLE_WARM_POOL=true and ENABLE_DOCKER_CGROUPS=true (DEMO_LIGHT=false)'
  );
  const poolModule = await import('../../backend/src/sandbox/pool.js');
  warmPoolManager = poolModule.warmPoolManager;
  docker = poolModule.docker;
  WORKSPACE_DATA_DIR = poolModule.WORKSPACE_DATA_DIR;

  // Intercept docker.createContainer to tag EVERY container in this benchmark run with a unique label
  const originalDockerCreateContainer = docker.createContainer.bind(docker);
  docker.createContainer = async function (opts: any) {
    opts.Labels = {
      ...(opts.Labels || {}),
      'nexus.benchmark.run': BENCHMARK_RUN_ID
    };
    const container = await originalDockerCreateContainer(opts);
    trackedContainerIds.push(container.id);
    return container;
  };

  const trialCount = getIterations('dockerPool');
  const env = await detectEnvironment();

  if (!env.services.docker.available) {
    BenchmarkLogger.error('SKIPPED: REQUIRED INFRASTRUCTURE UNAVAILABLE (Docker daemon unreachable)');
    process.exit(1);
  }

  BenchmarkLogger.info(`Connected to Docker Engine v${env.services.docker.version} at ${env.services.docker.socket}`);

  const results: any = {};

  try {
    // Verify base image exists
    const imageInfo = await docker.getImage(TERMINAL_IMAGE).inspect();
    BenchmarkLogger.success(`Docker image verified: ${TERMINAL_IMAGE} (ID: ${imageInfo.Id.slice(7, 19)})`);

    // =========================================================================
    // 1. COLD PROVISIONING: Measure 5 separate cold container starts
    // =========================================================================
    BenchmarkLogger.section('1. Cold Container Provisioning (5 Trials, Equivalent Production Config)');
    const coldSamples: number[] = [];

    for (let trial = 0; trial < trialCount; trial++) {
      const t0 = performance.now();
      const container = await createEquivalentProductionContainer(`bench-cold-${trial}`);
      const elapsed = performance.now() - t0;
      trackedContainerIds.push(container.id);

      const inspect = await container.inspect();
      Assertions.assertEqual(inspect.State.Running, true, 'Cold container must be running');
      coldSamples.push(Number(elapsed.toFixed(2)));
      console.log(`  Trial ${trial + 1}: Cold container created and started in ${elapsed.toFixed(2)} ms`);
    }

    const coldStats = Statistics.summarize(coldSamples);
    results['coldProvisioning'] = {
      samplesMs: coldSamples,
      stats: coldStats
    };
    console.log(`  Cold Provisioning (n=${trialCount}): Median ${coldStats.median.toFixed(2)} ms | Mean ${coldStats.mean.toFixed(2)} ms | IQR ${coldStats.iqr.toFixed(2)} ms | p95 ${coldStats.p95.toFixed(2)} ms`);

    // =========================================================================
    // 2. WARM ALLOCATION: Measure 5 repeated warm checkouts with state verification
    // =========================================================================
    BenchmarkLogger.section('2. True Warm Pool Allocation (5 Repeated Checkouts)');

    // Ensure pool is initialized
    await warmPoolManager.initializePools();
    await waitForReplenishmentComplete(warmPoolManager);

    const warmCheckoutSamples: number[] = [];
    const checkedOutWarmContainers: any[] = [];

    for (let trial = 0; trial < trialCount; trial++) {
      // Ensure pool has at least 1 warm container
      await waitForReplenishmentComplete(warmPoolManager);
      if ((warmPoolManager as any).terminalPool.length === 0) {
        await (warmPoolManager as any).fillTerminalPool();
        await waitForReplenishmentComplete(warmPoolManager);
      }

      const poolLengthBefore = (warmPoolManager as any).terminalPool.length;
      Assertions.assert(poolLengthBefore > 0, `Pool must contain a warm container (was ${poolLengthBefore})`);

      const t0 = performance.now();
      const warmContainer = await warmPoolManager.popTerminalContainer();
      const elapsed = performance.now() - t0;

      // Verify checkout was genuinely warm (< 15ms)
      Assertions.assert(elapsed < 15, `Warm checkout must be < 15ms, took ${elapsed}ms`);

      warmCheckoutSamples.push(Number(elapsed.toFixed(4)));
      checkedOutWarmContainers.push(warmContainer);
      trackedContainerIds.push(warmContainer.id);
      warmPoolManager.releaseTerminalContainer();

      console.log(`  Warm Trial ${trial + 1} (pool depth was ${poolLengthBefore}): Checked out in ${elapsed.toFixed(4)} ms (ID: ${warmContainer.id.slice(0, 12)})`);

      // Wait for background refill triggered by pop to finish before next trial
      await waitForReplenishmentComplete(warmPoolManager);
    }

    const warmStats = Statistics.summarize(warmCheckoutSamples);
    results['warmCheckout'] = {
      samplesMs: warmCheckoutSamples,
      stats: warmStats,
      verifiedPrewarmed: true
    };
    console.log(`  Warm Checkout Summary (n=${trialCount}): Median ${warmStats.median.toFixed(4)} ms | Mean ${warmStats.mean.toFixed(4)} ms | IQR ${warmStats.iqr.toFixed(4)} ms | p95 ${warmStats.p95.toFixed(4)} ms`);

    // =========================================================================
    // 3. POOL EXHAUSTION & FALLBACK: 5 Repeated On-Demand Trials with Pool Drain
    // =========================================================================
    BenchmarkLogger.section('3. Pool Exhaustion & On-Demand Fallback (5 Verified Trials)');

    const fallbackSamples: number[] = [];

    for (let trial = 0; trial < trialCount; trial++) {
      // 1. Wait for any in-flight background replenishment to complete
      await waitForReplenishmentComplete(warmPoolManager);

      // 2. Explicitly drain every container in terminalPool to guarantee depth 0
      while ((warmPoolManager as any).terminalPool.length > 0) {
        const c = (warmPoolManager as any).terminalPool.pop();
        if (c) {
          checkedOutWarmContainers.push(c);
          trackedContainerIds.push(c.id);
        }
      }

      Assertions.assertEqual((warmPoolManager as any).terminalPool.length, 0, 'Pool must be strictly empty before fallback measurement');
      Assertions.assertEqual((warmPoolManager as any).replenishingTerminal, false, 'No background replenishment should be in progress');

      // 3. Measure on-demand fallback allocation
      const t0 = performance.now();
      const fallbackContainer = await warmPoolManager.popTerminalContainer();
      const elapsed = performance.now() - t0;

      // Verify allocation was a genuine fresh container start (> 30ms)
      Assertions.assert(elapsed > 30, `On-demand fallback must be a real Docker container creation (>30ms), took ${elapsed}ms`);

      fallbackSamples.push(Number(elapsed.toFixed(2)));
      checkedOutWarmContainers.push(fallbackContainer);
      trackedContainerIds.push(fallbackContainer.id);
      warmPoolManager.releaseTerminalContainer();

      console.log(`  Fallback Trial ${trial + 1} (verified pool depth: 0): Created fresh container in ${elapsed.toFixed(2)} ms (ID: ${fallbackContainer.id.slice(0, 12)})`);

      // 4. Wait for background replenishment triggered by this pop to complete before next trial
      await waitForReplenishmentComplete(warmPoolManager);
    }

    const fallbackStats = Statistics.summarize(fallbackSamples);
    results['onDemandFallback'] = {
      samplesMs: fallbackSamples,
      stats: fallbackStats,
      verifiedEmptyPoolBeforeEachPop: true
    };
    console.log(`  On-Demand Fallback Summary (n=${trialCount}): Median ${fallbackStats.median.toFixed(2)} ms | Mean ${fallbackStats.mean.toFixed(2)} ms | IQR ${fallbackStats.iqr.toFixed(2)} ms | p95 ${fallbackStats.p95.toFixed(2)} ms`);

    // =========================================================================
    // 4. COMPARISON ANALYSIS (Statistically Defensible)
    // =========================================================================
    BenchmarkLogger.section('4. Honest Allocation Comparison');
    const warmVsColdRatio = Number((coldStats.median / warmStats.median).toFixed(1));
    const warmVsColdReductionPct = Number(((1 - (warmStats.median / coldStats.median)) * 100).toFixed(2));
    const onDemandVsColdDiffPct = Number(((Math.abs(fallbackStats.median - coldStats.median) / coldStats.median) * 100).toFixed(2));

    results['comparison'] = {
      coldMedianMs: coldStats.median,
      warmCheckoutMedianMs: warmStats.median,
      onDemandFallbackMedianMs: fallbackStats.median,
      warmCheckoutSpeedupVsCold: warmVsColdRatio,
      warmCheckoutLatencyReductionPct: warmVsColdReductionPct,
      onDemandMatchesColdProvisioning: onDemandVsColdDiffPct < 30
    };

    console.log(`  • Cold Provisioning (n=${trialCount}):  ${coldStats.median.toFixed(2)} ms median`);
    console.log(`  • On-Demand Fallback (n=${trialCount}): ${fallbackStats.median.toFixed(2)} ms median`);
    console.log(`  • Warm Checkout (n=${trialCount}):      ${warmStats.median.toFixed(4)} ms median`);
    console.log(`  • Measured Speedup: Warm checkout is ${warmVsColdRatio}x faster than cold provisioning (${warmVsColdReductionPct}% latency eliminated).`);
    console.log(`  • Degradation finding: When pool is depleted, allocation falls back to ~${fallbackStats.median.toFixed(0)} ms on-demand container boot without throwing or deadlocking.`);

    // =========================================================================
    // 5. E2E WORKSPACE READINESS (Warm Checkout + Shell Exec Ready)
    // =========================================================================
    BenchmarkLogger.section('5. E2E Workspace Readiness (Checkout + Exec Ready)');
    const e2eTrials = Math.min(trialCount, 5);
    const e2eSamples: number[] = [];
    for (let trial = 0; trial < e2eTrials; trial++) {
      await waitForReplenishmentComplete(warmPoolManager);
      const t0 = performance.now();
      const warm = await warmPoolManager.popTerminalContainer();
      const exec = await warm.container.exec({
        Cmd: ['sh', '-c', 'echo ready'],
        AttachStdout: true,
        AttachStderr: true
      });
      const stream = await exec.start({ hijack: true, stdin: false });
      await new Promise<void>(resolve => {
        stream.on('end', () => resolve());
        stream.resume();
      });
      e2eSamples.push(Number((performance.now() - t0).toFixed(2)));
      trackedContainerIds.push(warm.id);
      checkedOutWarmContainers.push(warm);
      warmPoolManager.releaseTerminalContainer();
      await waitForReplenishmentComplete(warmPoolManager);
    }
    const e2eStats = Statistics.summarize(e2eSamples);
    results['e2eWorkspaceReady'] = {
      trials: e2eTrials,
      samplesMs: e2eSamples,
      stats: e2eStats
    };
    console.log(`  E2E Warm Checkout + Shell Exec Ready (n=${e2eTrials}): Median ${e2eStats.median.toFixed(2)} ms | IQR ${e2eStats.iqr.toFixed(2)} ms`);

  } finally {
    // Teardown and deterministic cleanup
    BenchmarkLogger.section('Teardown & Deterministic Cleanup');
    
    // 1. Permanently deactivate pool replenishment to prevent async spawns during teardown
    (warmPoolManager as any).fillTerminalPool = async () => {};
    (warmPoolManager as any).replenishingTerminal = false;

    // 2. Collect any remaining warm containers in terminalPool
    while ((warmPoolManager as any).terminalPool && (warmPoolManager as any).terminalPool.length > 0) {
      const c = (warmPoolManager as any).terminalPool.pop();
      if (c && c.id) trackedContainerIds.push(c.id);
    }

    // 3. Force-remove all explicitly tracked container IDs
    let removedCount = 0;
    const uniqueIds = Array.from(new Set(trackedContainerIds));

    for (const cid of uniqueIds) {
      try {
        const c = docker.getContainer(cid);
        await c.remove({ force: true, v: true });
        removedCount++;
      } catch (err: any) {
        if (!err.message?.includes('404')) {
          console.warn(`  Warning: failed to remove container ${cid.slice(0, 12)}: ${err.message}`);
        }
      }
    }

    // 4. Daemon-level verification: inspect all containers strictly bearing this benchmark's run label
    const remainingLabeled = await docker.listContainers({
      all: true,
      filters: { label: [`nexus.benchmark.run=${BENCHMARK_RUN_ID}`] }
    });

    for (const orphan of remainingLabeled) {
      try {
        const c = docker.getContainer(orphan.Id);
        await c.remove({ force: true, v: true });
        removedCount++;
      } catch {}
    }

    // 5. Final assertion verifying 0 benchmark containers exist on Docker daemon with this run ID
    const finalScan = await docker.listContainers({
      all: true,
      filters: { label: [`nexus.benchmark.run=${BENCHMARK_RUN_ID}`] }
    });
    Assertions.assertEqual(finalScan.length, 0, `No benchmark containers with run ID ${BENCHMARK_RUN_ID} must remain on host`);
    
    BenchmarkLogger.success(`Cleaned up ${removedCount} benchmark Docker containers (Run ID: ${BENCHMARK_RUN_ID}). Docker daemon verified: ZERO orphans remain.`);
    results['cleanupVerification'] = {
      benchmarkRunId: BENCHMARK_RUN_ID,
      removedContainersCount: removedCount,
      zeroOrphansVerified: true,
      remainingBenchmarkContainers: finalScan.length
    };
  }

  const warnings = trialCount <= 20
    ? [`n=${trialCount} observations per condition. Tail percentiles (p95/p99) reflect max observation in small sample size.`]
    : [];

  const resultsPath = writeResultEnvelope('container-pool-production.json', {
    benchmark: 'Docker Container Pool Lifecycle & Exhaustion Audit',
    tier: 'Tier A (Warm/Fallback) / Tier B (Cold Baseline)',
    environment: env,
    config: {
      trials: trialCount,
      benchmarkRunId: BENCHMARK_RUN_ID,
      image: TERMINAL_IMAGE,
      enableWarmPool: true,
      enableDockerCgroups: true
    },
    results,
    warnings
  });
  BenchmarkLogger.success(`Results written to ${resultsPath}`);
}

run().catch(err => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
