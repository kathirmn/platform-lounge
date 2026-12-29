import { MAX_ROOM_PARTICIPANTS } from '@platform-lounge/protocol';

// The private companion is never a member of the student roster.
export function studentNeighbors(self: string, roster: readonly string[]): Set<string> {
  const ids = new Set([self, ...roster]);
  if (ids.size > MAX_ROOM_PARTICIPANTS) throw new Error('room_full');
  ids.delete(self);
  return ids;
}

// Claim each page/recipient synchronously, even if two clicks precede a React render.
export class DeliveryLedger {
  private readonly claims = new Map<string, Set<string>>();

  async deliver(pageId: string, peerId: string, send: () => Promise<boolean>): Promise<void> {
    const peers = this.claims.get(pageId) ?? new Set<string>();
    if (peers.has(peerId)) return;
    peers.add(peerId);
    this.claims.set(pageId, peers);
    let delivered = false;
    try {
      delivered = await send();
    } finally {
      if (!delivered) peers.delete(peerId);
    }
  }
}
