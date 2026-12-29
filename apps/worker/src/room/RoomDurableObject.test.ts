import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SIGNALING_FRAME_BYTES,
  PROTOCOL_VERSION,
  ROOM_TTL_MS,
  type CreateRoomResponse,
  type ExchangeSessionResponse,
  type ReconnectSessionResponse,
  type ServerSignalingMessage,
} from '@platform-lounge/protocol';
import { RoomDurableObject } from './RoomDurableObject.js';

class MockWebSocket {
  public readonly sent: string[] = [];
  public closed = false;
  public closeCode?: number;
  public closeReason?: string;
  private attachment: unknown = null;

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }

  public serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  public deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }

  public lastJson(): ServerSignalingMessage {
    const raw = this.sent[this.sent.length - 1];
    if (!raw) {
      throw new Error('No messages sent on socket');
    }
    return JSON.parse(raw) as ServerSignalingMessage;
  }

  public allJson(): ServerSignalingMessage[] {
    return this.sent.map((raw) => JSON.parse(raw) as ServerSignalingMessage);
  }
}

function createMockDurableObjectState() {
  const storageMap = new Map<string, unknown>();
  const sockets: MockWebSocket[] = [];

  const storage = {
    async get<T>(key: string): Promise<T | undefined> {
      const value = storageMap.get(key);
      return value === undefined ? undefined : (structuredClone(value) as T);
    },
    async put(key: string, value: unknown): Promise<void> {
      storageMap.set(key, structuredClone(value));
    },
    async deleteAll(): Promise<void> {
      storageMap.clear();
    },
  };

  const ctx = {
    storage,
    acceptWebSocket(ws: WebSocket) {
      sockets.push(ws as unknown as MockWebSocket);
    },
    getWebSockets(): WebSocket[] {
      return sockets.filter((s) => !s.closed) as unknown as WebSocket[];
    },
    setWebSocketAutoResponse: vi.fn(),
  } as unknown as DurableObjectState;

  return {
    ctx,
    storageMap,
    addSocket(roomCode: string): MockWebSocket {
      const ws = new MockWebSocket();
      ws.serializeAttachment({
        authenticated: false,
        roomCode,
        connectedAt: Date.now(),
      });
      sockets.push(ws);
      return ws;
    },
  };
}

describe('RoomDurableObject', () => {
  it('rejects a fifth student at admission and at socket auth even with a preissued ticket', async () => {
    const { ctx, addSocket } = createMockDurableObjectState();
    const room = new RoomDurableObject(ctx);
    const post = (path: string, body: object) => room.fetch(
      new Request('https://room.internal/internal/' + path, {
        method: 'POST', body: JSON.stringify(body),
      })
    );
    const roomCode = 'MESH01';
    const host = await (await post('create', { roomCode, nickname: 'Host' })).json() as CreateRoomResponse;
    const join = (nickname: string) => post('session', { nickname, inviteSecret: host.inviteSecret });
    const auth = async (ticket: string) => {
      const socket = addSocket(roomCode);
      await room.webSocketMessage(socket as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode, ticket }));
      return socket;
    };
    const first = await auth(host.wsTicket);
    const extra = await (await join('Extra')).json() as ExchangeSessionResponse;
    for (const name of ['Alice', 'Bob', 'Carol']) {
      await auth((await (await join(name)).json() as ExchangeSessionResponse).wsTicket);
    }
    expect(room.getRosterSnapshot()).toHaveLength(4);
    const pair = await post('companion/pair', { sessionToken: host.sessionToken });
    const { pairingSecret } = await pair.json() as { pairingSecret: string };
    const redeemed = await post('companion/redeem', { pairingSecret });
    const phone = await auth((await redeemed.json() as { wsTicket: string }).wsTicket);
    expect(phone.lastJson()).toMatchObject({ type: 'authenticated', role: 'companion' });
    expect(room.getRosterSnapshot()).toHaveLength(4);
    expect((await post('companion/pair', { sessionToken: host.sessionToken })).status).toBe(409);
    const denied = await join('Fifth');
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ error: 'room_full' });
    expect((await auth(extra.wsTicket)).lastJson()).toMatchObject({ code: 'room_full' });
    const replacement = await (await post('reconnect', { sessionToken: host.sessionToken })).json() as ReconnectSessionResponse;
    await auth(replacement.wsTicket);
    expect(first.closed).toBe(true);
    expect(room.getRosterSnapshot()).toHaveLength(4);
  });


  it('mints >= 128-bit invite secret, enforces roles, and rejects ticket replay across hibernation wake', async () => {
    const { ctx, addSocket } = createMockDurableObjectState();
    const roomBeforeWake = new RoomDurableObject(ctx);

    // 1. Create room (Host)
    const createRes = await roomBeforeWake.fetch(
      new Request('https://room.internal/internal/create', {
        method: 'POST',
        body: JSON.stringify({ roomCode: 'AB12CD', nickname: 'Alice' }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CreateRoomResponse;
    expect(created.roomCode).toBe('AB12CD');
    expect(created.role).toBe('host');
    // 24 random bytes -> 32 base64url chars (192 bits >= 128 bits)
    expect(created.inviteSecret.length).toBeGreaterThanOrEqual(22);

    // 2. Guest exchanges valid invite secret
    const badGuestRes = await roomBeforeWake.fetch(
      new Request('https://room.internal/internal/session', {
        method: 'POST',
        body: JSON.stringify({ inviteSecret: 'wrong-secret-value-12345', nickname: 'Eve' }),
      })
    );
    expect(badGuestRes.status).toBe(403);

    const guestRes = await roomBeforeWake.fetch(
      new Request('https://room.internal/internal/session', {
        method: 'POST',
        body: JSON.stringify({ inviteSecret: created.inviteSecret, nickname: 'Bob' }),
      })
    );
    expect(guestRes.status).toBe(200);
    const guest = (await guestRes.json()) as ExchangeSessionResponse;
    expect(guest.role).toBe('participant');

    // 3. Authenticate both sockets
    const hostWs = addSocket('AB12CD');
    const guestWs = addSocket('AB12CD');

    await roomBeforeWake.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'auth',
        roomCode: 'AB12CD',
        ticket: created.wsTicket,
      })
    );
    await roomBeforeWake.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'auth',
        roomCode: 'AB12CD',
        ticket: guest.wsTicket,
      })
    );

    expect(roomBeforeWake.getRosterSnapshot()).toHaveLength(2);
    const idBeforeWake = roomBeforeWake.getInstanceId();

    // 4. Simulate Durable Object hibernation & cold wake (fresh instance, same ctx + storage + sockets)
    const roomAfterWake = new RoomDurableObject(ctx);
    const idAfterWake = roomAfterWake.getInstanceId();
    expect(idAfterWake).not.toBe(idBeforeWake);

    // Roster & roles restored from ws.deserializeAttachment()
    const restoredRoster = roomAfterWake.getRosterSnapshot();
    expect(restoredRoster).toHaveLength(2);
    expect(restoredRoster.find((p) => p.peerId === created.peerId)?.role).toBe('host');
    expect(restoredRoster.find((p) => p.peerId === guest.peerId)?.role).toBe('participant');

    // Wake probe returns new doInstanceId and active roster count
    await roomAfterWake.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: PROTOCOL_VERSION, type: 'wake-probe', roomCode: 'AB12CD' })
    );
    expect(hostWs.lastJson()).toEqual({
      v: 1,
      type: 'wake-ack',
      roomCode: 'AB12CD',
      doInstanceId: idAfterWake,
      rosterCount: 2,
    });

    // Consumed ticket replay MUST still be rejected after wake (persisted in DO storage)
    const replayWs = addSocket('AB12CD');
    await roomAfterWake.webSocketMessage(
      replayWs as unknown as WebSocket,
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'auth',
        roomCode: 'AB12CD',
        ticket: guest.wsTicket,
      })
    );
    expect(replayWs.lastJson()).toMatchObject({ type: 'error', code: 'invalid_ticket' });
    expect(replayWs.closed).toBe(true);

    // Signaling forwarding still works after wake and binds `from` from attachment
    await roomAfterWake.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'offer',
        roomCode: 'AB12CD',
        to: guest.peerId,
        sdp: 'v=0\r\ns=synthetic-offer\r\n',
      })
    );
    expect(guestWs.lastJson()).toEqual({
      v: 1,
      type: 'offer',
      roomCode: 'AB12CD',
      from: created.peerId,
      to: guest.peerId,
      sdp: 'v=0\r\ns=synthetic-offer\r\n',
    });
  });

  it('rejects binary frames, oversized frames, forbidden snapshot payloads, spoofed senders, and wrong room IDs without echoing content', async () => {
    const { ctx, addSocket } = createMockDurableObjectState();
    const room = new RoomDurableObject(ctx);

    const createRes = await room.fetch(
      new Request('https://room.internal/internal/create', {
        method: 'POST',
        body: JSON.stringify({ roomCode: 'TEST99', nickname: 'Host' }),
      })
    );
    const created = (await createRes.json()) as CreateRoomResponse;
    const hostWs = addSocket('TEST99');
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode: 'TEST99', ticket: created.wsTicket })
    );

    // Binary frame
    await room.webSocketMessage(hostWs as unknown as WebSocket, new ArrayBuffer(32));
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'binary_not_allowed' });

    // Oversized frame
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        v: 1,
        type: 'offer',
        roomCode: 'TEST99',
        to: 'peer_someone1',
        sdp: 'x'.repeat(MAX_SIGNALING_FRAME_BYTES + 10),
      })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'frame_too_large' });

    // Forbidden snapshot payload must NOT echo canary content
    const canary = 'TOP_SECRET_STUDY_IMAGE_DATA_DO_NOT_ECHO';
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'snapshot', roomCode: 'TEST99', data: canary })
    );
    const snapshotErr = hostWs.lastJson();
    expect(snapshotErr).toMatchObject({ type: 'error', code: 'forbidden_payload' });
    expect(JSON.stringify(snapshotErr)).not.toContain(canary);

    // Spoofed sender
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        v: 1,
        type: 'offer',
        roomCode: 'TEST99',
        from: 'peer_spoofed1',
        to: 'peer_someone1',
        sdp: 'v=0',
      })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'spoofed_sender' });

    // Wrong room ID
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'wake-probe', roomCode: 'OTHER1' })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'wrong_room' });

    // Non-existent / cross-room target peer
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        v: 1,
        type: 'offer',
        roomCode: 'TEST99',
        to: 'peer_not_in_room',
        sdp: 'v=0',
      })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'peer_not_found' });
  });

  it('supports reconnect ticket issuance and clears storage on expiry', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-29T12:00:00Z'));
      const { ctx, storageMap, addSocket } = createMockDurableObjectState();
      const room = new RoomDurableObject(ctx);

      const createRes = await room.fetch(
        new Request('https://room.internal/internal/create', {
          method: 'POST',
          body: JSON.stringify({ roomCode: 'RECN01', nickname: 'Alice' }),
        })
      );
      const created = (await createRes.json()) as CreateRoomResponse;

      // Security audit: plain peerId, short guesses, or forged tokens MUST be rejected with 403
      const peerIdAttempt = await room.fetch(
        new Request('https://room.internal/internal/reconnect', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: created.peerId }),
        })
      );
      expect(peerIdAttempt.status).toBe(403);

      const missingTokenAttempt = await room.fetch(
        new Request('https://room.internal/internal/reconnect', {
          method: 'POST',
          body: JSON.stringify({ peerId: created.peerId }),
        })
      );
      expect(missingTokenAttempt.status).toBe(403);

      const forgedTokenAttempt = await room.fetch(
        new Request('https://room.internal/internal/reconnect', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: 'forged_token_value_1234567890abcdef' }),
        })
      );
      expect(forgedTokenAttempt.status).toBe(403);

      // Reconnect issues a new single-use ticket preserving peerId and host role
      const reconnectRes = await room.fetch(
        new Request('https://room.internal/internal/reconnect', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: created.sessionToken }),
        })
      );
      expect(reconnectRes.status).toBe(200);
      const reconnected = (await reconnectRes.json()) as ReconnectSessionResponse;
      expect(reconnected.peerId).toBe(created.peerId);
      expect(reconnected.role).toBe('host');
      expect(reconnected.wsTicket).not.toBe(created.wsTicket);

      const ws = addSocket('RECN01');
      await room.webSocketMessage(
        ws as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode: 'RECN01', ticket: reconnected.wsTicket })
      );
      expect(ws.allJson().some((m) => m.type === 'authenticated' && m.role === 'host')).toBe(true);

      // Advance past room expiry and send traffic -> room expires and deletes all storage
      vi.advanceTimersByTime(ROOM_TTL_MS + 1000);
      await room.webSocketMessage(
        ws as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'wake-probe', roomCode: 'RECN01' })
      );
      expect(ws.closed).toBe(true);
      expect(storageMap.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces single-use 5-min QR pairing, replay rejection across wake, 1-companion cap, owner-only boundary, and pairGen revocation', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-29T14:00:00Z'));
      const { ctx, addSocket } = createMockDurableObjectState();
      const room = new RoomDurableObject(ctx);

      // Host + Classmate join
      const hostCreate = await room.fetch(
        new Request('https://room.internal/internal/create', {
          method: 'POST',
          body: JSON.stringify({ roomCode: 'PAIR01', nickname: 'Alice' }),
        })
      );
      const host = (await hostCreate.json()) as CreateRoomResponse;
      const hostWs = addSocket('PAIR01');
      await room.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode: 'PAIR01', ticket: host.wsTicket })
      );

      const guestEx = await room.fetch(
        new Request('https://room.internal/internal/session', {
          method: 'POST',
          body: JSON.stringify({ inviteSecret: host.inviteSecret, nickname: 'Bob' }),
        })
      );
      const guest = (await guestEx.json()) as ExchangeSessionResponse;
      const guestWs = addSocket('PAIR01');
      await room.webSocketMessage(
        guestWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode: 'PAIR01', ticket: guest.wsTicket })
      );

      // 1. Issue expired QR test (5-minute TTL)
      const expPairRes = await room.fetch(
        new Request('https://room.internal/internal/companion/pair', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: host.sessionToken }),
        })
      );
      expect(expPairRes.status).toBe(201);
      const expPair = (await expPairRes.json()) as { pairingSecret: string; pairGen: number };

      vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
      const expiredRedeem = await room.fetch(
        new Request('https://room.internal/internal/companion/redeem', {
          method: 'POST',
          body: JSON.stringify({ pairingSecret: expPair.pairingSecret }),
        })
      );
      expect(expiredRedeem.status).toBe(403);

      // 2. Issue fresh QR and redeem atomically
      const pairRes = await room.fetch(
        new Request('https://room.internal/internal/companion/pair', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: host.sessionToken }),
        })
      );
      expect(pairRes.status).toBe(201);
      const pair = (await pairRes.json()) as { pairingSecret: string; pairGen: number };

      const redeemRes = await room.fetch(
        new Request('https://room.internal/internal/companion/redeem', {
          method: 'POST',
          body: JSON.stringify({ pairingSecret: pair.pairingSecret }),
        })
      );
      expect(redeemRes.status).toBe(200);
      const redeemed = (await redeemRes.json()) as {
        companionPeerId: string;
        ownerPeerId: string;
        pairGen: number;
        wsTicket: string;
      };
      expect(redeemed.ownerPeerId).toBe(host.peerId);

      // 3. Replayed QR MUST fail even after simulated DO hibernation wake
      const roomAfterWake = new RoomDurableObject(ctx);
      const replayRedeem = await roomAfterWake.fetch(
        new Request('https://room.internal/internal/companion/redeem', {
          method: 'POST',
          body: JSON.stringify({ pairingSecret: pair.pairingSecret }),
        })
      );
      expect(replayRedeem.status).toBe(403);

      // 4. Authenticate companion -> only owner gets companion-paired; student roster stays 2
      const compWs = addSocket('PAIR01');
      await roomAfterWake.webSocketMessage(
        compWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode: 'PAIR01', ticket: redeemed.wsTicket })
      );
      expect(roomAfterWake.getRosterSnapshot()).toHaveLength(2);
      const ready = JSON.stringify({
        v: 1, type: 'companion-ready', roomCode: 'PAIR01', pairGen: redeemed.pairGen,
      });
      await roomAfterWake.webSocketMessage(guestWs as unknown as WebSocket, ready);
      expect(hostWs.allJson().some((m) => m.type === 'companion-paired')).toBe(false);
      await roomAfterWake.webSocketMessage(compWs as unknown as WebSocket, ready);
      expect(hostWs.lastJson()).toMatchObject({
        type: 'companion-paired',
        companionPeerId: redeemed.companionPeerId,
        pairGen: redeemed.pairGen,
      });
      expect(guestWs.allJson().some((m) => m.type === 'companion-paired')).toBe(false);

      // 5. 1-companion-per-room cap enforced
      const secondPairAttempt = await roomAfterWake.fetch(
        new Request('https://room.internal/internal/companion/pair', {
          method: 'POST',
          body: JSON.stringify({ sessionToken: guest.sessionToken }),
        })
      );
      expect(secondPairAttempt.status).toBe(409);

      // 6. Non-owner classmate attempting to signal or revoke companion is rejected
      await roomAfterWake.webSocketMessage(
        guestWs as unknown as WebSocket,
        JSON.stringify({
          v: 1,
          type: 'offer',
          roomCode: 'PAIR01',
          to: redeemed.companionPeerId,
          sdp: 'v=0\r\ns=hijack\r\n',
        })
      );
      expect(guestWs.lastJson()).toMatchObject({
        type: 'error',
        code: 'unauthorized_companion_target',
      });

      await roomAfterWake.webSocketMessage(
        guestWs as unknown as WebSocket,
        JSON.stringify({
          v: 1,
          type: 'companion-revoke',
          roomCode: 'PAIR01',
          pairGen: redeemed.pairGen,
        })
      );
      expect(guestWs.lastJson()).toMatchObject({
        type: 'error',
        code: 'unauthorized_companion_target',
      });

      // 7. Owner revokes companion -> closes companion socket and notifies owner
      await roomAfterWake.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({
          v: 1,
          type: 'companion-revoke',
          roomCode: 'PAIR01',
          pairGen: redeemed.pairGen,
        })
      );
      expect(compWs.closed).toBe(true);
      expect(hostWs.lastJson()).toMatchObject({
        type: 'companion-revoked',
        pairGen: redeemed.pairGen,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
