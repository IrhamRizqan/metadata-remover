import type { ByteSource } from './source';

const CRC32_TABLE = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32Update(
  crc: number,
  data: Uint8Array,
  start = 0,
  length = data.length - start,
): number {
  let c = crc >>> 0;
  const end = Math.min(data.length, start + length);
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

export function crc32(data: Uint8Array, start = 0, length = data.length - start): number {
  return (crc32Update(0xffffffff, data, start, length) ^ 0xffffffff) >>> 0;
}

/**
 * Deterministic 64-bit dual-lane FNV-1a + total byte length digest across
 * arbitrary chunk boundaries, used to prove lossless media payload identity.
 */
export function digestChunks(chunks: Uint8Array[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  let totalBytes = 0;

  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= b ^ (totalBytes & 0xff);
      h2 = Math.imul(h2, 0x01000193) >>> 0;
      totalBytes++;
    }
  }

  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${totalBytes}`;
}

const STREAM_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
const FULL_HASH_MAX_BYTES = 64 * 1024 * 1024; // 64 MB
const SAMPLE_WINDOW_BYTES = 1 * 1024 * 1024; // 1 MB head/mid/tail for >64 MB videos

export async function digestByteRanges(
  source: ByteSource,
  ranges: Array<{ start: number; end: number }>,
): Promise<string> {
  let declaredTotal = 0;
  for (const r of ranges) {
    declaredTotal += Math.max(0, r.end - r.start);
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  let hashedBytes = 0;

  const feedSlice = async (start: number, end: number): Promise<void> => {
    let pos = start;
    while (pos < end) {
      const next = Math.min(end, pos + STREAM_CHUNK_SIZE);
      const chunk = await source.sliceBytes(pos, next);
      for (let i = 0; i < chunk.length; i++) {
        const b = chunk[i];
        h1 ^= b;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= b ^ (hashedBytes & 0xff);
        h2 = Math.imul(h2, 0x01000193) >>> 0;
        hashedBytes++;
      }
      pos = next;
    }
  };

  if (declaredTotal <= FULL_HASH_MAX_BYTES) {
    for (const r of ranges) {
      if (r.end > r.start) {
        await feedSlice(r.start, r.end);
      }
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${hashedBytes}`;
  }

  for (const r of ranges) {
    const len = Math.max(0, r.end - r.start);
    if (len <= SAMPLE_WINDOW_BYTES * 3) {
      await feedSlice(r.start, r.end);
    } else {
      const midStart = r.start + Math.floor((len - SAMPLE_WINDOW_BYTES) / 2);
      await feedSlice(r.start, r.start + SAMPLE_WINDOW_BYTES);
      await feedSlice(midStart, midStart + SAMPLE_WINDOW_BYTES);
      await feedSlice(r.end - SAMPLE_WINDOW_BYTES, r.end);
    }
  }
  return `s:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${declaredTotal}`;
}
