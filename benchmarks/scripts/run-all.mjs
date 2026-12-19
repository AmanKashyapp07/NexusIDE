import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { detectEnvironment } from '../common/environment.mjs';
import { writeResultEnvelope } from '../common/envelope.mjs';
import { benchmarkConfig, getBenchMode } from '../config/benchmark.config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const tsxCli = path.join(rootDir, 'backend/node_modules/tsx/dist/cli.mjs');
const args = process.argv.slice(2);
const mode = getBenchMode(args);
const forwardArgs = mode === 'quick' ? ['--quick'] : [];

const suites = [
  { name: 'cursor-codec', file: 'bench-cursor-codec.ts', raw: 'cursor-codec-production.json' },
  { name: 'merkle-dag', file: 'bench-merkle-dag.ts', raw: 'merkle-dag-production.json' },
  { name: 'terminal-buffer', file: 'bench-terminal-buffer.ts', raw: 'terminal-buffer-production.json' },
  { name: 'redis-writebehind', file: 'bench-redis-writebehind.ts', raw: 'redis-writebehind-production.json' },
  { name: 'postgres-persistence', file: 'bench-postgres-persistence.ts', raw: 'postgres-persistence-production.json' },
  { name: 'yjs-crdt', file: 'bench-yjs-crdt.ts', raw: 'yjs-crdt-production.json' },
  { name: 'container-pool', file: 'bench-container-pool.ts', raw: 'container-pool-production.json' }
];

async function main() {
  console.log(`\n=== NexusIDE Benchmark Suite (${mode.toUpperCase()} mode) ===\n`);
  const env = await detectEnvironment();
  console.log(
    `Runtime: Node ${env.runtime.node} | Docker: ${env.services.docker.available ? env.services.docker.version : 'UNAVAILABLE'} | ` +
    `Redis: ${env.services.redis.available ? env.services.redis.version : 'UNAVAILABLE'} | ` +
    `Postgres: ${env.services.postgres.available ? 'OK' : 'UNAVAILABLE'}\n`
  );

  const summary = [];
  const childEnv = {
    ...process.env,
    DEMO_LIGHT: 'false',
    ENABLE_WARM_POOL: 'true',
    ENABLE_DOCKER_CGROUPS: 'true',
    ENABLE_WORKER_POOL: 'true'
  };

  for (const suite of suites) {
    console.log(`▶ Running ${suite.name} (${suite.file})...`);
    const t0 = Date.now();
    const res = spawnSync(process.execPath, [tsxCli, path.join(__dirname, suite.file), ...forwardArgs], {
      cwd: rootDir,
      env: childEnv,
      stdio: 'inherit'
    });
    const durationMs = Date.now() - t0;
    const ok = res.status === 0;
    const rawPath = path.join(benchmarkConfig.resultsRawDir, suite.raw);
    let tier = 'unknown';
    let warnings = [];
    if (ok && fs.existsSync(rawPath)) {
      const parsed = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
      tier = parsed.tier || 'unknown';
      warnings = parsed.warnings || [];
    }
    summary.push({ name: suite.name, status: ok ? 'PASS' : 'FAIL', exitCode: res.status ?? 1, durationMs, tier, warnings });
  }

  console.log('\n=== Benchmark Summary ===');
  for (const row of summary) {
    console.log(`  [${row.status}] ${row.name.padEnd(22)} ${(row.durationMs / 1000).toFixed(2)}s  |  ${row.tier}`);
  }

  const summaryPath = writeResultEnvelope('summary.json', {
    benchmark: 'NexusIDE Benchmark Suite Summary',
    tier: 'Multi-Tier (A/B/C/D)',
    environment: env,
    config: { mode, suites: suites.map(s => s.name) },
    results: summary,
    warnings: summary.flatMap(r => r.warnings.map(w => `${r.name}: ${w}`))
  });
  console.log(`\nSummary written to ${summaryPath}`);

  if (summary.some(r => r.status !== 'PASS')) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('run-all failed:', err);
  process.exit(1);
});
