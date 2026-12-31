import { expect, test, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';

declare global {
  interface Window {
    squad: { copied: string; calls: number; tracks: MediaStreamTrack[]; screen: MediaStreamTrack[] };
  }
}

async function ensureHangoutChatOpen(page: Page) {
  const input = page.getByLabel('Squad message');
  if (await input.isVisible().catch(() => false)) return;
  // Right after a mode switch the Hangout scene may not be drawn yet.
  await expect(page.getByTestId('watch-together-stage')).toBeVisible();
  // Toggle only a closed drawer. Pressing it while open on another tab would close it.
  const chatTab = page.getByTestId('hangout-tab-chat');
  if (!(await chatTab.isVisible().catch(() => false))) {
    await page.getByTestId('toggle-hangout-drawer').click();
  }
  await chatTab.click();
  await expect(input).toBeVisible();
}

async function startHangoutScreenShare(page: Page) {
  const emptyBtn = page.getByTestId('watch-empty-screen-share-button');
  if (await emptyBtn.isVisible().catch(() => false)) {
    await emptyBtn.click();
    return;
  }
  const sourceTab = page.getByTestId('hangout-tab-source');
  if (!(await sourceTab.isVisible().catch(() => false))) {
    await page.getByTestId('toggle-hangout-drawer').click();
  }
  await sourceTab.click();
  await page.getByTestId('hangout-screen-share-button').click();
}

test('private three-person lounge, watch-along and return to Study', async ({ browser }) => {
  test.setTimeout(100000);
  const pages: Page[] = [];
  const errors: string[] = [];
  const overflow = async (p: Page) =>
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const stopped = async (p: Page) =>
    expect
      .poll(() => p.evaluate(() => window.squad.screen.filter((t) => t.readyState === 'live').length))
      .toBe(0);
  try {
    for (const width of [1280, 1280, 390]) {
      const p = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 800 },
        permissions: ['microphone', 'camera'],
      });
      pages.push(p);
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.type());
      });
      p.on('pageerror', (err) => errors.push(err.name));
      p.on('websocket', (ws) => {
        const check = ({ payload }: { payload: string | Buffer }) => {
          if (
            typeof payload !== 'string' ||
            /hangout-(chat|reaction)|squad-secret|onerror=alert|🔥|data:(image|video|audio)|"turn-fallback-request"/.test(
              payload
            )
          ) {
            errors.push('unexpected socket payload');
          }
        };
        ws.on('framesent', check);
        ws.on('framereceived', check);
      });
      await p.addInitScript(() => {
        window.squad = { copied: '', calls: 0, tracks: [], screen: [] };
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              window.squad.copied = text;
            },
          },
        });
        const devices = navigator.mediaDevices;
        const capture = devices.getUserMedia.bind(devices);
        const list = devices.enumerateDevices.bind(devices);
        devices.enumerateDevices = () => {
          window.squad.calls++;
          return list();
        };
        devices.getUserMedia = async (constraints) => {
          window.squad.calls++;
          const stream = await capture(constraints);
          window.squad.tracks.push(...stream.getTracks());
          return stream;
        };
        devices.getDisplayMedia = async () => {
          const stream = await capture({ video: true, audio: true });
          window.squad.screen = stream.getTracks();
          window.squad.tracks.push(...stream.getTracks());
          return stream;
        };
      });
    }
    const [host, guest, third] = pages as [Page, Page, Page];
    await host.goto('/');
    await setProfileName(host, 'Alex');
    await host.getByTestId('start-hangout-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    await host.getByTestId('live-copy-invite').click();
    const invite = await host.evaluate(() => window.squad.copied);
    for (const p of [guest, third]) {
      await p.goto(invite);
      await expect(p.getByTestId('invite-mode')).toHaveText('Hangout Lounge');
      await p.getByTestId('guest-nickname-input').fill(p === guest ? 'Sam' : 'Lee');
      await p.getByTestId('join-room-button').click();
    }
    for (const p of pages) {
      await expect(p.getByTestId('connection-status')).toHaveText('Connected', { timeout: 15000 });
      await expect(p.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
      expect(await p.evaluate(() => window.squad.calls)).toBe(0);
      await expect(p.locator('.strip video')).toHaveCount(0);
    }

    await host.getByTestId('mic-toggle-button').click();
    for (const p of [host, guest]) {
      await p.getByTestId('dock-camera-button').click();
    }
    for (const p of pages) {
      await expect
        .poll(
          () =>
            p
              .locator('.strip video')
              .evaluateAll(
                (nodes) =>
                  nodes.filter((v) => v instanceof HTMLVideoElement && v.videoWidth && v.currentTime > 0.2)
                    .length
              ),
          { timeout: 20000 }
        )
        .toBe(2);
      await expect(p.locator('audio[data-remote-peer]')).toHaveCount(2, { timeout: 15000 });
      await overflow(p);
    }
    await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    expect(await third.evaluate(() => window.squad.calls)).toBe(0);

    await guest.getByTestId('dock-camera-button').click();
    for (const p of pages) await expect(p.locator('.strip video')).toHaveCount(1);
    await guest.getByTestId('dock-camera-button').click();
    for (const p of pages) await expect(p.locator('.strip video')).toHaveCount(2);

    for (const action of ['button', 'native', 'switch']) {
      await startHangoutScreenShare(host);
      for (const p of [guest, third]) {
        await expect(p.getByText('SHARING SCREEN')).toBeVisible({ timeout: 15000 });
        await expect
          .poll(() =>
            p.locator('.featured video:not([hidden])').evaluate((v) => (v as HTMLVideoElement).videoWidth)
          )
          .toBeGreaterThan(0);
        await overflow(p);
      }
      if (action === 'switch') break;
      if (action === 'native') {
        await host.evaluate(() =>
          window.squad.screen.find((t) => t.kind === 'video')!.dispatchEvent(new Event('ended'))
        );
      } else {
        await host.getByRole('button', { name: 'Stop sharing' }).first().click();
      }
      await stopped(host);
      for (const p of pages) await expect(p.locator('.featured')).toHaveCount(0);
    }

    for (const p of pages) {
      await ensureHangoutChatOpen(p);
      const text = p === guest ? '<img src=x onerror=alert(1)>' : 'squad-secret-' + pages.indexOf(p);
      await p.getByLabel('Squad message').fill(text);
      await p.getByLabel('Squad message').press('Enter');
      for (const other of pages) {
        await ensureHangoutChatOpen(other);
        await expect(other.getByRole('log')).toContainText(text);
        await expect(other.locator('[role=log] img')).toHaveCount(0);
      }
    }
    await ensureHangoutChatOpen(third);
    await third.getByRole('button', { name: '🔥' }).click();
    await Promise.all(pages.map((p) => expect(p.getByTestId('floating')).toHaveText('🔥')));

    await host.getByTestId('mode-segment-study').click();
    await stopped(host);
    for (const p of pages) {
      await expect(p.getByTestId('room-mode')).toHaveText('Study Room');
      await expect(p.locator('.lounge')).toHaveCount(0);
    }
    // Hangout-only camera consent rule: cameras enabled only in Hangout must stop on Study entry.
    for (const p of [host, guest]) {
      expect(
        await p.evaluate(() =>
          window.squad.tracks.filter((t) => t.kind === 'video').every((t) => t.readyState === 'ended')
        )
      ).toBe(true);
    }
    await uploadAndSharePage(host, {
      name: 'study-return.png',
      buffer: makeTestPngBuffer({ width: 400, height: 300, seed: 4 }),
    });
    await expect(guest.getByTestId('study-canvas')).toBeVisible({ timeout: 20000 });

    await host.getByTestId('mode-segment-hangout').click();
    await ensureHangoutChatOpen(host);
    await expect(host.getByRole('log')).toBeEmpty();
    await startHangoutScreenShare(host);
    await expect(third.getByText('SHARING SCREEN')).toBeVisible({ timeout: 15000 });
    // On a phone the chat is a sheet over the dock.
    await third.getByRole('button', { name: 'Close panel' }).click();
    for (const p of pages) {
      await p.getByTestId('leave-room-button').click();
      await expect
        .poll(() => p.evaluate(() => window.squad.tracks.every((t) => t.readyState === 'ended')))
        .toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(pages.map((p) => p.close()));
  }
});
