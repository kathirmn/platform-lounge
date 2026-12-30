import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    squad: { copied: string; calls: number; tracks: MediaStreamTrack[]; screen: MediaStreamTrack[] };
  }
}

test('private three-person lounge, watch-along and return to Study', async ({ browser }) => {
  test.setTimeout(100000);
  const pages: Page[] = [];
  const errors: string[] = [];
  const overflow = async (p: Page) => expect(await p.evaluate(() =>
    document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const stopped = async (p: Page) => expect.poll(() => p.evaluate(() =>
    window.squad.screen.filter(t => t.readyState === 'live').length)).toBe(0);
  try {
    for (const width of [1280, 1280, 390]) {
      const p = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 800 },
        permissions: ['microphone', 'camera'] });
      pages.push(p);
      p.on('console', msg => { if (msg.type() === 'error') errors.push(msg.type()); });
      p.on('pageerror', err => errors.push(err.name));
      p.on('websocket', ws => {
        const check = ({ payload }: { payload: string | Buffer }) => {
          if (typeof payload !== 'string' ||
            /hangout-(chat|reaction)|squad-secret|onerror=alert|🔥|data:(image|video|audio)|"turn-fallback-request"/.test(payload))
            errors.push('unexpected socket payload');
        };
        ws.on('framesent', check);
        ws.on('framereceived', check);
      });
      await p.addInitScript(() => {
        window.squad = { copied: '', calls: 0, tracks: [], screen: [] };
        Object.defineProperty(navigator, 'clipboard', { value: {
          writeText: async (text: string) => { window.squad.copied = text; },
        } });
        const devices = navigator.mediaDevices;
        const capture = devices.getUserMedia.bind(devices);
        const list = devices.enumerateDevices.bind(devices);
        devices.enumerateDevices = () => { window.squad.calls++; return list(); };
        devices.getUserMedia = async constraints => {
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
    await host.getByTestId('host-nickname-input').fill('Alex');
    await host.getByTestId('start-hangout-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    await host.getByTestId('relay-policy').selectOption('direct-only');
    await expect(host.getByTestId('active-policy')).toHaveText('Direct only');
    await host.getByTestId('live-copy-invite').click();
    const invite = await host.evaluate(() => window.squad.copied);
    for (const p of [guest, third]) {
      await p.goto(invite);
      await expect(p.getByTestId('invite-mode')).toHaveText('Hangout Lounge');
      await p.getByTestId('guest-nickname-input').fill(p === guest ? 'Sam' : 'Lee');
      await p.getByTestId('join-room-button').click();
    }
    for (const p of pages) {
      await expect(p.locator('[data-testid=friend-link][data-state=connected]')).toHaveCount(2, { timeout: 20000 });
      await expect(p.getByTestId('mic-state-badge')).toHaveText('Mic muted');
      expect(await p.evaluate(() => window.squad.calls)).toBe(0);
      await expect(p.locator('.squad video')).toHaveCount(0);
    }
    await host.getByTestId('mic-toggle-button').click();
    for (const p of [host, guest]) await p.getByText('Turn on camera', { exact: true }).click();
    for (const p of pages) {
      await expect.poll(() => p.locator('.squad video').evaluateAll(nodes =>
        nodes.filter(v => v instanceof HTMLVideoElement && v.videoWidth && v.currentTime > .2).length),
        { timeout: 15000 }).toBe(2);
      await expect(p.getByTestId('remote-audio-count')).toContainText('2');
      await overflow(p);
    }
    await expect(host.getByTestId('mic-state-badge')).toHaveText('Mic live');
    expect(await third.evaluate(() => window.squad.calls)).toBe(0);
    await guest.getByText('Camera off', { exact: true }).click();
    for (const p of pages) await expect(p.locator('.squad video')).toHaveCount(1);
    await guest.getByText('Turn on camera', { exact: true }).click();
    for (const p of pages) await expect(p.locator('.squad video')).toHaveCount(2);
    for (const action of ['button', 'native', 'switch']) {
      await host.getByText('Share screen / tab').click();
      for (const p of [guest, third]) {
        await expect(p.getByText('SHARING SCREEN')).toBeVisible();
        await expect.poll(() => p.locator('.featured video:not([hidden])').evaluate(v =>
          (v as HTMLVideoElement).videoWidth)).toBeGreaterThan(0);
        await overflow(p);
      }
      if (action === 'switch') break;
      if (action === 'native') await host.evaluate(() =>
        window.squad.screen.find(t => t.kind === 'video')!.dispatchEvent(new Event('ended')));
      else await host.getByText('Stop sharing').click();
      await stopped(host);
      for (const p of pages) await expect(p.locator('.featured')).toHaveCount(0);
    }
    for (const p of pages) {
      const text = p === guest ? '<img src=x onerror=alert(1)>' : 'squad-secret-' + pages.indexOf(p);
      await p.getByLabel('Squad message').fill(text);
      await p.getByLabel('Squad message').press('Enter');
      for (const other of pages) {
        await expect(other.getByRole('log')).toContainText(text);
        await expect(other.locator('[role=log] img')).toHaveCount(0);
      }
    }
    await third.getByRole('button', { name: '🔥' }).click();
    await Promise.all(pages.map(p => expect(p.getByTestId('floating')).toHaveText('🔥')));
    await host.getByText('Switch to Study Mode').click();
    await stopped(host);
    for (const p of pages) {
      await expect(p.getByTestId('room-mode')).toHaveText('Study Room');
      await expect(p.locator('.lounge')).toHaveCount(0);
    }
    for (const p of [host, guest]) expect(await p.evaluate(() =>
      window.squad.tracks.filter(t => t.kind === 'video').every(t => t.readyState === 'ended'))).toBe(true);
    await host.getByTestId('send-synthetic-page-button').click();
    await expect(guest.getByTestId('study-canvas')).toBeVisible({ timeout: 20000 });
    await host.getByText('Switch to Hangout').click();
    await expect(host.getByRole('log')).toBeEmpty();
    await host.getByText('Share screen / tab').click();
    await expect(third.getByText('SHARING SCREEN')).toBeVisible();
    for (const p of pages) {
      await p.getByTestId('leave-room-button').click();
      await expect.poll(() => p.evaluate(() => window.squad.tracks.every(t => t.readyState === 'ended'))).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(pages.map(p => p.close()));
  }
});
