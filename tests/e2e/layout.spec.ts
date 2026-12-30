import { expect, test, type Page } from '@playwright/test';
import { uploadAndSharePage } from './helpers/phase9b';

const SIZES = [[1440, 900], [768, 1024], [390, 844], [844, 390]] as const;

const audit = (page: Page, ids: string[]) =>
  page.evaluate((ids) => {
    const out: string[] = [];
    for (const sel of ids) {
      const all = [...document.querySelectorAll<HTMLElement>(sel)];
      // A scrolling toolbar only has to keep its first tool in view.
      const els = sel.startsWith('.canvas-toolbar') ? all.slice(0, 1) : all;
      if (!els.length) out.push(`${sel} MISSING`);
      for (const e of els) {
        const r = e.getBoundingClientRect();
        const pts = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5]].map(([x, y]) => document.elementFromPoint(r.x + r.width * x!, r.y + r.height * y!));
        const bad = pts.find((h) => !h || !(e === h || e.contains(h)));
        if (!r.width || bad !== undefined) {
          const b = bad as Element | null | undefined;
          out.push(`${sel} "${(e.innerText || '').slice(0, 14)}" [${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}] under ${b ? b.getAttribute('data-testid') || b.className.toString().slice(0, 40) || b.tagName : 'offscreen'}`);
        }
      }
    }
    return out;
  }, ids);

const tid = (s: string) => `[data-testid="${s}"]`;

test('controls stay reachable at desktop, tablet, phone and landscape sizes', async ({ browser }) => {
  test.setTimeout(240_000);
  for (const [w, h] of SIZES) {
    const pages: Page[] = [];
    for (let i = 0; i < 2; i++) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, permissions: ['camera', 'microphone'] });
      pages.push(await c.newPage());
    }
    const [host, guest] = pages as [Page, Page];
    await host.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => sessionStorage.setItem('copied', t) } }));
    await host.goto('/');
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    await host.waitForTimeout(1200);
    const code = new URL(host.url()).pathname.split('/')[2];
    const invite = await host.evaluate(async () => JSON.parse(sessionStorage.getItem('platform-lounge-session')!).inviteUrl as string);
    expect(invite).toContain(code!);
    await guest.goto(invite);
    await guest.getByTestId('guest-nickname-input').fill('Guest');
    await guest.getByTestId('join-room-button').click();
    await guest.waitForTimeout(1500);
    for (const p of pages) await p.getByRole('button', { name: /turn on camera|^camera$/i }).first().click();
    await uploadAndSharePage(host);
    await host.waitForTimeout(2000);
    const tag = `${w}x${h}`;
    for (const [i, p] of pages.entries()) {
      expect(await audit(p, ['[role="tablist"][aria-label="Study stage"] button', '.canvas-toolbar button', tid('study-canvas')]), `${tag} STUDY ${i}`).toEqual([]);
    }
    await host.getByTestId('mode-segment-hangout').click();
    await host.waitForTimeout(2000);
    for (const [i, p] of pages.entries()) {
      expect(await audit(p, [tid('watch-play-pause-button'), tid('watch-video-volume'), tid('room-control-dock') + ' button']), `${tag} HANGOUT ${i}`).toEqual([]);
    }
    await host.evaluate(() => 0);
    const callSwitch = host.locator(tid('mode-segment-call'));
    if (await callSwitch.count()) await callSwitch.click();
    else {
      await host.getByRole('button', { name: 'More room actions' }).click();
      await host.getByRole('button', { name: /PrivateTime/ }).or(host.getByRole('menuitem', { name: /PrivateTime/ })).first().click();
    }
    await host.waitForTimeout(2500);
    for (const [i, p] of pages.entries()) {
      expect(await audit(p, ['.participant-tile-footer button', tid('call-mic-button')]), `${tag} CALL ${i}`).toEqual([]);
    }
    for (const p of pages) await p.context().close();
  }
});
