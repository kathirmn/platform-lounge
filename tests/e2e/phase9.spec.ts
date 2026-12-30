import { test, expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    probes: number;
    originalMedia: Array<[HTMLMediaElement, MediaStreamTrack]>;
    socketsOpened: number;
  }
}

async function layout(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
}

test('Phase 9 local identity, knock, persistent media, vault and PrivateTime', async ({browser}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  const pages: Page[] = [];
  try {
    for (const width of [1280,390]) {
      const p = await browser.newPage({viewport:{width,height:width===390?844:800},permissions:['camera','microphone']});
      pages.push(p);
      p.on('console', msg => { if(msg.type()==='error') errors.push(msg.type()); });
      p.on('pageerror', e => errors.push(e.name));
      p.on('websocket', ws => ws.on('framesent', ({payload}) => {
        if(String(payload).includes('turn-fallback-request')) errors.push('relay request');
      }));
      await p.addInitScript(() => {
        window.probes = window.socketsOpened = 0;
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL) { super(url); window.socketsOpened++; }
        };
        const d = navigator.mediaDevices;
        const gum = d.getUserMedia.bind(d);
        const list = d.enumerateDevices.bind(d);
        d.getUserMedia = c => {window.probes++; return gum(c);};
        d.enumerateDevices = () => {window.probes++; return list();};
      });
      await p.goto('/');
      await p.getByTestId('profile-button').click();
      await p.getByTestId('profile-display-name').fill('Guest'+width);
      for (const [theme, color] of [['Light','rgb(250, 250, 250)'],['Dark','rgb(9, 9, 11)']] as const) {
        await p.getByRole('button',{name:theme,exact:true}).click();
        await expect(p.locator('body')).toHaveCSS('background-color',color);
        await layout(p);
      }
      await p.getByTestId('profile-save').click();
      expect(await p.evaluate(() => window.probes)).toBe(0);
      await p.reload();
      await expect(p.getByTestId('host-nickname-input')).toHaveValue('Guest'+width);
      await layout(p);
    }
    const [host, guest] = pages as [Page,Page];
    await host.setViewportSize({width:1440,height:900});
    await layout(host);
    await host.setViewportSize({width:1280,height:800});
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    await host.getByTestId('relay-policy').selectOption('direct-only');
    await expect(host.getByTestId('active-policy')).toHaveText('Direct only');
    await guest.getByTestId('join-code-input').fill((await host.getByTestId('live-room-code').innerText()).trim());
    await guest.getByTestId('join-code-submit-button').click();
    await expect(guest.getByTestId('knock-waiting-screen')).toBeVisible();
    await layout(guest);
    for (const p of pages) expect(await p.evaluate(() => window.probes)).toBe(0);
    await host.getByTestId('knock-approve-button').click();
    for (const p of pages) {
      await expect(p.getByTestId('friend-link')).toHaveAttribute('data-state','connected',{timeout:20000});
      await p.getByTestId('mic-toggle-button').click();
      await p.getByTestId('study-camera-toggle').click();
    }
    for (const p of pages) {
      await expect(p.locator('.filmstrip video')).toHaveCount(2);
      await p.evaluate(() => {
        window.originalMedia = Array.from(document.querySelectorAll<HTMLMediaElement>('.filmstrip video, audio[data-remote-peer]'),
          el => [el, (el.srcObject as MediaStream).getTracks()[0]!]);
      });
    }
    for (const mode of ['hangout','study']) {
      await host.locator('.mode-switch').getByText(mode === 'study' ? 'StudyLounge' : 'Hangout',{exact:true}).click();
      for (const p of pages) {
        await expect(p.locator('.page-shell')).toHaveAttribute('data-mode',mode);
        if (mode === 'hangout') await expect(p.getByTestId('watch-together-stage')).toBeVisible();
        await expect(p.getByTestId('mic-state-badge')).toHaveText('Mic live');
        await expect(p.getByTestId('friend-link')).toHaveAttribute('data-state','connected');
        await expect.poll(() => p.evaluate(() => window.socketsOpened===1 && window.originalMedia.length === 3 &&
          window.originalMedia.every(([el,track]) => el.isConnected && track.readyState==='live' &&
            (!(el instanceof HTMLVideoElement) || el.videoWidth>0) &&
            (el.srcObject as MediaStream)?.getTracks()[0]===track))).toBe(true);
        await layout(p);
      }
    }
    await host.getByTestId('send-synthetic-page-button').click();
    await expect(guest.getByTestId('study-canvas')).toBeVisible({timeout:20000});
    for (const p of pages) {
      await p.getByTestId('save-deck-vault-button').click();
      await expect(p.getByTestId('vault-save-feedback')).toBeVisible();
    }
    await host.getByTestId('switch-to-call-button').click();
    for (const p of pages) {
      await expect(p.getByTestId('video-call-workspace')).toBeVisible();
      await layout(p);
    }
    for (const p of pages) {
      await p.getByTestId('leave-room-button').click();
      await p.getByTestId('vault-open-deck').click();
      await expect(p.getByTestId('vault-viewer-canvas')).toBeVisible();
      await layout(p);
    }
    expect(errors).toEqual([]);
  } finally { await Promise.all(pages.map(p=>p.close())); }
});
