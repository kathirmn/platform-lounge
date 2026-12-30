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
  private attachment: unknown = null;

  public send(data: string): void {
    this.sent.push(data);
  }
  public close(): void {
    this.closed = true;
  }
  public serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  public deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
  public lastJson(): ServerSignalingMessage {
    return JSON.parse(this.sent[this.sent.length - 1]!) as ServerSignalingMessage;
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
        for (const k of keys) if (storageMap.delete(k)) count += 1;
        return count;
      }
      return storageMap.delete(keys);
    },
    async list<T>(opts?: { prefix?: string }): Promise<Map<string, T>> {
      const out = new Map<string, T>();
      for (const [k, v] of storageMap.entries()) {
        if (!opts?.prefix || k.startsWith(opts.prefix)) out.set(k, structuredClone(v) as T);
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

describe('Phase 8A — RoomDurableObject Video Call mode', () => {
  it('creates call rooms, exposes call preview metadata, and enforces host-only 3-mode switching', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'CALL01';
    const post = (path: string, body: object) =>
      room.fetch(
        new Request(`https://room.internal/internal/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );

    const createRes = await post('create', { roomCode, nickname: 'Host', mode: 'call' });
    expect(createRes.status).toBe(201);
    const host = (await createRes.json()) as CreateRoomResponse;
    expect(host.mode).toBe('call');

    const previewRes = await room.fetch(new Request('https://room.internal/internal/mode'));
    expect(await previewRes.json()).toEqual({ mode: 'call' });

    const guestRes = await post('session', { inviteSecret: host.inviteSecret, nickname: 'Guest' });
    const guest = (await guestRes.json()) as ExchangeSessionResponse;
    expect(guest.mode).toBe('call');

    const hostWs = addSocket(roomCode);
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: host.wsTicket })
    );
    const guestWs = addSocket(roomCode);
    await room.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: guest.wsTicket })
    );
    expect(guestWs.lastJson()).toMatchObject({ type: 'presence', mode: 'call' });

    // Non-host cannot switch room mode.
    await room.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-mode-set', roomCode, mode: 'study' })
    );
    expect(guestWs.lastJson()).toMatchObject({ type: 'error', code: 'host_only' });

    // Screen sharing stage-set is allowed in call mode.
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'stage-set', roomCode, active: true })
    );
    expect(hostWs.lastJson()).toMatchObject({
      type: 'presence',
      mode: 'call',
      presenter: host.peerId,
    });

    // Host switches call -> study -> hangout -> call cleanly.
    for (const nextMode of ['study', 'hangout', 'call'] as const) {
      await room.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'room-mode-set', roomCode, mode: nextMode })
      );
      expect(hostWs.lastJson()).toMatchObject({ type: 'presence', mode: nextMode });
    }
  });
});
