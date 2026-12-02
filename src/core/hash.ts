const CRC32_TABLE = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array, start = 0, length = data.length - start): number {
  let crc = 0xffffffff;
  const end = Math.min(data.length, start + length);
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Deterministic 64-bit dual-lane FNV-1a + total byte length digest across
 * arbitrary chunk boundaries, used to prove lossless pixel payload identity.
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
