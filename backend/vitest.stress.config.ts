import { defineConfig } from 'vitest/config';
import baseConfig from './vitest.config.js';

/**
 * Heavy Stress, Chaos, and Performance Test Config.
 */
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    name: 'backend-stress',
    include: [
      '../testing/perf/**/*.test.ts',
      '../testing/chaos/**/*.test.ts',
      '../testing/crdt-stress/**/*.test.ts',
      '../testing/pty-stress/**/*.test.ts',
      '../testing/db/brutal_stress.test.ts',
    ],
    exclude: ['**/node_modules/**', '../testing/node_modules/**', '../testing/_quarantine/**'],
  },
});
