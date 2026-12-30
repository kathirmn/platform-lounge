import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerSignalingMessage } from '@platform-lounge/protocol';
import { BudgetDurableObject, type BudgetStatus } from '../budget/BudgetDurableObject.js';
import type { TurnEnv } from '../turn/provider.js';
import { RoomDurableObject, type RoomEnv } from './RoomDurableObject.js';

class Socket {
  sent: ServerSignalingMessage[] = [];
  closed = false;
  private attachment: unknown = null;
  send(data: string) { this.sent.push(JSON.parse(data) as ServerSignalingMessage); }
  close() { this.closed = true; }
  serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  turn() { return this.sent.filter((m) => m.type.startsWith('turn-')); }
}

function state() {
  const map = new Map<string, unknown>();
  const sockets: Socket[] = [];
  const ctx = {
    storage: {
      get: async (k: string) => structuredClone(map.get(k)),
      put: async (k: string, v: unknown) => void map.set(k, structuredClone(v)),
      deleteAll: async () => map.clear(),
    },
    getWebSockets: () => sockets.filter((s) => !s.closed),
    setWebSocketAutoResponse: () => undefined,
  } as unknown as DurableObjectState;
  return { ctx, map, sockets };
}

const PILOT: TurnEnv = {
  TURN_ENABLED: 'true',
  TURN_PROVIDER_MODE: 'mock',
  TURN_METER_MODE: 'pilot-grant-cap',
};

function world(turnEnv: TurnEnv = PILOT) {
  const budget = new BudgetDurableObject(state().ctx, turnEnv);
  const names: string[] = [];
  const env = {
    ...turnEnv,
    BUDGET: {
      idFromName: (name: string) => { names.push(name); return name; },
      get: () => ({ fetch: (url: string, init: RequestInit) => budget.fetch(new Request(url, init)) }),
    },
  } as unknown as RoomEnv;

  async function openRoom(roomCode: string, guests: number, mode?: string) {
    const { ctx, map, sockets } = state();
    const room = new RoomDurableObject(ctx, env);
    const post = async (path: string, body: object) =>
      (await room.fetch(new Request(`https://room.internal/internal/${path}`, {
        method: 'POST', body: JSON.stringify(body),
      }))).json() as Promise<Record<string, string>>;
    const auth = async (ticket: string, id: string) => {
      const socket = new Socket();
      socket.serializeAttachment({ authenticated: false, roomCode, connectedAt: Date.now() });
      sockets.push(socket);
      const send = (msg: object) =>
        room.webSocketMessage(socket as unknown as WebSocket, JSON.stringify({ v: 1, roomCode, ...msg }));
      await send({ type: 'auth', ticket });
      return { id, socket, send, ask: (targetPeerId: string, reason = 'ice_failed', requestId = crypto.randomUUID()) =>
        send({ type: 'turn-fallback-request', targetPeerId, reason, requestId }) };
    };
    const host = await post('create', { roomCode, nickname: 'Host', mode });
    expect(host.mode).toBe(mode ?? 'study');
    const people = [await auth(host.wsTicket!, host.peerId!)];
    for (let i = 0; i < guests; i++) {
      const guest = await post('session', { inviteSecret: host.inviteSecret, nickname: 'G' + i });
      expect(guest.mode).toBe(mode ?? 'study');
      people.push(await auth(guest.wsTicket!, guest.peerId!));
    }
    const pairPhone = async () => {
      const { pairingSecret } = await post('companion/pair', { sessionToken: host.sessionToken });
      const redeemed = await post('companion/redeem', { pairingSecret });
      const phone = await auth(redeemed.wsTicket!, redeemed.companionPeerId!);
      return { ...phone, pairGen: Number(redeemed.pairGen) };
    };
    return { people, pairPhone, map };
  }
  return { openRoom, budget, names };
}

describe('per-pair TURN fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it.each(['metered', 'turnix'])('gates %s before requesting credentials', async (mode) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    try {
      const { openRoom } = world({ ...PILOT, TURN_PROVIDER_MODE: mode, TURN_MAX_GRANTS_PER_PERIOD: '0',
        TURNIX_API_TOKEN: 'token', METERED_API_KEY: 'secret', METERED_APP_NAME: 'pilot' });
      const { people } = await openRoom('ROOM01', 1);
      await people[0]!.ask(people[1]!.id);
      expect(people[0]!.socket.turn().at(-1)).toMatchObject({ code: 'budget_exhausted' });
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('persists host policy across joins and rejects guest and phone overrides', async () => {
    const { openRoom, budget } = world();
    const { people, pairPhone } = await openRoom('ROOM01', 1);
    const host = people[0]!;
    const guest = people[1]!;
    await host.send({ type: 'relay-policy', policy: 'direct-only' });
    expect(guest.socket.sent.at(-1)).toMatchObject({ policy: 'direct-only' });
    const phone = await pairPhone();
    expect(phone.socket.sent.at(-1)).toMatchObject({ relayPolicy: 'direct-only' });
    for (const user of [guest, phone]) {
      await user.send({ type: 'relay-policy', policy: 'auto' });
      expect(user.socket.sent.at(-1)).toMatchObject({ code: 'host_only' });
      await user.ask(host.id);
      expect(user.socket.turn().at(-1)).toMatchObject({ code: 'direct_only' });
    }
    expect((await budget.status()).grants).toBe(0);
    await host.send({ type: 'relay-policy', policy: 'auto' });
    expect(phone.socket.sent.at(-1)).toMatchObject({ policy: 'auto' });
    await guest.ask(host.id);
    expect((await budget.status()).grants).toBe(1);
  });

  it('issues nothing on join or pairing', async () => {
    const { openRoom, budget } = world();
    const { people, pairPhone } = await openRoom('ROOM01', 3);
    const phone = await pairPhone();
    await phone.send({ type: 'companion-ready', pairGen: phone.pairGen });
    for (const { socket } of [...people, phone]) {
      expect(socket.turn()).toEqual([]);
      expect(JSON.stringify(socket.sent)).not.toMatch(/turns?:|credential/);
    }
    expect((await budget.status()).grants).toBe(0);
  });

  it('serves both ends of one student pair with a single grant, and nobody else', async () => {
    const { openRoom, budget, names } = world();
    const { people, pairPhone, map } = await openRoom('ROOM01', 3);
    const phone = await pairPhone();
    const [host, a, b, c] = people as [typeof phone, typeof phone, typeof phone, typeof phone];
    await Promise.all([a.ask(b.id), b.ask(a.id, 'direct_timeout')]);
    await b.ask(a.id);

    const [forA] = a.socket.turn();
    const [forB] = b.socket.turn();
    expect(a.socket.turn()).toHaveLength(1);
    expect(b.socket.turn()).toHaveLength(1);
    expect(forA).toMatchObject({ type: 'turn-credentials', targetPeerId: b.id, isRenewal: false, ttlSeconds: 7200 });
    expect(forB).toMatchObject({ type: 'turn-credentials', targetPeerId: a.id, isRenewal: false });
    for (const { socket } of [host, c, phone]) expect(socket.turn()).toEqual([]);
    expect((await budget.status()).grants).toBe(1);
    expect(new Set(names)).toEqual(new Set(['global-budget']));
    expect(JSON.stringify([...map.entries()])).not.toContain('mock-credential');
  });

  it('serves the owner and bound phone, and rejects classmates, strangers and revoked phones', async () => {
    const { openRoom, budget } = world();
    const { people, pairPhone } = await openRoom('ROOM01', 1);
    const [host, guest] = people as [(typeof people)[0], (typeof people)[0]];
    const phone = await pairPhone();
    const other = (await openRoom('ROOM02', 0)).people[0]!;

    await guest.ask(phone.id);
    await phone.ask(guest.id);
    await host.ask(other.id);
    await host.ask(host.id);
    for (const { socket } of [guest, phone, host]) {
      expect(socket.turn().length).toBeGreaterThan(0);
      expect(socket.turn().every((m) => m.type === 'turn-denied' && m.code === 'unauthorized')).toBe(true);
    }
    expect(other.socket.turn()).toEqual([]);
    expect((await budget.status()).grants).toBe(0);

    await phone.ask(host.id);
    expect(phone.socket.turn().at(-1)).toMatchObject({ type: 'turn-credentials', targetPeerId: host.id });
    expect(host.socket.turn().at(-1)).toMatchObject({ type: 'turn-credentials', targetPeerId: phone.id });
    expect(guest.socket.turn()).toHaveLength(1);

    await host.send({ type: 'companion-revoke', pairGen: phone.pairGen });
    vi.advanceTimersByTime(60_000);
    await host.ask(phone.id);
    expect(host.socket.turn().at(-1)).toMatchObject({ code: 'unauthorized' });
    // A new generation is a new pair and may ask again.
    const second = await pairPhone();
    expect(second.pairGen).toBeGreaterThan(phone.pairGen);
    await host.ask(second.id);
    expect(second.socket.turn().at(-1)).toMatchObject({ type: 'turn-credentials' });
    expect((await budget.status()).grants).toBe(2);
  });

  it('ignores unauthenticated sockets and direct-only rooms', async () => {
    const { openRoom, budget } = world();
    const { people, map } = await openRoom('ROOM01', 1);
    const [host, guest] = people as [(typeof people)[0], (typeof people)[0]];
    map.set('room:meta', { ...(map.get('room:meta') as object), networkMode: 'direct-only' });
    await host.ask(guest.id);
    expect(host.socket.turn().at(-1)).toMatchObject({ code: 'direct_only' });
    await guest.send({ type: 'leave' });
    await guest.ask(host.id);
    expect(guest.socket.turn()).toEqual([]);
    expect((await budget.status()).grants).toBe(0);
  });

  it('renews an active relay only when due, and counts it', async () => {
    const { openRoom, budget } = world();
    const { people } = await openRoom('ROOM01', 1);
    const [host, guest] = people as [(typeof people)[0], (typeof people)[0]];
    await host.ask(guest.id, 'relay_renewal');
    expect(host.socket.turn().at(-1)).toMatchObject({ code: 'renewal_not_eligible' });
    await host.ask(guest.id);
    vi.advanceTimersByTime(60_000);
    await host.ask(guest.id, 'relay_renewal');
    expect(host.socket.turn().at(-1)).toMatchObject({ code: 'renewal_not_eligible' });
    vi.advanceTimersByTime(0.8 * 7200_000 - 60_000);
    await Promise.all([host.ask(guest.id, 'relay_renewal'), guest.ask(host.id, 'relay_renewal')]);
    for (const { socket } of [host, guest]) {
      expect(socket.turn().at(-1)).toMatchObject({ type: 'turn-credentials', isRenewal: true });
    }
    expect((await budget.status()).grants).toBe(2);
  });

  it('tells only the affected pair when the budget is spent or relays are off', async () => {
    for (const [env, code] of [
      [{ ...PILOT, TURN_MAX_GRANTS_PER_PERIOD: '0' }, 'budget_exhausted'],
      [{ ...PILOT, TURN_ENABLED: 'false' }, 'turn_disabled'],
      [{}, 'turn_unavailable'],
      [{ ...PILOT, TURN_METER_MODE: 'enforced' }, 'meter_unavailable'],
    ] as const) {
      const { people } = await world(env).openRoom('ROOM01', 2);
      const [host, guest, bystander] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0]];
      await host.ask(guest.id);
      expect(host.socket.turn()).toMatchObject([{ type: 'turn-denied', targetPeerId: guest.id, code }]);
      expect(guest.socket.turn()).toMatchObject([{ type: 'turn-denied', targetPeerId: host.id, code }]);
      expect(bystander.socket.turn()).toEqual([]);
      expect(host.socket.closed).toBe(false);
    }
  });

  it('refunds a refused mint and withholds credentials if the pair ended meanwhile', async () => {
    const env = { ...PILOT, TURN_PROVIDER_MODE: undefined, CF_TURN_TOKEN_ID: 'id', CF_TURN_API_TOKEN: 'secret' };
    const { openRoom, budget } = world(env);
    const { people } = await openRoom('ROOM01', 2);
    const [host, guest, third] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0]];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('secret', { status: 403 }));
    await host.ask(guest.id);
    expect(host.socket.turn()).toMatchObject([{ code: 'provider_error' }]);
    expect((await budget.status()).grants).toBe(0);

    fetchSpy.mockImplementation(async () => {
      third.socket.close();
      return new Response(JSON.stringify({
        iceServers: [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'late' }],
      }), { status: 201 });
    });
    await host.ask(third.id);
    expect(JSON.stringify([host, guest, third].map((p) => p.socket.sent))).not.toMatch(/late|secret/);
    expect(((await budget.status()) as BudgetStatus).grants).toBe(1);
    fetchSpy.mockRestore();
  });
});

it('guards host mode changes, excludes social frames and serializes the stage', async () => {
  const { people, pairPhone } = await world().openRoom('ROOM01', 1);
  const host = people[0]!;
  const guest = people[1]!;
  const phone = await pairPhone();
  const change = { type: 'room-mode-set', mode: 'hangout' };
  for (const user of [phone, guest]) {
    await user.send(change);
    expect(user.socket.sent.at(-1)).toMatchObject({ type: 'error', code: 'host_only' });
  }
  await host.send(change);
  expect(phone.socket.closed).toBe(true);
  expect(guest.socket.sent.at(-1)).toMatchObject({ type: 'presence', mode: 'hangout' });
  for (const user of [guest, host]) await user.send({ type: 'stage-set', active: true });
  expect(host.socket.sent.at(-1)).toMatchObject({ presenter: guest.id });
  await host.send({ ...change, mode: 'study' });
  expect(guest.socket.sent.at(-1)).toMatchObject({ mode: 'study', presenter: null });
  for (const type of ['hangout-chat', 'hangout-reaction']) {
    await host.send({ type, text: 'private' });
    expect(host.socket.sent.at(-1)).toMatchObject({ type: 'error' });
  }
  const lounge = await world().openRoom('ROOM02', 1, 'hangout');
  expect(lounge.people[0]!.socket.sent.at(-1)).toMatchObject({ mode: 'hangout' });
});
