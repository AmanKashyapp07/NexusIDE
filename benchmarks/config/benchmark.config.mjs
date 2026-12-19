import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const benchmarkConfig = {
  resultsRawDir: path.resolve(__dirname, '../results/raw'),
  iterations: {
    codec: 10000,
    terminal: 100,
    merkle: 1000,
    redis: 1000,
    postgres: 500,
    yjsLocal: 1000,
    yjsDistributed: 50,
    dockerPool: 25
  },
  quickIterations: {
    codec: 1000,
    terminal: 20,
    merkle: 100,
    redis: 100,
    postgres: 50,
    yjsLocal: 100,
    yjsDistributed: 10,
    dockerPool: 2
  },
  warmupIterations: {
    codec: 1000,
    merkle: 100,
    redis: 100,
    postgres: 50
  },
  timeouts: {
    defaultTestMs: 60000,
    dockerSpinupMs: 120000
  },
  ports: {
    terminalWsBenchmark: 49152,
    yjsWsBenchmark: 49153
  },
  namespaces: {
    redisBenchmarkKeyPrefix: 'bench:v2:',
    postgresBenchmarkSchema: 'public'
  }
};

export function getBenchMode(argv = process.argv.slice(2)) {
  if (argv.includes('--quick')) return 'quick';
  return 'full';
}

export function getIterations(key, argv = process.argv.slice(2)) {
  const mode = getBenchMode(argv);
  return mode === 'quick'
    ? benchmarkConfig.quickIterations[key]
    : benchmarkConfig.iterations[key];
}

export function getResultPath(filename) {
  return path.join(benchmarkConfig.resultsRawDir, filename);
}
