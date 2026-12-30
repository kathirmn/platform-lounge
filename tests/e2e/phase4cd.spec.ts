import fs from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';
import { PDFDocument } from 'pdf-lib';

async function installSpies(page: Page) {
  await page.addInitScript(() => {
    const copied: string[] = [];
    const dcSent: string[] = [];
    const studyInkChannels: RTCDataChannel[] = [];
    (window as unknown as {
      __copiedTexts: string[];
      __dcSentMessages: string[];
      __studyInkChannels: RTCDataChannel[];
    }).__copiedTexts = copied;
    (window as unknown as { __dcSentMessages: string[] }).__dcSentMessages = dcSent;
    (window as unknown as { __studyInkChannels: RTCDataChannel[] }).__studyInkChannels =
      studyInkChannels;

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });

    const origSend = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string | Blob | ArrayBuffer | ArrayBufferView) {
      if (this.label === 'study-ink' && !studyInkChannels.includes(this)) {
        studyInkChannels.push(this);
      }
      if (typeof data === 'string') {
        dcSent.push(data);
      }
      return origSend.call(this, data as never);
    };
  });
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

test.describe('Phase 4C–4D: Blind Pin Zero-Leak Round & Local Offline Revision PDF', () => {
  test('live ink first, Blind Pin zero pre-reveal leak, non-host reveal rejection, host reveal, offline PDF privacy check on both devices, and disconnected guesser Missing answer', async ({
    browser,
  }) => {
    const hostContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const guestContext = await browser.newContext({
      viewport: { width: 1024, height: 720 },
      acceptDownloads: true,
    });

    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    await installSpies(hostPage);
    await installSpies(guestPage);

    const signalingFrames: string[] = [];
    const trackWs = (page: Page) => {
      page.on('websocket', (ws) => {
        ws.on('framesent', (f) => {
          if (typeof f.payload === 'string') signalingFrames.push(f.payload);
        });
        ws.on('framereceived', (f) => {
          if (typeof f.payload === 'string') signalingFrames.push(f.payload);
        });
      });
    };
    trackWs(hostPage);
    trackWs(guestPage);

    // 1. Host creates room & Guest joins.
    await hostPage.goto('/');
    await setProfileName(hostPage, 'HostAliceSecretName');
    await hostPage.getByTestId('start-room-button').click();
    await expect(hostPage.getByTestId('live-room-view')).toBeVisible({ timeout: 15_000 });
    const roomCode = (await hostPage.getByTestId('live-room-code').textContent())?.trim() ?? '';

    await hostPage.getByTestId('live-copy-invite').click();
    await expect(hostPage.getByTestId('live-copy-invite')).toHaveText('Invite copied');
    const inviteUrl = await hostPage.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts[0] ?? ''
    );
    const inviteSecret = inviteUrl.split('#')[1] ?? '';

    await guestPage.goto(inviteUrl);
    await guestPage.getByTestId('guest-nickname-input').fill('GuestBobSecretName');
    await guestPage.getByTestId('join-room-button').click();
    await expect(guestPage.getByTestId('live-room-view')).toBeVisible({ timeout: 15_000 });

    await openStudyInspector(hostPage, 'people');
    await openStudyInspector(guestPage, 'people');
    await expect(hostPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });
    await expect(guestPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });

    // 2. Host shares an approved page -> normal live ink works immediately (no quiz blocking!).
    await uploadAndSharePage(hostPage, {
      name: 'blind-pin-page.png',
      buffer: makeTestPngBuffer({ width: 600, height: 400, seed: 3 }),
    });
    await expect(hostPage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    await expect(guestPage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    await expect(hostPage.getByTestId('study-canvas')).toHaveAttribute('data-ink-locked', 'false');

    await tapCanvasCenter(hostPage, 1, true);
    await expect(guestPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '1', {
      timeout: 10_000,
    });

    // 3. Host opens Blind Pin & Notes sheet and activates Blind Pin -> public ink locks on both screens.
    await hostPage.getByTestId('toggle-blind-notes-button').click();
    await hostPage.getByTestId('start-blind-pin-button').click();
    await expect(hostPage.getByTestId('blind-pin-banner')).toBeVisible();
    await expect(guestPage.getByTestId('blind-pin-banner')).toBeVisible({ timeout: 10_000 });
    await expect(hostPage.getByTestId('study-canvas')).toHaveAttribute('data-ink-locked', 'true');
    await expect(guestPage.getByTestId('study-canvas')).toHaveAttribute('data-ink-locked', 'true');

    // Host places a private pin on the canvas and locks Ready.
    await tapCanvasCenter(hostPage, 2, false);
    await expect(hostPage.getByTestId('blind-local-pin-status')).toContainText('Private pin placed');
    // Public stroke count MUST remain 1 (no public stroke committed during Blind Pin).
    await expect(hostPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '1');
    await hostPage.getByTestId('blind-ready-button').click();

    // Guest types a keyboard-accessible line number + locks Ready.
    await guestPage.getByTestId('blind-line-input').fill('Line 3 private guess');
    await guestPage.getByTestId('blind-ready-button').click();

    // Wait for Host to see Guest as Ready.
    await expect(hostPage.getByTestId('blind-reveal-button')).toBeEnabled({ timeout: 10_000 });

    // 4. PRE-REVEAL ZERO-LEAK ASSERTION: inspect ALL DataChannel and WebSocket frames.
    const hostPreRevealDc = await hostPage.evaluate(
      () => (window as unknown as { __dcSentMessages: string[] }).__dcSentMessages
    );
    const guestPreRevealDc = await guestPage.evaluate(
      () => (window as unknown as { __dcSentMessages: string[] }).__dcSentMessages
    );
    const allPreReveal = [...hostPreRevealDc, ...guestPreRevealDc, ...signalingFrames];
    expect(allPreReveal.some((m) => m.includes('Line 3 private guess'))).toBe(false);
    expect(allPreReveal.some((m) => m.includes('blind-answer'))).toBe(false);
    expect(allPreReveal.some((m) => m.includes('"pin"'))).toBe(false);

    // 5. Attempt forged early reveal from Guest -> MUST be rejected by Host!
    await guestPage.evaluate(() => {
      const chs = (window as unknown as { __studyInkChannels: RTCDataChannel[] })
        .__studyInkChannels;
      const ch = chs[0];
      if (ch && ch.readyState === 'open') {
        ch.send(
          JSON.stringify({
            v: 1,
            type: 'blind-reveal',
            roomEpoch: 'FORGED',
            pageId: 'forged',
            pageRevision: 1,
            roundId: 'rnd_forged',
            hostPeerId: 'peer_forged',
            missingPeerIds: [],
          })
        );
      }
    });
    await hostPage.waitForTimeout(250);
    await expect(hostPage.getByTestId('blind-collecting-view')).toBeVisible();

    // 6. Host clicks Reveal all answers -> both devices display both answers cleanly.
    await hostPage.getByTestId('blind-reveal-button').click();
    await expect(hostPage.getByTestId('blind-revealed-view')).toBeVisible({ timeout: 10_000 });
    await expect(guestPage.getByTestId('blind-revealed-view')).toBeVisible({ timeout: 10_000 });
    await expect(hostPage.getByTestId('blind-revealed-list')).toContainText('Line 3 private guess', {
      timeout: 10_000,
    });
    await expect(guestPage.getByTestId('blind-revealed-list')).toContainText('Line 3 private guess');

    // 7. Record agreed correction, one-sentence why, Group answer, and Page 2 follow-up.
    await hostPage.getByTestId('correction-text-input').fill('Distribute the negative sign in step 2.');
    await hostPage
      .getByTestId('explanation-text-input')
      .fill('Subtracting a negative term becomes addition.');
    await hostPage.getByTestId('resolution-group-answer').click();
    await hostPage.getByTestId('followup-question-input').fill('Simplify -(x - 4).');
    await hostPage.getByTestId('followup-answer-input').fill('-x + 4');

    // Wait for summary sync to Guest.
    await expect(guestPage.getByTestId('correction-text-input')).toHaveValue(
      'Distribute the negative sign in step 2.',
      { timeout: 10_000 }
    );

    // 8. Preview & Save PDF on BOTH Host and Guest (offline check + privacy sanitization check).
    for (const currentPage of [hostPage, guestPage]) {
      await currentPage.getByTestId('utility-export-pdf-button').click();
      await expect(currentPage.getByTestId('pdf-preview-modal')).toBeVisible();
      await expect(currentPage.getByTestId('pdf-preview-image')).toBeVisible({ timeout: 15_000 });
      await expect(currentPage.getByTestId('pdf-page-count')).toContainText('2 pages');
      await expect(currentPage.getByTestId('pdf-privacy-checklist')).toContainText(
        'Excludes names'
      );

      const [download] = await Promise.all([
        currentPage.waitForEvent('download'),
        currentPage.getByTestId('download-pdf-button').click(),
      ]);
      const filePath = await download.path();
      expect(filePath).toBeTruthy();
      const pdfBytes = new Uint8Array(await fs.readFile(filePath!));
      const header = new TextDecoder('latin1').decode(pdfBytes.slice(0, 5));
      expect(header).toBe('%PDF-');
      expect(pdfBytes.byteLength).toBeGreaterThan(500);

      // Parse offline with pdf-lib and verify 2 pages + zero leaked PII/secrets/guesses.
      const parsedPdf = await PDFDocument.load(pdfBytes);
      expect(parsedPdf.getPageCount()).toBe(2);

      const rawPdfText = new TextDecoder('latin1').decode(pdfBytes);
      expect(rawPdfText).not.toContain('HostAliceSecretName');
      expect(rawPdfText).not.toContain('GuestBobSecretName');
      expect(rawPdfText).not.toContain('Line 3 private guess');
      if (roomCode) {
        expect(rawPdfText).not.toContain(roomCode);
      }
      if (inviteSecret) {
        expect(rawPdfText).not.toContain(inviteSecret);
      }

      await currentPage.getByTestId('close-pdf-preview-button').click();
      await expect(currentPage.getByTestId('pdf-preview-modal')).toBeHidden();
    }

    // 9. Disconnected guesser -> Host sees override reveal and explicit "Missing answer".
    await hostPage.getByTestId('blind-end-button').click();
    await hostPage.getByTestId('start-blind-pin-button').click();
    await expect(hostPage.getByTestId('blind-collecting-view')).toBeVisible();

    // Guest disconnects mid-round.
    await guestPage.getByTestId('leave-room-button').click();
    await expect(hostPage.getByTestId('blind-peer-statuses')).toContainText('Disconnected', {
      timeout: 15_000,
    });
    await hostPage.getByTestId('blind-reveal-override-button').click();
    await expect(hostPage.getByTestId('blind-missing-answer')).toBeVisible();
    await expect(hostPage.getByTestId('blind-missing-answer')).toHaveText('Missing answer');

    // 10. Zero Blind Pin or PDF bytes ever crossed WebSocket signaling.
    const forbiddenInWs = signalingFrames.filter(
      (f) =>
        f.includes('blind-round-start') ||
        f.includes('blind-status') ||
        f.includes('blind-reveal') ||
        f.includes('blind-answer') ||
        f.includes('blind-summary-update') ||
        f.includes('%PDF-')
    );
    expect(forbiddenInWs).toEqual([]);

    await hostContext.close();
    await guestContext.close();
  });
});
