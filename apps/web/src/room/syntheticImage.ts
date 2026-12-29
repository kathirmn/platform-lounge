const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + (bytes[i] ?? 0)) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.ceil(raw.length / maxBlock);
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  let pos = 0;
  // Standard zlib header (deflate, 32K window, FCHECK valid)
  out[pos++] = 0x78;
  out[pos++] = 0x01;

  for (let offset = 0; offset < raw.length; offset += maxBlock) {
    const len = Math.min(maxBlock, raw.length - offset);
    const isLast = offset + len >= raw.length ? 1 : 0;
    out[pos++] = isLast;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
  }

  const checksum = adler32(raw);
  const view = new DataView(out.buffer);
  view.setUint32(pos, checksum, false);
  return out;
}

/**
 * Deterministically builds a valid, browser-decodable ~1.54 MB PNG image
 * (640x800 RGB notebook grid) using stored DEFLATE blocks so the exact payload
 * size exercises Phase 2's 1.5 MB chunked DataChannel delivery without canvas
 * re-compression shrinking it.
 */
export function generateSyntheticTestPng(): {
  bytes: Uint8Array;
  mimeType: 'image/png';
  label: string;
} {
  const width = 640;
  const height = 800;
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // PNG filter type: None
    const isHorizontalRule = y % 40 === 0;
    const isHeaderBand = y < 64;

    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 3;
      const isVerticalMargin = x === 72 || x === 73;
      const isGridDot = x % 40 === 0 && y % 40 === 0;

      if (isHeaderBand) {
        raw[px] = 29;
        raw[px + 1] = 78;
        raw[px + 2] = 216;
      } else if (isVerticalMargin) {
        raw[px] = 239;
        raw[px + 1] = 68;
        raw[px + 2] = 68;
      } else if (isHorizontalRule || isGridDot) {
        raw[px] = 203;
        raw[px + 1] = 213;
        raw[px + 2] = 225;
      } else {
        raw[px] = 250;
        raw[px + 1] = 251;
        raw[px + 2] = 253;
      }
    }
  }

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const ihdr = makePngChunk('IHDR', ihdrData);
  const idat = makePngChunk('IDAT', zlibStore(raw));
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(signature.length + ihdr.length + idat.length + iend.length);
  let offset = 0;
  png.set(signature, offset);
  offset += signature.length;
  png.set(ihdr, offset);
  offset += ihdr.length;
  png.set(idat, offset);
  offset += idat.length;
  png.set(iend, offset);

  return {
    bytes: png,
    mimeType: 'image/png',
    label: 'synthetic-study-page-1.5mb.png',
  };
}
