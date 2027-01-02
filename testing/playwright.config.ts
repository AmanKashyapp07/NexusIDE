import { defineConfig, devices } from '@playwright/test';

declare const process: { env: { CI?: string; BASE_URL?: string; NEXUS_BASE_URL?: string; PLAYWRIGHT_WORKERS?: string } };

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  timeout: process.env.CI ? 180 * 1000 : 120 * 1000,
  expect: {
    timeout: process.env.CI ? 30000 : 25000,
  },
  fullyParallel: true,
  workers: process.env.PLAYWRIGHT_WORKERS ? parseInt(process.env.PLAYWRIGHT_WORKERS) : 2,
  retries: process.env.CI ? 2 : 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.NEXUS_BASE_URL || process.env.BASE_URL || 'http://localhost:5173/ide',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'smoke',
      testMatch: /(interview-demo|file-rename|timelapse|a11y-and-layout)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'functional',
      testMatch: /(interview-demo|file-rename|timelapse|live-preview|collaboration|terminal-lsp|e2e-security-penetration|a11y-and-layout)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'perf',
      testMatch: /e2e-(?!security-penetration).*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
