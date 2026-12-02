import { describe, it, expect } from 'vitest';
import { inspectWebp, stripWebp } from '../src/core/webp';
import { ImageParseError } from '../src/core/types';
import { asciiBytes, buildMinimalTiffExif, buildWebpFixture, concatBytes } from './fixtures';

describe('WebP inspector & lossless stripper', () => {
  it('inspects EXIF (with or without Exif\\0\\0 prefix), XMP , C2PA, and odd-length chunks (Review Focus #4)', () => {
    const xmpOdd = asciiBytes('<x:xmpmeta><rdf:RDF><rdf:Description iptcExt:DigitalSourceType="trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>');
    // Ensure odd byte length so RIFF 1-byte padding is exercised
    const xmpPayload = xmpOdd.length % 2 === 1 ? xmpOdd : concatBytes([xmpOdd, asciiBytes(' ')]);
    expect(xmpPayload.length % 2).toBe(1);

    const exifPayload = concatBytes([
      asciiBytes('Exif\0\0'),
      buildMinimalTiffExif({ software: 'Adobe Firefly' }),
    ]);
    const c2paPayload = asciiBytes('....jumb....c2pa....claim_generator: OpenAI\0c2pa.created');
    const iccpPayload = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05]); // odd length ICCP too

    // VP8X flags: ICC (0x20) | EXIF (0x08) | XMP (0x04) = 0x2c
    const webp = buildWebpFixture({
      width: 512,
      height: 512,
      vp8xFlags: 0x2c,
      chunks: [
        { fourCC: 'ICCP', payload: iccpPayload },
        { fourCC: 'EXIF', payload: exifPayload },
        { fourCC: 'XMP ', payload: xmpPayload },
        { fourCC: 'C2PA', payload: c2paPayload },
      ],
    });

    const report = inspectWebp(webp);
    expect(report.format).toBe('webp');
    expect(report.dimensions).toEqual({ width: 512, height: 512 });
    expect(report.hasIccProfile).toBe(true);
    expect(report.aiCount).toBe(3); // EXIF Firefly, XMP trainedAlgorithmicMedia, C2PA
    expect(report.entries.some((e) => e.kind === 'c2pa')).toBe(true);
    expect(report.entries.some((e) => e.kind === 'iptc_ai')).toBe(true);
  });

  it('updates VP8X flags (clears EXIF/XMP bits, keeps ICC bit when keepIccProfile=true) and recomputes RIFF size (Review Focus #4)', () => {
    const webp = buildWebpFixture({
      width: 256,
      height: 256,
      vp8xFlags: 0x2c, // ICC | EXIF | XMP
      chunks: [
        { fourCC: 'ICCP', payload: new Uint8Array([1, 2, 3, 4, 5]) },
        { fourCC: 'EXIF', payload: buildMinimalTiffExif({ software: 'Midjourney' }) },
        { fourCC: 'XMP ', payload: asciiBytes('<x:xmpmeta>x</x:xmpmeta>') },
        { fourCC: 'C2PA', payload: asciiBytes('jumb c2pa OpenAI') },
      ],
    });

    const before = inspectWebp(webp);
    const cleaned = stripWebp(webp, { keepIccProfile: true });
    const after = inspectWebp(cleaned);

    // RIFF header size must equal total length - 8
    const riffSize = new DataView(cleaned.buffer, cleaned.byteOffset, cleaned.byteLength).getUint32(4, true);
    expect(riffSize).toBe(cleaned.length - 8);

    // VP8X must still be present (because ICCP is kept), with flags === 0x20 (only ICC bit set)
    const firstFourCC = String.fromCharCode(cleaned[12], cleaned[13], cleaned[14], cleaned[15]);
    expect(firstFourCC).toBe('VP8X');
    expect(cleaned[20]).toBe(0x20);

    expect(after.entries).toHaveLength(0);
    expect(after.hasIccProfile).toBe(true);
    expect(after.pixelDigest).toBe(before.pixelDigest);
  });

  it('omits VP8X when all flags become 0 on a simple single-frame bitstream and keepIccProfile=false (Review Focus #4)', () => {
    const webp = buildWebpFixture({
      width: 300,
      height: 200,
      vp8xFlags: 0x2c, // ICC | EXIF | XMP
      chunks: [
        { fourCC: 'ICCP', payload: new Uint8Array([1, 2, 3, 4]) },
        { fourCC: 'EXIF', payload: buildMinimalTiffExif({ software: 'DALL-E' }) },
        { fourCC: 'XMP ', payload: asciiBytes('<x:xmpmeta/>') },
      ],
    });

    const before = inspectWebp(webp);
    const cleaned = stripWebp(webp, { keepIccProfile: false });
    const after = inspectWebp(cleaned);

    const firstFourCC = String.fromCharCode(cleaned[12], cleaned[13], cleaned[14], cleaned[15]);
    expect(firstFourCC).toBe('VP8L');
    expect(after.entries).toHaveLength(0);
    expect(after.hasIccProfile).toBe(false);
    expect(after.dimensions).toEqual({ width: 300, height: 200 });
    expect(after.pixelDigest).toBe(before.pixelDigest);
  });

  it('throws ImageParseError CORRUPT_FILE on truncated WebP', () => {
    const broken = asciiBytes('RIFF\xff\x00\x00\x00WEBPVP8L\x50\x00\x00\x00abc');
    expect(() => inspectWebp(broken)).toThrow(ImageParseError);
    expect(() => stripWebp(broken, { keepIccProfile: true })).toThrow(ImageParseError);
  });
});
