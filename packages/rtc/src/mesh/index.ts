import { MAX_ROOM_PARTICIPANTS } from '@platform-lounge/protocol';

// The private companion is never a member of the student roster.
export function studentNeighbors(self: string, roster: readonly string[]): Set<string> {
  const ids = new Set([self, ...roster]);
  if (ids.size > MAX_ROOM_PARTICIPANTS) throw new Error('room_full');
  ids.delete(self);
  return ids;
}

// Claim each page version/recipient synchronously, even if two clicks precede a React render.
export class DeliveryLedger {
  private readonly claims = new Map<string, Map<string, 'sending' | 'delivered'>>();

  async deliver(pageKey: string, peerId: string, send: () => Promise<boolean>): Promise<void> {
    const peers = this.claims.get(pageKey) ?? new Map<string, 'sending' | 'delivered'>();
    if (peers.has(peerId)) return;
    peers.set(peerId, 'sending');
    this.claims.set(pageKey, peers);
    let delivered = false;
    try {
      delivered = await send();
    } finally {
      if (delivered) peers.set(peerId, 'delivered');
      else peers.delete(peerId);
    }
  }

  /** The recipient reported what it holds. An attempt still in flight keeps its claim. */
  reconcile(pageKey: string, peerId: string, held: boolean): void {
    const peers = this.claims.get(pageKey) ?? new Map<string, 'sending' | 'delivered'>();
    this.claims.set(pageKey, peers);
    if (peers.get(peerId) === 'sending') return;
    if (held) peers.set(peerId, 'delivered');
    else peers.delete(peerId);
  }
}
