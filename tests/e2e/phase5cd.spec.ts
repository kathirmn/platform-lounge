import fs from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  makeTestPngBuffer,
  openStudyInspector,
  setProfileName,
  uploadAndSharePage,
} from './helpers/phase9b';

/*
 * Relay flows use mock credentials that point at loopback, so no TURN server is ever contacted.
 * A "blocked" link ignores remote candidates until relay servers are configured on it. The app's
 * request, signaling, setConfiguration and ICE restart are real. The relayed path is simulated:
 * media then flows directly and only the candidate type in getStats() is changed.
 */
const live = Boolean(process.env.E2E_BASE_URL);
const MOCK = 'http://127.0.0.1:8788';
const ONE_GRANT = 'http://127.0.0.1:8789'; // Ceiling of 1 grant, 20-second credentials.

interface Probe {
  copied: string;
  blocked: number[];
  links: { pc: RTCPeerConnection; turnConfigs: number; restarts: number; states: string[] }[];
}
type ProbeWindow = Window & { probe: Probe };

interface Student {
  page: Page;
  turnFrames: { type: string; targetPeerId: string; isRenewal?: boolean; iceServers?: { username: string; credential: string }[] }[];
  requests: { reason: string }[];
  logs: string[];
  errors: string[];
}

test.describe('Phase 5C-5D relay fallback and budget guard', () => {
  const open: Page[] = [];
  test.afterEach(async () => {
    await Promise.all(open.splice(0).map((page) => page.context().close()));
  });

  test.beforeEach(({ browserName }) => {
    test.setTimeout(150_000);
    expect(browserName).toBe('chromium');
  });

  async function student(
    browser: import('@playwright/test').Browser,
    blocked: number[] = [],
    phone = false
  ): Promise<Student> {
    const context = await browser.newContext({
      viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      permissions: phone ? ['camera'] : ['microphone'],
      acceptDownloads: true,
    });
    const page = await context.newPage();
    open.push(page);
    const entry: Student = { page, turnFrames: [], requests: [], logs: [], errors: [] };
    page.on('console', (m) => {
      entry.logs.push(m.text());
      if (m.type() === 'error') entry.errors.push(m.text());
    });
    page.on('pageerror', (e) => entry.errors.push(e.message));
    page.on('websocket', (ws) => {
      ws.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string' && payload.includes('"turn-')) entry.turnFrames.push(JSON.parse(payload));
      });
      ws.on('framesent', ({ payload }) => {
        if (typeof payload === 'string' && payload.includes('"turn-')) entry.requests.push(JSON.parse(payload));
      });
    });
    await page.addInitScript((blockedLinks) => {
      const probe: Probe = { copied: '', blocked: blockedLinks, links: [] };
      (window as unknown as ProbeWindow).probe = probe;
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text: string) => { probe.copied = text; } },
      });
      const hasTurn = (config?: RTCConfiguration) =>
        (config?.iceServers ?? []).some((s) => [s.urls].flat().some((u) => u.startsWith('turn')));
      window.RTCPeerConnection = class extends RTCPeerConnection {
        private readonly index: number;
        private readonly link: Probe['links'][number];
        constructor(config?: RTCConfiguration) {
          super(config);
          this.link = { pc: this, turnConfigs: hasTurn(config) ? 1 : 0, restarts: 0, states: [] };
          this.index = probe.links.push(this.link) - 1;
          this.addEventListener('connectionstatechange', () => this.link.states.push(this.connectionState));
        }
        private get isBlocked() {
          return probe.blocked.includes(this.index) && !hasTurn(this.getConfiguration());
        }
        setConfiguration(config?: RTCConfiguration) {
          if (hasTurn(config)) this.link.turnConfigs++;
          super.setConfiguration(config);
        }
        restartIce() {
          this.link.restarts++;
          super.restartIce();
        }
        async addIceCandidate(candidate?: RTCIceCandidateInit | null) {
          if (!this.isBlocked) await super.addIceCandidate(candidate ?? undefined);
        }
        async setRemoteDescription(d: RTCSessionDescriptionInit) {
          await super.setRemoteDescription(
            this.isBlocked ? { type: d.type, sdp: d.sdp?.replace(/a=candidate:.*\r\n/g, '') } : d
          );
        }
        async getStats() {
          const report = await super.getStats();
          if (!hasTurn(this.getConfiguration())) return report;
          const copy = new Map<string, object>();
          report.forEach((row, id) =>
            copy.set(id, row.type === 'local-candidate' ? { ...row, candidateType: 'relay' } : row)
          );
          return copy as unknown as RTCStatsReport;
        }
      };
    }, blocked);
    return entry;
  }

  const links = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as ProbeWindow).probe.links.map(({ pc, turnConfigs, restarts, states }) => ({
        state: pc.connectionState, turnConfigs, restarts, states,
      }))
    );
  const copy = async (page: Page, button: string) => {
    await page.getByTestId(button).click();
    return page.evaluate(() => (window as unknown as ProbeWindow).probe.copied);
  };
  const friend = (page: Page, name: string) =>
    page.getByTestId('roster-list').locator('li', { hasText: name }).getByTestId('friend-link');
  const connected = (page: Page) =>
    page.locator('[data-testid=friend-link][data-state=connected]');

  async function host(entry: Student, origin: string) {
    await entry.page.goto(origin + '/');
    await setProfileName(entry.page, 'Owner');
    await entry.page.getByTestId('start-room-button').click();
    await expect(entry.page.getByTestId('connection-status')).toHaveText('Connected');
    await openStudyInspector(entry.page, 'people');
    return copy(entry.page, 'live-copy-invite');
  }
  async function join(entry: Student, invite: string, name: string) {
    await entry.page.goto(invite);
    await entry.page.getByTestId('guest-nickname-input').fill(name);
    await entry.page.getByTestId('join-room-button').click();
    await expect(entry.page.getByTestId('connection-status')).toHaveText('Connected');
    await openStudyInspector(entry.page, 'people');
  }
  async function pair(owner: Student, phone: Student) {
    await openStudyInspector(owner.page, 'phone');
    await owner.page.getByTestId('pair-phone-button').click();
    await phone.page.goto(await copy(owner.page, 'copy-pairing-link'));
    await phone.page.getByTestId('companion-approve-button').click();
    await openStudyInspector(owner.page, 'people');
  }

  test('health reports the build and only a non-secret relay flag', async ({ request }) => {
    const body = await (await request.get('/api/health')).json();
    expect(body).toMatchObject({ ok: true, phase: '9B' });
    expect(typeof body.turnConfigured).toBe('boolean');
    expect(Object.keys(body).sort()).toEqual(['buildId', 'ok', 'phase', 'turnConfigured', 'turnProvider']);
  });

  test('direct mesh of four students and a phone never asks for a relay', async ({ browser }) => {
    const origin = live ? process.env.E2E_BASE_URL!.replace(/\/$/, '') : MOCK;
    const everyone = [await student(browser), await student(browser), await student(browser), await student(browser)];
    const phone = await student(browser, [], true);
    const [owner, ...friends] = everyone as [Student, ...Student[]];
    const invite = await host(owner, origin);
    for (const [i, entry] of friends.entries()) await join(entry, invite, 'Friend' + i);
    await pair(owner, phone);
    for (const { page } of everyone) await expect(connected(page)).toHaveCount(3, { timeout: 20_000 });
    await expect(phone.page.getByTestId('companion-link-state')).toHaveText('Live', { timeout: 20_000 });

    // Outlast the eight-second grace window: healthy links must stay quiet.
    await owner.page.waitForTimeout(9000);
    for (const { page, turnFrames, requests, errors } of [...everyone, phone]) {
      expect(requests).toEqual([]);
      expect(turnFrames).toEqual([]);
      expect((await links(page)).every((l) => l.state === 'connected' && l.turnConfigs === 0)).toBe(true);
      await expect(page.locator('[data-route=relayed]')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    }
  });

  test('a blocked student pair and a blocked phone recover alone while other links stay direct', async ({ browser }) => {
    test.skip(live, 'Mock relays exist only on the local test server.');
    // Links are numbered per page in creation order. The phone is the owner's fourth link.
    const owner = await student(browser, [0, 3]);
    const blockedFriend = await student(browser, [0]);
    const others = [await student(browser), await student(browser)];
    const phone = await student(browser, [0], true);
    const invite = await host(owner, MOCK);
    await join(blockedFriend, invite, 'Blocked');
    await join(others[0]!, invite, 'Direct1');
    await join(others[1]!, invite, 'Direct2');

    for (const [page, name] of [[owner.page, 'Blocked'], [blockedFriend.page, 'Owner']] as const) {
      const link = friend(page, name);
      await expect(link).toHaveAttribute('data-state', 'connected', { timeout: 30_000 });
      await expect(link.getByTestId('route-badge')).toHaveText('Relayed', { timeout: 10_000 });
      await expect(link.getByTestId('relay-disclosure')).toHaveText(
        'Encrypted media is passing through a third-party relay because a direct route was blocked.'
      );
      await expect(page.locator('[data-route=relayed]')).toHaveCount(1);
    }
    for (const { page } of [owner, blockedFriend, ...others]) await expect(connected(page)).toHaveCount(3);

    // Exactly one delivery to each end of the pair, naming the other end. Nothing to anyone else.
    for (const { turnFrames } of [owner, blockedFriend]) {
      expect(turnFrames.map((f) => f.type)).toEqual(['turn-credentials']);
    }
    expect(owner.turnFrames[0]!.targetPeerId).not.toBe(blockedFriend.turnFrames[0]!.targetPeerId);
    for (const { turnFrames, requests } of others) {
      expect(turnFrames).toEqual([]);
      expect(requests).toEqual([]);
    }
    const ownerBefore = await links(owner.page);
    expect(ownerBefore.map((l) => l.turnConfigs)).toEqual([1, 0, 0]);
    expect((await links(blockedFriend.page)).map((l) => l.turnConfigs)).toEqual([1, 0, 0]);

    // Same again for the private phone link.
    await pair(owner, phone);
    await openStudyInspector(owner.page, 'phone');
    await expect(phone.page.getByTestId('companion-link-state')).toHaveText('Live', { timeout: 30_000 });
    await expect(owner.page.getByTestId('remote-shutter-button')).toBeEnabled({ timeout: 10_000 });
    for (const area of [phone.page.getByTestId('companion-active-view'), owner.page.getByTestId('owner-companion-preview')]) {
      await expect(area.getByTestId('route-badge')).toHaveText('Relayed', { timeout: 10_000 });
      await expect(area.getByTestId('relay-disclosure')).toBeVisible();
    }
    await openStudyInspector(owner.page, 'people');
    expect(phone.turnFrames.map((f) => f.type)).toEqual(['turn-credentials']);
    expect(owner.turnFrames).toHaveLength(2);
    expect(blockedFriend.turnFrames).toHaveLength(1);

    // Restarts happened only on the two blocked links. The other five never left "connected".
    const ownerLinks = await links(owner.page);
    const friendLinks = await links(blockedFriend.page);
    expect(ownerLinks.map((l) => l.turnConfigs)).toEqual([1, 0, 0, 1]);
    expect(ownerLinks[0]!.restarts + friendLinks[0]!.restarts).toBe(1);
    expect(ownerLinks[3]!.restarts).toBe(1);
    const direct = [
      ...ownerLinks.slice(1, 3),
      ...friendLinks.slice(1),
      ...(await links(others[0]!.page)),
      ...(await links(others[1]!.page)),
    ];
    expect(direct).toHaveLength(10);
    for (const link of direct) {
      expect(link).toMatchObject({ state: 'connected', turnConfigs: 0, restarts: 0 });
      expect(link.states.slice(link.states.indexOf('connected'))).toEqual(['connected']);
    }
    for (const { page, errors } of [owner, blockedFriend, ...others, phone]) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    }
  });

  test('a spent budget warns only the affected pair, keeps pages and leaks nothing', async ({ browser }) => {
    test.skip(live, 'Mock relays exist only on the local test server.');
    const owner = await student(browser, [0, 1]);
    const relayed = await student(browser, [0]);
    const late = await student(browser, [0]);
    const invite = await host(owner, ONE_GRANT);
    await join(relayed, invite, 'Relayed');
    await expect(friend(owner.page, 'Relayed').getByTestId('route-badge')).toHaveText('Relayed', { timeout: 30_000 });
    await uploadAndSharePage(owner.page, {
      name: 'relay-page.png',
      buffer: makeTestPngBuffer({ width: 400, height: 300, seed: 5 }),
    });
    await expect(relayed.page.getByTestId('study-canvas')).toBeVisible({ timeout: 20_000 });

    // Renewal is due at 80% of 20 seconds, but the only grant is spent.
    for (const [page, name] of [[owner.page, 'Relayed'], [relayed.page, 'Owner']] as const) {
      const link = friend(page, name);
      await expect(link.getByTestId('relay-denied')).toContainText('relay allowance for this month is used up', { timeout: 25_000 });
      await expect(link.getByTestId('relay-denied')).toContainText('may drop when its relay expires');
      await expect(link.getByTestId('retry-direct-button')).toBeVisible();
      await expect(link).toHaveAttribute('data-state', 'connected');
      await expect(page.getByTestId('study-canvas')).toBeVisible();
    }
    expect([...owner.requests, ...relayed.requests].some((r) => r.reason === 'relay_renewal')).toBe(true);

    // A new blocked pair cannot get a relay either. Its healthy link and the old ones carry on.
    await join(late, invite, 'Late');
    await expect(friend(late.page, 'Relayed')).toHaveAttribute('data-state', 'connected', { timeout: 20_000 });
    await expect(friend(late.page, 'Owner').getByTestId('relay-denied')).toContainText('used up', { timeout: 20_000 });
    await expect(friend(late.page, 'Relayed').getByTestId('relay-denied')).toHaveCount(0);
    await expect(friend(owner.page, 'Relayed')).toHaveAttribute('data-state', 'connected');
    await expect(owner.page.getByTestId('study-canvas')).toBeVisible();

    // The network improves: Retry direct works without any relay.
    for (const { page } of [owner, late]) {
      await page.evaluate(() => { (window as unknown as ProbeWindow).probe.blocked = []; });
    }
    await friend(late.page, 'Owner').getByTestId('retry-direct-button').click();
    for (const [page, name] of [[late.page, 'Owner'], [owner.page, 'Late']] as const) {
      await expect(friend(page, name)).toHaveAttribute('data-state', 'connected', { timeout: 20_000 });
      await expect(friend(page, name).getByTestId('relay-denied')).toHaveCount(0);
    }
    expect((await links(late.page)).every((l) => l.turnConfigs === 0)).toBe(true);

    // Credentials reach the browser's WebRTC stack and nothing else.
    const secrets = [owner, relayed, late].flatMap(({ turnFrames }) =>
      turnFrames.flatMap((f) => (f.iceServers ?? []).flatMap((s) => [s.username, s.credential]))
    );
    expect(new Set(secrets).size).toBe(2);
    await owner.page.getByTestId('utility-export-pdf-button').click();
    await expect(owner.page.getByTestId('pdf-preview-image')).toBeVisible({ timeout: 15_000 });
    const [download] = await Promise.all([
      owner.page.waitForEvent('download'),
      owner.page.getByTestId('download-pdf-button').click(),
    ]);
    const pdf = (await fs.readFile((await download.path())!)).toString('latin1');
    for (const { page, logs, errors } of [owner, relayed, late]) {
      const storage = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      const visible = [await page.content(), page.url(), storage, pdf, ...logs].join('\n');
      for (const secret of [...secrets, 'mock-user', 'mock-credential']) expect(visible).not.toContain(secret);
      expect(errors).toEqual([]);
    }
  });
});
