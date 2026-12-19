import { defineConfig } from 'vitest/config';
import baseConfig from './vitest.config.js';

/**
 * Fast Unit Test Config (no Postgres, Redis, or Docker daemon required).
 */
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    name: 'backend-unit',
    fileParallelism: true,
    maxWorkers: 4,
    globalSetup: [],
    include: [
      '../testing/unit/**/*.test.ts',
      '../testing/property/**/*.test.ts',
      '../testing/services/cas-service.test.ts',
      '../testing/services/cursor-codec*.test.ts',
      '../testing/services/adaptive-debouncer*.test.ts',
      '../testing/services/terminal-stream-buffer.test.ts',
    ],
    exclude: ['**/node_modules/**', '../testing/node_modules/**', '../testing/_quarantine/**'],
  },
});
