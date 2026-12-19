import { defineConfig } from 'vitest/config';
import baseConfig from './vitest.config.js';

/**
 * Integration Test Config (DB, Redis, WebSockets, Auth, Services).
 * Excludes fast unit tests and heavy stress/perf suites.
 */
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    name: 'backend-integration',
    include: ['../testing/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      '../testing/node_modules/**',
      '../testing/frontend/**',
      '../testing/_quarantine/**',
      '../testing/unit/**',
      '../testing/property/**',
      '../testing/services/cas-service.test.ts',
      '../testing/services/cursor-codec*.test.ts',
      '../testing/services/adaptive-debouncer*.test.ts',
      '../testing/services/terminal-stream-buffer.test.ts',
      '../testing/perf/**',
      '../testing/chaos/**',
      '../testing/crdt-stress/**',
      '../testing/pty-stress/**',
      '../testing/db/brutal_stress.test.ts',
    ],
  },
});
