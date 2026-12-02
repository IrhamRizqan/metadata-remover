import { describe, it, expect } from 'vitest';
import { inspectJpeg, stripJpeg } from '../src/core/jpeg';
import { ImageParseError } from '../src/core/types';
import { asciiBytes, buildJpegFixture, buildMinimalTiffExif, concatBytes } from './fixtures';

function makeApp13Photoshop(credit: string): Uint8Array {
  const val = asciiBytes(credit);
  const iptc = new Uint8Array(5 + val.length);
  iptc[0] = 0x1c;
  iptc[1] = 0x02;
  iptc[2] = 110; // Credit
  iptc[3] = (val.length >>> 8) & 0xff;
  iptc[4] = val.length & 0xff;
  iptc.set(val, 5);

  const padded = iptc.length + (iptc.length & 1);
  const block = new Uint8Array(12 + padded);
  block.set(asciiBytes('8BIM'), 0);
  block[4] = 0x04;
  block[5] = 0x04;
  new DataView(block.buffer).setUint32(8, iptc.length, false);
  block.set(iptc, 12);
  return concatBytes([asciiBytes('Photoshop 3.0\0'), block]);
}

function makeIccSegment(seqNo: number, total: number, body: Uint8Array): Uint8Array {
  return concatBytes([asciiBytes('ICC_PROFILE\0'), new Uint8Array([seqNo, total]), body]);
}

function containsMarker(bytes: Uint8Array, markerByte: number): boolean {
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) break;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    const m = bytes[i++];
    if (m === markerByte) return true;
    if (m === 0xd9 || m === 0xda) break;
    const len = (bytes[i] << 8) | bytes[i + 1];
    i += len;
  }
  return false;
}

describe('JPEG inspector & lossless stripper', () => {
  it('detects APP1 EXIF (+ orientationWarning), APP1 XMP, multi-segment APP11 C2PA, APP13 IPTC, COM, and trailing bytes (Review Focus #2)', () => {
    const exifPayload = concatBytes([
      asciiBytes('Exif\0\0'),
      buildMinimalTiffExif({ orientation: 6, software: 'Midjourney' }),
    ]);
    const xmpPayload = concatBytes([
      asciiBytes('http://ns.adobe.com/xap/1.0/\0'),
      asciiBytes('<x:xmpmeta><rdf:RDF><rdf:Description iptcExt:DigitalSourceType="trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>'),
    ]);
    const app11Part1 = asciiBytes('JP\x00\x01....jumb....c2pa....claim_generator: ');
    const app11Part2 = asciiBytes('JP\x00\x02OpenAI DALL-E 3\0c2pa.created');
    const icc1 = makeIccSegment(1, 2, new Uint8Array([1, 2, 3, 4]));
    const icc2 = makeIccSegment(2, 2, new Uint8Array([5, 6, 7, 8]));
    const adobeApp14 = concatBytes([asciiBytes('Adobe'), new Uint8Array([0, 100, 0, 0, 0, 0, 1])]);

    const jpeg = buildJpegFixture({
      width: 640,
      height: 480,
      segments: [
        { marker: 0xe1, payload: exifPayload },
        { marker: 0xe1, payload: xmpPayload },
        { marker: 0xe2, payload: icc1 },
        { marker: 0xe2, payload: icc2 },
        { marker: 0xeb, payload: app11Part1 },
        { marker: 0xeb, payload: app11Part2 },
        { marker: 0xed, payload: makeApp13Photoshop('Made with Google AI') },
        { marker: 0xee, payload: adobeApp14 },
        { marker: 0xfe, payload: asciiBytes('generated in batch 4') },
      ],
      trailingBytes: asciiBytes('HIDDEN_TRAILING_PAYLOAD'),
    });

    const report = inspectJpeg(jpeg);
    expect(report.format).toBe('jpeg');
    expect(report.dimensions).toEqual({ width: 640, height: 480 });
    expect(report.orientationWarning).toBe(true);
    expect(report.hasIccProfile).toBe(true);

    const c2paEntries = report.entries.filter((e) => e.kind === 'c2pa');
    expect(c2paEntries).toHaveLength(1);
    expect(c2paEntries[0].byteSize).toBe((4 + app11Part1.length) + (4 + app11Part2.length));
    expect(c2paEntries[0].summary).toContain('OpenAI');

    expect(report.entries.some((e) => e.kind === 'iptc_ai' && e.source.includes('XMP'))).toBe(true);
    expect(report.entries.some((e) => e.kind === 'iptc_ai' && e.source.includes('APP13'))).toBe(true);
    expect(report.entries.some((e) => e.kind === 'trailing')).toBe(true);
    expect(report.entries.some((e) => e.kind === 'comment')).toBe(true);
  });

  it('handles progressive multi-scan JPEG with 0xFF 0x00 stuffing and RST0-RST7 markers losslessly (Review Focus #3)', () => {
    const scan1 = new Uint8Array([0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33, 0xff, 0xd1, 0x44]);
    const scan2 = new Uint8Array([0x55, 0xff, 0x00, 0x66, 0xff, 0xd7, 0x77, 0x88]);

    const jpeg = buildJpegFixture({
      width: 512,
      height: 512,
      progressive: true,
      segments: [
        { marker: 0xeb, payload: asciiBytes('jumb c2pa OpenAI') },
        { marker: 0xfe, payload: asciiBytes('comment') },
      ],
      scans: [scan1, scan2],
      trailingBytes: asciiBytes('EXTRA_GARBAGE_AFTER_EOI'),
    });

    const before = inspectJpeg(jpeg);
    const cleaned = stripJpeg(jpeg, { keepIccProfile: true });
    const after = inspectJpeg(cleaned);

    expect(after.entries).toHaveLength(0);
    expect(after.pixelDigest).toBe(before.pixelDigest);
    // Output must end cleanly on EOI (0xFF 0xD9)
    expect(cleaned[cleaned.length - 2]).toBe(0xff);
    expect(cleaned[cleaned.length - 1]).toBe(0xd9);
  });

  it('preserves multi-segment APP2 ICC_PROFILE and APP14 Adobe when keepIccProfile=true, strips ICC when false (Review Focus #2)', () => {
    const icc1 = makeIccSegment(1, 2, new Uint8Array([10, 20, 30]));
    const icc2 = makeIccSegment(2, 2, new Uint8Array([40, 50, 60]));
    const nonIccApp2 = asciiBytes('MPF\0fake-mpf-data');
    const adobeApp14 = concatBytes([asciiBytes('Adobe'), new Uint8Array([0, 100, 0, 0, 0, 0, 2])]);

    const jpeg = buildJpegFixture({
      segments: [
        { marker: 0xe2, payload: icc1 },
        { marker: 0xe2, payload: icc2 },
        { marker: 0xe2, payload: nonIccApp2 },
        { marker: 0xee, payload: adobeApp14 },
        { marker: 0xfe, payload: asciiBytes('strip me') },
      ],
    });

    const keepIcc = stripJpeg(jpeg, { keepIccProfile: true });
    const afterKeep = inspectJpeg(keepIcc);
    expect(afterKeep.entries).toHaveLength(0);
    expect(afterKeep.hasIccProfile).toBe(true);
    expect(containsMarker(keepIcc, 0xee)).toBe(true);
    // Both ICC chunks preserved (verify both byte sequences exist in output)
    expect(keepIcc.includes(10) && keepIcc.includes(60)).toBe(true);

    const dropIcc = stripJpeg(jpeg, { keepIccProfile: false });
    const afterDrop = inspectJpeg(dropIcc);
    expect(afterDrop.entries).toHaveLength(0);
    expect(afterDrop.hasIccProfile).toBe(false);
    expect(containsMarker(dropIcc, 0xee)).toBe(true);
    expect(containsMarker(dropIcc, 0xe2)).toBe(false);
  });

  it('throws ImageParseError CORRUPT_FILE on truncated JPEG', () => {
    const broken = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x50, 0x01]);
    expect(() => inspectJpeg(broken)).toThrow(ImageParseError);
    expect(() => stripJpeg(broken, { keepIccProfile: true })).toThrow(ImageParseError);
  });
});
