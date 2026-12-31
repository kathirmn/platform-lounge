import fs from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

/*
 * Real signaling, WebRTC links, data channels and video between browsers on one machine with fake
 * cameras. The torch is simulated because the fake camera has none. The stalled transfer in the
 * first test drops real chunks on one link. None of this is a real-device result.
 */
interface Probe {
  copied: string;
  socket: WebSocket | null;
  denyCamera: boolean;
  torch: boolean;
  cameras: MediaStreamTrack[];
  links: { pc: RTCPeerConnection; pages: string[] }[];
  /** On link `link`, chunks are dropped from page number `from` on. */
  stall: { link: number; from: number } | null;
}
type ProbeWindow = Window & { probe: Probe };

interface Device {
  page: Page;
  errors: string[];
  frames: string[];
}

const open: Page[] = [];
test.afterEach(async () => {
  await Promise.all(open.splice(0).map((page) => page.context().close()));
});

async function device(browser: Browser, size: 'laptop' | 'phone' = 'laptop'): Promise<Device> {
  const context = await browser.newContext({
    viewport: size === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    permissions: ['camera', 'microphone'],
    acceptDownloads: true,
  });
  const page = await context.newPage();
  open.push(page);
  const entry: Device = { page, errors: [], frames: [] };
  page.on('console', (m) => m.type() === 'error' && entry.errors.push(m.text()));
  page.on('pageerror', (e) => entry.errors.push(e.message));
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => entry.frames.push(String(payload)));
    ws.on('framereceived', ({ payload }) => entry.frames.push(String(payload)));
  });
  await page.addInitScript(() => {
    const probe: Probe = {
      copied: '', socket: null, denyCamera: false, torch: false, cameras: [], links: [], stall: null,
    };
    (window as unknown as ProbeWindow).probe = probe;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { probe.copied = text; } },
    });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        probe.socket = this;
      }
    };

    const owners = new WeakMap<RTCDataChannel, number>();
    window.RTCPeerConnection = class extends RTCPeerConnection {
      private readonly index: number;
      constructor(config?: RTCConfiguration) {
        super(config);
        this.index = probe.links.push({ pc: this, pages: [] }) - 1;
        this.addEventListener('datachannel', ({ channel }) => owners.set(channel, this.index));
      }
      createDataChannel(label: string, options?: RTCDataChannelInit) {
        const channel = super.createDataChannel(label, options);
        owners.set(channel, this.index);
        return channel;
      }
    };
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string | ArrayBuffer) {
      const index = owners.get(this);
      const link = index === undefined ? undefined : probe.links[index];
      if (link && this.label === 'page-transfer') {
        if (typeof data === 'string') {
          const message = JSON.parse(data);
          if (message.type === 'transfer-manifest') link.pages.push(message.pageId);
        } else if (probe.stall?.link === index && link.pages.length >= probe.stall!.from) {
          return;
        }
      }
      send.call(this, data as ArrayBuffer);
    };

    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video && probe.denyCamera) throw new DOMException('denied', 'NotAllowedError');
      const stream = await getUserMedia(constraints);
      probe.cameras.push(...stream.getVideoTracks());
      return stream;
    };
    const { getCapabilities, getSettings, applyConstraints } = MediaStreamTrack.prototype;
    MediaStreamTrack.prototype.getCapabilities = function (this: MediaStreamTrack) {
      return { ...getCapabilities.call(this), ...(this.kind === 'video' ? { torch: true } : {}) };
    };
    MediaStreamTrack.prototype.getSettings = function (this: MediaStreamTrack) {
      return { ...getSettings.call(this), ...(this.kind === 'video' ? { torch: probe.torch } : {}) };
    };
    MediaStreamTrack.prototype.applyConstraints = async function (this: MediaStreamTrack, limits) {
      const torch = (limits?.advanced?.[0] as { torch?: boolean } | undefined)?.torch;
      if (typeof torch === 'boolean') probe.torch = torch;
      else await applyConstraints.call(this, limits);
    };
  });
  return entry;
}

const copy = async (page: Page, button: string) => {
  await page.getByTestId(button).click();
  return page.evaluate(() => (window as unknown as ProbeWindow).probe.copied);
};

async function host({ page }: Device, name: string): Promise<string> {
  await page.goto('/');
  await setProfileName(page, name);
  await page.getByTestId('start-room-button').click();
  await expect(page.getByTestId('connection-status')).toHaveText('Connected', { timeout: 15_000 });
  return copy(page, 'live-copy-invite');
}

async function join({ page }: Device, invite: string, name: string): Promise<void> {
  await page.goto(invite);
  await page.getByTestId('guest-nickname-input').fill(name);
  await page.getByTestId('join-room-button').click();
  await expect(page.getByTestId('connection-status')).toHaveText('Connected', { timeout: 15_000 });
  await openStudyInspector(page, 'people');
  await expect(page.locator('[data-testid=friend-link][data-state=connected]').first()).toBeVisible({
    timeout: 20_000,
  });
  if ((page.viewportSize()?.width ?? 1280) < 1040) {
    await page.getByRole('button', { name: 'Close inspector' }).click();
  }
}

async function pair(owner: Device, phone: Device): Promise<void> {
  await openStudyInspector(owner.page, 'phone');
  await owner.page.getByTestId('pair-phone-button').click();
  await phone.page.goto(await copy(owner.page, 'copy-pairing-link'));
  await phone.page.getByTestId('companion-approve-button').click();
  await expect(owner.page.getByTestId('companion-link-state')).toHaveText('Live', { timeout: 20_000 });
  await expect(owner.page.getByTestId('start-live-desk-button')).toBeEnabled({ timeout: 10_000 });
}

function png(shade: number): Buffer {
  const width = 64;
  const height = 48;
  const raw = Buffer.alloc((1 + width * 3) * height, shade);
  for (let y = 0; y < height; y += 1) raw[y * (1 + width * 3)] = 0;
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 4 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const photo = (n: number) => ({ name: `scan-${n}.png`, mimeType: 'image/png', buffer: png(100 + n * 20) });

const thumbs = (page: Page) => page.getByTestId('deck-thumb');
const readDeck = (page: Page) =>
  thumbs(page).evaluateAll((els) =>
    els.map((el) => {
      const d = (el as HTMLElement).dataset;
      return { id: d.pageId!, rev: Number(d.pageRevision), ink: Number(d.strokeCount), image: d.hasImage === 'true' };
    })
  );
const sentPages = (page: Page) =>
  page.evaluate(() => (window as unknown as ProbeWindow).probe.links.map((l) => [...l.pages]));

async function draw(page: Page): Promise<void> {
  const canvas = page.getByTestId('study-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await canvas.evaluate((el, { x, y }) => {
    const fire = (type: string, dx: number) =>
      el.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        clientX: x + dx, clientY: y,
      }));
    fire('pointerdown', 0);
    fire('pointermove', 20);
    fire('pointerup', 20);
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
}

async function expectNoOverflow(...devices: Device[]): Promise<void> {
  for (const { page } of devices) {
    expect(await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    })).toBe(0);
  }
}

function expectCleanSignaling(devices: Device[]): void {
  const study = /transfer-|page-active|deck-|stroke-|pointer-|blind-|live-desk|image\/|data:/;
  for (const { frames } of devices) expect(frames.filter((f) => study.test(f))).toEqual([]);
}

/** Video this page is still sending to classmates (a phone link only ever receives here). */
const outgoingVideo = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.links
      .filter(({ pc }) => pc.connectionState !== 'closed')
      .flatMap(({ pc }) => pc.getSenders())
      .filter((s) => s.track?.kind === 'video' && s.track.readyState === 'live')
      .map((s) => ({ hint: s.track!.contentHint, ...s.getParameters().encodings[0] }))
  );

const receivedFrames = (page: Page) =>
  page.evaluate(async () => {
    let frames = 0;
    for (const { pc } of (window as unknown as ProbeWindow).probe.links) {
      if (pc.connectionState === 'closed') continue;
      (await pc.getStats()).forEach((row) => {
        if (row.type === 'inbound-rtp' && row.kind === 'video') frames += row.framesReceived ?? 0;
      });
    }
    return frames;
  });

async function expectWatching(page: Page): Promise<void> {
  await expect(page.getByTestId('live-desk-indicator')).toHaveText('LIVE DESK', { timeout: 15_000 });
  await expect(page.getByTestId('live-desk-note')).toContainText('very fast blinking LEDs may be missed');
  await expect
    .poll(() => page.getByTestId('live-desk-video').evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15_000 })
    .toBeGreaterThan(0);
  const before = await receivedFrames(page);
  await expect.poll(() => receivedFrames(page), { timeout: 10_000 }).toBeGreaterThan(before + 3);
}

/** The camera is detached at once, and after packets in flight land no further frame arrives. */
async function expectStopped(sender: Page, viewer: Page): Promise<void> {
  expect(await outgoingVideo(sender)).toEqual([]);
  await expect(viewer.getByTestId('live-desk-video')).toHaveCount(0);
  await expect(viewer.getByTestId('live-desk-indicator')).toHaveCount(0);
  await expect(sender.getByTestId('live-desk-indicator')).toHaveCount(0);
  await viewer.waitForTimeout(700);
  const settled = await receivedFrames(viewer);
  await viewer.waitForTimeout(2_000);
  expect(await receivedFrames(viewer)).toBe(settled);
}

test('five-page batch: private drafts, selective retake, missing-page recovery and one PDF', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = await device(browser);
  const ada = await device(browser, 'phone');
  const ben = await device(browser);
  const all = [owner, ada, ben];
  const invite = await host(owner, 'OwnerAlice');
  await join(ada, invite, 'AdaGuest');
  await join(ben, invite, 'BenGuest');
  await openStudyInspector(owner.page, 'people');
  await expect(owner.page.locator('[data-testid=friend-link][data-state=connected]')).toHaveCount(2, { timeout: 20_000 });

  // Import five photos into the private tray, then reorder, remove and replace drafts.
  const input = owner.page.getByTestId('page-file-input');
  await input.setInputFiles([1, 2, 3, 4, 5].map(photo));
  const drafts = owner.page.getByTestId('draft-item');
  const labels = () => drafts.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.label));
  await expect(drafts).toHaveCount(5, { timeout: 20_000 });
  await drafts.nth(4).getByTestId('draft-move-up').click();
  expect(await labels()).toEqual(['scan-1.png', 'scan-2.png', 'scan-3.png', 'scan-5.png', 'scan-4.png']);
  await drafts.nth(0).getByTestId('draft-remove').click();
  await expect(drafts).toHaveCount(4);
  await input.setInputFiles(photo(6));
  await owner.page.getByTestId('draft-ink-boost-toggle').click();
  await owner.page.getByTestId('draft-add-to-deck-button').click();
  await expect(drafts).toHaveCount(5);
  await drafts.nth(1).getByTestId('draft-retake').click();
  await input.setInputFiles(photo(7));
  await expect(owner.page.getByTestId('draft-replacing')).toContainText('draft 2');
  await owner.page.getByTestId('draft-add-to-deck-button').click();
  await expect.poll(labels).toEqual(['scan-2.png', 'scan-7.png', 'scan-5.png', 'scan-4.png', 'scan-6.png']);
  await expect(drafts.nth(4)).toContainText('Ink Boost');
  await expectNoOverflow(...all);

  // Nothing has left the owner's browser yet.
  expect((await sentPages(owner.page)).flat()).toEqual([]);
  for (const { page } of [ada, ben]) await expect(page.getByTestId('deck-strip')).toHaveCount(0);

  // Ben's link stalls on the third page. He drops and rejoins, and gets only pages 3 to 5.
  await owner.page.evaluate(() => {
    (window as unknown as ProbeWindow).probe.stall = { link: 1, from: 3 };
  });
  await owner.page.getByTestId('publish-deck-button').click();
  await expect(owner.page.getByTestId('draft-tray')).toHaveCount(0);
  const arrived = async (page: Page) => (await readDeck(page)).filter((p) => p.image).length;
  await expect.poll(() => arrived(ada.page), { timeout: 20_000 }).toBe(5);
  await expect.poll(async () => (await sentPages(owner.page))[1]!.length).toBe(3);
  await expect.poll(() => arrived(ben.page)).toBe(2);
  await ben.page.evaluate(() => (window as unknown as ProbeWindow).probe.socket!.close(4000));
  await expect.poll(() => arrived(ben.page), { timeout: 30_000 }).toBe(5);
  await expect(ben.page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');

  const deck = await readDeck(owner.page);
  const keys = deck.map((p) => `${p.id}_r1`);
  const sent = await sentPages(owner.page);
  expect(sent[0]).toEqual(keys);
  expect(sent[1]).toEqual(keys.slice(0, 3));
  expect(sent[2]).toEqual(keys.slice(2));
  await expect(ben.page.getByTestId('deck-thumb')).toHaveCount(5);

  // Every page has its own ink, and each student browses alone.
  for (let n = 0; n < 5; n += 1) {
    await thumbs(owner.page).nth(n).click();
    await expect(owner.page.getByTestId('deck-position')).toHaveText(`${n + 1}/5`);
    await draw(owner.page);
    await expect(thumbs(owner.page).nth(n)).toHaveAttribute('data-stroke-count', '1');
  }
  await thumbs(ada.page).nth(1).click();
  await ada.page.getByTestId('canvas-zoom-in').click();
  await expect(ada.page.getByTestId('deck-position')).toHaveText('2/5');
  await expect(owner.page.getByTestId('deck-position')).toHaveText('5/5');
  await expect(owner.page.getByTestId('canvas-zoom-readout')).toHaveText('100%');
  await expect(owner.page.getByTestId('follow-presenter-button')).toHaveCount(0);
  await ada.page.getByTestId('toggle-blind-notes-button').click();
  await ada.page.getByTestId('correction-text-input').fill('Second page correction');
  await ada.page.getByTestId('followup-question-input').fill('Try a new sign');
  await ada.page.getByTestId('followup-answer-input').fill('Minus four');

  // Retake the middle page. Only its revision and ink change, and only it is sent.
  await thumbs(owner.page).nth(2).click();
  await owner.page.getByTestId('deck-page-options').click();
  await owner.page.getByTestId('deck-retake-button').click();
  await input.setInputFiles(photo(8));
  await expect(owner.page.getByTestId('draft-share-button')).toHaveText('Replace page 3 for everyone');
  await owner.page.getByTestId('draft-share-button').click();
  const expected = deck.map((p, n) => ({ id: p.id, rev: n === 2 ? 2 : 1, ink: n === 2 ? 0 : 1, image: true }));
  for (const { page } of all) {
    await expect.poll(() => readDeck(page), { timeout: 20_000 }).toEqual(expected);
  }
  const retaken = `${deck[2]!.id}_r2`;
  const afterRetake = await sentPages(owner.page);
  expect(afterRetake[0]).toEqual([...keys, retaken]);
  expect(afterRetake[2]).toEqual([...keys.slice(2), retaken]);
  await expect(ada.page.getByTestId('deck-position')).toHaveText('2/5');
  await expect(ada.page.getByTestId('correction-text-input')).toHaveValue('Second page correction');
  await ada.page.getByTestId('follow-presenter-button').click();
  await expect(ada.page.getByTestId('deck-position')).toHaveText('3/5');
  await expectNoOverflow(...all);

  // One PDF, built and opened without a network, in deck order and without private data.
  await ben.page.context().setOffline(true);
  await ben.page.getByTestId('utility-export-pdf-button').click();
  await expect(ben.page.getByTestId('pdf-page-count')).toContainText('7 pages', { timeout: 20_000 });
  const download = ben.page.waitForEvent('download');
  await ben.page.getByTestId('download-pdf-button').click();
  const bytes = await fs.readFile((await (await download).path())!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(7);
  const sheets = pdf.getPages().map((sheet) => {
    const contents = sheet.node.normalizedEntries().Contents!;
    let text = '';
    for (let i = 0; i < contents.size(); i += 1) {
      const stream = contents.lookup(i);
      if (!(stream instanceof PDFRawStream)) continue;
      const ops = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
      for (const [, hex] of ops.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) text += `${Buffer.from(hex!, 'hex')}\n`;
    }
    return text;
  });
  for (let n = 0; n < 5; n += 1) expect(sheets[n]).toContain(`Page ${n + 1} of 5`);
  expect(sheets[1]).toContain('Second page correction');
  expect(sheets[5]).toContain('Try a new sign');
  expect(sheets[5]).not.toContain('Minus four');
  expect(sheets[6]).toContain('Minus four');
  const [, code, secret] = /\/room\/([^#]+)#(.+)$/.exec(invite)!;
  const everything = sheets.join('\n') + bytes.toString('latin1');
  for (const leak of ['OwnerAlice', 'AdaGuest', 'BenGuest', code!, secret!, '/room/', 'scan-', 'Exif']) {
    expect(everything.includes(leak), `PDF contains ${leak}`).toBe(false);
  }
  await ben.page.context().setOffline(false);

  expectCleanSignaling(all);
  for (const { errors } of all) expect(errors).toEqual([]);
});

test('live desk: explicit start, and every way out stops all video', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = await device(browser);
  const ada = await device(browser);
  const phone = await device(browser, 'phone');
  const all = [owner, ada, phone];
  const phoneView = phone.page.getByTestId('companion-active-view');
  owner.page.on('dialog', (dialog) => void dialog.accept());
  await join(ada, await host(owner, 'OwnerAlice'), 'AdaGuest');
  await pair(owner, phone);
  await uploadAndSharePage(owner.page, {
    name: 'desk-page.png',
    buffer: makeTestPngBuffer({ width: 400, height: 300, seed: 11 }),
  });
  await expect(ada.page.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });

  // Nothing is live until the owner says so.
  await expect(ada.page.getByTestId('live-desk-indicator')).toHaveCount(0);
  expect(await outgoingVideo(owner.page)).toEqual([]);
  expect(await receivedFrames(ada.page)).toBe(0);

  const goLive = async () => {
    await openStudyInspector(owner.page, 'phone');
    await owner.page.getByTestId('start-live-desk-button').click();
    await expectWatching(ada.page);
    await expect(owner.page.getByTestId('live-desk-indicator')).toHaveText('LIVE DESK');
    await expect(phone.page.getByTestId('companion-live-indicator')).toContainText('LIVE DESK');
  };
  const torchOn = async () => {
    await openStudyInspector(owner.page, 'phone');
    await owner.page.getByTestId('remote-torch-toggle').click();
    await expect(phoneView).toHaveAttribute('data-torch-on', 'true');
  };
  const torch = () => phone.page.evaluate(() => (window as unknown as ProbeWindow).probe.torch);

  await goLive();
  const streams = await outgoingVideo(owner.page);
  expect(streams).toHaveLength(1);
  expect(streams[0]!.hint).toBe('detail');
  expect(streams[0]!.maxFramerate).toBeGreaterThanOrEqual(5);
  expect(streams[0]!.maxFramerate).toBeLessThanOrEqual(10);
  await expectNoOverflow(...all);

  // Straight to Sketch Pad.
  await torchOn();
  await owner.page.getByTestId('companion-mode-toggle').click();
  await expectStopped(owner.page, ada.page);
  await expect(phone.page.getByTestId('companion-sketch-badge')).toBeVisible();
  await expect(phoneView).toHaveAttribute('data-video-track-enabled', 'false');
  expect(await torch()).toBe(false);
  await owner.page.getByTestId('companion-mode-toggle').click();
  await expect(phone.page.getByTestId('companion-local-video')).toBeVisible();
  await expect(phone.page.getByTestId('companion-live-indicator')).toHaveCount(0);
  expect(await outgoingVideo(owner.page)).toEqual([]);

  // Stop. The private preview keeps running for the owner only.
  await goLive();
  await torchOn();
  await owner.page.getByTestId('stop-live-desk-button').click();
  await expectStopped(owner.page, ada.page);
  await expect.poll(torch).toBe(false);
  await expect(phone.page.getByTestId('companion-live-indicator')).toHaveCount(0);
  const preview = await receivedFrames(owner.page);
  await expect.poll(() => receivedFrames(owner.page)).toBeGreaterThan(preview);

  // A classmate who drops and rejoins mid-stream sees it again. Nobody else has to restart it.
  await goLive();
  await ada.page.evaluate(() => (window as unknown as ProbeWindow).probe.socket!.close(4000));
  await expect(ada.page.getByTestId('connection-recovery')).toBeVisible({ timeout: 20_000 });
  await expect(ada.page.getByTestId('live-desk-video')).toHaveCount(0);
  await expectWatching(ada.page);
  expect(await outgoingVideo(owner.page)).toHaveLength(1);

  // Close the deck.
  await owner.page.getByTestId('study-stage-tab-deck').click();
  await owner.page.getByTestId('deck-page-options').click();
  await owner.page.getByTestId('deck-close-button').click();
  await expectStopped(owner.page, ada.page);
  await expect(ada.page.getByTestId('deck-strip')).toHaveCount(0);

  // Unpair the phone.
  await goLive();
  await torchOn();
  await owner.page.getByTestId('owner-unpair-button').click();
  await expectStopped(owner.page, ada.page);
  await expect(phone.page.getByTestId('companion-revoked-view')).toBeVisible();
  expect(await torch()).toBe(false);
  expect(await phone.page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.cameras.map((t) => t.readyState))).toEqual(['ended']);

  // One device: a separate consent step, one stream per room, and Stop releases the camera.
  await ada.page.getByTestId('study-stage-tab-livedesk').click();
  await ada.page.getByTestId('use-camera-live-desk-button').click();
  expect(await ada.page.evaluate(() => (window as unknown as ProbeWindow).probe.cameras.length)).toBe(0);
  await ada.page.getByTestId('confirm-camera-live-desk-button').click();
  await expectWatching(owner.page);
  await expect(owner.page.getByTestId('use-camera-live-desk-button')).toHaveCount(0);
  await ada.page.getByTestId('stop-camera-live-desk-button').click();
  await expectStopped(ada.page, owner.page);
  expect(await ada.page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.cameras.map((t) => t.readyState))).toEqual(['ended']);

  for (const { page } of [owner, ada]) {
    await expect(page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
  }
  expectCleanSignaling(all);
  for (const { errors } of all) expect(errors).toEqual([]);
});

test('recovery: denial, backgrounding and reconnects keep pages and never restart a camera or mic', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = await device(browser);
  const ada = await device(browser, 'phone');
  const phone = await device(browser, 'phone');
  const all = [owner, ada, phone];
  await join(ada, await host(owner, 'OwnerAlice'), 'AdaGuest');
  const deny = (page: Page, value: boolean) =>
    page.evaluate((v) => { (window as unknown as ProbeWindow).probe.denyCamera = v; }, value);
  const hide = (page: Page, state: 'hidden' | 'visible') =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);

  // A refused camera explains itself, and the next try works.
  await deny(ada.page, true);
  await ada.page.getByTestId('study-stage-tab-livedesk').click();
  await ada.page.getByTestId('use-camera-live-desk-button').click();
  await ada.page.getByTestId('confirm-camera-live-desk-button').click();
  await expect(ada.page.getByTestId('live-desk-error')).toContainText('Camera permission was denied');
  await deny(ada.page, false);
  await ada.page.getByTestId('confirm-camera-live-desk-button').click();
  await expectWatching(owner.page);
  await hide(ada.page, 'hidden');
  await expectStopped(ada.page, owner.page);
  await hide(ada.page, 'visible');
  await ada.page.getByTestId('study-stage-tab-livedesk').click();
  await expect(ada.page.getByTestId('live-desk-notice')).toContainText('background');
  expect(await outgoingVideo(ada.page)).toEqual([]);

  await openStudyInspector(owner.page, 'phone');
  await owner.page.getByTestId('pair-phone-button').click();
  await phone.page.goto(await copy(owner.page, 'copy-pairing-link'));
  await deny(phone.page, true);
  await phone.page.getByTestId('companion-approve-button').click();
  await expect(phone.page.getByTestId('companion-camera-error')).toContainText('blocked');
  await deny(phone.page, false);
  await phone.page.getByTestId('companion-approve-button').click();
  await expect(owner.page.getByTestId('start-live-desk-button')).toBeEnabled({ timeout: 20_000 });

  // The phone goes into the background and its browser ends the camera.
  await owner.page.getByTestId('start-live-desk-button').click();
  await expectWatching(ada.page);
  await hide(phone.page, 'hidden');
  // The phone cuts its own picture at once. The laptop follows when it hears about it.
  expect(await phone.page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.cameras.some((t) => t.enabled))).toBe(false);
  await expect.poll(() => outgoingVideo(owner.page)).toEqual([]);
  await expectStopped(owner.page, ada.page);
  await expect(owner.page.getByTestId('phone-paused-note')).toBeVisible();
  await phone.page.evaluate(() => (window as unknown as ProbeWindow).probe.cameras.forEach((t) => t.stop()));
  await hide(phone.page, 'visible');
  await expect(phone.page.getByTestId('companion-pause-reason')).toContainText('background');
  await expect(phone.page.getByTestId('companion-status-badge')).toHaveText('Paused');
  await phone.page.getByTestId('companion-pause-button').click();
  await expect(phone.page.getByTestId('companion-status-badge')).toHaveText('Camera');
  const preview = await receivedFrames(owner.page);
  await expect.poll(() => receivedFrames(owner.page), { timeout: 10_000 }).toBeGreaterThan(preview);
  await expect(ada.page.getByTestId('live-desk-indicator')).toHaveCount(0);

  // Two pages with ink, then the owner drops while live, having unmuted and muted again.
  await owner.page.getByTestId('study-stage-tab-deck').click();
  await owner.page.getByTestId('page-file-input').setInputFiles([photo(1), photo(2)]);
  await owner.page.getByTestId('publish-deck-button').click();
  await ada.page.getByTestId('study-stage-tab-deck').click();
  await expect(thumbs(ada.page)).toHaveCount(2, { timeout: 20_000 });
  await expect(ada.page.getByTestId('study-canvas')).toBeVisible();
  await draw(owner.page);
  await expect(thumbs(ada.page).first()).toHaveAttribute('data-stroke-count', '1');
  await owner.page.getByTestId('page-file-input').setInputFiles([photo(3), photo(4)]);
  await expect(owner.page.getByTestId('draft-item')).toHaveCount(2);
  await owner.page.getByTestId('mic-toggle-button').click();
  await expect(owner.page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true');
  await owner.page.getByTestId('mic-toggle-button').click();
  await owner.page.getByTestId('draft-tray-close').click();
  // Read the deck while its strip is on screen. Going live moves the stage to Live Desk.
  const before = await readDeck(owner.page);
  expect(before).toHaveLength(2);
  await openStudyInspector(owner.page, 'phone');
  await owner.page.getByTestId('start-live-desk-button').click();
  await expectWatching(ada.page);
  const sentBefore = (await sentPages(owner.page)).flat().length;
  await owner.page.evaluate(() => (window as unknown as ProbeWindow).probe.socket!.close(4000));
  // The browser reports the drop only once its closing handshake ends or times out.
  await expect(owner.page.getByTestId('connection-recovery')).toContainText('mic stays muted', { timeout: 20_000 });
  expect(await outgoingVideo(owner.page)).toEqual([]);
  // Ink drawn while apart reaches the other student after the link is back.
  await ada.page.getByTestId('study-stage-tab-deck').click();
  await draw(ada.page);
  await expect(owner.page.getByTestId('connection-recovery')).toHaveCount(0, { timeout: 20_000 });
  await openStudyInspector(owner.page, 'people');
  await expect(owner.page.locator('[data-testid=friend-link][data-state=connected]')).toBeVisible({ timeout: 20_000 });
  const expected = before.map((p, n) => ({ ...p, ink: n === 0 ? 2 : 0 }));
  for (const { page } of [owner, ada]) {
    await page.getByTestId('study-stage-tab-deck').click();
    await expect.poll(() => readDeck(page)).toEqual(expected);
  }
  expect((await sentPages(owner.page)).flat()).toHaveLength(sentBefore);
  await owner.page.getByTestId('study-stage-tab-deck').click();
  // The closed tray and its drafts survived the reconnect.
  await owner.page.getByTestId('draft-tray-open').click();
  await expect(owner.page.getByTestId('draft-item')).toHaveCount(2);
  await owner.page.getByTestId('draft-tray-close').click();
  await expect(owner.page.getByTestId('roster-peer-host')).toContainText('OwnerAlice (You)');
  await expect(owner.page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
  expect(await owner.page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.links.flatMap(({ pc }) => pc.getSenders())
      .filter((s) => s.track?.enabled && s.track.readyState === 'live').length)).toBe(0);
  await expect(ada.page.getByTestId('live-desk-indicator')).toHaveCount(0);
  await owner.page.getByTestId('study-stage-tab-livedesk').click();
  await expect(owner.page.getByTestId('live-desk-notice')).toBeVisible();
  // The room ended that pairing, so the phone's camera went off.
  await expect(phone.page.getByTestId('companion-revoked-view')).toBeVisible();
  expect(await phone.page.evaluate(() =>
    (window as unknown as ProbeWindow).probe.cameras.every((t) => t.readyState === 'ended'))).toBe(true);

  await expectNoOverflow(...all);
  expectCleanSignaling(all);
  for (const { errors } of all) expect(errors).toEqual([]);

  // A long outage uses up the automatic retries. Reconnect then restores the same seat.
  await ada.page.context().setOffline(true);
  await ada.page.evaluate(() => (window as unknown as ProbeWindow).probe.socket!.close(4000));
  await expect(ada.page.getByTestId('reconnect-button')).toBeVisible({ timeout: 60_000 });
  await ada.page.context().setOffline(false);
  await ada.page.getByTestId('reconnect-button').click();
  await openStudyInspector(ada.page, 'people');
  await expect(ada.page.locator('[data-testid=friend-link][data-state=connected]')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => readDeck(ada.page)).toEqual(expected);
  await expect(ada.page.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
});
