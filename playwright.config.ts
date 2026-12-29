import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const isExternalTarget = Boolean(process.env.E2E_BASE_URL);

const mockTurn = {
  TURN_ENABLED: 'true',
  TURN_PROVIDER_MODE: 'mock',
  TURN_METER_MODE: 'pilot-grant-cap',
};

// The default server has no relay configuration, exactly like a fresh deployment.
function server(port: number, vars: Record<string, string>, reuseExistingServer: boolean) {
  const flags = Object.entries(vars).map(([name, value]) => `--var ${name}:${value}`);
  if (flags.length > 0) {
    flags.push(`--persist-to "${join(tmpdir(), `platform-lounge-e2e-${process.pid}-${port}`)}"`);
  }
  return {
    command: `npx wrangler dev --config apps/worker/wrangler.jsonc --ip 127.0.0.1 --port ${port} --inspector-port ${port + 1000} ${flags.join(' ')}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer,
    timeout: 60_000,
  };
}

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
        webServer: [
          server(8787, {}, !process.env.CI),
          // Phase 5C-5D: mock relays with a fresh budget ledger on every run.
          server(8788, { ...mockTurn }, false),
          server(8789, { ...mockTurn, TURN_MAX_GRANTS_PER_PERIOD: '1', TURN_MOCK_TTL_SECONDS: '20' }, false),
        ],
      }),
});
