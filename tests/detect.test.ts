import { describe, it, expect } from 'vitest';
import { crc32, crc32Update, digestChunks, digestByteRanges } from '../src/core/hash';
import { detectFormat, readDimensions, formatToExtension, formatToMime, isVideoFormat } from '../src/core/detect';
import { BlobByteSource, MemoryByteSource } from '../src/core/source';
import { asciiBytes, buildPngFixture, buildJpegFixture, buildWebpFixture, concatBytes } from './fixtures';

function makeFtypBox(majorBrand: string, compatibleBrands: string[] = []): Uint8Array {
  const payload = concatBytes([
    asciiBytes(majorBrand),
    new Uint8Array([0, 0, 2, 0]),
    ...compatibleBrands.map((b) => asciiBytes(b)),
  ]);
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length, false);
  out.set(asciiBytes('ftyp'), 4);
  out.set(payload, 8);
  return out;
}

describe('hash & format detection', () => {
  it('computes standard IEEE CRC-32 ("123456789" === 0xcbf43926)', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it('produces identical pixel digests regardless of chunk splitting', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    const b = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
    expect(digestChunks([a])).toBe(digestChunks(b));
    expect(digestChunks([a])).not.toBe(digestChunks([new Uint8Array([1, 2, 3, 4, 6])]));
  });

  it('detects PNG, JPEG, WebP from magic bytes', () => {
    expect(detectFormat(buildPngFixture({ width: 64, height: 48 }))).toBe('png');
    expect(detectFormat(buildJpegFixture({ width: 320, height: 240 }))).toBe('jpeg');
    expect(detectFormat(buildWebpFixture({ width: 512, height: 256 }))).toBe('webp');
    expect(detectFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
    expect(detectFormat(new Uint8Array([]))).toBeNull();
  });

  it('reads dimensions for PNG, JPEG, and WebP (VP8X and VP8L) and maps extensions/mimes', () => {
    expect(readDimensions(buildPngFixture({ width: 1024, height: 768 }), 'png')).toEqual({
      width: 1024,
      height: 768,
    });
    expect(readDimensions(buildJpegFixture({ width: 800, height: 600 }), 'jpeg')).toEqual({
      width: 800,
      height: 600,
    });
    expect(readDimensions(buildWebpFixture({ width: 640, height: 480, vp8xFlags: 0x08 }), 'webp')).toEqual({
      width: 640,
      height: 480,
    });
    expect(readDimensions(buildWebpFixture({ width: 300, height: 200 }), 'webp')).toEqual({
      width: 300,
      height: 200,
    });
    expect(formatToExtension('jpeg')).toBe('jpg');
    expect(formatToExtension('png')).toBe('png');
    expect(formatToExtension('webp')).toBe('webp');
    expect(formatToMime('jpeg')).toBe('image/jpeg');
  });

  it('detects MP4 and MOV brands and rejects non-video ISOBMFF containers (HEIC, AVIF, avis, M4A, JP2, CR3) (Review Focus #1)', () => {
    expect(detectFormat(makeFtypBox('isom', ['iso2', 'avc1', 'mp41']))).toBe('mp4');
    expect(detectFormat(makeFtypBox('mp42', ['isom']))).toBe('mp4');
    expect(detectFormat(makeFtypBox('qt  ', ['qt  ']))).toBe('mov');
    expect(isVideoFormat('mp4')).toBe(true);
    expect(isVideoFormat('mov')).toBe(true);
    expect(isVideoFormat('png')).toBe(false);
    expect(formatToExtension('mp4')).toBe('mp4');
    expect(formatToExtension('mov')).toBe('mov');
    expect(formatToMime('mp4')).toBe('video/mp4');
    expect(formatToMime('mov')).toBe('video/quicktime');

    // Non-video ISOBMFF brands MUST be rejected (even when listing isom/mp41 in compatible brands!)
    expect(detectFormat(makeFtypBox('heic', ['mif1', 'heic']))).toBeNull();
    expect(detectFormat(makeFtypBox('avif', ['avif', 'mif1']))).toBeNull();
    expect(detectFormat(makeFtypBox('avis', ['avif', 'msf1', 'isom']))).toBeNull();
    expect(detectFormat(makeFtypBox('M4A ', ['isom', 'iso2', 'M4A ']))).toBeNull();
    expect(detectFormat(makeFtypBox('jp2 ', ['jp2 ']))).toBeNull();
    expect(detectFormat(makeFtypBox('crx ', ['isom']))).toBeNull();
    // HEIF/MIAF/JXL and compatible-brand M4A MUST also be rejected
    expect(detectFormat(makeFtypBox('miaf', ['mif1', 'heic', 'isom']))).toBeNull();
    expect(detectFormat(makeFtypBox('heif', ['mif1', 'isom']))).toBeNull();
    expect(detectFormat(makeFtypBox('jxl ', ['jxl ']))).toBeNull();
    expect(detectFormat(makeFtypBox('iso2', ['M4A ', 'isom']))).toBeNull();
  });

  it('streams CRC-32 and range digests identically across MemoryByteSource and BlobByteSource', async () => {
    const raw = new TextEncoder().encode('123456789');
    let state = 0xffffffff;
    state = crc32Update(state, raw.subarray(0, 4));
    state = crc32Update(state, raw.subarray(4));
    expect((state ^ 0xffffffff) >>> 0).toBe(crc32(raw));

    const mem = new MemoryByteSource(raw);
    const blob = new BlobByteSource(new Blob([raw]));
    const d1 = await digestByteRanges(mem, [{ start: 0, end: 5 }, { start: 5, end: 9 }]);
    const d2 = await digestByteRanges(blob, [{ start: 0, end: 9 }]);
    expect(d1).toBe(d2);
    expect(d1).toBe(digestChunks([raw]));
  });
});
