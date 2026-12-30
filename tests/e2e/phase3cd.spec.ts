import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { openStudyInspector, setProfileName } from './helpers/phase9b';

function makeValidTestPngBuffer(): Buffer {
  const width = 32;
  const height = 32;
  const raw = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = row + 1 + x * 3;
      raw[px] = 240;
      raw[px + 1] = 242;
      raw[px + 2] = 245;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = (crcTable[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SAMPLE_PNG_BUFFER = makeValidTestPngBuffer();

async function installPhase3cdSpies(page: Page) {
  await page.addInitScript(() => {
    const tracker = {
      copiedTexts: [] as string[],
      wsSentFrames: [] as string[],
    };
    (window as unknown as { __p3cd: typeof tracker }).__p3cd = tracker;

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          tracker.copiedTexts.push(text);
        },
      },
    });

    const origWsSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (
      this: WebSocket,
      data: string | ArrayBufferLike | Blob | ArrayBufferView
    ) {
      if (typeof data === 'string') {
        tracker.wsSentFrames.push(data);
      } else {
        tracker.wsSentFrames.push('<BINARY_FRAME>');
      }
      return origWsSend.call(this, data);
    };
  });
}

test.describe('Phase 3C-3D private capture, EXIF strip, Ink Boost, and single-phone import', () => {
  test('1. Remote Shutter & Phone Gallery Import create private draft on Owner only, then Share publishes to Classmate with zero bytes on signaling', async ({
    browser,
  }) => {
    const ownerContext = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const phoneContext = await browser.newContext({ permissions: ['camera'] });
    const classmateContext = await browser.newContext({ permissions: ['microphone'] });

    const ownerPage = await ownerContext.newPage();
    const phonePage = await phoneContext.newPage();
    const classmatePage = await classmateContext.newPage();

    await installPhase3cdSpies(ownerPage);
    await installPhase3cdSpies(phonePage);
    await installPhase3cdSpies(classmatePage);

    // Owner creates room & Classmate joins
    await ownerPage.goto('/');
    await setProfileName(ownerPage, 'Alice');
    await ownerPage.getByTestId('start-room-button').click();
    await expect(ownerPage.getByTestId('connection-status')).toHaveText('Connected');

    await ownerPage.getByTestId('live-copy-invite').click();
    const inviteUrl =
      (
        await ownerPage.evaluate(
          () => (window as unknown as { __p3cd: { copiedTexts: string[] } }).__p3cd.copiedTexts
        )
      )[0] ?? '';

    await classmatePage.goto(inviteUrl);
    await classmatePage.getByTestId('guest-nickname-input').fill('Bob');
    await classmatePage.getByTestId('join-room-button').click();
    await openStudyInspector(ownerPage, 'people');
    await expect(ownerPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });

    // Owner pairs phone
    await openStudyInspector(ownerPage, 'phone');
    await ownerPage.getByTestId('pair-phone-button').click();
    await ownerPage.getByTestId('copy-pairing-link').click();
    const copiedList = await ownerPage.evaluate(
      () => (window as unknown as { __p3cd: { copiedTexts: string[] } }).__p3cd.copiedTexts
    );
    const pairingUrl = copiedList[copiedList.length - 1] ?? '';

    await phonePage.goto(pairingUrl);
    await phonePage.getByTestId('companion-approve-button').click();
    await expect(ownerPage.getByTestId('remote-shutter-button')).toBeEnabled({ timeout: 20_000 });
    await expect(phonePage.getByTestId('companion-import-button')).toBeEnabled({ timeout: 15_000 });

    // A. Remote Shutter -> Phone runs capture ladder -> Private Draft arrives on Owner ONLY
    await ownerPage.getByTestId('remote-shutter-button').click();
    await expect(ownerPage.getByTestId('private-draft-review')).toBeVisible({ timeout: 20_000 });
    await expect(ownerPage.getByTestId('private-draft-badge')).toContainText(
      'Private draft — classmates cannot see this yet'
    );
    await expect(ownerPage.getByTestId('draft-output-size')).toContainText('EXIF stripped', {
      timeout: 10_000,
    });

    // Classmate MUST see ZERO received pages before Owner approves
    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(0);

    // Owner crops, rotates, toggles Ink Boost + Compare Original, then Shares with room
    await ownerPage.getByTestId('draft-crop-center').click();
    await ownerPage.getByTestId('draft-rotate-button').click();
    await ownerPage.getByTestId('draft-ink-boost-toggle').click();
    await expect(ownerPage.getByTestId('draft-compare-original-toggle')).toBeVisible();
    await ownerPage.getByTestId('draft-compare-original-toggle').click();
    await expect(ownerPage.getByTestId('comparing-original-badge')).toBeVisible();
    await ownerPage.getByTestId('draft-compare-original-toggle').click();

    await expect(ownerPage.getByTestId('draft-share-button')).toBeEnabled({ timeout: 10_000 });
    await ownerPage.getByTestId('draft-share-button').click();

    // Classmate receives 1 verified page & renders StudyCanvas
    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(classmatePage.getByTestId('study-canvas')).toBeVisible({ timeout: 15_000 });

    // B. Paired Phone Gallery Import -> Private Draft on Owner -> Approve -> Classmate gets 2nd page
    await phonePage.getByTestId('companion-import-input').setInputFiles({
      name: 'homework-screenshot.png',
      mimeType: 'image/png',
      buffer: SAMPLE_PNG_BUFFER,
    });

    await expect(ownerPage.getByTestId('private-draft-review')).toBeVisible({ timeout: 15_000 });
    // Classmate still has only 1 page before Owner approves the import
    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(1);

    await expect(ownerPage.getByTestId('draft-share-button')).toBeEnabled({ timeout: 10_000 });
    await ownerPage.getByTestId('draft-share-button').click();
    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(2, {
      timeout: 20_000,
    });

    // C. Verify zero image/transfer bytes ever crossed WebSocket signaling
    for (const p of [ownerPage, phonePage, classmatePage]) {
      const frames = await p.evaluate(
        () => (window as unknown as { __p3cd: { wsSentFrames: string[] } }).__p3cd.wsSentFrames
      );
      for (const frame of frames) {
        expect(frame).not.toBe('<BINARY_FRAME>');
        expect(frame).not.toContain('transfer-manifest');
        expect(frame.length).toBeLessThan(16 * 1024);
      }
    }

    // D. Revoke phone stops tracks and clears preview cleanly
    await phonePage.getByTestId('companion-revoke-button').click();
    await expect(phonePage.getByTestId('companion-revoked-view')).toBeVisible();
    await expect(ownerPage.getByTestId('owner-companion-preview')).toHaveCount(0, {
      timeout: 5_000,
    });

    await classmatePage.getByTestId('leave-room-button').click();
    await ownerPage.getByTestId('leave-room-button').click();
    await classmateContext.close();
    await phoneContext.close();
    await ownerContext.close();
  });

  test('2. Single-phone / no-laptop workflow: Use this phone + Choose photo -> Private Draft Review -> Share with classmate', async ({
    browser,
  }) => {
    const phoneStudentCtx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const classmateCtx = await browser.newContext({ permissions: ['microphone'] });

    const studentPage = await phoneStudentCtx.newPage();
    const classmatePage = await classmateCtx.newPage();

    await installPhase3cdSpies(studentPage);
    await installPhase3cdSpies(classmatePage);

    await studentPage.goto('/');
    await setProfileName(studentPage, 'Maya');
    await studentPage.getByTestId('start-room-button').click();
    await expect(studentPage.getByTestId('connection-status')).toHaveText('Connected');

    await studentPage.getByTestId('live-copy-invite').click();
    await expect(studentPage.getByTestId('live-copy-invite')).toHaveText('Invite copied');
    const inviteUrl =
      (
        await studentPage.evaluate(
          () => (window as unknown as { __p3cd: { copiedTexts: string[] } }).__p3cd.copiedTexts
        )
      )[0] ?? '';

    await classmatePage.goto(inviteUrl);
    await classmatePage.getByTestId('guest-nickname-input').fill('Liam');
    await classmatePage.getByTestId('join-room-button').click();
    await openStudyInspector(studentPage, 'people');
    await expect(studentPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });

    // A. "Use this phone" single-device capture
    await studentPage.getByTestId('use-this-phone-button').click();
    await expect(studentPage.getByTestId('single-phone-capture-modal')).toBeVisible();
    await expect(studentPage.getByTestId('single-phone-snap-button')).toBeEnabled({
      timeout: 10_000,
    });
    await studentPage.getByTestId('single-phone-snap-button').click();

    await expect(studentPage.getByTestId('private-draft-review')).toBeVisible({ timeout: 15_000 });
    await expect(studentPage.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
    await studentPage.getByTestId('draft-ink-boost-toggle').click();
    await expect(studentPage.getByTestId('draft-share-button')).toBeEnabled({ timeout: 10_000 });
    await studentPage.getByTestId('draft-share-button').click();

    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(1, {
      timeout: 20_000,
    });

    // B. "Choose photo" direct import -> Private Draft Review -> Share
    await studentPage.getByTestId('page-file-input').setInputFiles({
      name: 'notes-photo.png',
      mimeType: 'image/png',
      buffer: SAMPLE_PNG_BUFFER,
    });
    await expect(studentPage.getByTestId('private-draft-review')).toBeVisible({ timeout: 15_000 });
    await expect(studentPage.getByTestId('draft-share-button')).toBeEnabled({ timeout: 10_000 });
    await studentPage.getByTestId('draft-share-button').click();

    await expect(classmatePage.getByTestId('deck-thumb')).toHaveCount(2, {
      timeout: 20_000,
    });

    await classmatePage.getByTestId('leave-room-button').click();
    await studentPage.getByTestId('leave-room-button').click();
    await classmateCtx.close();
    await phoneStudentCtx.close();
  });
});
