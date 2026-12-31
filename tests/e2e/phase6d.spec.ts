import { expect, test, type Page } from '@playwright/test';
import { closePhoneInspector,
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';

interface PilotWindow extends Window {
  copied: string;
  signal: WebSocket;
  tracks: MediaStreamTrack[];
  urls: Set<string>;
  links: RTCPeerConnection[];
}

test('host policy, sanitized diagnostics and clean room re-entry', async ({ browser }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  const messages: Array<{ type: string; code?: string; peerId?: string }> = [];
  const pages: Page[] = [];
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport, permissions: ['microphone'] });
      const page = await context.newPage();
      pages.push(page);
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.type()); });
      page.on('pageerror', (err) => errors.push(err.name));
      await page.addInitScript(() => {
        const state = window as unknown as PilotWindow;
        state.tracks = [];
        state.urls = new Set();
        state.links = [];
        Object.defineProperty(navigator, 'clipboard', { value: {
          writeText: async (text: string) => { state.copied = text; },
        } });
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL) { super(url); state.signal = this; }
        };
        window.RTCPeerConnection = class extends RTCPeerConnection {
          constructor(config?: RTCConfiguration) { super(config); state.links.push(this); }
        };
        const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const stream = await capture(constraints);
          state.tracks.push(...stream.getTracks());
          return stream;
        };
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          const url = create(blob);
          state.urls.add(url);
          return url;
        };
        URL.revokeObjectURL = (url) => { state.urls.delete(url); revoke(url); };
      });
    }
    const [host, guest] = pages as [Page, Page];
    const denials: string[] = [];
    host.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'turn-denied') denials.push(message.code);
    }));
    guest.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const { type, code, peerId } = JSON.parse(String(payload));
      messages.push({ type, code, peerId });
    }));
    await host.goto('/');
    await setProfileName(host, 'SecretHost');
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    const roomCode = (await host.getByTestId('live-room-code').innerText()).trim();
    await host.getByTestId('live-copy-invite').click();
    const clipboard = () => host.evaluate(() => (window as unknown as PilotWindow).copied);
    const invite = await clipboard();
    await guest.goto(invite);
    await guest.getByTestId('guest-nickname-input').fill('SecretGuest');
    await guest.getByTestId('join-room-button').click();
    await expect(guest.getByTestId('connection-status')).toHaveText('Connected');
    await openStudyInspector(host, 'info');
    await openStudyInspector(guest, 'info');
    await host.getByTestId('relay-policy').selectOption('direct-only');
    await expect(guest.getByTestId('active-policy')).toHaveText('Direct only');
    await expect(guest.getByTestId('relay-policy')).toHaveCount(0);
    await guest.evaluate((roomCode) => {
      (window as unknown as PilotWindow).signal.send(JSON.stringify({
        v: 1, roomCode, type: 'relay-policy', policy: 'auto',
      }));
    }, roomCode);
    await expect.poll(() => messages.some((m) => m.code === 'host_only')).toBe(true);
    await expect(host.getByTestId('active-policy')).toHaveText('Direct only');
    const ownId = messages.find((m) => m.type === 'authenticated')!.peerId;
    await host.evaluate(({ roomCode, ownId }) => {
      (window as unknown as PilotWindow).signal.send(JSON.stringify({
        v: 1, roomCode, type: 'turn-fallback-request', reason: 'ice_failed',
        requestId: crypto.randomUUID(), targetPeerId: ownId,
      }));
    }, { roomCode, ownId });
    await expect.poll(() => denials.includes('direct_only')).toBe(true);
    for (const page of pages) await closePhoneInspector(page);
    await host.getByTestId('mic-toggle-button').click();
    await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    await uploadAndSharePage(host, {
      name: 'pilot-page.png',
      buffer: makeTestPngBuffer({ width: 400, height: 300, seed: 9 }),
    });
    await expect(guest.getByTestId('study-canvas')).toBeVisible({ timeout: 20000 });
    await openStudyInspector(host, 'info');
    await host.getByTestId('copy-pilot-report-button').click();
    await expect(host.getByText('Report copied')).toBeVisible();
    const raw = await clipboard();
    for (const token of [roomCode, new URL(invite).hash.slice(1), 'SecretHost', 'SecretGuest', ownId!]) {
      expect(raw.includes(token)).toBe(false);
    }
    expect(raw).not.toMatch(/https?:|turn:|candidate:|credential|secret|sdp|(?:[0-9]+[.]){3}[0-9]+|::/i);
    const report = JSON.parse(raw);
    expect(report).toMatchObject({ phase: '9B', buildId: 'phase9b-20261231-02',
      relayPolicy: 'direct-only', roomPeerCount: 2, deckPageCount: 1, companionPaired: false });
    expect(report.peers).toHaveLength(1);
    expect(report.peers[0].dataChannelState).toBe('open');
    for (const page of pages) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      await closePhoneInspector(page);
      await page.getByTestId('leave-room-button').click();
      await expect(page.getByTestId('landing-view')).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const s = window as unknown as PilotWindow;
        return s.urls.size + s.tracks.filter((t) => t.readyState !== 'ended').length +
          s.links.filter((p) => p.connectionState !== 'closed').length;
      })).toBe(0);
    }
    await setProfileName(host, 'NewHost');
    await host.getByTestId('start-room-button').click();
    await expect(host.getByTestId('connection-status')).toHaveText('Connected');
    await openStudyInspector(host, 'info');
    await expect(host.getByTestId('active-policy')).toHaveText('Auto');
    await expect(host.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
    await expect(host.getByTestId('study-canvas')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(pages.map((page) => page.context().close()));
  }
});
