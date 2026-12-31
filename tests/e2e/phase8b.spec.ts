import { expect, test, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';

async function installMediaSpyAndSyntheticDisplay(page: Page) {
  await page.addInitScript(() => {
    const win = window as unknown as {
      __gumCalls: number;
      __enumCalls: number;
      __displayTracks: MediaStreamTrack[];
    };
    win.__gumCalls = 0;
    win.__enumCalls = 0;
    win.__displayTracks = [];

    const md = navigator.mediaDevices;
    if (!md) return;

    const origGum = md.getUserMedia?.bind(md);
    if (origGum) {
      md.getUserMedia = (...args) => {
        win.__gumCalls += 1;
        return origGum(...args);
      };
    }

    const origEnum = md.enumerateDevices?.bind(md);
    if (origEnum) {
      md.enumerateDevices = (...args) => {
        win.__enumCalls += 1;
        return origEnum(...args);
      };
    }

    md.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      let tick = 0;
      const paint = () => {
        if (!ctx) return;
        ctx.fillStyle = '#1e3a8a';
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 28px sans-serif';
        ctx.fillText(`STUDY SCREEN SHARE ${tick}`, 120, 190);
        tick += 1;
      };
      paint();
      const stream = canvas.captureStream(10);
      const track = stream.getVideoTracks()[0];
      if (track) {
        win.__displayTracks.push(track);
        const timer = window.setInterval(() => {
          if (track.readyState !== 'live') {
            window.clearInterval(timer);
            return;
          }
          paint();
        }, 120);
      }
      return stream;
    };
  });
}

function attachWsInspector(page: Page): string[] {
  const frames: string[] = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (e) => {
      if (typeof e.payload === 'string') frames.push(e.payload);
    });
    ws.on('framereceived', (e) => {
      if (typeof e.payload === 'string') frames.push(e.payload);
    });
  });
  return frames;
}

function attachConsoleGuard(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}

async function generateSyntheticWebmBuffer(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d')!;
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = frame % 2 === 0 ? '#0f172a' : '#1e293b';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect((frame * 12) % 280, 60, 40, 40);
      frame += 1;
    };
    draw();
    const timer = window.setInterval(draw, 100);
    const stream = canvas.captureStream(10);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    const done = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
    });
    recorder.start();
    await new Promise((r) => window.setTimeout(r, 1200));
    recorder.stop();
    window.clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    const blob = await done;
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i += 1) {
      binary += String.fromCharCode(buf[i]!);
    }
    return btoa(binary);
  });
  return Buffer.from(base64, 'base64');
}

test.describe('Phase 8B — Room Code Knock, Study Screen Share & Rave-Style Watch Together', () => {
  test('health endpoint returns Phase 9B metadata', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, phase: '9B', buildId: 'phase9b-20261231-02' });
    expect(typeof body.turnConfigured).toBe('boolean');
  });

  test('Join by Room Code (Approve & Deny) and Study Mode Screen Share with deck preservation', async ({
    browser,
    baseURL,
  }) => {
    const hostCtx = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const guest1Ctx = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const guest2Ctx = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });

    const hostPage = await hostCtx.newPage();
    const guest1Page = await guest1Ctx.newPage();
    const guest2Page = await guest2Ctx.newPage();

    await installMediaSpyAndSyntheticDisplay(hostPage);
    await installMediaSpyAndSyntheticDisplay(guest1Page);
    await installMediaSpyAndSyntheticDisplay(guest2Page);

    const hostErrors = attachConsoleGuard(hostPage);
    const guest1Errors = attachConsoleGuard(guest1Page);

    try {
      // Host starts a Study Room
      await hostPage.goto('/');
      await setProfileName(hostPage, 'ProfHost');
      await hostPage.getByTestId('start-room-button').click();
      await expect(hostPage.getByTestId('live-room-view')).toBeVisible();
      await expect(hostPage.getByTestId('connection-status')).toHaveText('Connected');

      const roomCode = (await hostPage.getByTestId('live-room-code').innerText()).trim();
      expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
      await expect(hostPage.getByTestId('copy-code-button')).toContainText(roomCode);

      // Guest 1 sets Profile name and enters ONLY the 6-char room code on landing
      await guest1Page.goto('/');
      await setProfileName(guest1Page, 'Asha');
      await expect(guest1Page.getByTestId('join-by-code-card')).toBeVisible();
      await guest1Page.getByTestId('join-code-input').fill(roomCode.toLowerCase());
      await guest1Page.getByTestId('join-code-submit-button').click();

      // Waiting room shown with ZERO startup media calls
      await expect(guest1Page.getByTestId('knock-waiting-screen')).toBeVisible();
      await expect(guest1Page.getByTestId('knock-waiting-screen')).toContainText(roomCode);
      const waitingCalls = await guest1Page.evaluate(() => {
        const w = window as unknown as { __gumCalls: number; __enumCalls: number };
        return w.__gumCalls + w.__enumCalls;
      });
      expect(waitingCalls).toBe(0);

      // Host receives knock banner and approves Asha
      await expect(hostPage.getByTestId('host-knock-banner')).toBeVisible({ timeout: 10_000 });
      await expect(hostPage.getByTestId('host-knock-banner')).toContainText('Asha');
      await hostPage.getByTestId('knock-approve-button').click();

      // Asha enters room muted and connects P2P
      await expect(guest1Page.getByTestId('live-room-view')).toBeVisible({ timeout: 10_000 });
      await openStudyInspector(hostPage, 'people');
      await expect(hostPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(guest1Page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');

      // Guest 2 knocks with the same code; Host denies
      await guest2Page.goto('/');
      await setProfileName(guest2Page, 'Intruder');
      await guest2Page.getByTestId('join-code-input').fill(roomCode);
      await guest2Page.getByTestId('join-code-submit-button').click();
      await expect(guest2Page.getByTestId('knock-waiting-screen')).toBeVisible();

      await expect(hostPage.getByTestId('host-knock-banner')).toBeVisible({ timeout: 10_000 });
      await expect(hostPage.getByTestId('host-knock-banner')).toContainText('Intruder');
      await hostPage.getByTestId('knock-deny-button').click();

      await expect(guest2Page.getByTestId('knock-outcome-notice')).toBeVisible({ timeout: 10_000 });
      await expect(guest2Page.getByTestId('knock-outcome-notice')).toContainText('declined');
      await expect(guest2Page.getByTestId('live-room-view')).toHaveCount(0);

      // Study Mode: share a real page first, then share screen without losing the deck
      await uploadAndSharePage(hostPage, {
        name: 'screen-deck-page.png',
        buffer: makeTestPngBuffer({ width: 480, height: 320, seed: 12 }),
      });
      await expect(guest1Page.getByTestId('study-canvas')).toBeVisible({ timeout: 15_000 });

      await hostPage.getByTestId('study-screen-share-button').click();
      await expect(hostPage.getByTestId('study-screen-stage')).toBeVisible({ timeout: 10_000 });
      await expect(guest1Page.getByTestId('study-screen-stage')).toBeVisible({ timeout: 10_000 });

      await expect
        .poll(
          () =>
            guest1Page.evaluate(() => {
              const v = document.querySelector<HTMLVideoElement>('[data-testid="study-screen-video"]');
              return v ? v.videoWidth : 0;
            }),
          { timeout: 15_000 }
        )
        .toBeGreaterThan(0);

      // Guest can toggle to Study Deck tab and still see the approved page
      await guest1Page.getByTestId('study-stage-tab-deck').click();
      await expect(guest1Page.getByTestId('study-canvas')).toBeVisible();

      // Host stops screen sharing via Stop button; verify 0 active display tracks remain
      await hostPage.getByTestId('study-screen-stop-button').click();
      await expect(hostPage.getByTestId('study-screen-stage')).toHaveCount(0);
      await expect(guest1Page.getByTestId('study-screen-stage')).toHaveCount(0, { timeout: 10_000 });

      const activeDisplayTracks = await hostPage.evaluate(() => {
        const w = window as unknown as { __displayTracks: MediaStreamTrack[] };
        return w.__displayTracks.filter((t) => t.readyState === 'live').length;
      });
      expect(activeDisplayTracks).toBe(0);

      // Check 0px horizontal overflow on desktop & mobile
      const hostOverflow = await hostPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      const guestOverflow = await guest1Page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(hostOverflow).toBeLessThanOrEqual(0);
      expect(guestOverflow).toBeLessThanOrEqual(0);

      expect(hostErrors).toEqual([]);
      expect(guest1Errors).toEqual([]);
    } finally {
      await hostCtx.close();
      await guest1Ctx.close();
      await guest2Ctx.close();
    }
  });

  test('Rave-Style Watch Together syncs queue, play/seek/pause, Theater Mode, Audio Mixer & zero WS leakage', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const hostCtx = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const guestCtx = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });

    const hostPage = await hostCtx.newPage();
    const guestPage = await guestCtx.newPage();

    await installMediaSpyAndSyntheticDisplay(hostPage);
    await installMediaSpyAndSyntheticDisplay(guestPage);

    const hostWsFrames = attachWsInspector(hostPage);
    const guestWsFrames = attachWsInspector(guestPage);
    const hostErrors = attachConsoleGuard(hostPage);
    const guestErrors = attachConsoleGuard(guestPage);

    try {
      await hostPage.goto('/');
      // Generate a real, deterministic playable WebM fixture once and route it on both contexts.
      const webmBuffer = await generateSyntheticWebmBuffer(hostPage);
      const fixtureUrl = 'https://watch-fixture.local/clip.webm';
      for (const ctx of [hostCtx, guestCtx]) {
        await ctx.route(fixtureUrl, async (route) => {
          await route.fulfill({
            status: 200,
            contentType: 'video/webm',
            body: webmBuffer,
          });
        });
      }

      // Host starts Hangout Lounge
      await setProfileName(hostPage, 'CinemaHost');
      await hostPage.getByTestId('start-hangout-button').click();
      await expect(hostPage.getByTestId('live-room-view')).toBeVisible();
      await expect(hostPage.getByTestId('connection-status')).toHaveText('Connected');

      await hostPage.getByTestId('live-copy-invite').click();
      const inviteUrl = await hostPage.evaluate(() => navigator.clipboard.readText());

      await guestPage.goto(inviteUrl);
      await guestPage.getByTestId('guest-nickname-input').fill('Viewer');
      await guestPage.getByTestId('join-room-button').click();
      await expect(guestPage.getByTestId('live-room-view')).toBeVisible();
      await expect(guestPage.getByTestId('connection-status')).toHaveText('Connected');

      // Wait for Watch Together stage and P2P link to be ready on both
      await expect(hostPage.getByTestId('watch-together-stage')).toBeVisible({ timeout: 10_000 });
      await expect(guestPage.getByTestId('watch-together-stage')).toBeVisible({ timeout: 10_000 });
      await expect(hostPage.locator('audio[data-remote-peer]')).toHaveCount(1, { timeout: 15_000 });
      await expect(guestPage.locator('audio[data-remote-peer]')).toHaveCount(1, { timeout: 15_000 });

      // 1. Open Source tab on Host -> add a valid YouTube link to the shared "Up Next" queue
      await hostPage.getByTestId('hangout-tab-source').click();
      await hostPage.getByTestId('watch-url-input').fill('https://youtu.be/dQw4w9WgXcQ');
      await hostPage.getByTestId('watch-queue-add-button').click();
      await hostPage.getByTestId('watch-queue-toggle').click();
      await expect(hostPage.getByTestId('watch-queue-item')).toHaveCount(1);

      // On mobile Guest, open social drawer and switch to Up Next tab
      await guestPage.getByTestId('toggle-hangout-drawer').click();
      await guestPage.getByTestId('watch-queue-toggle').click();
      await expect(guestPage.getByTestId('watch-queue-item')).toHaveCount(1, { timeout: 10_000 });
      await guestPage.getByRole('button', { name: 'Close panel' }).click();

      // 2. Load deterministic HTML5 WebM fixture from Source tab and sync Play -> Pause
      await hostPage.getByTestId('hangout-tab-source').click();
      await hostPage.getByTestId('watch-url-input').fill(fixtureUrl);
      await hostPage.getByTestId('watch-load-button').click();
      await expect(hostPage.getByTestId('watch-html5-video')).toBeVisible();
      await expect(guestPage.getByTestId('watch-html5-video')).toBeVisible({ timeout: 10_000 });
      await expect(guestPage.getByTestId('watch-sync-badge')).toContainText('Synced');

      // Play on Host -> Guest syncs playing state
      await hostPage.getByTestId('watch-play-pause-button').click();
      await expect(hostPage.getByTestId('watch-play-pause-button')).toHaveText('Pause');
      await expect(guestPage.getByTestId('watch-play-pause-button')).toHaveText('Pause', {
        timeout: 10_000,
      });

      // Pause on Host -> Guest pauses
      await hostPage.getByTestId('watch-play-pause-button').click();
      await expect(guestPage.getByTestId('watch-play-pause-button')).toHaveText('Play', {
        timeout: 10_000,
      });

      // 3. Test Audio Mixer sliders & Auto-Duck toggle
      await guestPage.getByTestId('watch-video-volume').fill('70');
      await guestPage.getByTestId('watch-mixer-button').click();
      await guestPage.getByTestId('watch-voice-volume').fill('80');
      await expect(guestPage.getByTestId('watch-autoduck-toggle')).toHaveAttribute('aria-pressed', 'true');
      await guestPage.getByTestId('watch-autoduck-toggle').click();
      await expect(guestPage.getByTestId('watch-autoduck-toggle')).toHaveAttribute('aria-pressed', 'false');
      await guestPage.keyboard.press('Escape');

      // 4. Test Theater Mode + translucent chat overlay
      await hostPage.getByTestId('watch-theater-toggle').click();
      await hostPage.getByTestId('watch-chat-overlay-toggle').click();
      await expect(hostPage.getByTestId('watch-chat-overlay')).toBeVisible();
      await hostPage.getByTestId('watch-theater-toggle').click();

      // 5. Verify ZERO watch-sync / watch-queue / watch-ping frames crossed WebSocket signaling
      const allWs = [...hostWsFrames, ...guestWsFrames].join('\n');
      expect(allWs).not.toContain('watch-sync');
      expect(allWs).not.toContain('watch-queue');
      expect(allWs).not.toContain('watch-ping');
      expect(allWs).not.toContain('watch-pong');

      // 6. Verify 0px horizontal overflow on desktop & mobile
      const hOver = await hostPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      const gOver = await guestPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(hOver).toBeLessThanOrEqual(0);
      expect(gOver).toBeLessThanOrEqual(0);

      expect(hostErrors).toEqual([]);
      expect(guestErrors).toEqual([]);
    } finally {
      await hostCtx.close();
      await guestCtx.close();
    }
  });
});
