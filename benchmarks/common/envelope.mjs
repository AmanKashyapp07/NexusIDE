import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { benchmarkConfig, getBenchMode } from '../config/benchmark.config.mjs';

function detectGitSha() {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

export function buildResultEnvelope({
  benchmark,
  tier,
  environment,
  config = {},
  results,
  warnings = [],
  mode = getBenchMode()
}) {
  return {
    benchmark,
    tier,
    timestamp: new Date().toISOString(),
    gitSha: detectGitSha(),
    mode,
    environment,
    config,
    results,
    warnings
  };
}

export function writeResultEnvelope(filename, payload) {
  fs.mkdirSync(benchmarkConfig.resultsRawDir, { recursive: true });
  const outputPath = path.join(benchmarkConfig.resultsRawDir, filename);
  const envelope = buildResultEnvelope(payload);
  fs.writeFileSync(outputPath, JSON.stringify(envelope, null, 2));
  return outputPath;
}
