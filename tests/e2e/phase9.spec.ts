import { expect, test, type Page } from '@playwright/test';
import { closePhoneInspector,
  clickStudyUtilityAction,
  makeTestPngBuffer,
  openStudyInspector,
  uploadAndSharePage,
} from './helpers/phase9b';

declare global {
  interface Window {
    probes: number;
    originalMedia: Array<[HTMLMediaElement, MediaStreamTrack]>;
    socketsOpened: number;
  }
}

async function assertHorizontalZeroOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);
}

async function assertBoundedRoomGeometry(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = document.documentElement;
        const bar = document.querySelector<HTMLElement>('[data-testid="studio-utility-bar"]');
        const dock = document.querySelector<HTMLElement>('[data-testid="room-control-dock"]');
        return {
          hOverflow: doc.scrollWidth - window.innerWidth,
          vOverflow: doc.scrollHeight - doc.clientHeight,
          barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 0,
          dockOverflow: dock ? dock.scrollWidth - dock.clientWidth : 0,
        };
      })
    )
    .toEqual({
      hOverflow: 0,
      vOverflow: expect.any(Number),
      barOverflow: 0,
      dockOverflow: 0,
    });

  const vOverflow = await page.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight
  );
  expect(vOverflow).toBeLessThanOrEqual(1);
}

test('Phase 9B shell geometry, exclusive scenes, frame continuity, PrivateTime mute, and offline vault', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const pages: Page[] = [];
  try {
    for (const width of [1280, 390]) {
      const p = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 800 },
        permissions: ['camera', 'microphone'],
      });
      pages.push(p);
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('websocket', (ws) =>
        ws.on('framesent', ({ payload }) => {
          if (String(payload).includes('turn-fallback-request')) errors.push('relay request');
        })
      );
      await p.addInitScript(() => {
        window.probes = window.socketsOpened = 0;
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL) {
            super(url);
            window.socketsOpened++;
          }
        };
        const d = navigator.mediaDevices;
        const gum = d.getUserMedia.bind(d);
        const list = d.enumerateDevices.bind(d);
        d.getUserMedia = (c) => {
          window.probes++;
          return gum(c);
        };
        d.enumerateDevices = () => {
          window.probes++;
          return list();
        };
      });

      await p.goto('/');
      expect(await p.title()).toBe('Platform Lounge');
      // Zero production debug UI on landing
      await expect(p.getByTestId('preview-invite-action')).toHaveCount(0);
      await expect(p.locator('.help-card')).toHaveCount(0);

      await p.getByTestId('profile-button').click();
      await p.getByTestId('profile-display-name').fill('Guest' + width);
      for (const [theme, color] of [
        ['Light', 'rgb(242, 242, 247)'],
        ['Dark', 'rgb(0, 0, 0)'],
      ] as const) {
        await p.getByRole('button', { name: theme, exact: true }).click();
        await expect(p.locator('body')).toHaveCSS('background-color', color);
        await assertHorizontalZeroOverflow(p);
      }
      await p.getByTestId('profile-save').click();
      expect(await p.evaluate(() => window.probes)).toBe(0);
      await p.reload();
      await p.getByTestId('profile-button').click();
      await expect(p.getByTestId('profile-display-name')).toHaveValue('Guest' + width);
      await p.getByRole('button', { name: 'Close settings' }).click();
      await assertHorizontalZeroOverflow(p);
    }

    const [host, guest] = pages as [Page, Page];
    await host.setViewportSize({ width: 1440, height: 900 });
    await assertHorizontalZeroOverflow(host);
    await host.setViewportSize({ width: 1280, height: 800 });

    // Host starts StudyLounge
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    const roomCode = (await host.getByTestId('live-room-code').innerText()).trim();
    expect(await host.title()).toContain(`StudyLounge · ${roomCode}`);
    await openStudyInspector(host, 'info');
    await host.getByTestId('relay-policy').selectOption('direct-only');
    await expect(host.getByTestId('active-policy')).toHaveText('Direct only');

    // Guest knocks using room code
    await guest.getByTestId('join-code-input').fill(roomCode);
    await guest.getByTestId('join-code-submit-button').click();
    await expect(guest.getByTestId('knock-waiting-screen')).toBeVisible();
    await assertHorizontalZeroOverflow(guest);
    for (const p of pages) expect(await p.evaluate(() => window.probes)).toBe(0);

    await host.getByTestId('knock-approve-button').click();
    for (const p of pages) {
      await expect(p.getByTestId('connection-status')).toHaveText('Connected', { timeout: 15_000 });
      await openStudyInspector(p, 'people');
      await expect(p.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
        timeout: 20_000,
      });
      await assertBoundedRoomGeometry(p);
      await closePhoneInspector(p);
      await p.getByTestId('mic-toggle-button').click();
      await p.getByTestId('dock-camera-button').click();
    }

    // Snapshot original <video> & <audio> DOM elements and tracks BEFORE Study <-> Hangout switch
    for (const p of pages) {
      await expect(p.locator('.filmstrip video')).toHaveCount(2, { timeout: 15_000 });
      await p.evaluate(() => {
        window.originalMedia = Array.from(
          document.querySelectorAll<HTMLMediaElement>('.filmstrip video, audio[data-remote-peer]'),
          (el) => [el, (el.srcObject as MediaStream).getTracks()[0]!]
        );
      });
    }

    // Audit Caveat #2: Live StudyLounge <-> Hangout frame continuity + zero WS reconnect + bounded geometry
    for (const targetMode of ['hangout', 'study'] as const) {
      await host.getByTestId(`mode-segment-${targetMode}`).click();
      for (const p of pages) {
        await expect(p.locator('[data-mode]')).toHaveAttribute('data-mode', targetMode);
        if (targetMode === 'hangout') {
          await expect(p.getByTestId('watch-together-stage')).toBeVisible();
          await expect(p.getByTestId('study-timer-panel')).toHaveCount(0);
          expect(await p.title()).toContain(`Hangout · ${roomCode}`);
        } else {
          expect(await p.title()).toContain(`StudyLounge · ${roomCode}`);
        }
        await expect(p.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
        await expect
          .poll(() =>
            p.evaluate(
              () =>
                window.socketsOpened === 1 &&
                window.originalMedia.length === 3 &&
                window.originalMedia.every(
                  ([el, track]) =>
                    el.isConnected &&
                    track.readyState === 'live' &&
                    (!(el instanceof HTMLVideoElement) || el.videoWidth > 0) &&
                    (el.srcObject as MediaStream)?.getTracks()[0] === track
                )
            )
          )
          .toBe(true);
        await assertBoundedRoomGeometry(p);
      }
    }

    // Check landscape mobile (844x390) bounded geometry
    await guest.setViewportSize({ width: 844, height: 390 });
    await assertBoundedRoomGeometry(guest);
    await guest.setViewportSize({ width: 390, height: 844 });

    // Upload a real study page and save to Vault on both devices
    await uploadAndSharePage(host, {
      name: 'phase9b-page.png',
      buffer: makeTestPngBuffer({ width: 640, height: 480, seed: 9 }),
    });
    await expect(guest.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    for (const p of pages) {
      await clickStudyUtilityAction(p, 'save-deck-vault-button', /Save to Vault/i);
      await expect(p.getByTestId('vault-save-feedback')).toBeVisible({ timeout: 10_000 });
    }

    // Switch to PrivateTime via UtilityBar More menu & verify call-mic-button + bounded 100dvh
    await host.getByTestId('utility-more-button').click();
    await host.getByTestId('switch-to-call-button').click();
    for (const p of pages) {
      await expect(p.getByTestId('video-call-workspace')).toBeVisible({ timeout: 15_000 });
      expect(await p.title()).toContain(`PrivateTime · ${roomCode}`);
      await expect(p.getByTestId('study-timer-panel')).toHaveCount(0);
      await expect(p.getByTestId('studio-utility-bar')).toHaveCount(0);
      await assertBoundedRoomGeometry(p);
    }

    // Verify PrivateTime call-mic-button mute toggle (Audit Caveat #1)
    await host.getByTestId('call-mic-button').click();
    await expect(host.getByTestId('call-mic-button')).toHaveAttribute('aria-pressed', 'false');

    // Leave to Common Lounge & open standalone 100dvh VaultViewerLayout
    for (const p of pages) {
      await p.getByTestId('call-end-button').click();
      await expect(p.getByTestId('landing-view')).toBeVisible({ timeout: 10_000 });
      await p.getByTestId('vault-open-deck').click();
      await expect(p.getByTestId('vault-viewer-canvas')).toBeVisible({ timeout: 10_000 });
      expect(await p.title()).toContain('Offline Vault');
      await assertBoundedRoomGeometry(p);
    }

    expect(errors).toEqual([]);
  } finally {
    await Promise.all(pages.map((p) => p.close()));
  }
});
