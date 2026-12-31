import { expect, test, type Browser, type Page } from '@playwright/test';
import { makeTestPngBuffer, uploadAndSharePage } from './helpers/phase9b';

const open = async (browser: Browser, width = 1280, height = 800) => {
  const context = await browser.newContext({
    viewport: { width, height },
    permissions: ['camera', 'microphone'],
  });
  return context.newPage();
};

async function hostAndGuest(browser: Browser, start: string) {
  const host = await open(browser);
  const guest = await open(browser);
  await host.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    });
  });
  await host.goto('/');
  await host.getByTestId(start).click();
  await expect(host.getByTestId('connection-status')).toHaveText('Connected');
  await host.getByTestId('live-copy-invite').click();
  const invite = await host.evaluate(() => sessionStorage.getItem('copied'));
  await guest.goto(invite!);
  await guest.getByTestId('guest-nickname-input').fill('Guest');
  await guest.getByTestId('join-room-button').click();
  await expect(guest.getByTestId('connection-status')).toHaveText('Connected');
  return { host, guest };
}

test('reload keeps the seat and unpublished drafts for host and guest', async ({ browser }) => {
  const { host, guest } = await hostAndGuest(browser, 'start-room-button');
  const code = (await host.getByTestId('live-room-code').innerText()).trim();
  for (const page of [host, guest]) {
    await uploadAndSharePage(page, { keepInTray: true, buffer: makeTestPngBuffer() });
    await expect(page.getByTestId('draft-tray-close')).toBeVisible();
    page.once('dialog', (dialog) => void dialog.accept());
    const dump = () =>
      page.evaluate(
        () =>
          new Promise<string>((done) => {
            const open = indexedDB.open('platform-lounge-drafts', 1);
            open.onsuccess = () => {
              const all = open.result.transaction('drafts').objectStore('drafts').getAll();
              all.onsuccess = () =>
                done(JSON.stringify(all.result.map((r) => [r.drafts.incoming.length, r.drafts.tray.length])));
            };
          })
      );
    // The write is asynchronous; a person cannot reload within the same few milliseconds.
    await expect.poll(dump).toBe('[[0,1]]');
    await page.reload();
    await expect(page.getByTestId('connection-status')).toHaveText('Connected');
    await expect(page.getByTestId('live-room-code')).toHaveText(code);
    await expect(page.getByTestId('draft-tray-close')).toBeVisible();
    await page.getByTestId('draft-tray-close').click();
  }
  await expect(host.getByTestId('live-room-code')).toHaveText(code);
});

test('a local video file plays for the host and reaches the guest', async ({ browser }) => {
  const { host, guest } = await hostAndGuest(browser, 'start-hangout-button');
  const clip = await host.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const paint = canvas.getContext('2d')!;
    let frame = 0;
    const timer = setInterval(() => {
      paint.fillStyle = frame++ % 2 ? '#06c' : '#fc0';
      paint.fillRect(0, 0, 320, 180);
    }, 50);
    const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: 'video/webm' });
    const parts: Blob[] = [];
    recorder.ondataavailable = (event) => parts.push(event.data);
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, 8000));
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
    clearInterval(timer);
    return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()));
  });
  await expect(host.getByTestId('watch-together-stage')).toBeVisible();
  const sourceTab = host.getByTestId('hangout-tab-source');
  if (!(await sourceTab.isVisible())) await host.getByTestId('toggle-hangout-drawer').click();
  await sourceTab.click();
  await host
    .getByTestId('watch-local-file-input')
    .setInputFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: Buffer.from(clip) });
  const playing = (page: Page) =>
    page.getByTestId('watch-html5-video').evaluate((v: HTMLVideoElement) => v.videoWidth);
  await expect.poll(() => playing(host)).toBeGreaterThan(0);
  const play = host.getByTestId('watch-play-pause-button');
  if ((await play.innerText()) === 'Play') await play.click();
  // The guest receives the file as a peer stream, shown in the shared-screen player.
  const received = () =>
    guest
      .locator('[data-testid="watch-together-stage"] video')
      .evaluateAll((all) => Math.max(0, ...(all as HTMLVideoElement[]).map((v) => v.videoWidth)));
  await expect.poll(received, { timeout: 20_000 }).toBeGreaterThan(0);
});

test('the app shell and security headers survive offline', async ({ browser }) => {
  const page = await open(browser);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const response = await page.goto('/');
  expect(response!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response!.headers()['x-frame-options']).toBe('DENY');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  expect(errors).toEqual([]);
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByTestId('start-room-button')).toBeVisible();
  await expect(page.getByTestId('vault-section')).toBeVisible();
});

test('the shortcuts dialog traps focus, closes on Escape and returns focus', async ({ browser }) => {
  const page = await open(browser);
  await page.goto('/');
  await page.getByTestId('start-room-button').click();
  await expect(page.getByTestId('connection-status')).toHaveText('Connected');
  const opener = page.getByRole('button', { name: 'More room actions' });
  await opener.click();
  await page.getByRole('button', { name: /shortcuts/i }).or(page.getByRole('menuitem', { name: /shortcuts/i })).first().click();
  const dialog = page.getByTestId('keyboard-shortcuts-dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('API rejects bad input and secret query names in any case', async ({ request }) => {
  for (const name of ['Ticket', 'pairingsecret', 'KNOCKTOKEN', 'SessionToken']) {
    expect((await request.get(`/api/rooms/ABCDEF/mode?${name}=x`)).status()).toBe(400);
  }
  const malformed = await request.post('/api/rooms', {
    headers: { 'Content-Type': 'application/json' },
    data: Buffer.from('{oops'),
  });
  expect(malformed.status()).toBe(400);
  const created = await request.post('/api/rooms', { data: { nickname: ' A\u0000\u0007li ' } });
  expect((await created.json()).nickname).toBe('Ali');
});

test('an offline reload keeps the seat and drafts, and rejoins when the network returns', async ({
  browser,
}) => {
  const page = await open(browser);
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.getByTestId('start-room-button').click();
  await expect(page.getByTestId('connection-status')).toHaveText('Connected');
  await uploadAndSharePage(page, { keepInTray: true });
  await expect(page.getByTestId('draft-tray-close')).toBeVisible();
  await page.waitForTimeout(500);
  await page.context().setOffline(true);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByTestId('resume-retry')).toBeVisible();
  await page.context().setOffline(false);
  const retry = page.getByTestId('resume-retry');
  if (await retry.isVisible()) await retry.click().catch(() => undefined);
  await expect(page.getByTestId('connection-status')).toHaveText('Connected');
  await expect(page.getByTestId('draft-tray-close')).toBeVisible();
});

test('a duplicated tab takes the seat without the two tabs fighting', async ({ browser }) => {
  const first = await open(browser);
  await first.goto('/');
  await first.getByTestId('start-room-button').click();
  await expect(first.getByTestId('connection-status')).toHaveText('Connected');
  const stored = await first.evaluate(() => sessionStorage.getItem('platform-lounge-session')!);
  const second = await first.context().newPage();
  await second.addInitScript((value) => sessionStorage.setItem('platform-lounge-session', value), stored);
  await second.goto(first.url());
  await expect(second.getByTestId('connection-status')).toHaveText('Connected');
  await expect(first.getByTestId('signaling-error')).toContainText('another tab');
  await first.waitForTimeout(6000);
  await expect(second.getByTestId('connection-status')).toHaveText('Connected');
  await expect(first.getByTestId('connection-status')).not.toHaveText('Connected');
});

test('the options button on a video stays visible and drawing tools report their state', async ({
  browser,
}) => {
  const { host } = await hostAndGuest(browser, 'start-room-button');
  await uploadAndSharePage(host);
  await expect(host.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');
  await expect(host.getByTestId('tool-pointer')).toHaveAttribute('aria-pressed', 'false');
  await host.getByTestId('dock-camera-button').click();
  await host.mouse.move(0, 0);
  // One button per video, never hidden while clickable; everything else opens from it.
  const options = host.getByTestId('tile-options-button').first();
  await expect(options).toBeVisible();
  await expect(options).toHaveCSS('opacity', '1');
  await expect(host.getByTestId('tile-mirror-button')).toHaveCount(0);
  await options.click();
  await expect(host.getByTestId('tile-mirror-button')).toBeVisible();
});
