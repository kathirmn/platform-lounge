import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PUBLIC_DIR = resolve(__dirname, '../../public');

describe('Phase 7B — PWA manifest, Service Worker & _headers safety', () => {
  it('parses manifest.webmanifest cleanly with self-hosted icons only', () => {
    const raw = readFileSync(resolve(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8');
    const manifest = JSON.parse(raw) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.name).toBe('Platform Lounge');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('/icons/')).toBe(true);
      expect(icon.src).not.toMatch(/^https?:/i);
    }
  });

  it('ensures sw.js explicitly bypasses /api/*, WebSockets, and room/pair URLs', () => {
    const sw = readFileSync(resolve(PUBLIC_DIR, 'sw.js'), 'utf8');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("upgrade')?.toLowerCase() === 'websocket'");
    expect(sw).toContain("url.pathname.startsWith('/room/')");
    expect(sw).toContain("url.pathname.startsWith('/pair/')");
    expect(sw).toContain('caches.delete');
  });

  it('preserves security headers and no-cache rules in public/_headers', () => {
    const headers = readFileSync(resolve(PUBLIC_DIR, '_headers'), 'utf8');
    expect(headers).toContain('Referrer-Policy: no-referrer');
    expect(headers).toContain('X-Content-Type-Options: nosniff');
    expect(headers).toContain('/sw.js');
    expect(headers).toContain('/manifest.webmanifest');
    expect(headers).toContain('/index.html');
    expect(headers).toContain('Cache-Control: no-cache');
  });
});
