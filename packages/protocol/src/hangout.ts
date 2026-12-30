export const reactions = ['👍', '🔥', '😂', '👏', '🎉', '❤️', '😮', '🍿'] as const;
export type SocialKind = 'hangout-chat' | 'hangout-reaction';
export interface SocialFrame {
  v: 1;
  messageId: string;
  text: string;
  sentAt: number;
}

export function parseSocial(kind: SocialKind, raw: unknown): SocialFrame | null {
  if (typeof raw !== 'string' || raw.length > 3200) return null;
  try {
    const m = JSON.parse(raw);
    if (!m || m.v !== 1 || Object.keys(m).length !== 4 ||
        typeof m.messageId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(m.messageId) ||
        !Number.isSafeInteger(m.sentAt) || m.sentAt < 0 || typeof m.text !== 'string' ||
        !m.text.trim() || m.text.length > 500 ||
        (kind === 'hangout-reaction' && !reactions.includes(m.text))) return null;
    return m as SocialFrame;
  } catch {
    return null;
  }
}

export class SquadStore {
  messages: Array<SocialFrame & { sender: string }> = [];
  private seen = new Set<string>();
  private times = new Map<string, number[]>();

  accept(sender: string, kind: SocialKind, raw: unknown, now = performance.now()) {
    const frame = parseSocial(kind, raw);
    if (!frame) return null;
    const key = sender + ':' + frame.messageId;
    const bucket = kind + sender;
    const times = (this.times.get(bucket) ?? []).filter((t) => t > now - 3000);
    if (this.seen.has(key) || times.length >= (kind === 'hangout-chat' ? 6 : 3)) return null;
    this.times.set(bucket, [...times, now]);
    this.seen.add(key);
    if (this.seen.size > 1024) this.seen.delete(this.seen.values().next().value!);
    const entry = { ...frame, sender };
    if (kind === 'hangout-chat') this.messages = [...this.messages.slice(-99), entry];
    return entry;
  }

  clear() {
    this.messages = [];
    this.seen.clear();
    this.times.clear();
  }
}
