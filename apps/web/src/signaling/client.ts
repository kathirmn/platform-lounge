import {
  PROTOCOL_VERSION,
  parseServerSignalingMessage,
  type CompanionPairResponse,
  type CompanionRedeemResponse,
  type CreateRoomResponse,
  type ExchangeSessionResponse,
  type IceCandidatePayload,
  type KnockRoomResponse,
  type KnockStatusResponse,
  type PeerInfo,
  type PeerRole,
  type ReconnectSessionResponse,
  type RoomMode,
  type ServerKnockRequestMessage,
  type ServerKnockResolvedMessage,
  type ServerSignalingMessage,
  type SignalingErrorCode,
  type TurnFallbackReason,
} from '@platform-lounge/protocol';

export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface SignalingCallbacks {
  onPolicy?(policy: 'auto' | 'direct-only'): void;
  onConnectionStateChange(state: ConnectionState): void;
  onAuthenticated(info: {
    roomCode: string;
    peerId: string;
    role: PeerRole;
    nickname: string;
    doInstanceId: string;
    expiresAt: number;
    ownerPeerId?: string;
    pairGen?: number;
  }): void;
  onPresence(
    peers: readonly PeerInfo[],
    mode: RoomMode,
    presenter: string | null,
    locked: boolean
  ): void;
  onKicked?(reason: string): void;
  onKnockRequest?(request: ServerKnockRequestMessage): void;
  onKnockResolved?(resolved: ServerKnockResolvedMessage): void;
  onWakeAck(info: { doInstanceId: string; rosterCount: number }): void;
  onSignal?(message: Extract<ServerSignalingMessage, { type: 'offer' | 'answer' | 'ice' }>): void;
  onCompanionPaired?(info: {
    roomCode: string;
    companionPeerId: string;
    ownerPeerId: string;
    pairGen: number;
  }): void;
  onCompanionRevoked?(info: {
    roomCode: string;
    pairGen: number;
    reason: string;
  }): void;
  onTurn?(message: Extract<ServerSignalingMessage, { type: 'turn-credentials' | 'turn-denied' }>): void;
  onSuperseded?: () => void;
  onError(code: SignalingErrorCode | 'network_error', message: string): void;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof data.error === 'string' ? data.error : 'request_failed';
    throw new ApiError(response.status, code, `Request failed (${code})`);
  }
  return data as T;
}

export async function createRoom(nickname: string, mode: RoomMode = 'study'): Promise<CreateRoomResponse> {
  const response = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname, mode }),
  });
  return parseJsonOrThrow<CreateRoomResponse>(response);
}

export async function exchangeInvite(
  roomCode: string,
  inviteSecret: string,
  nickname: string
): Promise<ExchangeSessionResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ inviteSecret, nickname }),
  });
  return parseJsonOrThrow<ExchangeSessionResponse>(response);
}

export async function requestReconnectTicket(
  roomCode: string,
  sessionToken: string
): Promise<ReconnectSessionResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/reconnect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionToken }),
  });
  return parseJsonOrThrow<ReconnectSessionResponse>(response);
}

export async function knockRoom(
  roomCode: string,
  displayName: string
): Promise<KnockRoomResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/knock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
  return parseJsonOrThrow<KnockRoomResponse>(response);
}

export async function pollKnockStatus(
  roomCode: string,
  knockId: string,
  knockToken: string
): Promise<KnockStatusResponse> {
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(roomCode.toUpperCase())}/knock/status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ knockId, knockToken }),
    }
  );
  return parseJsonOrThrow<KnockStatusResponse>(response);
}

export async function requestCompanionPair(
  roomCode: string,
  sessionToken: string
): Promise<CompanionPairResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/companion/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionToken }),
  });
  return parseJsonOrThrow<CompanionPairResponse>(response);
}

export async function redeemCompanionPairing(
  roomCode: string,
  pairingSecret: string
): Promise<CompanionRedeemResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/companion/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairingSecret }),
  });
  return parseJsonOrThrow<CompanionRedeemResponse>(response);
}

function buildWebSocketUrl(roomCode: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/rooms/${encodeURIComponent(roomCode)}/ws`;
}

const MAX_RECONNECT_ATTEMPTS = 3;

export class SignalingClient {
  private readonly roomCode: string;
  private readonly sessionToken: string;
  private readonly callbacks: SignalingCallbacks;
  private socket: WebSocket | null = null;
  private intentionalClose = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(params: {
    roomCode: string;
    sessionToken: string;
    callbacks: SignalingCallbacks;
  }) {
    this.roomCode = params.roomCode.toUpperCase();
    this.sessionToken = params.sessionToken;
    this.callbacks = params.callbacks;
  }

  public connect(initialTicket: string): void {
    this.intentionalClose = false;
    this.openSocket(initialTicket);
  }

  private openSocket(ticket: string): void {
    this.clearReconnectTimer();
    this.callbacks.onConnectionStateChange(
      this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting'
    );

    const ws = new WebSocket(buildWebSocketUrl(this.roomCode));
    this.socket = ws;

    ws.addEventListener('open', () => {
      if (this.socket !== ws) {
        return;
      }
      // Send single-use ticket as first WebSocket frame (never in URL).
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'auth',
          roomCode: this.roomCode,
          ticket,
        })
      );
    });

    ws.addEventListener('message', (event) => {
      if (this.socket !== ws || typeof event.data !== 'string') {
        return;
      }
      if (event.data === 'pong') {
        return;
      }

      const msg = parseServerSignalingMessage(event.data);
      if (!msg) {
        return;
      }

      switch (msg.type) {
        case 'relay-policy':
          this.callbacks.onPolicy?.(msg.policy);
          break;
        case 'authenticated':
          this.callbacks.onPolicy?.(msg.relayPolicy ?? 'auto');
          this.reconnectAttempts = 0;
          this.callbacks.onConnectionStateChange('connected');
          this.callbacks.onAuthenticated({
            roomCode: msg.roomCode,
            peerId: msg.peerId,
            role: msg.role,
            nickname: msg.nickname,
            doInstanceId: msg.doInstanceId,
            expiresAt: msg.expiresAt,
            ownerPeerId: msg.ownerPeerId,
            pairGen: msg.pairGen,
          });
          break;
        case 'presence':
          this.callbacks.onPresence(
            msg.peers,
            msg.mode === 'hangout' || msg.mode === 'call' ? msg.mode : 'study',
            msg.presenter ?? null,
            Boolean(msg.locked)
          );
          break;
        case 'kicked':
          this.intentionalClose = true;
          this.clearReconnectTimer();
          this.callbacks.onKicked?.(msg.reason);
          this.callbacks.onConnectionStateChange('disconnected');
          break;
        case 'knock-request':
          this.callbacks.onKnockRequest?.(msg);
          break;
        case 'knock-resolved':
          this.callbacks.onKnockResolved?.(msg);
          break;
        case 'wake-ack':
          this.callbacks.onWakeAck({
            doInstanceId: msg.doInstanceId,
            rosterCount: msg.rosterCount,
          });
          break;
        case 'companion-paired':
          this.callbacks.onCompanionPaired?.({
            roomCode: msg.roomCode,
            companionPeerId: msg.companionPeerId,
            ownerPeerId: msg.ownerPeerId,
            pairGen: msg.pairGen,
          });
          break;
        case 'companion-revoked':
          this.callbacks.onCompanionRevoked?.({
            roomCode: msg.roomCode,
            pairGen: msg.pairGen,
            reason: msg.reason,
          });
          break;
        case 'offer':
        case 'answer':
        case 'ice':
          this.callbacks.onSignal?.(msg);
          break;
        case 'turn-credentials':
        case 'turn-denied':
          this.callbacks.onTurn?.(msg);
          break;
        case 'error':
          this.callbacks.onError(msg.code, msg.message);
          break;
        case 'peer-left':
          break;
      }
    });

    ws.addEventListener('close', (event) => {
      if (this.socket !== ws) {
        return;
      }
      this.socket = null;

      // The same seat opened elsewhere. Reconnecting would take it back and the tabs would loop.
      if (event.code === 4009) {
        this.callbacks.onConnectionStateChange('disconnected');
        this.callbacks.onSuperseded?.();
        return;
      }

      // Terminal closes: intentional leave, room expired, invalid ticket, room full, companion revoked, kicked, or no reconnect sessionToken.
      if (
        this.intentionalClose ||
        !this.sessionToken ||
        event.code === 1000 ||
        event.code === 4001 ||
        event.code === 4003 ||
        event.code === 4008 ||
        event.code === 4010 ||
        event.code === 4011
      ) {
        this.callbacks.onConnectionStateChange('disconnected');
        return;
      }

      void this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // Close event handles reconnect state transition.
    });
  }

  private async scheduleReconnect(): Promise<void> {
    if (this.intentionalClose || this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.callbacks.onConnectionStateChange('disconnected');
      this.callbacks.onError(
        'network_error',
        'Signaling connection dropped. Leave and rejoin if the issue persists.'
      );
      return;
    }

    this.reconnectAttempts += 1;
    this.callbacks.onConnectionStateChange('reconnecting');
    const delayMs = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 4000);

    this.reconnectTimer = setTimeout(() => {
      void this.performReconnect();
    }, delayMs);
  }

  private async performReconnect(): Promise<void> {
    if (this.intentionalClose) {
      return;
    }
    try {
      const refreshed = await requestReconnectTicket(this.roomCode, this.sessionToken);
      if (this.intentionalClose) {
        return;
      }
      this.openSocket(refreshed.wsTicket);
    } catch {
      void this.scheduleReconnect();
    }
  }

  /** After automatic retries ran out: same seat and role, fresh single-use ticket. */
  public reconnectNow(): void {
    if (this.intentionalClose || this.socket || !this.sessionToken) return;
    this.clearReconnectTimer();
    this.reconnectAttempts = 1;
    this.callbacks.onConnectionStateChange('reconnecting');
    void this.performReconnect();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  public setRoomState(change: { type: 'room-mode-set'; mode: RoomMode } |
    { type: 'stage-set'; active: boolean }): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ v: 1, roomCode: this.roomCode, ...change }));
    return true;
  }

  public setRoomLock(locked: boolean): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(
      JSON.stringify({ v: PROTOCOL_VERSION, type: 'room-lock-set', roomCode: this.roomCode, locked })
    );
    return true;
  }

  public kickPeer(targetPeerId: string): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'peer-kick',
        roomCode: this.roomCode,
        targetPeerId,
      })
    );
    return true;
  }

  public sendKnockDecision(knockId: string, decision: 'approve' | 'deny'): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'knock-decision',
        roomCode: this.roomCode,
        knockId,
        decision,
      })
    );
    return true;
  }

  public setRelayPolicy(policy: 'auto' | 'direct-only') {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ v: 1, type: 'relay-policy', roomCode: this.roomCode, policy }));
    }
  }

  public sendWakeProbe(): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'wake-probe',
        roomCode: this.roomCode,
      })
    );
    return true;
  }

  public sendCompanionReady(pairGen: number): boolean {
    return this.sendPairSignal('companion-ready', pairGen);
  }

  public sendCompanionRevoke(pairGen: number): boolean {
    return this.sendPairSignal('companion-revoke', pairGen);
  }

  private sendPairSignal(type: 'companion-ready' | 'companion-revoke', pairGen: number): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type,
        roomCode: this.roomCode,
        pairGen,
      })
    );
    return true;
  }

  public sendTurnRequest(targetPeerId: string, reason: TurnFallbackReason): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'turn-fallback-request',
        roomCode: this.roomCode,
        targetPeerId,
        reason,
        // randomUUID is missing on plain-HTTP origins.
        requestId: Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join(''),
      })
    );
    return true;
  }

  public sendOffer(to: string, sdp: string): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'offer',
        roomCode: this.roomCode,
        to,
        sdp,
      })
    );
    return true;
  }

  public sendAnswer(to: string, sdp: string): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'answer',
        roomCode: this.roomCode,
        to,
        sdp,
      })
    );
    return true;
  }

  public sendIce(to: string, candidate: IceCandidatePayload): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'ice',
        roomCode: this.roomCode,
        to,
        candidate,
      })
    );
    return true;
  }

  /** Closes the socket without leaving, so a reload can take the same seat again. */
  public disconnect(): void {
    this.intentionalClose = true;
    this.clearReconnectTimer();
    try {
      this.socket?.close(1000, 'Page closed');
    } catch {
      // Ignore close errors.
    }
  }

  public leave(): void {
    this.intentionalClose = true;
    this.clearReconnectTimer();
    if (this.socket) {
      if (this.socket.readyState === WebSocket.OPEN) {
        try {
          this.socket.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: 'leave',
              roomCode: this.roomCode,
            })
          );
        } catch {
          // Ignore send failure during teardown.
        }
      }
      try {
        this.socket.close(1000, 'Left room');
      } catch {
        // Ignore close errors.
      }
      this.socket = null;
    }
    this.callbacks.onConnectionStateChange('disconnected');
  }
}
