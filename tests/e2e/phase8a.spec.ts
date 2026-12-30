import { expect, test, type Page } from '@playwright/test';

async function copyInvite(page: Page): Promise<string> {
  await page.getByTestId('live-copy-invite').click();
  await expect(page.getByTestId('copy-feedback')).toBeVisible();
  return page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? '');
}

function attachSpies() {
  return () => {
    const w = window as unknown as {
      __copied?: string;
      __gumCalls: number;
      __enumCalls: number;
    };
    w.__gumCalls = 0;
    w.__enumCalls = 0;

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          w.__copied = text;
        },
      },
      configurable: true,
    });

    if (navigator.mediaDevices) {
      const origGum = navigator.mediaDevices.getUserMedia?.bind(navigator.mediaDevices);
      if (origGum) {
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          w.__gumCalls += 1;
          return origGum(constraints);
        };
      }
      const origEnum = navigator.mediaDevices.enumerateDevices?.bind(navigator.mediaDevices);
      if (origEnum) {
        navigator.mediaDevices.enumerateDevices = async () => {
          w.__enumCalls += 1;
          return origEnum();
        };
      }
    }
  };
}

test.describe('Phase 8A — Unified Face Video, Per-Participant Controls & FaceTime-Class Video Call Mode', () => {
  test('health endpoint returns Phase 8A metadata', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, phase: '8B', buildId: 'phase8b-20261230-01' });
    expect(typeof body.turnConfigured).toBe('boolean');
  });

  test('Study Mode enables collapsible 360p face video filmstrip with Pin, Hide Video, Volume/Mute, and Mirror alongside Study Canvas', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const host = await hostCtx.newPage();
    const guest = await guestCtx.newPage();
    const errors: string[] = [];

    for (const p of [host, guest]) {
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      p.on('pageerror', (e) => errors.push(e.message));
      await p.addInitScript(attachSpies());
    }

    try {
      await host.goto('/');
      await host.getByTestId('host-nickname-input').fill('StudyHost');
      await host.getByTestId('start-room-button').click();
      await expect(host.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await host.getByTestId('relay-policy').selectOption('direct-only');
      const inviteUrl = await copyInvite(host);

      await guest.goto(inviteUrl);
      await guest.getByTestId('guest-nickname-input').fill('StudyGuest');
      await guest.getByTestId('join-room-button').click();
      await expect(guest.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await expect(
        host.locator('[data-testid="friend-link"][data-state="connected"]')
      ).toHaveCount(1, { timeout: 20_000 });

      // Zero startup getUserMedia / enumerateDevices in Study Mode.
      for (const p of [host, guest]) {
        expect(
          await p.evaluate(() => {
            const w = window as unknown as { __gumCalls: number; __enumCalls: number };
            return w.__gumCalls + w.__enumCalls;
          })
        ).toBe(0);
      }

      // Share a synthetic study page + enable cameras on both Host & Guest.
      await host.getByTestId('send-synthetic-page-button').click();
      await expect(guest.getByTestId('study-canvas')).toBeVisible({ timeout: 15_000 });

      await host.getByTestId('study-camera-toggle').click();
      await guest.getByTestId('study-camera-toggle').click();

      // Both tiles show live <video> elements inside the collapsible filmstrip.
      await expect(host.getByTestId('study-video-strip').locator('video')).toHaveCount(2, {
        timeout: 15_000,
      });

      // Mirror toggle on self tile.
      const selfTile = host.locator('[data-testid="participant-video-tile"]', {
        hasText: 'StudyHost (You)',
      });
      await expect(selfTile).toHaveAttribute('data-mirrored', 'true');
      await host.getByTestId('study-mirror-toggle').click();
      await expect(selfTile).toHaveAttribute('data-mirrored', 'false');

      // Pin/Spotlight, Local Hide Video, and Local Mute on remote tile.
      const remoteTile = host.locator('[data-testid="participant-video-tile"]', {
        hasText: 'StudyGuest',
      });
      await remoteTile.getByTestId('tile-pin-button').click();
      await expect(remoteTile).toHaveAttribute('data-pinned', 'true');
      await remoteTile.getByTestId('tile-hide-video-button').click();
      await expect(remoteTile).toHaveAttribute('data-hidden-locally', 'true');
      await expect(remoteTile.getByTestId('participant-tile-avatar')).toBeVisible();
      await remoteTile.getByTestId('tile-local-mute-button').click();
      await expect(remoteTile.getByTestId('tile-local-mute-button')).toHaveText('Unmute');

      // Collapse & reopen filmstrip.
      await host.getByTestId('toggle-study-video-strip').click();
      await expect(host.getByTestId('study-video-grid')).toHaveCount(0);
      await host.getByTestId('toggle-study-video-strip').click();
      await expect(host.getByTestId('study-video-grid')).toBeVisible();

      // Check 0px horizontal overflow on desktop & mobile.
      expect(
        await host.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);
      expect(
        await guest.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await hostCtx.close();
      await guestCtx.close();
    }
  });

  test('Video Call Mode renders full-bleed 1-on-1 stage, draggable corner-snapping self-PiP, live duration, Fit/Fill, Audio-Only, P2P reactions off-signaling, and clean switch to Study Mode', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const host = await hostCtx.newPage();
    const guest = await guestCtx.newPage();
    const errors: string[] = [];
    const wsFrames: string[] = [];

    for (const p of [host, guest]) {
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('websocket', (ws) => {
        ws.on('framesent', ({ payload }) => wsFrames.push(String(payload)));
        ws.on('framereceived', ({ payload }) => wsFrames.push(String(payload)));
      });
      await p.addInitScript(attachSpies());
    }

    try {
      // 1. Host starts a Video Call from landing screen.
      await host.goto('/');
      await host.getByTestId('host-nickname-input').fill('CallHost');
      await host.getByTestId('start-call-button').click();
      await expect(host.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await expect(host.getByTestId('room-mode')).toHaveText('Video Call');
      await host.getByTestId('relay-policy').selectOption('direct-only');
      const inviteUrl = await copyInvite(host);

      // 2. Guest invite preview shows Video Call badge & joins muted with camera OFF.
      await guest.goto(inviteUrl);
      await expect(guest.getByTestId('invite-mode')).toHaveText('Video Call', { timeout: 10_000 });
      await guest.getByTestId('guest-nickname-input').fill('CallGuest');
      await guest.getByTestId('join-room-button').click();
      await expect(guest.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await expect(guest.getByTestId('video-call-workspace')).toBeVisible({ timeout: 15_000 });
      await expect(
        host.locator('[data-testid="friend-link"][data-state="connected"]')
      ).toHaveCount(1, { timeout: 20_000 });

      // Zero startup getUserMedia / enumerateDevices on both sides.
      for (const p of [host, guest]) {
        expect(
          await p.evaluate(() => {
            const w = window as unknown as { __gumCalls: number; __enumCalls: number };
            return w.__gumCalls + w.__enumCalls;
          })
        ).toBe(0);
      }

      // 3. Enable cameras on Host & Guest -> 1-on-1 full-bleed stage + draggable self-PiP!
      await host.getByTestId('call-camera-button').click();
      await guest.getByTestId('call-camera-button').click();
      await expect(host.getByTestId('call-one-on-one-stage')).toBeVisible();
      await expect(host.getByTestId('call-remote-tile').locator('video')).toBeVisible({
        timeout: 15_000,
      });
      await expect(host.getByTestId('call-self-pip')).toHaveAttribute('data-corner', 'bottom-right');

      // Drag self-PiP card to top-left corner and verify corner snap!
      await host
        .getByTestId('video-call-workspace')
        .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      const stageBox = await host.getByTestId('video-call-workspace').boundingBox();
      const pipBox = await host.getByTestId('call-self-pip').boundingBox();
      expect(stageBox).not.toBeNull();
      expect(pipBox).not.toBeNull();
      await host.mouse.move(pipBox!.x + pipBox!.width / 2, pipBox!.y + pipBox!.height / 2);
      await host.mouse.down();
      await host.mouse.move(stageBox!.x + 60, stageBox!.y + 90, { steps: 10 });
      await host.mouse.up();
      await expect(host.getByTestId('call-self-pip')).toHaveAttribute('data-corner', 'top-left');

      // Verify live MM:SS call duration, Fit/Fill toggle, and video filter selector.
      await expect(host.getByTestId('call-duration')).toHaveText(/^\d{2}:\d{2}$/);
      await host.getByTestId('call-fit-toggle').click();
      await expect(host.getByTestId('call-fit-toggle')).toHaveText('Fit: Contain');
      await host.getByTestId('call-filter-select').selectOption('warm-studio');

      // Trigger P2P reaction -> received on Guest without crossing WebSocket signaling!
      await host.getByTestId('call-reaction-🔥').click();
      await expect(guest.getByTestId('call-floating-reaction')).toContainText('🔥', {
        timeout: 10_000,
      });
      const leakedReactions = wsFrames.filter((f) => f.includes('hangout-reaction') || f.includes('🔥'));
      expect(leakedReactions).toEqual([]);

      // Toggle Audio-Only mode -> pauses local camera and hides remote video locally.
      await host.getByTestId('call-audio-only-toggle').click();
      await expect(host.getByTestId('call-audio-only-badge')).toBeVisible();
      await expect(host.getByTestId('call-remote-tile')).toHaveAttribute(
        'data-hidden-locally',
        'true'
      );

      // Check 0px horizontal overflow in both Light and Dark themes on desktop & mobile.
      for (const theme of ['light', 'dark'] as const) {
        await host.getByTestId('theme-selector').selectOption(theme);
        await guest.getByTestId('theme-selector').selectOption(theme);
        expect(
          await host.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        ).toBe(0);
        expect(
          await guest.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        ).toBe(0);
      }

      // Switch cleanly from Video Call -> Study Mode.
      await host.getByTestId('call-switch-study').click();
      await expect(host.getByTestId('room-mode')).toHaveText('Study Room', { timeout: 10_000 });
      await expect(guest.getByTestId('room-mode')).toHaveText('Study Room', { timeout: 10_000 });
      await expect(host.getByTestId('study-video-strip')).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      await hostCtx.close();
      await guestCtx.close();
    }
  });
});
