import { expect, test, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';

async function installClipboardSpy(page: Page) {
  await page.addInitScript(() => {
    const copied: string[] = [];
    (window as unknown as { __copiedTexts: string[] }).__copiedTexts = copied;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
  });
}

async function drawCenterStroke(page: Page, pointerId = 1) {
  const canvas = page.getByTestId('study-canvas');
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('study-canvas boundingBox unavailable');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await canvas.evaluate(
    (el, { x, y, pid }) => {
      const fire = (type: string, clientX: number, clientY: number) => {
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: pid,
            pointerType: 'touch',
            isPrimary: true,
            clientX,
            clientY,
          })
        );
      };
      fire('pointerdown', x, y);
      fire('pointermove', x + 18, y + 10);
      fire('pointermove', x + 32, y + 16);
      fire('pointerup', x + 32, y + 16);
    },
    { x: cx, y: cy, pid: pointerId }
  );
}

async function performTwoFingerPinch(page: Page) {
  const canvas = page.getByTestId('study-canvas');
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('study-canvas boundingBox unavailable');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await canvas.evaluate(
    (el, { x, y }) => {
      const fire = (type: string, pid: number, clientX: number, clientY: number) => {
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: pid,
            pointerType: 'touch',
            clientX,
            clientY,
          })
        );
      };
      // Start with 1 finger, then land 2nd finger -> cancels any in-progress stroke!
      fire('pointerdown', 10, x - 20, y);
      fire('pointerdown', 11, x + 20, y);
      fire('pointermove', 10, x - 50, y - 10);
      fire('pointermove', 11, x + 50, y - 10);
      fire('pointerup', 10, x - 50, y - 10);
      fire('pointerup', 11, x + 50, y - 10);
    },
    { x: cx, y: cy }
  );
}

function parseFirstPoint(attr: string | null): { x: number; y: number } {
  const parts = (attr ?? '').split(',');
  return { x: Number(parts[0]), y: Number(parts[1]) };
}

test.describe('Phase 4A–4B: Shared Page Ink & Paired Phone Sketch Pad', () => {
  test('independent zoom alignment, phone Sketch Pad mode (camera/torch off, 2-finger pinch, owner relay, undo, rotation), new revision reset, and zero signaling leakage', async ({
    browser,
  }) => {
    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const classmateContext = await browser.newContext({ viewport: { width: 1024, height: 720 } });
    const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });

    const ownerPage = await ownerContext.newPage();
    const classmatePage = await classmateContext.newPage();
    const phonePage = await phoneContext.newPage();

    await installClipboardSpy(ownerPage);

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
    trackWs(ownerPage);
    trackWs(classmatePage);
    trackWs(phonePage);

    // 1. Owner creates room and copies invite link.
    await ownerPage.goto('/');
    await setProfileName(ownerPage, 'OwnerAlice');
    await ownerPage.getByTestId('start-room-button').click();
    await expect(ownerPage.getByTestId('live-room-view')).toBeVisible({ timeout: 15_000 });

    await ownerPage.getByTestId('live-copy-invite').click();
    await expect(ownerPage.getByTestId('live-copy-invite')).toHaveText('Invite copied');
    const inviteUrl = await ownerPage.evaluate(
      () => (window as unknown as { __copiedTexts: string[] }).__copiedTexts[0] ?? ''
    );
    expect(inviteUrl).toContain('/room/');

    // 2. Classmate joins room and waits for peer connection ready.
    await classmatePage.goto(inviteUrl);
    await classmatePage.getByTestId('guest-nickname-input').fill('ClassmateBob');
    await classmatePage.getByTestId('join-room-button').click();
    await expect(classmatePage.getByTestId('live-room-view')).toBeVisible({ timeout: 15_000 });

    await openStudyInspector(ownerPage, 'people');
    await openStudyInspector(classmatePage, 'people');
    await expect(ownerPage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });
    await expect(classmatePage.locator('[data-testid="friend-link"][data-state="connected"]')).toBeVisible({
      timeout: 20_000,
    });
    if ((classmatePage.viewportSize()?.width ?? 1280) < 1040) {
      await classmatePage.getByRole('button', { name: 'Close inspector' }).click();
    }

    // 3. Owner shares an approved page -> both default immediately into live shared ink.
    await uploadAndSharePage(ownerPage, {
      name: 'ink-page-1.png',
      buffer: makeTestPngBuffer({ width: 600, height: 400, seed: 1 }),
    });
    await expect(ownerPage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    await expect(classmatePage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-page-revision', '1');
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-page-revision',
      '1'
    );

    // 4. Independent zoom: Classmate zooms to 200%, Owner stays at 100%.
    await classmatePage.getByTestId('canvas-zoom-in').click();
    await classmatePage.getByTestId('canvas-zoom-in').click();
    await expect(classmatePage.getByTestId('canvas-zoom-readout')).toHaveText('200%');
    await expect(ownerPage.getByTestId('canvas-zoom-readout')).toHaveText('100%');

    // Owner draws at center -> both receive normalized (0.5, 0.5) within tolerance.
    await drawCenterStroke(ownerPage, 1);
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '1');
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-stroke-count',
      '1',
      { timeout: 10_000 }
    );

    const ownerPeerId = await ownerPage
      .getByTestId('study-canvas')
      .getAttribute('data-last-stroke-author');
    expect(ownerPeerId).toBeTruthy();

    const ownerPt1 = parseFirstPoint(
      await ownerPage.getByTestId('study-canvas').getAttribute('data-last-stroke-first-point')
    );
    const classmatePt1 = parseFirstPoint(
      await classmatePage.getByTestId('study-canvas').getAttribute('data-last-stroke-first-point')
    );
    expect(Math.abs(ownerPt1.x - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(ownerPt1.y - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(classmatePt1.x - ownerPt1.x)).toBeLessThan(0.01);
    expect(Math.abs(classmatePt1.y - ownerPt1.y)).toBeLessThan(0.01);

    // Classmate draws at center of their 200%-zoomed viewport -> normalized coords still match (0.5, 0.5)!
    await drawCenterStroke(classmatePage, 2);
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2', {
      timeout: 10_000,
    });
    const classmateCenterOnOwner = parseFirstPoint(
      await ownerPage.getByTestId('study-canvas').getAttribute('data-last-stroke-first-point')
    );
    expect(Math.abs(classmateCenterOnOwner.x - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(classmateCenterOnOwner.y - 0.5)).toBeLessThan(0.03);

    // 5. Pair phone and switch into Phase 4B Sketch Pad Mode.
    await openStudyInspector(ownerPage, 'phone');
    await ownerPage.getByTestId('pair-phone-button').click();
    await expect(ownerPage.getByTestId('companion-qr-card')).toBeVisible({ timeout: 10_000 });
    await ownerPage.getByTestId('copy-pairing-link').click();
    await expect(ownerPage.getByTestId('copy-pairing-link')).toHaveText('Pairing link copied');
    const pairingUrl = await ownerPage.evaluate(() => {
      const list = (window as unknown as { __copiedTexts: string[] }).__copiedTexts;
      return list[list.length - 1] ?? '';
    });
    expect(pairingUrl).toContain('/pair/');

    await phonePage.goto(pairingUrl);
    await expect(phonePage.getByTestId('companion-consent-view')).toBeVisible({ timeout: 15_000 });
    await phonePage.getByTestId('companion-approve-button').click();
    await expect(phonePage.getByTestId('companion-link-state')).toHaveText('Live', {
      timeout: 20_000,
    });
    await expect(ownerPage.getByTestId('companion-mode-toggle')).toBeEnabled({ timeout: 15_000 });

    // Owner switches phone into Sketch Pad Mode.
    await ownerPage.getByTestId('companion-mode-toggle').click();
    await expect(phonePage.getByTestId('companion-sketch-badge')).toBeVisible({ timeout: 15_000 });
    await expect(phonePage.getByTestId('companion-active-view')).toHaveAttribute(
      'data-companion-mode',
      'sketch'
    );
    await expect(phonePage.getByTestId('companion-active-view')).toHaveAttribute(
      'data-video-track-enabled',
      'false'
    );
    await expect(phonePage.getByTestId('companion-active-view')).toHaveAttribute(
      'data-torch-on',
      'false'
    );
    // Phone receives the approved page and existing 2 strokes.
    await expect(phonePage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
    await expect(phonePage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2', {
      timeout: 10_000,
    });

    // 2-finger pinch/pan zooms the phone canvas WITHOUT committing a stray stroke.
    await performTwoFingerPinch(phonePage);
    const zoomedValue = Number(await phonePage.getByTestId('study-canvas').getAttribute('data-zoom'));
    expect(zoomedValue).toBeGreaterThan(1.0);
    await expect(phonePage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2');
    await phonePage.getByTestId('canvas-zoom-reset').click();

    // 1-finger stroke on phone relays strictly under Owner's peerId (zero second room identity).
    await drawCenterStroke(phonePage, 3);
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '3', {
      timeout: 10_000,
    });
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-stroke-count',
      '3',
      { timeout: 10_000 }
    );
    // Classmate sees stroke authored strictly by Owner's peerId and roster stays at 2 peers.
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-last-stroke-author',
      ownerPeerId!
    );
    await openStudyInspector(classmatePage, 'people');
    await expect(classmatePage.getByTestId('roster-list').locator('li')).toHaveCount(2);

    // Undo on phone removes the phone-drawn stroke across Phone, Owner, and Classmate.
    await phonePage.getByTestId('ink-undo-button').click();
    await expect(phonePage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2');
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '2', {
      timeout: 10_000,
    });
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-stroke-count',
      '2',
      { timeout: 10_000 }
    );

    // Rotate phone to landscape (844x390) and draw at center -> normalized coordinates stay locked!
    await phonePage.setViewportSize({ width: 844, height: 390 });
    await phonePage.waitForTimeout(200);
    await drawCenterStroke(phonePage, 4);
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-stroke-count',
      '3',
      { timeout: 10_000 }
    );
    const rotatedPt = parseFirstPoint(
      await classmatePage.getByTestId('study-canvas').getAttribute('data-last-stroke-first-point')
    );
    expect(Math.abs(rotatedPt.x - 0.5)).toBeLessThan(0.04);
    expect(Math.abs(rotatedPt.y - 0.5)).toBeLessThan(0.04);

    // 6. Retake / publish a new page revision -> resets strokes cleanly to 0 on rev 2.
    await ownerPage.getByTestId('deck-page-options').click();
    await ownerPage.getByTestId('deck-retake-button').click();
    await uploadAndSharePage(ownerPage, {
      name: 'ink-page-2.png',
      buffer: makeTestPngBuffer({ width: 600, height: 400, seed: 2 }),
    });
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-page-revision', '2', {
      timeout: 15_000,
    });
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-page-revision',
      '2',
      { timeout: 20_000 }
    );
    await expect(ownerPage.getByTestId('study-canvas')).toHaveAttribute('data-stroke-count', '0');
    await expect(classmatePage.getByTestId('study-canvas')).toHaveAttribute(
      'data-stroke-count',
      '0'
    );

    // 7. Zero ink/pointer messages ever crossed WebSocket signaling.
    const forbiddenInSignaling = signalingFrames.filter(
      (frame) =>
        frame.includes('stroke-commit') ||
        frame.includes('stroke-undo') ||
        frame.includes('pointer-move') ||
        frame.includes('companion-stroke') ||
        frame.includes('page-active')
    );
    expect(forbiddenInSignaling).toEqual([]);

    await ownerContext.close();
    await classmateContext.close();
    await phoneContext.close();
  });
});
