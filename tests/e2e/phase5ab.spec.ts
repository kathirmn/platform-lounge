import { expect, test, type Page } from '@playwright/test';
import { openStudyInspector, setProfileName } from './helpers/phase9b';

interface MeshWindow extends Window {
  probe: {
    copied: string;
    attempts: Map<RTCDataChannel, number>;
    videoTracks: number;
    failedOnce: boolean;
    peers: RTCPeerConnection[];
    socket?: WebSocket;
    path: 'redacted' | 'mixed' | 'local';
  };
}

async function instrument(page: Page) {
  await page.addInitScript(() => {
    const probe: MeshWindow['probe'] = {
      copied: '', attempts: new Map(), videoTracks: 0,
      failedOnce: false, peers: [], path: 'redacted',
    };
    (window as unknown as MeshWindow).probe = probe;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { probe.copied = text; } },
    });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        probe.socket = this;
      }
    };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config);
        probe.peers.push(this);
        this.addEventListener('track', ({ track }) => {
          if (track.kind === 'video') probe.videoTracks++;
        });
      }
      async getStats() {
        const report = await super.getStats();
        // Change only the statistics consumed by the app. ICE and RTP stay real.
        const video = this.getTransceivers().some((t) => t.receiver.track.kind === 'video');
        const copy = new Map();
        report.forEach((row) => {
          if (row.type.endsWith('rtp')) copy.set(row.id, row);
        });
        copy.set('transport', { type: 'transport', selectedCandidatePairId: 'pair' });
        copy.set('pair', {
          type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.005,
          localCandidateId: 'local', remoteCandidateId: 'remote',
        });
        copy.set('local', { type: 'local-candidate', address: '192.168.1.2', candidateType: 'host' });
        copy.set('remote', {
          type: 'remote-candidate',
          address: probe.path === 'redacted' ? 'hidden.local' : '192.168.1.3',
          candidateType: video && probe.path === 'mixed' ? 'srflx' : 'host',
        });
        return copy as unknown as RTCStatsReport;
      }
    };
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string | ArrayBuffer) {
      if (this.label === 'page-transfer') {
        if (typeof data === 'string' && JSON.parse(data).type === 'transfer-manifest') {
          probe.attempts.set(this, 1 + (probe.attempts.get(this) ?? 0));
        }
        if (!probe.failedOnce && data instanceof ArrayBuffer && data.byteLength > 64) {
          probe.failedOnce = true;
          const damaged = new Uint8Array(data.slice(0));
          damaged[damaged.length - 1] ^= 255;
          return send.call(this, damaged.buffer);
        }
      }
      return send.call(this, data as ArrayBuffer);
    };
  });
}

async function copied(page: Page, button: string) {
  await page.getByTestId(button).click();
  return page.evaluate(() => (window as unknown as MeshWindow).probe.copied);
}

async function tapCanvasCenter(page: Page, pointerId = 1, drag = false) {
  const canvas = page.getByTestId('study-canvas');
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('study-canvas boundingBox unavailable');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await canvas.evaluate(
    (el, { x, y, pid, shouldDrag }) => {
      const fire = (type: string, clientX: number, clientY: number) => {
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: pid,
            pointerType: 'mouse',
            isPrimary: true,
            clientX,
            clientY,
          })
        );
      };
      fire('pointerdown', x, y);
      if (shouldDrag) {
        fire('pointermove', x + 22, y + 12);
      }
      fire('pointerup', shouldDrag ? x + 22 : x, shouldDrag ? y + 12 : y);
    },
    { x: cx, y: cy, pid: pointerId, shouldDrag: drag }
  );
}


test('six student links, private accessory, isolated retry, ink and four-way reveal', async ({ browser }) => {
  test.setTimeout(150000);
  const errors: string[] = [];
  const unexpected: string[] = [];
  const pages: Page[] = [];
  try {
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext({
        viewport: i === 4 ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        permissions: i === 4 ? ['camera'] : ['microphone'],
      });
      const page = await context.newPage();
      pages.push(page);
      await instrument(page);
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.type());
      });
      page.on('pageerror', (error) => errors.push(error.name));
      page.on('websocket', (ws) => {
        const inspect = ({ payload }: { payload: string | Buffer }) => {
          if (typeof payload !== 'string' ||
              /transfer-|page-active|stroke-|pointer-|blind-|private guess|image\//.test(payload)) {
            unexpected.push('study payload');
          }
        };
        ws.on('framesent', inspect);
        ws.on('framereceived', inspect);
      });
    }
    const host = pages[0]!;
    const phone = pages[4]!;
    const students = pages.slice(0, 4);
    const friends = students.slice(1);
    await host.goto('/');
    await setProfileName(host, 'Owner');
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    const invite = await copied(host, 'live-copy-invite');
    for (const [i, page] of friends.entries()) {
      await page.goto(invite);
      await page.getByTestId('guest-nickname-input').fill('Friend' + i);
      await page.getByTestId('join-room-button').click();
      await expect(page.getByTestId('connection-status')).toHaveText('Connected');
    }
    const meshReady = async () => {
      for (const page of students) {
        await openStudyInspector(page, 'people');
        await expect(page.locator('[data-testid=friend-link][data-state=connected]')).toHaveCount(3, { timeout: 20000 });
        await expect(page.locator('audio[data-remote-peer]')).toHaveCount(3, { timeout: 15000 });
        await expect(page.getByTestId('friend-link').getByTestId('route-badge')).toHaveCount(3);
      }
    };
    await meshReady();
    for (const page of students) {
      await page.getByTestId('mic-toggle-button').click();
      await expect(page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    }
    for (const page of students) {
      await expect.poll(() => page.evaluate(async () => {
        const peers = (window as unknown as MeshWindow).probe.peers;
        const received = await Promise.all(peers.map(async (pc) => {
          let audio = false;
          (await pc.getStats()).forEach((s) => {
            if (s.type === 'inbound-rtp' && s.kind === 'audio' && s.packetsReceived > 0) audio = true;
          });
          return audio;
        }));
        return received.filter(Boolean).length;
      }), { timeout: 15000 }).toBe(3);
    }
    for (const page of students) await page.getByTestId('mic-toggle-button').click();

    await openStudyInspector(host, 'phone');
    await host.getByTestId('pair-phone-button').click();
    await phone.goto(await copied(host, 'copy-pairing-link'));
    await phone.getByTestId('companion-approve-button').click();
    await expect(host.getByTestId('remote-shutter-button')).toBeEnabled({ timeout: 20000 });
    await expect(phone.getByTestId('companion-link-state')).toHaveText('Live');
    const url = new URL(invite);
    const response = await host.request.post(url.origin + '/api/rooms/' + url.pathname.split('/').pop() + '/session', {
      data: { nickname: 'Fifth', inviteSecret: url.hash.slice(1) },
    });
    expect(response.status()).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'room_full' });

    await host.getByTestId('remote-shutter-button').click();
    await expect(host.getByTestId('draft-share-button')).toBeEnabled({ timeout: 20000 });
    for (const page of friends) {
      await expect(page.getByTestId('deck-thumb')).toHaveCount(0);
      await expect(page.getByTestId('owner-preview-video')).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as MeshWindow).probe.videoTracks)).toBe(0);
    }
    await host.getByTestId('draft-share-button').click();
    await expect(host.getByTestId('retry-transfer-button')).toBeVisible({ timeout: 15000 });
    const attempts = () => host.evaluate(() =>
      [...(window as unknown as MeshWindow).probe.attempts.values()].sort());
    expect(await attempts()).toEqual([1, 1, 1]);
    await tapCanvasCenter(host, 1, true);
    await host.getByTestId('retry-transfer-button').click();
    await expect(host.getByTestId('retry-transfer-button')).toHaveCount(0, { timeout: 15000 });
    expect(await attempts()).toEqual([1, 1, 2]);
    for (const page of friends) {
      await expect(page.getByTestId('deck-thumb')).toHaveCount(1, { timeout: 15000 });
      await expect(page.getByTestId('study-canvas')).toBeVisible();
    }
    for (const page of students) {
      await expect(page.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '1');
    }
    await tapCanvasCenter(friends[1]!, 1, true);
    for (const page of students) {
      await expect(page.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2');
    }
    await host.getByTestId('toggle-blind-notes-button').click();
    await host.getByTestId('start-blind-pin-button').click();
    for (const [i, page] of students.entries()) {
      await page.getByTestId('blind-line-input').fill('private guess ' + i);
      await page.getByTestId('blind-ready-button').click();
    }
    await host.getByTestId('blind-reveal-button').click();
    for (const page of students) {
      for (let i = 0; i < 4; i++) {
        await expect(page.getByTestId('blind-revealed-list')).toContainText('private guess ' + i);
      }
    }

    for (const page of students) await openStudyInspector(page, 'people');
    for (const page of pages) {
      await expect(page.locator('[data-route=likely-local]')).toHaveCount(0);
      await expect(page.getByTestId('room-local')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
    const setPath = async (path: 'mixed' | 'local') => {
      for (const page of pages) {
        await page.evaluate((next) => {
          (window as unknown as MeshWindow).probe.path = next;
          window.dispatchEvent(new Event('online'));
        }, path);
      }
    };
    await setPath('local');
    for (const page of students) {
      await expect(page.getByTestId('friend-link').locator('[data-route=likely-local]')).toHaveCount(3);
      await expect(page.getByTestId('room-local')).toBeVisible({ timeout: 10000 });
    }
    await setPath('mixed');
    await openStudyInspector(host, 'phone');
    await expect(host.locator('[data-route=direct-internet]')).toHaveCount(1);
    await openStudyInspector(host, 'people');
    for (const page of students) {
      await expect(page.getByTestId('room-local')).toHaveCount(0);
      await expect(page.getByTestId('friend-link').locator('[data-route=likely-local]')).toHaveCount(3);
    }

    // Interrupt one student's socket. Remaining edges and the private preview must survive.
    await friends[0]!.evaluate(() => (window as unknown as MeshWindow).probe.socket?.close(4000));
    await expect(host.getByTestId('friend-link')).toHaveCount(2);
    await meshReady();
    await expect(friends[0]!.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
    await openStudyInspector(host, 'phone');
    await expect(host.getByTestId('companion-link-state')).toHaveText('Live');
    expect(await host.evaluate(() => (window as unknown as MeshWindow).probe.peers.length)).toBe(5);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(pages.map((page) => page.context().close()));
  }
});
