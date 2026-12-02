import { describe, it, expect } from 'vitest';
import { crc32, digestChunks } from '../src/core/hash';
import { detectFormat, readDimensions, formatToExtension, formatToMime } from '../src/core/detect';
import { buildPngFixture, buildJpegFixture, buildWebpFixture } from './fixtures';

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
});
