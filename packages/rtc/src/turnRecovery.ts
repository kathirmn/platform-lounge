import type {
  ServerTurnCredentialsMessage,
  TurnFallbackReason,
} from '@platform-lounge/protocol';

/** How long a new link may look for a direct route before asking for a relay. */
export const DIRECT_GRACE_MS = 8000;
export const RENEW_AT_TTL_FRACTION = 0.8;
const REQUEST_TIMEOUT_MS = 12_000;

export type RelayCredentials = Pick<
  ServerTurnCredentialsMessage,
  'iceServers' | 'ttlSeconds' | 'expiresAt' | 'isRenewal'
>;

/** What the affected user should see. Null means there is nothing to report. */
export type RelayNotice =
  | { readonly phase: 'requesting' | 'connecting' }
  | { readonly phase: 'denied'; readonly renewal: boolean; readonly message: string };

export interface TurnRecoveryOptions {
  readonly pc: RTCPeerConnection;
  readonly directServers: readonly RTCIceServer[];
  readonly directGraceMs?: number;
  request(reason: TurnFallbackReason): void;
  /** Restarts ICE on this link. Only the designated offerer acts on it. */
  restart(): void;
  onNotice(notice: RelayNotice | null): void;
}

/**
 * Relay fallback for exactly one RTCPeerConnection. Links start direct-only, ask for a relay
 * at most once per attempt, and renew only while media is actually relayed.
 */
export class TurnRecovery {
  private healthy = false;
  private relayed = false;
  private requested = false;
  private pending: TurnFallbackReason | null = null;
  private notice: RelayNotice | null = null;
  private grace?: ReturnType<typeof setTimeout>;
  private answer?: ReturnType<typeof setTimeout>;
  private renewal?: ReturnType<typeof setTimeout>;
  private renewalDue = false;
  private closed = false;

  constructor(private readonly options: TurnRecoveryOptions) {
    this.beginAttempt();
  }

  public connected(): void {
    this.healthy = true;
    this.requested = false;
    clearTimeout(this.grace);
    if (!(this.notice?.phase === 'denied' && this.notice.renewal)) this.setNotice(null);
  }

  /** The link is down but may still recover without help. */
  public interrupted(): void {
    this.healthy = false;
  }

  public failed(): void {
    this.healthy = false;
    if (this.notice?.phase === 'connecting') {
      this.setNotice({ phase: 'denied', renewal: false, message: 'The relay could not connect either.' });
    }
    this.requestOnce('ice_failed');
  }

  public setRelayed(relayed: boolean): void {
    this.relayed = relayed;
    if (relayed && this.renewalDue) this.requestRenewal();
  }

  public applyCredentials(credentials: RelayCredentials): void {
    // A direct route won while the request was in flight. Leave the healthy link alone.
    const recovered = this.healthy && this.pending !== null && this.pending !== 'relay_renewal';
    this.clearPending();
    if (this.closed || recovered) return;

    this.options.pc.setConfiguration({
      ...this.options.pc.getConfiguration(),
      iceServers: [
        ...this.options.directServers,
        ...credentials.iceServers.map((server) => ({ ...server, urls: [...server.urls] })),
      ],
    });
    this.requested = true;
    this.setNotice(this.healthy ? null : { phase: 'connecting' });
    this.scheduleRenewal(credentials.ttlSeconds);
    this.options.restart();
  }

  public deny(message: string): void {
    const renewal = this.pending === 'relay_renewal';
    const asked = this.pending !== null;
    this.clearPending();
    // The other end may have asked. Never show an error on a link that works.
    if (this.closed || (this.healthy && !(asked && renewal))) return;
    this.setNotice({ phase: 'denied', renewal, message });
  }

  /** User action: drop relay servers and look for a direct route again. */
  public resetToDirect(): void {
    if (this.closed) return;
    this.clearPending();
    clearTimeout(this.renewal);
    this.renewalDue = false;
    this.healthy = false;
    this.setNotice(null);
    this.options.pc.setConfiguration({
      ...this.options.pc.getConfiguration(),
      iceServers: [...this.options.directServers],
    });
    this.beginAttempt();
  }

  public close(): void {
    this.closed = true;
    this.clearPending();
    clearTimeout(this.grace);
    clearTimeout(this.renewal);
  }

  private beginAttempt(): void {
    this.requested = false;
    clearTimeout(this.grace);
    this.grace = setTimeout(
      () => this.requestOnce('direct_timeout'),
      this.options.directGraceMs ?? DIRECT_GRACE_MS
    );
  }

  private requestOnce(reason: 'ice_failed' | 'direct_timeout'): void {
    if (this.closed || this.healthy || this.requested || this.pending) return;
    this.requested = true;
    clearTimeout(this.grace);
    this.setNotice({ phase: 'requesting' });
    this.send(reason);
  }

  private scheduleRenewal(ttlSeconds: number): void {
    clearTimeout(this.renewal);
    this.renewalDue = false;
    this.renewal = setTimeout(() => {
      this.renewalDue = true;
      if (this.relayed) this.requestRenewal();
    }, ttlSeconds * 1000 * RENEW_AT_TTL_FRACTION);
  }

  private requestRenewal(): void {
    if (this.closed || !this.healthy || this.pending) return;
    this.renewalDue = false;
    this.send('relay_renewal');
  }

  private send(reason: TurnFallbackReason): void {
    this.pending = reason;
    this.answer = setTimeout(
      () => this.deny('The study room did not answer the relay request.'),
      REQUEST_TIMEOUT_MS
    );
    this.options.request(reason);
  }

  private clearPending(): void {
    clearTimeout(this.answer);
    this.pending = null;
  }

  private setNotice(next: RelayNotice | null): void {
    if (this.notice === next) return;
    this.notice = next;
    this.options.onNotice(next);
  }
}
