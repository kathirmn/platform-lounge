import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const isExternalTarget = Boolean(process.env.E2E_BASE_URL);

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
          ],
        },
      },
    },
  ],
  ...(isExternalTarget
    ? {}
    : {
        webServer: {
          command: 'npx wrangler dev --config apps/worker/wrangler.jsonc --ip 127.0.0.1 --port 8787',
          url: 'http://127.0.0.1:8787/api/health',
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      }),
});
