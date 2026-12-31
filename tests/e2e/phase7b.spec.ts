import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { openStudyInspector, setProfileName } from './helpers/phase9b';
import { PDFDocument } from 'pdf-lib';

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function makeSyntheticPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = row + 1 + x * 3;
      raw[idx] = rgb[0];
      raw[idx + 1] = rgb[1];
      raw[idx + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function copyInviteFromRoom(page: Page): Promise<string> {
  await page.getByTestId('live-copy-invite').click();
  await expect(page.getByTestId('live-copy-invite')).toHaveText('Invite copied');
  return page.evaluate(() => (window as unknown as { __copiedText?: string }).__copiedText ?? '');
}

test.describe('Phase 7B — Offline Study Vault, Installable PWA & Keyboard Shortcuts', () => {
  test('manifest & health endpoints return valid Phase 9B metadata', async ({ request }) => {
    const healthRes = await request.get('/api/health');
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, phase: '9B', buildId: 'phase9b-20261231-02' });

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as {
      name: string;
      display: string;
      icons: Array<{ src: string }>;
    };
    expect(manifest.name).toBe('Platform Lounge');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('/icons/')).toBe(true);
    }
  });

  test('saves sanitized 2-page deck to IndexedDB, opens & exports PDF offline, wipes cleanly, and honors keyboard shortcuts', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    const hostContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const guestContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });

    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    const hostErrors: string[] = [];
    const guestErrors: string[] = [];
    let allowOfflineNetworkErrors = false;

    hostPage.on('console', (msg) => {
      if (msg.type() === 'error' && !allowOfflineNetworkErrors) {
        hostErrors.push(msg.text());
      }
    });
    hostPage.on('pageerror', (err) => {
      if (!allowOfflineNetworkErrors) hostErrors.push(err.message);
    });
    guestPage.on('console', (msg) => {
      if (msg.type() === 'error') guestErrors.push(msg.text());
    });
    guestPage.on('pageerror', (err) => guestErrors.push(err.message));

    await hostPage.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            (window as unknown as { __copiedText?: string }).__copiedText = text;
          },
        },
        configurable: true,
      });
    });

    try {
      // 1. Host creates room & sets Direct-only policy so zero metered TURN grants are used.
      await hostPage.goto('/');
      expect(
        await hostPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);

      await setProfileName(hostPage, 'HostVaultSecret');
      await hostPage.getByTestId('start-room-button').click();
      await expect(hostPage.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await openStudyInspector(hostPage, 'info');
      await hostPage.getByTestId('relay-policy').selectOption('direct-only');

      const roomCode = (await hostPage.getByTestId('live-room-code').textContent())?.trim() ?? '';
      const inviteUrl = await copyInviteFromRoom(hostPage);
      const inviteSecret = new URL(inviteUrl).hash.slice(1);
      expect(inviteSecret.length).toBeGreaterThanOrEqual(16);

      // 2. Guest joins at 390x844 mobile viewport.
      await guestPage.goto(inviteUrl);
      expect(
        await guestPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);
      await guestPage.getByTestId('guest-nickname-input').fill('GuestVaultSecret');
      await guestPage.getByTestId('join-room-button').click();
      await expect(guestPage.getByTestId('connection-status')).toHaveText('Connected', {
        timeout: 15_000,
      });
      await openStudyInspector(hostPage, 'people');
      await expect(
        hostPage.locator('[data-testid="friend-link"][data-state="connected"]')
      ).toHaveCount(1, { timeout: 20_000 });

      // 3. Host uploads & publishes a 2-page study deck.
      const png1 = makeSyntheticPng(320, 240, [240, 244, 248]);
      const png2 = makeSyntheticPng(320, 240, [252, 245, 232]);
      await hostPage.getByTestId('page-file-input').setInputFiles([
        { name: 'page1.png', mimeType: 'image/png', buffer: png1 },
        { name: 'page2.png', mimeType: 'image/png', buffer: png2 },
      ]);
      await expect(hostPage.getByTestId('publish-deck-button')).toBeVisible({ timeout: 15_000 });
      await hostPage.getByTestId('publish-deck-button').click();

      await expect(hostPage.getByTestId('study-canvas')).toBeVisible({ timeout: 15_000 });
      await expect(guestPage.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });
      await expect(hostPage.getByTestId('save-deck-vault-button')).toBeEnabled();

      // 4. Draw a live ink stroke on Page 1.
      const canvas = hostPage.getByTestId('study-canvas');
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await hostPage.mouse.move(box!.x + box!.width * 0.3, box!.y + box!.height * 0.35);
      await hostPage.mouse.down();
      await hostPage.mouse.move(box!.x + box!.width * 0.65, box!.y + box!.height * 0.6, {
        steps: 6,
      });
      await hostPage.mouse.up();
      await expect(hostPage.getByTestId('study-canvas-stroke-count')).toContainText('1 stroke');

      // 5. Verify keyboard shortcuts (M, 1/2/3, ArrowRight, ArrowLeft) & input-focus safety.
      await hostPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await hostPage.keyboard.press('1');
      await expect(hostPage.getByTestId('tool-pointer')).toHaveAttribute('aria-pressed', 'true');
      await hostPage.keyboard.press('3');
      await expect(hostPage.getByTestId('tool-highlighter')).toHaveAttribute('aria-pressed', 'true');
      await hostPage.keyboard.press('2');
      await expect(hostPage.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');

      // Toggle mic with M (starts muted -> unmuted -> muted).
      await expect(hostPage.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');
      await hostPage.keyboard.press('m');
      await expect(hostPage.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'true', {
        timeout: 10_000,
      });
      await hostPage.keyboard.press('m');
      await expect(hostPage.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');

      // Step to Page 2 with ArrowRight, then back to Page 1 with ArrowLeft.
      await hostPage.keyboard.press('ArrowRight');
      await expect(hostPage.getByTestId('study-canvas-stroke-count')).toContainText('0 strokes');
      await hostPage.keyboard.press('ArrowLeft');
      await expect(hostPage.getByTestId('study-canvas-stroke-count')).toContainText('1 stroke');

      // Typing inside text inputs MUST NOT trigger shortcuts (M must not unmute mic).
      await hostPage.getByTestId('toggle-blind-notes-button').click();
      const correctionInput = hostPage.getByTestId('correction-text-input');
      await correctionInput.click();
      await correctionInput.pressSequentially('Flip minus sign m123');
      await expect(correctionInput).toHaveValue('Flip minus sign m123');
      await expect(hostPage.getByTestId('mic-toggle-button')).toHaveAttribute('aria-pressed', 'false');

      await hostPage
        .getByTestId('explanation-text-input')
        .fill('Subtracting a negative adds.');
      await hostPage.getByTestId('followup-question-input').fill('What is -(-5)?');
      await hostPage.getByTestId('followup-answer-input').fill('5');

      // Check Keyboard shortcuts dialog via UtilityBar overflow menu.
      await hostPage.getByTestId('utility-more-button').click();
      await hostPage.getByTestId('utility-more-menu').getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
      await expect(hostPage.getByTestId('keyboard-shortcuts-dialog')).toBeVisible();
      await hostPage.getByTestId('keyboard-shortcuts-dialog').getByRole('button', { name: 'Close' }).click();
      await expect(hostPage.getByTestId('keyboard-shortcuts-dialog')).toHaveCount(0);

      // Verify 0px horizontal overflow in active room at desktop + mobile.
      expect(
        await hostPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);
      expect(
        await guestPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBe(0);

      // 6. Save deck to IndexedDB Vault & inspect IndexedDB directly for sanitization.
      await hostPage.getByTestId('save-deck-vault-button').click();
      await expect(hostPage.getByTestId('vault-save-feedback')).toBeVisible({ timeout: 10_000 });

      const storedDump = await hostPage.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('platform-lounge-vault', 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const records = await new Promise<unknown[]>((resolve, reject) => {
          const tx = db.transaction('decks', 'readonly');
          const req = tx.objectStore('decks').getAll();
          req.onsuccess = () => resolve(req.result as unknown[]);
          req.onerror = () => reject(req.error);
        });
        db.close();
        return {
          count: records.length,
          serialized: JSON.stringify(records),
        };
      });

      expect(storedDump.count).toBe(1);
      expect(storedDump.serialized).toContain('"pageCount":2');
      expect(storedDump.serialized).toContain('Flip minus sign m123');
      for (const forbidden of [
        roomCode,
        inviteSecret,
        'HostVaultSecret',
        'GuestVaultSecret',
        'authorPeerId',
        'blindRound',
      ]) {
        expect(storedDump.serialized).not.toContain(forbidden);
      }

      // 7. Leave room -> Landing `/` -> wait for SW + offline chunk warm-up -> Go OFFLINE!
      await guestPage.getByTestId('leave-room-button').click();
      await hostPage.getByTestId('leave-room-button').click();
      await expect(hostPage.getByTestId('landing-view')).toBeVisible();
      await expect(hostPage.getByTestId('vault-deck-item')).toHaveCount(1);

      // Wait briefly for Service Worker activation & lazy chunk warm-up while online.
      await hostPage.waitForTimeout(800);
      expect(hostErrors).toEqual([]);
      expect(guestErrors).toEqual([]);

      // Simulate OFFLINE mode.
      allowOfflineNetworkErrors = true;
      await hostContext.setOffline(true);

      // Open saved 2-page deck completely offline.
      await hostPage.getByTestId('vault-open-deck').click();
      await expect(hostPage.getByTestId('vault-deck-viewer')).toBeVisible({ timeout: 10_000 });
      await expect(hostPage.getByTestId('vault-page-indicator')).toHaveText('Page 1 / 2');
      await expect(hostPage.getByTestId('vault-page-correction')).toContainText(
        'Flip minus sign m123'
      );
      await hostPage.getByTestId('vault-toggle-answer').click();
      await expect(hostPage.getByTestId('vault-followup-answer')).toContainText('5');

      // Flip to Page 2 offline.
      await hostPage.getByTestId('vault-next-page').click();
      await expect(hostPage.getByTestId('vault-page-indicator')).toHaveText('Page 2 / 2');

      // Export offline PDF and verify valid %PDF- binary!
      const [download] = await Promise.all([
        hostPage.waitForEvent('download'),
        hostPage.getByTestId('vault-export-pdf').click(),
      ]);
      const pdfPath = await download.path();
      expect(pdfPath).not.toBeNull();
      const pdfBytes = readFileSync(pdfPath!);
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const parsedPdf = await PDFDocument.load(pdfBytes);
      expect(parsedPdf.getPageCount()).toBeGreaterThanOrEqual(2);

      // 8. Close viewer & Wipe all local data via Profile Settings -> verify 0 decks remain in IndexedDB.
      await hostPage.getByTestId('vault-close-viewer').click();
      hostPage.once('dialog', (dialog) => void dialog.accept());
      await hostPage.getByTestId('profile-button').click();
      await hostPage.getByTestId('profile-settings').getByRole('button', { name: /Wipe all local vault data/i }).click();
      await hostPage.getByTestId('profile-settings').getByRole('button', { name: 'Close settings' }).click();
      await expect(hostPage.getByTestId('vault-empty-state')).toBeVisible();

      const remainingAfterWipe = await hostPage.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('platform-lounge-vault', 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('decks')) {
              req.result.createObjectStore('decks', { keyPath: 'vaultId' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const count = await new Promise<number>((resolve, reject) => {
          const tx = db.transaction('decks', 'readonly');
          const req = tx.objectStore('decks').count();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        db.close();
        return count;
      });
      expect(remainingAfterWipe).toBe(0);
    } finally {
      await hostContext.setOffline(false).catch(() => undefined);
      await hostContext.close();
      await guestContext.close();
    }
  });
});
