import { expect, test } from '@playwright/test';

const SYNTHETIC_SECRET = 'synthetic-secret-token';
const INVITE_PATH = `/room/TEST42#${SYNTHETIC_SECRET}`;

test.describe('Phase 0 smoke checks', () => {
  test('1. Direct landing page loads with zero console errors and zero media permission requests', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.addInitScript(() => {
      const tracker = { getUserMediaCalls: 0, enumerateDevicesCalls: 0 };
      (window as unknown as { __mediaCalls: typeof tracker }).__mediaCalls = tracker;

      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: () => {
            tracker.getUserMediaCalls += 1;
            return Promise.reject(new Error('Unexpected getUserMedia call on startup'));
          },
          enumerateDevices: () => {
            tracker.enumerateDevicesCalls += 1;
            return Promise.resolve([]);
          },
        },
      });
    });

    await page.goto('/');
    await expect(page.getByTestId('landing-view')).toBeVisible();
    await expect(page.getByTestId('start-room-disabled')).toBeDisabled();
    await expect(page.getByTestId('in-app-browser-banner')).toHaveCount(0);

    const mediaCalls = await page.evaluate(
      () =>
        (
          window as unknown as {
            __mediaCalls: { getUserMediaCalls: number; enumerateDevicesCalls: number };
          }
        ).__mediaCalls
    );
    expect(mediaCalls.getUserMediaCalls).toBe(0);
    expect(mediaCalls.enumerateDevicesCalls).toBe(0);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('2. Guest deep link renders preview, survives full reload, and Copy invite preserves full URL', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const copied: string[] = [];
      (window as unknown as { __copiedTexts: string[] }).__copiedTexts = copied;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });
    });

    await page.goto(INVITE_PATH);
    await expect(page.getByTestId('invite-preview-view')).toBeVisible();
    await expect(page.getByTestId('room-code')).toHaveText('TEST42');
    await expect(page.getByTestId('join-room-disabled')).toBeDisabled();

    // Full page reload must preserve SPA route + #fragment
    await page.reload();
    await expect(page.getByTestId('invite-preview-view')).toBeVisible();
    await expect(page.getByTestId('room-code')).toHaveText('TEST42');
    expect(page.url()).toContain(INVITE_PATH);

    // Copy invite must copy full URL including #fragment
    await page.getByTestId('copy-invite-button').click();
    await expect(page.getByTestId('copy-feedback')).toBeVisible();

    const copiedTexts = await page.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts
    );
    expect(copiedTexts).toHaveLength(1);
    expect(copiedTexts[0]).toBe(`http://127.0.0.1:4173${INVITE_PATH}`);
  });

  test('3. Simulated WhatsApp User-Agent shows Open in Chrome/Safari banner with Copy invite and Continue functional', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.14.78',
    });
    const page = await context.newPage();

    await page.addInitScript(() => {
      const copied: string[] = [];
      (window as unknown as { __copiedTexts: string[] }).__copiedTexts = copied;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });
    });

    await page.goto(INVITE_PATH);
    const banner = page.getByTestId('in-app-browser-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Open in Chrome');

    // Copy invite from banner works and preserves fragment
    await page.getByTestId('banner-copy-invite').click();
    const copiedTexts = await page.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts
    );
    expect(copiedTexts).toHaveLength(1);
    expect(copiedTexts[0]).toContain(INVITE_PATH);

    // Continue anyway dismisses banner and keeps invite preview usable
    await page.getByTestId('banner-continue-anyway').click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByTestId('invite-preview-view')).toBeVisible();

    await context.close();
  });

  test('4. Network request and console inspection confirms invite secret never leaves the browser', async ({
    page,
  }) => {
    const leakedInNetwork: string[] = [];
    const leakedInConsole: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      const postData = req.postData() ?? '';
      if (url.includes(SYNTHETIC_SECRET) || postData.includes(SYNTHETIC_SECRET)) {
        leakedInNetwork.push(url);
      }
    });

    page.on('console', (msg) => {
      if (msg.text().includes(SYNTHETIC_SECRET)) {
        leakedInConsole.push(msg.text());
      }
    });

    await page.goto(INVITE_PATH);
    await expect(page.getByTestId('invite-preview-view')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('invite-preview-view')).toBeVisible();

    expect(leakedInNetwork).toEqual([]);
    expect(leakedInConsole).toEqual([]);
  });
});
