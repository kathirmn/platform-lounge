export const DEFAULT_CHUNK_BYTES = 16 * 1024;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_HIGH_WATER_MARK = 64 * 1024;
export const DEFAULT_LOW_WATER_MARK = 16 * 1024;
export const DEFAULT_INACTIVITY_TIMEOUT_MS = 15_000;
export const DEFAULT_ACK_TIMEOUT_MS = 20_000;
export const FRAME_HEADER_OVERHEAD_BYTES = 128;
export const MIN_CHUNK_BYTES = 1024;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export interface TransferManifest {
  readonly type: 'transfer-manifest';
  readonly transferId: string;
  readonly pageId: string;
  readonly byteLength: number;
  readonly mimeType: AllowedImageMimeType;
  readonly chunkCount: number;
  readonly sha256: string;
}

export interface TransferAck {
  readonly type: 'transfer-ack';
  readonly transferId: string;
  readonly pageId: string;
  readonly status: 'delivered';
}

export interface TransferNack {
  readonly type: 'transfer-nack';
  readonly transferId: string;
  readonly pageId: string;
  readonly reason: string;
}

export interface TransferAbort {
  readonly type: 'transfer-abort';
  readonly transferId: string;
  readonly pageId: string;
  readonly reason: string;
}

export type TransferControlMessage =
  | TransferManifest
  | TransferAck
  | TransferNack
  | TransferAbort;

export interface DecodedChunkFrame {
  readonly transferId: string;
  readonly seq: number;
  readonly payload: Uint8Array;
}

export interface ReceivedPage {
  readonly transferId: string;
  readonly pageId: string;
  readonly mimeType: AllowedImageMimeType;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface SendPageResult {
  readonly status: 'delivered' | 'failed';
  readonly transferId: string;
  readonly pageId: string;
  readonly reason?: string;
}

export interface TransferChannelLike {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export type ImageDecoderFn = (bytes: Uint8Array, mimeType: AllowedImageMimeType) => Promise<void>;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const ALLOWED_MIME_SET = new Set<string>(ALLOWED_IMAGE_MIME_TYPES);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isAllowedImageMimeType(mimeType: string): mimeType is AllowedImageMimeType {
  return ALLOWED_MIME_SET.has(mimeType);
}

/**
 * Computes effective chunk size clamped to negotiated SCTP maxMessageSize minus framing overhead.
 */
export function computeEffectiveChunkSize(maxMessageSize?: number | null): number {
  if (
    typeof maxMessageSize !== 'number' ||
    !Number.isFinite(maxMessageSize) ||
    maxMessageSize <= 0
  ) {
    return DEFAULT_CHUNK_BYTES;
  }
  const usable = Math.floor(maxMessageSize - FRAME_HEADER_OVERHEAD_BYTES);
  if (usable < MIN_CHUNK_BYTES) {
    return MIN_CHUNK_BYTES;
  }
  return Math.min(DEFAULT_CHUNK_BYTES, usable);
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i += 1) {
    hex += (out[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export function validateTransferManifest(
  raw: unknown
): { ok: true; manifest: TransferManifest } | { ok: false; reason: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid_manifest' };
  }
  const m = raw as Record<string, unknown>;
  if (m.type !== 'transfer-manifest') {
    return { ok: false, reason: 'invalid_manifest' };
  }
  if (typeof m.transferId !== 'string' || !ID_RE.test(m.transferId)) {
    return { ok: false, reason: 'invalid_transfer_id' };
  }
  if (typeof m.pageId !== 'string' || !ID_RE.test(m.pageId)) {
    return { ok: false, reason: 'invalid_page_id' };
  }
  if (typeof m.mimeType !== 'string' || !isAllowedImageMimeType(m.mimeType)) {
    return { ok: false, reason: 'unsupported_mime_type' };
  }
  if (
    typeof m.byteLength !== 'number' ||
    !Number.isInteger(m.byteLength) ||
    m.byteLength <= 0 ||
    m.byteLength > MAX_PAGE_BYTES
  ) {
    return { ok: false, reason: 'oversized_or_invalid_length' };
  }
  const maxChunks = Math.ceil(MAX_PAGE_BYTES / MIN_CHUNK_BYTES);
  if (
    typeof m.chunkCount !== 'number' ||
    !Number.isInteger(m.chunkCount) ||
    m.chunkCount <= 0 ||
    m.chunkCount > maxChunks
  ) {
    return { ok: false, reason: 'invalid_chunk_count' };
  }
  if (typeof m.sha256 !== 'string' || !SHA256_HEX_RE.test(m.sha256)) {
    return { ok: false, reason: 'invalid_checksum_format' };
  }

  return {
    ok: true,
    manifest: {
      type: 'transfer-manifest',
      transferId: m.transferId,
      pageId: m.pageId,
      byteLength: m.byteLength,
      mimeType: m.mimeType,
      chunkCount: m.chunkCount,
      sha256: m.sha256.toLowerCase(),
    },
  };
}

/**
 * Encodes a binary chunk frame:
 * [4-byte big-endian uint32 headerLen][UTF-8 JSON header][raw chunk bytes]
 */
export function encodeChunkFrame(
  transferId: string,
  seq: number,
  payload: Uint8Array
): ArrayBuffer {
  const headerBytes = textEncoder.encode(JSON.stringify({ transferId, seq }));
  const buffer = new ArrayBuffer(4 + headerBytes.byteLength + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, headerBytes.byteLength, false);

  const bytes = new Uint8Array(buffer);
  bytes.set(headerBytes, 4);
  bytes.set(payload, 4 + headerBytes.byteLength);
  return buffer;
}

export function decodeChunkFrame(buffer: ArrayBuffer): DecodedChunkFrame | null {
  if (buffer.byteLength < 6) {
    return null;
  }
  const view = new DataView(buffer);
  const headerLen = view.getUint32(0, false);
  if (headerLen === 0 || headerLen > 512 || 4 + headerLen > buffer.byteLength) {
    return null;
  }
  const headerSlice = new Uint8Array(buffer, 4, headerLen);
  let header: unknown;
  try {
    header = JSON.parse(textDecoder.decode(headerSlice));
  } catch {
    return null;
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    return null;
  }
  const record = header as Record<string, unknown>;
  if (
    typeof record.transferId !== 'string' ||
    !ID_RE.test(record.transferId) ||
    typeof record.seq !== 'number' ||
    !Number.isInteger(record.seq) ||
    record.seq < 0
  ) {
    return null;
  }
  const payload = new Uint8Array(buffer.slice(4 + headerLen));
  return {
    transferId: record.transferId,
    seq: record.seq,
    payload,
  };
}

/**
 * Default browser image decoder: verifies the image decodes cleanly before acknowledging receipt.
 */
export async function defaultBrowserImageDecoder(
  bytes: Uint8Array,
  mimeType: AllowedImageMimeType
): Promise<void> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    if (typeof bitmap.close === 'function') {
      bitmap.close();
    }
    return;
  }

  if (typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = objectUrl;
      await img.decode();
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

interface ActiveReceiveState {
  readonly manifest: TransferManifest;
  readonly chunks: Array<Uint8Array | undefined>;
  receivedCount: number;
  receivedBytes: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface PendingSendState {
  readonly transferId: string;
  readonly pageId: string;
  aborted: boolean;
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (result: SendPageResult) => void;
}

export interface PageTransferSessionOptions {
  readonly channel: TransferChannelLike;
  readonly maxMessageSize?: number | null;
  readonly highWaterMark?: number;
  readonly lowWaterMark?: number;
  readonly inactivityTimeoutMs?: number;
  readonly ackTimeoutMs?: number;
  readonly decodeImage?: ImageDecoderFn;
  readonly onPageReceived?: (page: ReceivedPage) => void;
  readonly onReceiveProgress?: (transferId: string, receivedChunks: number, totalChunks: number) => void;
  readonly onReceiveError?: (transferId: string, reason: string) => void;
  readonly onSendProgress?: (transferId: string, sentChunks: number, totalChunks: number) => void;
}

/**
 * Reliable 16 KiB chunked image transfer engine over an ordered WebRTC DataChannel.
 * Never falls back to WebSocket signaling.
 */
export class PageTransferSession {
  private readonly channel: TransferChannelLike;
  private readonly chunkSize: number;
  private readonly highWaterMark: number;
  private readonly lowWaterMark: number;
  private readonly inactivityTimeoutMs: number;
  private readonly ackTimeoutMs: number;
  private readonly decodeImage: ImageDecoderFn;
  private readonly onPageReceived?: (page: ReceivedPage) => void;
  private readonly onReceiveProgress?: (
    transferId: string,
    receivedChunks: number,
    totalChunks: number
  ) => void;
  private readonly onReceiveError?: (transferId: string, reason: string) => void;
  private readonly onSendProgress?: (
    transferId: string,
    sentChunks: number,
    totalChunks: number
  ) => void;

  private readonly activeReceives = new Map<string, ActiveReceiveState>();
  private readonly deliveredPageIds = new Set<string>();
  private readonly pendingSends = new Map<string, PendingSendState>();
  private destroyed = false;

  private readonly handleMessageBound: (event: Event) => void;
  private readonly handleCloseBound: () => void;

  constructor(options: PageTransferSessionOptions) {
    this.channel = options.channel;
    this.chunkSize = computeEffectiveChunkSize(options.maxMessageSize);
    this.highWaterMark = options.highWaterMark ?? DEFAULT_HIGH_WATER_MARK;
    this.lowWaterMark = options.lowWaterMark ?? DEFAULT_LOW_WATER_MARK;
    this.inactivityTimeoutMs = options.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_TIMEOUT_MS;
    this.ackTimeoutMs = options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
    this.decodeImage = options.decodeImage ?? defaultBrowserImageDecoder;
    this.onPageReceived = options.onPageReceived;
    this.onReceiveProgress = options.onReceiveProgress;
    this.onReceiveError = options.onReceiveError;
    this.onSendProgress = options.onSendProgress;

    this.channel.bufferedAmountLowThreshold = this.lowWaterMark;

    this.handleMessageBound = (event: Event) => {
      const msgEvent = event as MessageEvent<string | ArrayBuffer | Blob>;
      void this.handleChannelMessage(msgEvent.data);
    };
    this.handleCloseBound = () => {
      this.failAllPendingSends('channel_closed');
      this.clearAllReceives();
    };

    this.channel.addEventListener('message', this.handleMessageBound);
    this.channel.addEventListener('close', this.handleCloseBound);
  }

  public getChunkSize(): number {
    return this.chunkSize;
  }

  public getActiveReceiveCount(): number {
    return this.activeReceives.size;
  }

  public getDeliveredPageCount(): number {
    return this.deliveredPageIds.size;
  }

  /**
   * Sends an image in 16 KiB chunks with bufferedAmount backpressure and waits for verified ack.
   */
  public async sendPage(params: {
    transferId: string;
    pageId: string;
    mimeType: AllowedImageMimeType;
    bytes: Uint8Array;
  }): Promise<SendPageResult> {
    if (this.destroyed || this.channel.readyState !== 'open') {
      return {
        status: 'failed',
        transferId: params.transferId,
        pageId: params.pageId,
        reason: 'channel_not_open',
      };
    }

    if (!isAllowedImageMimeType(params.mimeType)) {
      return {
        status: 'failed',
        transferId: params.transferId,
        pageId: params.pageId,
        reason: 'unsupported_mime_type',
      };
    }

    if (params.bytes.byteLength === 0 || params.bytes.byteLength > MAX_PAGE_BYTES) {
      return {
        status: 'failed',
        transferId: params.transferId,
        pageId: params.pageId,
        reason: 'oversized_or_invalid_length',
      };
    }

    const sha256 = await computeSha256Hex(params.bytes);
    const chunkCount = Math.ceil(params.bytes.byteLength / this.chunkSize);

    const manifest: TransferManifest = {
      type: 'transfer-manifest',
      transferId: params.transferId,
      pageId: params.pageId,
      byteLength: params.bytes.byteLength,
      mimeType: params.mimeType,
      chunkCount,
      sha256,
    };

    let resolvePending!: (result: SendPageResult) => void;
    const ackPromise = new Promise<SendPageResult>((resolve) => {
      resolvePending = resolve;
    });

    const pending: PendingSendState = {
      transferId: params.transferId,
      pageId: params.pageId,
      aborted: false,
      settled: false,
      timer: null,
      resolve: resolvePending,
    };
    this.pendingSends.set(params.transferId, pending);

    try {
      this.channel.send(JSON.stringify(manifest));

      for (let seq = 0; seq < chunkCount; seq += 1) {
        if (this.destroyed || pending.aborted || pending.settled) {
          break;
        }
        if (this.channel.readyState !== 'open') {
          this.settlePendingSend(params.transferId, {
            status: 'failed',
            transferId: params.transferId,
            pageId: params.pageId,
            reason: 'channel_closed',
          });
          break;
        }

        if (this.channel.bufferedAmount > this.highWaterMark) {
          await this.waitForBufferedAmountLow(pending);
        }
        if (this.destroyed || pending.aborted || pending.settled) {
          break;
        }

        const start = seq * this.chunkSize;
        const end = Math.min(start + this.chunkSize, params.bytes.byteLength);
        const slice = params.bytes.subarray(start, end);
        const frame = encodeChunkFrame(params.transferId, seq, slice);
        this.channel.send(frame);
        this.onSendProgress?.(params.transferId, seq + 1, chunkCount);
      }

      if (!pending.settled && !pending.aborted) {
        pending.timer = setTimeout(() => {
          this.settlePendingSend(params.transferId, {
            status: 'failed',
            transferId: params.transferId,
            pageId: params.pageId,
            reason: 'ack_timeout',
          });
        }, this.ackTimeoutMs);
      }
    } catch {
      this.settlePendingSend(params.transferId, {
        status: 'failed',
        transferId: params.transferId,
        pageId: params.pageId,
        reason: 'send_error',
      });
    }

    return ackPromise;
  }

  public abortTransfer(transferId: string, reason = 'aborted_by_sender'): void {
    const pending = this.pendingSends.get(transferId);
    if (pending) {
      pending.aborted = true;
      if (this.channel.readyState === 'open') {
        const abortMsg: TransferAbort = {
          type: 'transfer-abort',
          transferId,
          pageId: pending.pageId,
          reason,
        };
        try {
          this.channel.send(JSON.stringify(abortMsg));
        } catch {
          // Ignore send errors during abort.
        }
      }
      this.settlePendingSend(transferId, {
        status: 'failed',
        transferId,
        pageId: pending.pageId,
        reason,
      });
    }
    this.clearReceive(transferId);
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.channel.removeEventListener('message', this.handleMessageBound);
    this.channel.removeEventListener('close', this.handleCloseBound);
    this.failAllPendingSends('session_destroyed');
    this.clearAllReceives();
  }

  private waitForBufferedAmountLow(pending: PendingSendState): Promise<void> {
    if (this.channel.bufferedAmount <= this.lowWaterMark) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const onLow = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        resolve();
      };
      const pollTimeout = setTimeout(() => {
        cleanup();
        resolve();
      }, 2000);

      const cleanup = () => {
        clearTimeout(pollTimeout);
        this.channel.removeEventListener('bufferedamountlow', onLow);
        this.channel.removeEventListener('close', onClose);
      };

      if (pending.aborted || pending.settled || this.destroyed) {
        cleanup();
        resolve();
        return;
      }

      this.channel.addEventListener('bufferedamountlow', onLow);
      this.channel.addEventListener('close', onClose);
    });
  }

  private settlePendingSend(transferId: string, result: SendPageResult): void {
    const pending = this.pendingSends.get(transferId);
    if (!pending || pending.settled) {
      // Deduplicate duplicate or stale acks/nacks.
      return;
    }
    pending.settled = true;
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    this.pendingSends.delete(transferId);
    pending.resolve(result);
  }

  private failAllPendingSends(reason: string): void {
    for (const [transferId, pending] of this.pendingSends.entries()) {
      this.settlePendingSend(transferId, {
        status: 'failed',
        transferId,
        pageId: pending.pageId,
        reason,
      });
    }
  }

  private async handleChannelMessage(data: string | ArrayBuffer | Blob): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (typeof data === 'string') {
      this.handleControlJson(data);
      return;
    }

    let buffer: ArrayBuffer;
    if (data instanceof ArrayBuffer) {
      buffer = data;
    } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      buffer = await data.arrayBuffer();
    } else if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      buffer = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
    } else {
      return;
    }

    await this.handleBinaryChunk(buffer);
  }

  private handleControlJson(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const msg = parsed as Record<string, unknown>;

    if (msg.type === 'transfer-manifest') {
      const validated = validateTransferManifest(msg);
      if (!validated.ok) {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : 'unknown';
        const pageId = typeof msg.pageId === 'string' ? msg.pageId : 'unknown';
        this.sendControl({
          type: 'transfer-nack',
          transferId,
          pageId,
          reason: validated.reason,
        });
        this.onReceiveError?.(transferId, validated.reason);
        return;
      }

      const manifest = validated.manifest;

      // Deduplicate retries of an already-delivered page: acknowledge without duplicate image.
      if (this.deliveredPageIds.has(manifest.pageId)) {
        this.sendControl({
          type: 'transfer-ack',
          transferId: manifest.transferId,
          pageId: manifest.pageId,
          status: 'delivered',
        });
        return;
      }

      // Clear any previous partial state for the same transferId.
      this.clearReceive(manifest.transferId);

      const state: ActiveReceiveState = {
        manifest,
        chunks: new Array<Uint8Array | undefined>(manifest.chunkCount),
        receivedCount: 0,
        receivedBytes: 0,
        timer: null,
      };
      this.activeReceives.set(manifest.transferId, state);
      this.resetReceiveTimer(manifest.transferId, state);
      return;
    }

    if (msg.type === 'transfer-ack' && typeof msg.transferId === 'string' && typeof msg.pageId === 'string') {
      this.settlePendingSend(msg.transferId, {
        status: 'delivered',
        transferId: msg.transferId,
        pageId: msg.pageId,
      });
      return;
    }

    if (msg.type === 'transfer-nack' && typeof msg.transferId === 'string' && typeof msg.pageId === 'string') {
      const reason = typeof msg.reason === 'string' ? msg.reason : 'rejected_by_recipient';
      this.settlePendingSend(msg.transferId, {
        status: 'failed',
        transferId: msg.transferId,
        pageId: msg.pageId,
        reason,
      });
      return;
    }

    if (msg.type === 'transfer-abort' && typeof msg.transferId === 'string') {
      this.clearReceive(msg.transferId);
      const reason = typeof msg.reason === 'string' ? msg.reason : 'aborted';
      this.onReceiveError?.(msg.transferId, reason);
    }
  }

  private async handleBinaryChunk(buffer: ArrayBuffer): Promise<void> {
    const decoded = decodeChunkFrame(buffer);
    if (!decoded) {
      return;
    }

    const state = this.activeReceives.get(decoded.transferId);
    if (!state) {
      return;
    }

    const { manifest } = state;
    if (decoded.seq < 0 || decoded.seq >= manifest.chunkCount) {
      return;
    }

    // Deduplicate repeated chunk sequence numbers.
    if (state.chunks[decoded.seq] !== undefined) {
      return;
    }

    if (state.receivedBytes + decoded.payload.byteLength > manifest.byteLength) {
      this.clearReceive(manifest.transferId);
      this.sendControl({
        type: 'transfer-nack',
        transferId: manifest.transferId,
        pageId: manifest.pageId,
        reason: 'length_mismatch',
      });
      this.onReceiveError?.(manifest.transferId, 'length_mismatch');
      return;
    }

    state.chunks[decoded.seq] = decoded.payload;
    state.receivedCount += 1;
    state.receivedBytes += decoded.payload.byteLength;
    this.resetReceiveTimer(manifest.transferId, state);
    this.onReceiveProgress?.(manifest.transferId, state.receivedCount, manifest.chunkCount);

    if (state.receivedCount < manifest.chunkCount) {
      return;
    }

    // All chunks received — reassemble, verify length & SHA-256, decode BEFORE acking.
    this.clearReceive(manifest.transferId);

    if (state.receivedBytes !== manifest.byteLength) {
      this.sendControl({
        type: 'transfer-nack',
        transferId: manifest.transferId,
        pageId: manifest.pageId,
        reason: 'length_mismatch',
      });
      this.onReceiveError?.(manifest.transferId, 'length_mismatch');
      return;
    }

    const assembled = new Uint8Array(manifest.byteLength);
    let offset = 0;
    for (let i = 0; i < manifest.chunkCount; i += 1) {
      const part = state.chunks[i];
      if (!part) {
        this.sendControl({
          type: 'transfer-nack',
          transferId: manifest.transferId,
          pageId: manifest.pageId,
          reason: 'missing_chunk',
        });
        this.onReceiveError?.(manifest.transferId, 'missing_chunk');
        return;
      }
      assembled.set(part, offset);
      offset += part.byteLength;
    }

    const actualSha256 = await computeSha256Hex(assembled);
    if (actualSha256 !== manifest.sha256) {
      this.sendControl({
        type: 'transfer-nack',
        transferId: manifest.transferId,
        pageId: manifest.pageId,
        reason: 'checksum_mismatch',
      });
      this.onReceiveError?.(manifest.transferId, 'checksum_mismatch');
      return;
    }

    try {
      await this.decodeImage(assembled, manifest.mimeType);
    } catch {
      this.sendControl({
        type: 'transfer-nack',
        transferId: manifest.transferId,
        pageId: manifest.pageId,
        reason: 'decode_failed',
      });
      this.onReceiveError?.(manifest.transferId, 'decode_failed');
      return;
    }

    if (this.destroyed) {
      return;
    }

    // Only acknowledge AFTER length, SHA-256, and image decode all succeed.
    this.deliveredPageIds.add(manifest.pageId);
    this.sendControl({
      type: 'transfer-ack',
      transferId: manifest.transferId,
      pageId: manifest.pageId,
      status: 'delivered',
    });

    this.onPageReceived?.({
      transferId: manifest.transferId,
      pageId: manifest.pageId,
      mimeType: manifest.mimeType,
      bytes: assembled,
      sha256: actualSha256,
    });
  }

  private sendControl(msg: TransferControlMessage): void {
    if (this.destroyed || this.channel.readyState !== 'open') {
      return;
    }
    try {
      this.channel.send(JSON.stringify(msg));
    } catch {
      // Ignore send errors on closing channel.
    }
  }

  private resetReceiveTimer(transferId: string, state: ActiveReceiveState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer);
    }
    state.timer = setTimeout(() => {
      this.clearReceive(transferId);
      this.onReceiveError?.(transferId, 'receive_timeout');
    }, this.inactivityTimeoutMs);
  }

  private clearReceive(transferId: string): void {
    const existing = this.activeReceives.get(transferId);
    if (!existing) {
      return;
    }
    if (existing.timer !== null) {
      clearTimeout(existing.timer);
      existing.timer = null;
    }
    this.activeReceives.delete(transferId);
  }

  private clearAllReceives(): void {
    for (const transferId of Array.from(this.activeReceives.keys())) {
      this.clearReceive(transferId);
    }
  }
}
