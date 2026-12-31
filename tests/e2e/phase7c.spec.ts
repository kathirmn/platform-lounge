import { expect, test, type Page } from '@playwright/test';
import {
  openStudyInspector,
  setProfileName,
  setProfileTheme,
} from './helpers/phase9b';

async function copyInvite(page: Page): Promise<string> {
  await page.getByTestId('live-copy-invite').click();
  await expect(page.getByTestId('live-copy-invite')).toHaveText('Invite copied');
  return page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? '');
}

function attachMediaSpyScript() {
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

test.describe('Phase 7C — Host Moderation, Synced Timer, Raise Hand, Audio Ergonomics & Dark Mode', () => {
  test('health endpoint returns Phase 9B metadata', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, phase: '9B', buildId: 'phase9b-20261231-02' });
    expect(typeof body.turnConfigured).toBe('boolean');
  });

  test('enforces room lock & kick, syncs P2P timer & raise hand off-signaling, verifies PTT, per-peer volume, and dark mode', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guest1Ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const guest2Ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });

    const host = await hostCtx.newPage();
    const guest1 = await guest1Ctx.newPage();
    const guest2 = await guest2Ctx.newPage();

    const errors: string[] = [];
    const wsFrames: string[] = [];

    for (const p of [host, guest1, guest2]) {
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('websocket', (ws) => {
        ws.on('framesent', ({ payload }) => wsFrames.push(String(payload)));
        ws.on('framereceived', ({ payload }) => wsFrames.push(String(payload)));
      });
      await p.addInitScript(attachMediaSpyScript());
    }

    try {
      // 1. Dark/Light theme persistence across reload & 0px overflow on desktop.
      await host.goto('/');
      await setProfileTheme(host, 'dark');
      await expect(host.locator('html')).toHaveAttribute('data-theme', 'dark');
      await host.reload();
      await expect(host.locator('html')).toHaveAttribute('data-theme', 'dark');
      expect(
        await host.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);

      // Zero startup media calls on landing.
      expect(
        await host.evaluate(() => {
          const w = window as unknown as { __gumCalls: number; __enumCalls: number };
          return w.__gumCalls + w.__enumCalls;
        })
      ).toBe(0);

      // 2. Host creates room (Direct-only policy so zero metered TURN grants are used).
      await setProfileName(host, 'HostMod');
      await host.getByTestId('start-room-button').click();
      await expect(host.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await openStudyInspector(host, 'info');
      await host.getByTestId('relay-policy').selectOption('direct-only');
      const inviteUrl = await copyInvite(host);

      // Guest 1 joins at mobile viewport (390x844) in light theme.
      await guest1.goto(inviteUrl);
      await setProfileTheme(guest1, 'light');
      await expect(guest1.locator('html')).toHaveAttribute('data-theme', 'light');
      await guest1.getByTestId('guest-nickname-input').fill('GuestOne');
      await guest1.getByTestId('join-room-button').click();
      await expect(guest1.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await openStudyInspector(host, 'people');
      await expect(
        host.locator('[data-testid="friend-link"][data-state="connected"]')
      ).toHaveCount(1, { timeout: 20_000 });

      // Zero startup getUserMedia/enumerateDevices after room join!
      for (const p of [host, guest1]) {
        expect(
          await p.evaluate(() => {
            const w = window as unknown as { __gumCalls: number; __enumCalls: number };
            return w.__gumCalls + w.__enumCalls;
          })
        ).toBe(0);
      }

      // 3. Room Lock -> Guest 2 blocked with 403 -> Unlock -> Guest 2 joins -> Host kicks Guest 2.
      await host.getByTestId('room-lock-toggle').click();
      await expect(host.getByTestId('room-locked-badge')).toBeVisible();
      await expect(guest1.getByTestId('room-locked-badge')).toBeVisible();

      await guest2.goto(inviteUrl);
      await guest2.getByTestId('guest-nickname-input').fill('GuestTwo');
      const [lockedRes] = await Promise.all([
        guest2.waitForResponse((r) => r.url().includes('/session') && r.request().method() === 'POST'),
        guest2.getByTestId('join-room-button').click(),
      ]);
      expect(lockedRes.status()).toBe(403);
      await expect(guest2.getByTestId('action-error')).toContainText(/locked/i);

      // Unlock room -> Guest 2 joins cleanly.
      await host.getByTestId('room-lock-toggle').click();
      await expect(host.getByTestId('room-locked-badge')).toHaveCount(0);
      await guest2.getByTestId('join-room-button').click();
      await expect(guest2.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await expect(host.locator('[data-testid^="roster-peer-"]')).toHaveCount(3, {
        timeout: 15_000,
      });

      // Host kicks GuestTwo specifically.
      const guestTwoRow = host.locator('[data-testid^="roster-peer-"]', { hasText: 'GuestTwo' });
      await guestTwoRow.getByTestId('kick-peer-button').click();
      await expect(guest2.getByTestId('kicked-notice')).toContainText(
        'You were removed from the room by the host.',
        { timeout: 10_000 }
      );
      // Wait briefly to ensure kicked client does NOT auto-reconnect.
      await guest2.waitForTimeout(1200);
      await expect(guest2.getByTestId('live-room-view')).toHaveCount(0);
      await expect(host.locator('[data-testid^="roster-peer-"]')).toHaveCount(2);
      await expect(guest1.getByTestId('connection-status')).toHaveText('Connected');

      // 4. Synced Study Timer (P2P DataChannel only) via UtilityBar popover & Raise Hand.
      await host.getByTestId('toggle-timer-button').click();
      await guest1.getByTestId('toggle-timer-button').click();
      await host.getByTestId('timer-start-button').click();
      await expect(guest1.getByTestId('study-timer-status')).toHaveText('Running', {
        timeout: 10_000,
      });
      await host.getByTestId('timer-pause-button').click();
      await expect(guest1.getByTestId('study-timer-status')).toHaveText('Paused', {
        timeout: 10_000,
      });
      await host.getByTestId('timer-reset-button').click();
      await expect(guest1.getByTestId('study-timer-status')).toHaveText('Ready', {
        timeout: 10_000,
      });
      await expect(guest1.getByTestId('study-timer-clock')).toHaveText('25:00');
      for (const p of [host, guest1]) {
        await p.keyboard.press('Escape');
        await expect(p.getByTestId('study-timer-panel')).toHaveCount(0);
      }

      // Guest 1 raises hand via button, Host sees raised-hand-badge, Guest 1 lowers via H key.
      await guest1.getByTestId('raise-hand-button').click();
      await expect(host.getByTestId('raised-hand-badge').first()).toBeVisible({ timeout: 10_000 });
      await guest1.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await guest1.keyboard.press('h');
      await expect(host.getByTestId('raised-hand-badge')).toHaveCount(0, { timeout: 10_000 });

      // Assert ZERO study-timer or raise-hand frames crossed WebSocket signaling!
      const leaked = wsFrames.filter(
        (f) => f.includes('study-timer') || f.includes('raise-hand')
      );
      expect(leaked).toEqual([]);

      // 5. Audio controls: enable mic -> per-peer volume slider & local mute -> PTT Space hold/release.
      await guest1.getByTestId('mic-toggle-button').click();
      await expect(guest1.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true', {
        timeout: 10_000,
      });
      await host.getByTestId('mic-toggle-button').click();
      await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true', {
        timeout: 10_000,
      });

      // Per-peer volume control appears in People inspector on Host for Guest1.
      await openStudyInspector(host, 'people');
      const slider = host.getByTestId('peer-volume-slider').first();
      await expect(slider).toBeVisible({ timeout: 10_000 });
      await slider.fill('40');
      await host.getByTestId('peer-local-mute').first().click();
      await expect(host.getByTestId('peer-local-mute').first()).toHaveAttribute('aria-pressed', 'true');

      // Mute Host mic -> hold Space for Push-to-Talk -> release Space -> back to muted.
      await host.getByTestId('mic-toggle-button').click();
      await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
      await host.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await host.keyboard.down('Space');
      await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
      await host.keyboard.up('Space');
      await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');

      // Check 0px horizontal overflow in both Dark (desktop) and Light (mobile) themes.
      expect(
        await host.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);
      expect(
        await guest1.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);

      // Ignore the expected HTTP 403 network console error from the deliberate locked-room join test.
      const unexpectedErrors = errors.filter((e) => !e.includes('403'));
      expect(unexpectedErrors).toEqual([]);
    } finally {
      await hostCtx.close();
      await guest1Ctx.close();
      await guest2Ctx.close();
    }
  });
});
