import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Backend Vitest Configuration
 * Runs: backend unit/integration tests + Yjs CRDT tests
 * Files:  testing/*.test.ts   (NOT .spec.ts — those are Playwright E2E)
 */
export default defineConfig({
  test: {
    name: 'backend',
    environment: 'node',
    globals: false,
    testTimeout: 60000,
    hookTimeout: 120000,

    // Run serially — tests start real HTTP servers and share mocked DB pool.
    // Parallel execution causes port conflicts and mock bleed-through.
    fileParallelism: false,
    maxConcurrency: 1,
    maxWorkers: 1,

    // Pick up backend unit tests, services, integration, and DB performance suites; E2E .spec.ts belong to Playwright
    include: ['../testing/**/*.test.ts'],
    exclude: ['**/node_modules/**', '../testing/node_modules/**', '../testing/frontend/**', '../testing/_quarantine/**'],

    reporters: ['default'],

    pool: 'forks',

    // Global setup: runs in main process (orchestration-level tasks)
    globalSetup: ['../testing/vitest-global-setup.ts'],

    // Setup files: runs in each worker process — this is where process.setMaxListeners()
    // must be called to suppress MaxListenersExceededWarning in the test worker.
    setupFiles: ['../testing/vitest-worker-setup.ts'],

    coverage: {
      provider: 'v8',
      reportsDirectory: '../coverage/backend',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/disable-logs.ts'],
      thresholds: {
        lines: 60,
        functions: 60,
        branches: 50,
        statements: 60,
      },
    },
  },
  resolve: {
    alias: {
      'y-websocket': path.resolve(__dirname, 'node_modules/y-websocket'),
      'yjs': path.resolve(__dirname, 'node_modules/yjs'),
      'ws': path.resolve(__dirname, 'node_modules/ws'),
      'jsonwebtoken': path.resolve(__dirname, 'node_modules/jsonwebtoken'),
      'socket.io-client': path.resolve(__dirname, 'node_modules/socket.io-client'),
      'supertest': path.resolve(__dirname, 'node_modules/supertest'),
    },
  },
});
