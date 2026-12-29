import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHUNK_BYTES,
  MAX_PAGE_BYTES,
  PageTransferSession,
  computeEffectiveChunkSize,
  computeSha256Hex,
  decodeChunkFrame,
  encodeChunkFrame,
  validateTransferManifest,
  type ReceivedPage,
  type TransferChannelLike,
} from './transfer.js';

class MockDataChannel implements TransferChannelLike {
  public readyState: RTCDataChannelState = 'open';
  public bufferedAmount = 0;
  public bufferedAmountLowThreshold = 0;
  public peer: MockDataChannel | null = null;
  public sentFrames: Array<string | ArrayBuffer | ArrayBufferView> = [];
  public onBeforeDeliver?: (data: string | ArrayBuffer) => string | ArrayBuffer | null;

  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  public addEventListener(type: string, listener: (event: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  public send(data: string | ArrayBuffer | ArrayBufferView): void {
    this.sentFrames.push(data);
    const normalized: string | ArrayBuffer =
      typeof data === 'string'
        ? data
        : data instanceof ArrayBuffer
          ? data.slice(0)
          : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);

    const payload = this.onBeforeDeliver ? this.onBeforeDeliver(normalized) : normalized;
    if (payload === null) {
      return;
    }

    const target = this.peer;
    if (target && target.readyState === 'open') {
      queueMicrotask(() => {
        target.emit('message', new MessageEvent('message', { data: payload }));
      });
    }
  }

  public drainBuffer(): void {
    this.bufferedAmount = 0;
    this.emit('bufferedamountlow', new Event('bufferedamountlow'));
  }
}

function createConnectedChannels(): [MockDataChannel, MockDataChannel] {
  const a = new MockDataChannel();
  const b = new MockDataChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

describe('packages/transfer', () => {
  it('splits on exact 16 KiB boundaries and clamps to smaller sctp.maxMessageSize', () => {
    expect(computeEffectiveChunkSize(undefined)).toBe(DEFAULT_CHUNK_BYTES);
    expect(computeEffectiveChunkSize(65536)).toBe(DEFAULT_CHUNK_BYTES);
    expect(computeEffectiveChunkSize(4096)).toBe(4096 - 128);
  });

  it('rejects oversized manifests (>2 MiB) and invalid MIME types without allocating buffers', async () => {
    const oversized = validateTransferManifest({
      type: 'transfer-manifest',
      transferId: 'tx_0001',
      pageId: 'page_0001',
      byteLength: MAX_PAGE_BYTES + 1,
      mimeType: 'image/png',
      chunkCount: 129,
      sha256: 'a'.repeat(64),
    });
    expect(oversized).toEqual({ ok: false, reason: 'oversized_or_invalid_length' });

    const badMime = validateTransferManifest({
      type: 'transfer-manifest',
      transferId: 'tx_0001',
      pageId: 'page_0001',
      byteLength: 1024,
      mimeType: 'application/pdf',
      chunkCount: 1,
      sha256: 'a'.repeat(64),
    });
    expect(badMime).toEqual({ ok: false, reason: 'unsupported_mime_type' });

    const [senderCh, receiverCh] = createConnectedChannels();
    const receiver = new PageTransferSession({
      channel: receiverCh,
      decodeImage: async () => undefined,
    });
    senderCh.send(
      JSON.stringify({
        type: 'transfer-manifest',
        transferId: 'tx_over',
        pageId: 'page_over',
        byteLength: MAX_PAGE_BYTES + 100,
        mimeType: 'image/png',
        chunkCount: 130,
        sha256: 'b'.repeat(64),
      })
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(receiver.getActiveReceiveCount()).toBe(0);
    receiver.destroy();
  });

  it('pauses for backpressure above highWaterMark and resumes on bufferedamountlow', async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const received: ReceivedPage[] = [];

    const sender = new PageTransferSession({
      channel: senderCh,
      highWaterMark: 16 * 1024,
      lowWaterMark: 4 * 1024,
      decodeImage: async () => undefined,
    });
    const receiver = new PageTransferSession({
      channel: receiverCh,
      decodeImage: async () => undefined,
      onPageReceived: (p) => received.push(p),
    });

    // Simulate high bufferedAmount after first chunk
    let chunkSends = 0;
    const origSend = senderCh.send.bind(senderCh);
    senderCh.send = (data) => {
      if (typeof data !== 'string') {
        chunkSends += 1;
        if (chunkSends === 1) {
          senderCh.bufferedAmount = 32 * 1024;
        }
      }
      origSend(data);
    };

    const bytes = new Uint8Array(DEFAULT_CHUNK_BYTES * 3 + 123);
    bytes.fill(42);

    const sendPromise = sender.sendPage({
      transferId: 'tx_bp01',
      pageId: 'page_bp01',
      mimeType: 'image/png',
      bytes,
    });

    await new Promise((r) => setTimeout(r, 20));
    // Must be paused after chunk 1 because bufferedAmount > highWaterMark
    expect(chunkSends).toBe(1);

    // Drain buffer -> triggers bufferedamountlow -> remaining chunks finish
    senderCh.drainBuffer();
    const result = await sendPromise;

    expect(result).toEqual({
      status: 'delivered',
      transferId: 'tx_bp01',
      pageId: 'page_bp01',
    });
    expect(chunkSends).toBe(4);
    expect(received).toHaveLength(1);
    expect(received[0]?.bytes.byteLength).toBe(bytes.byteLength);

    sender.destroy();
    receiver.destroy();
  });

  it('rejects corrupted chunk via SHA-256 mismatch and recovers cleanly on retry without duplicate images', async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const received: ReceivedPage[] = [];
    const decodeSpy = vi.fn(async () => undefined);

    let corruptOnce = true;
    senderCh.onBeforeDeliver = (data) => {
      if (corruptOnce && data instanceof ArrayBuffer) {
        corruptOnce = false;
        const decoded = decodeChunkFrame(data);
        if (decoded && decoded.payload.length > 0) {
          const tampered = new Uint8Array(decoded.payload);
          tampered[0] = (tampered[0] ?? 0) ^ 0xff;
          return encodeChunkFrame(decoded.transferId, decoded.seq, tampered);
        }
      }
      return data;
    };

    const sender = new PageTransferSession({
      channel: senderCh,
      decodeImage: decodeSpy,
    });
    const receiver = new PageTransferSession({
      channel: receiverCh,
      decodeImage: decodeSpy,
      onPageReceived: (p) => received.push(p),
    });

    const bytes = new Uint8Array(DEFAULT_CHUNK_BYTES * 2 + 50);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = i & 0xff;
    }

    // First attempt has a corrupted chunk -> must fail with checksum_mismatch and NOT call decode
    const first = await sender.sendPage({
      transferId: 'tx_corrupt1',
      pageId: 'page_retry1',
      mimeType: 'image/png',
      bytes,
    });
    expect(first).toEqual({
      status: 'failed',
      transferId: 'tx_corrupt1',
      pageId: 'page_retry1',
      reason: 'checksum_mismatch',
    });
    expect(decodeSpy).not.toHaveBeenCalled();
    expect(received).toHaveLength(0);

    // Retry with same pageId -> succeeds
    const second = await sender.sendPage({
      transferId: 'tx_retry2',
      pageId: 'page_retry1',
      mimeType: 'image/png',
      bytes,
    });
    expect(second).toEqual({
      status: 'delivered',
      transferId: 'tx_retry2',
      pageId: 'page_retry1',
    });
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);

    // Retrying an already-delivered pageId acknowledges without producing a duplicate image
    const third = await sender.sendPage({
      transferId: 'tx_dup3',
      pageId: 'page_retry1',
      mimeType: 'image/png',
      bytes,
    });
    expect(third.status).toBe('delivered');
    expect(received).toHaveLength(1);

    sender.destroy();
    receiver.destroy();
  });

  it('deduplicates repeated chunks and frees buffers on explicit abort', async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const received: ReceivedPage[] = [];

    const receiver = new PageTransferSession({
      channel: receiverCh,
      decodeImage: async () => undefined,
      onPageReceived: (p) => received.push(p),
    });

    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const sha256 = await computeSha256Hex(bytes);

    // Send manifest + duplicate chunk 0 + chunk 1
    senderCh.send(
      JSON.stringify({
        type: 'transfer-manifest',
        transferId: 'tx_dedup',
        pageId: 'page_dedup',
        byteLength: bytes.byteLength,
        mimeType: 'image/png',
        chunkCount: 2,
        sha256,
      })
    );
    const frame0 = encodeChunkFrame('tx_dedup', 0, bytes.subarray(0, 4));
    const frame1 = encodeChunkFrame('tx_dedup', 1, bytes.subarray(4, 8));
    senderCh.send(frame0);
    senderCh.send(frame0); // Duplicate seq 0 must be ignored
    senderCh.send(frame1);

    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(1);
    expect(Array.from(received[0]?.bytes ?? [])).toEqual(Array.from(bytes));

    // Explicit abort frees active receive buffer immediately
    senderCh.send(
      JSON.stringify({
        type: 'transfer-manifest',
        transferId: 'tx_abort1',
        pageId: 'page_abort1',
        byteLength: 100,
        mimeType: 'image/png',
        chunkCount: 2,
        sha256,
      })
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(receiver.getActiveReceiveCount()).toBe(1);

    senderCh.send(
      JSON.stringify({
        type: 'transfer-abort',
        transferId: 'tx_abort1',
        pageId: 'page_abort1',
        reason: 'cancelled',
      })
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(receiver.getActiveReceiveCount()).toBe(0);

    receiver.destroy();
  });
});
