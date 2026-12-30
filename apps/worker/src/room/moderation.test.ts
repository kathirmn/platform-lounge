import { describe, expect, it, vi } from 'vitest';
import type {
  CreateRoomResponse,
  ExchangeSessionResponse,
  ServerSignalingMessage,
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

  public allJson(): ServerSignalingMessage[] {
    return this.sent.map((raw) => JSON.parse(raw) as ServerSignalingMessage);
  }

  public lastJson(): ServerSignalingMessage {
    const raw = this.sent[this.sent.length - 1];
    if (!raw) throw new Error('No messages sent');
    return JSON.parse(raw) as ServerSignalingMessage;
  }
}

function createMockDOState() {
  const storageMap = new Map<string, unknown>();
  const sockets: MockWebSocket[] = [];

  const storage = {
    async get<T>(key: string): Promise<T | undefined> {
      const val = storageMap.get(key);
      return val === undefined ? undefined : (structuredClone(val) as T);
    },
    async put(key: string, value: unknown): Promise<void> {
      storageMap.set(key, structuredClone(value));
    },
    async delete(keys: string | string[]): Promise<boolean | number> {
      if (Array.isArray(keys)) {
        let count = 0;
        for (const k of keys) {
          if (storageMap.delete(k)) count += 1;
        }
        return count;
      }
      return storageMap.delete(keys);
    },
    async list<T>(opts?: { prefix?: string }): Promise<Map<string, T>> {
      const out = new Map<string, T>();
      for (const [k, v] of storageMap.entries()) {
        if (!opts?.prefix || k.startsWith(opts.prefix)) {
          out.set(k, structuredClone(v) as T);
        }
      }
      return out;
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
    addSocket(roomCode: string): MockWebSocket {
      const ws = new MockWebSocket();
      ws.serializeAttachment({ authenticated: false, roomCode, connectedAt: Date.now() });
      sockets.push(ws);
      return ws;
    },
  };
}

describe('Phase 7C — RoomDurableObject moderation & signaling boundary', () => {
  it('enforces host-only room-lock-set, blocks new guests with 403 room_locked, and allows existing peer reconnect', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'LOCK01';
    const post = (path: string, body: object) =>
      room.fetch(
        new Request(`https://room.internal/internal/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );

    const host = (await (await post('create', { roomCode, nickname: 'Host' })).json()) as CreateRoomResponse;
    const guest1 = (await (
      await post('session', { inviteSecret: host.inviteSecret, nickname: 'Guest1' })
    ).json()) as ExchangeSessionResponse;

    const hostWs = addSocket(roomCode);
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: host.wsTicket })
    );
    const guest1Ws = addSocket(roomCode);
    await room.webSocketMessage(
      guest1Ws as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: guest1.wsTicket })
    );

    // Non-host cannot lock room.
    await room.webSocketMessage(
      guest1Ws as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-lock-set', roomCode, locked: true })
    );
    expect(guest1Ws.lastJson()).toMatchObject({
      type: 'error',
      code: 'unauthorized_host_action',
    });

    // Host locks room -> presence broadcasts locked: true.
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-lock-set', roomCode, locked: true })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'presence', locked: true });
    expect(guest1Ws.lastJson()).toMatchObject({ type: 'presence', locked: true });

    // New guest rejected with 403 room_locked.
    const blockedJoin = await post('session', {
      inviteSecret: host.inviteSecret,
      nickname: 'Guest2',
    });
    expect(blockedJoin.status).toBe(403);
    expect(await blockedJoin.json()).toEqual({ error: 'room_locked' });

    // Existing admitted peer can still reconnect with their valid sessionToken.
    const reconnectRes = await post('reconnect', { sessionToken: guest1.sessionToken });
    expect(reconnectRes.status).toBe(200);

    // Host unlocks room -> new guest can now join.
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-lock-set', roomCode, locked: false })
    );
    const allowedJoin = await post('session', {
      inviteSecret: host.inviteSecret,
      nickname: 'Guest2',
    });
    expect(allowedJoin.status).toBe(200);
  });

  it('enforces host-only peer-kick, revokes sessionToken in storage, blocks reconnect, and rejects self-kick', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'KICK01';
    const post = (path: string, body: object) =>
      room.fetch(
        new Request(`https://room.internal/internal/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );

    const host = (await (await post('create', { roomCode, nickname: 'Host' })).json()) as CreateRoomResponse;
    const guest1 = (await (
      await post('session', { inviteSecret: host.inviteSecret, nickname: 'Guest1' })
    ).json()) as ExchangeSessionResponse;

    const hostWs = addSocket(roomCode);
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: host.wsTicket })
    );
    const guest1Ws = addSocket(roomCode);
    await room.webSocketMessage(
      guest1Ws as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: guest1.wsTicket })
    );

    // Non-host cannot kick.
    await room.webSocketMessage(
      guest1Ws as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'peer-kick', roomCode, targetPeerId: host.peerId })
    );
    expect(guest1Ws.lastJson()).toMatchObject({
      type: 'error',
      code: 'unauthorized_host_action',
    });

    // Host cannot self-kick.
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'peer-kick', roomCode, targetPeerId: host.peerId })
    );
    expect(hostWs.lastJson()).toMatchObject({
      type: 'error',
      code: 'invalid_field',
    });

    // Host kicks guest1 -> kicked frame, close 4011, removed from roster, reconnect rejected with 403.
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'peer-kick', roomCode, targetPeerId: guest1.peerId })
    );
    expect(guest1Ws.closed).toBe(true);
    expect(guest1Ws.closeCode).toBe(4011);
    expect(guest1Ws.allJson().some((m) => m.type === 'kicked')).toBe(true);
    expect(room.getRosterSnapshot().map((p) => p.peerId)).toEqual([host.peerId]);

    const reconnectRes = await post('reconnect', { sessionToken: guest1.sessionToken });
    expect(reconnectRes.status).toBe(403);
    expect(await reconnectRes.json()).toEqual({ error: 'invalid_session' });
  });

  it('rejects study-timer and raise-hand payloads on WebSocket signaling', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'PRIV01';
    const post = (path: string, body: object) =>
      room.fetch(
        new Request(`https://room.internal/internal/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );

    const host = (await (await post('create', { roomCode, nickname: 'Host' })).json()) as CreateRoomResponse;
    const hostWs = addSocket(roomCode);
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: host.wsTicket })
    );

    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'study-timer', roomCode, state: {} })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'forbidden_payload' });

    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'raise-hand', roomCode, raised: true })
    );
    expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'forbidden_payload' });
  });
});
