import { expect, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * Creates a deterministic valid RGB PNG buffer for real file-input E2E uploads.
 * When `targetBytes` is supplied, creates a high-entropy striped image whose
 * compressed PNG size reaches at least `targetBytes` (capped below 1.9 MiB).
 */
export function makeTestPngBuffer(options?: {
  width?: number;
  height?: number;
  seed?: number;
  targetBytes?: number;
}): Buffer {
  const width = options?.width ?? (options?.targetBytes ? 900 : 320);
  const height = options?.height ?? (options?.targetBytes ? 620 : 240);
  const seed = options?.seed ?? 1;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let state = (seed * 2654435761) >>> 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const px = rowOff + 1 + x * 3;
      if (options?.targetBytes) {
        // Pseudo-random pixels so PNG deflate stays large enough for 1.5 MB transfer tests.
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        raw[px] = (state >>> 24) & 0xff;
        raw[px + 1] = (state >>> 16) & 0xff;
        raw[px + 2] = (state >>> 8) & 0xff;
      } else {
        const stripe = ((x + y + seed * 37) >> 4) & 1;
        raw[px] = stripe ? 245 : 30;
        raw[px + 1] = stripe ? 245 : 80 + ((seed * 41) % 140);
        raw[px + 2] = stripe ? 248 : 160;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: options?.targetBytes ? 1 : 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function setProfileName(page: Page, name: string): Promise<void> {
  await page.getByTestId('profile-button').click();
  const dialog = page.getByTestId('profile-settings');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('profile-display-name').fill(name);
  await dialog.getByTestId('profile-save').click();
  await expect(dialog).toBeHidden();
}

export async function setProfileTheme(
  page: Page,
  theme: 'system' | 'light' | 'dark'
): Promise<void> {
  await page.getByTestId('profile-button').click();
  const dialog = page.getByTestId('profile-settings');
  await expect(dialog).toBeVisible();
  const label = theme[0]!.toUpperCase() + theme.slice(1);
  await dialog.getByRole('button', { name: label, exact: true }).click();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toBeHidden();
}

export async function openStudyInspector(
  page: Page,
  tab: 'phone' | 'people' | 'info'
): Promise<void> {
  const tabBtn = page.getByTestId(`inspector-tab-${tab}`);
  if (await tabBtn.isVisible().catch(() => false)) {
    const selected = await tabBtn.getAttribute('aria-selected');
    if (selected !== 'true') {
      await tabBtn.click();
    }
    return;
  }
  await page.getByTestId('toggle-side-rail').click();
  const target = page.getByTestId(`inspector-tab-${tab}`);
  await expect(target).toBeVisible();
  if ((await target.getAttribute('aria-selected')) !== 'true') {
    await target.click();
  }
  await expect(target).toHaveAttribute('aria-selected', 'true');
}

/** On phones the inspector is a sheet over the dock, so put it away before using the dock. */
export async function closePhoneInspector(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) >= 768) return;
  const close = page.getByRole('button', { name: 'Close inspector' });
  if (await close.isVisible().catch(() => false)) await close.click();
}

export async function uploadAndSharePage(
  page: Page,
  options?: {
    name?: string;
    buffer?: Buffer;
    keepInTray?: boolean;
  }
): Promise<void> {
  const buf = options?.buffer ?? makeTestPngBuffer();
  const input = page.getByTestId('page-file-input');
  await input.setInputFiles({
    name: options?.name ?? 'study-page.png',
    mimeType: 'image/png',
    buffer: buf,
  });
  await expect(page.getByTestId('private-draft-review')).toBeVisible({ timeout: 15_000 });
  if (options?.keepInTray) {
    const addBtn = page.getByTestId('draft-add-to-deck-button');
    await expect(addBtn).toBeEnabled({ timeout: 10_000 });
    await addBtn.click();
  } else {
    const shareBtn = page.getByTestId('draft-share-button');
    await expect(shareBtn).toBeEnabled({ timeout: 10_000 });
    await shareBtn.click();
  }
  await expect(page.getByTestId('private-draft-review')).toBeHidden({ timeout: 15_000 });
}

/**
 * Clicks a Study UtilityBar button that may be in the overflow menu on narrow viewports (<768px).
 */
export async function clickStudyUtilityAction(
  page: Page,
  desktopTestId: string,
  mobileMenuLabel: RegExp
): Promise<void> {
  const desktopBtn = page.getByTestId(desktopTestId);
  if (await desktopBtn.isVisible().catch(() => false)) {
    await desktopBtn.click();
    return;
  }
  await page.getByTestId('utility-more-button').click();
  await page.getByTestId('utility-more-menu').getByRole('menuitem', { name: mobileMenuLabel }).click();
}
