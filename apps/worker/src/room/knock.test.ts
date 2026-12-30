import { describe, expect, it, vi } from 'vitest';
import type {
  CreateRoomResponse,
  ExchangeSessionResponse,
  KnockRoomResponse,
  KnockStatusResponse,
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
  public allJson(): ServerSignalingMessage[] {
    return this.sent.map((raw) => JSON.parse(raw) as ServerSignalingMessage);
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

describe('Phase 8B — RoomDurableObject Knock Waiting Room & Watch Boundary', () => {
  it('supports approve (single-use atomic consumption), deny, non-host rejection, and bad token rejection', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'KNCK01';
    const post = (path: string, body: object) =>
      room.fetch(
        new Request(`https://room.internal/internal/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        })
      );

    // Missing room returns 404
    expect((await post('knock', { displayName: 'Early' })).status).toBe(404);

    // Create room & connect host
    const host = (await (await post('create', { roomCode, nickname: 'Host' })).json()) as CreateRoomResponse;
    const hostWs = addSocket(roomCode);
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: host.wsTicket })
    );

    // Guest 1 knocks
    const knockRes = await post('knock', { displayName: 'Alice' });
    expect(knockRes.status).toBe(201);
    const knock = (await knockRes.json()) as KnockRoomResponse;
    expect(knock.knockId).toBeTruthy();
    expect(knock.knockToken.length).toBeGreaterThanOrEqual(16);

    // Host received knock-request
    expect(hostWs.allJson().some((m) => m.type === 'knock-request' && m.knockId === knock.knockId)).toBe(true);

    // Invalid knockToken rejected with 403
    const badStatus = await post('knock/status', {
      knockId: knock.knockId,
      knockToken: 'wrong-token-value-1234567890',
    });
    expect(badStatus.status).toBe(403);

    // Pending status returned cleanly
    const pendingRes = await post('knock/status', {
      knockId: knock.knockId,
      knockToken: knock.knockToken,
    });
    expect(pendingRes.status).toBe(200);
    expect((await pendingRes.json()) as KnockStatusResponse).toMatchObject({ status: 'pending' });

    // Host approves Alice
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'knock-decision', roomCode, knockId: knock.knockId, decision: 'approve' })
    );
    expect(hostWs.lastJson()).toMatchObject({
      type: 'knock-resolved',
      knockId: knock.knockId,
      status: 'approved',
    });

    // Alice retrieves approved session once
    const approvedRes = await post('knock/status', {
      knockId: knock.knockId,
      knockToken: knock.knockToken,
    });
    expect(approvedRes.status).toBe(200);
    const approved = (await approvedRes.json()) as KnockStatusResponse;
    expect(approved.status).toBe('approved');
    if (approved.status === 'approved') {
      expect(approved.wsTicket).toBeTruthy();
      expect(approved.sessionToken).toBeTruthy();
      expect(approved.role).toBe('participant');

      // Authenticate Alice
      const aliceWs = addSocket(roomCode);
      await room.webSocketMessage(
        aliceWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: approved.wsTicket })
      );

      // Replay of consumed knock returns 404
      const replayRes = await post('knock/status', {
        knockId: knock.knockId,
        knockToken: knock.knockToken,
      });
      expect(replayRes.status).toBe(404);

      // Guest 2 knocks; non-host Alice cannot approve/deny
      const knock2 = (await (await post('knock', { displayName: 'Bob' })).json()) as KnockRoomResponse;
      await room.webSocketMessage(
        aliceWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'knock-decision', roomCode, knockId: knock2.knockId, decision: 'approve' })
      );
      expect(aliceWs.lastJson()).toMatchObject({
        type: 'error',
        code: 'unauthorized_host_action',
      });

      // Host denies Bob
      await room.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'knock-decision', roomCode, knockId: knock2.knockId, decision: 'deny' })
      );
      const deniedStatus = (await (
        await post('knock/status', { knockId: knock2.knockId, knockToken: knock2.knockToken })
      ).json()) as KnockStatusResponse;
      expect(deniedStatus).toEqual({ status: 'denied' });
    }
  });

  it('enforces room_locked, room_full, concurrent knock rate cap, and forbids watch frames on WS', async () => {
    const { ctx, addSocket } = createMockDOState();
    const room = new RoomDurableObject(ctx);
    const roomCode = 'KNCK02';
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

    // Watch Together frames are strictly forbidden on WebSocket signaling
    for (const type of ['watch-sync', 'watch-queue', 'watch-ping']) {
      await room.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type, roomCode })
      );
      expect(hostWs.lastJson()).toMatchObject({ type: 'error', code: 'forbidden_payload' });
    }

    // Locked room rejects knocks with 403 room_locked
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-lock-set', roomCode, locked: true })
    );
    const lockedRes = await post('knock', { displayName: 'LockedGuest' });
    expect(lockedRes.status).toBe(403);
    expect(await lockedRes.json()).toEqual({ error: 'room_locked' });

    // Unlock and test max 5 concurrent pending knocks
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ v: 1, type: 'room-lock-set', roomCode, locked: false })
    );
    for (let i = 1; i <= 5; i += 1) {
      expect((await post('knock', { displayName: `Waiter ${i}` })).status).toBe(201);
    }
    expect((await post('knock', { displayName: 'Waiter 6' })).status).toBe(429);

    // Fill room to 4 participants and confirm room_full (409)
    for (let i = 2; i <= 4; i += 1) {
      const g = (await (
        await post('session', { inviteSecret: host.inviteSecret, nickname: `P${i}` })
      ).json()) as ExchangeSessionResponse;
      const gWs = addSocket(roomCode);
      await room.webSocketMessage(
        gWs as unknown as WebSocket,
        JSON.stringify({ v: 1, type: 'auth', roomCode, ticket: g.wsTicket })
      );
    }
    const fullRes = await post('knock', { displayName: 'Fifth' });
    expect(fullRes.status).toBe(409);
    expect(await fullRes.json()).toEqual({ error: 'room_full' });
  });
});
