import { describe, it, expect } from 'vitest';
import { buildZip, buildZipBlob } from '../src/core/zip';
import { crc32 } from '../src/core/hash';

describe('STORE-only ZIP builder', () => {
  it('writes valid Local File Headers, Central Directory, EOCD, CRC-32, and deduplicates colliding names', () => {
    const data1 = new Uint8Array([1, 2, 3, 4, 5]);
    const data2 = new Uint8Array([9, 8, 7]);
    const zip = buildZip([
      { name: 'img-clean.png', data: data1 },
      { name: 'img-clean.png', data: data2 },
    ]);

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // First Local File Header signature: 0x04034750
    expect(view.getUint32(0, true)).toBe(0x04034750);
    // Compression method === 0 (STORE)
    expect(view.getUint16(8, true)).toBe(0);
    // CRC-32 of first entry
    expect(view.getUint32(14, true)).toBe(crc32(data1));
    // Sizes of first entry
    expect(view.getUint32(18, true)).toBe(data1.length);
    expect(view.getUint32(22, true)).toBe(data1.length);

    // End of Central Directory signature at tail: 0x06054750 (22 bytes with 0 comment)
    const eocdOffset = zip.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054750);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);

    // Central directory starts at offset specified in EOCD
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014750);

    // Deduplicated name present in archive
    const text = new TextDecoder('latin1').decode(zip);
    expect(text).toContain('img-clean.png');
    expect(text).toContain('img-clean (2).png');
  });

  it('streams mixed Blob and Uint8Array entries in buildZipBlob and enforces archive size guard (Review Focus #5)', async () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    const b = new Uint8Array([10, 20, 30, 40]);
    const blob = await buildZipBlob([
      { name: 'img-clean.png', data: a },
      { name: 'clip-clean.mp4', data: new Blob([b], { type: 'video/mp4' }) },
    ]);
    const zipBytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034750);
    expect(view.getUint32(14, true)).toBe(crc32(a));
    expect(view.getUint32(zipBytes.length - 22, true)).toBe(0x06054750);
    expect(view.getUint16(zipBytes.length - 14, true)).toBe(2);

    // Enforces size limit cleanly without silently overflowing uint32
    await expect(
      buildZipBlob(
        [
          { name: 'big1.mp4', data: new Uint8Array(64) },
          { name: 'big2.mp4', data: new Uint8Array(64) },
        ],
        100, // low test limit
      ),
    ).rejects.toThrow(/ZIP limit|individually/i);
  });
});
