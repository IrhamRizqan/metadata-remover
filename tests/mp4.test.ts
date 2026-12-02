import { describe, it, expect } from 'vitest';
import { inspectMp4, stripMp4 } from '../src/core/mp4';
import { BlobByteSource, MemoryByteSource } from '../src/core/source';
import { ImageParseError } from '../src/core/types';
import {
  asciiBytes,
  buildMp4Fixture,
  C2PA_UUID_BYTES,
  makeIsoBox,
  makeItunesMetaBox,
  makeMdtaMetaBox,
  makeUuidBox,
  XMP_UUID_BYTES,
} from './fixtures';

function findBoxOffsetsInBuffer(bytes: Uint8Array, targetType: string): number[] {
  const results: number[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scan = (start: number, end: number) => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      let headerSize = 8;
      if (size === 1 && pos + 16 <= end) {
        size = view.getUint32(pos + 8, false) * 0x100000000 + view.getUint32(pos + 12, false);
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;
      if (type === targetType) results.push(pos);
      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
        scan(pos + headerSize, pos + size);
      }
      pos += size;
    }
  };
  scan(0, bytes.length);
  return results;
}

describe('MP4 & MOV ISOBMFF inspector & lossless stripper', () => {
  it('detects C2PA UUID, XMP UUID, udta/meta/ilst, mdta keys, trak/udta, trailing bytes, dimensions, duration, and relocates stco accurately (Review Focus #2)', async () => {
    const c2paUuid = makeUuidBox(
      C2PA_UUID_BYTES,
      asciiBytes('....jumb....c2pa....claim_generator: OpenAI Sora\0c2pa.created'),
    );
    const xmpUuid = makeUuidBox(
      XMP_UUID_BYTES,
      asciiBytes('<x:xmpmeta><rdf:RDF><rdf:Description iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>'),
    );
    const udta = makeIsoBox(
      'udta',
      makeItunesMetaBox([
        { fourCC: '\xA9too', value: 'Runway Gen-3' },
        { fourCC: '\xA9cmt', value: '{"1":{"class_type":"VHS_VideoCombine"}}' },
      ]),
    );
    const mdtaMeta = makeMdtaMetaBox([
      { key: 'com.apple.quicktime.software', value: 'Google Veo 2' },
    ]);
    const trakUdta = makeIsoBox('udta', makeIsoBox('\xA9nam', new Uint8Array([0, 4, 0, 0, 0x54, 0x65, 0x73, 0x74])));

    const { bytes, chunkRelOffsets, mdatPayload } = buildMp4Fixture({
      width: 1920,
      height: 1080,
      durationSec: 12,
      moovFirst: true,
      topLevelBeforeMoov: [c2paUuid, xmpUuid],
      moovExtraBoxes: [udta, mdtaMeta],
      trakExtraBoxes: [trakUdta],
      trailingBytes: asciiBytes('TRAILING_JUNK_BYTES'),
    });

    const source = new MemoryByteSource(bytes);
    const before = await inspectMp4(source, 'mp4');
    expect(before.format).toBe('mp4');
    expect(before.mediaKind).toBe('video');
    expect(before.dimensions).toEqual({ width: 1920, height: 1080 });
    expect(before.durationSeconds).toBe(12);
    expect(before.aiCount).toBeGreaterThanOrEqual(5); // C2PA, XMP, Runway, ComfyUI, Veo
    expect(before.entries.some((e) => e.kind === 'c2pa')).toBe(true);
    expect(before.entries.some((e) => e.kind === 'iptc_ai')).toBe(true);
    expect(before.entries.some((e) => e.kind === 'trailing')).toBe(true);

    const cleanedBlob = await stripMp4(source, 'mp4');
    const cleanedBytes = new Uint8Array(await cleanedBlob.arrayBuffer());
    expect(cleanedBytes.length).toBeLessThan(bytes.length);

    // Re-inspect cleaned MP4: 0 metadata & identical mdat digest
    const after = await inspectMp4(new BlobByteSource(cleanedBlob), 'mp4');
    expect(after.entries).toHaveLength(0);
    expect(after.aiCount).toBe(0);
    expect(after.dimensions).toEqual({ width: 1920, height: 1080 });
    expect(after.durationSeconds).toBe(12);
    expect(after.pixelDigest).toBe(before.pixelDigest);

    // Verify every stco chunk offset in cleaned file still points to exact original mdat payload bytes!
    const stcoPositions = findBoxOffsetsInBuffer(cleanedBytes, 'stco');
    expect(stcoPositions).toHaveLength(1);
    const view = new DataView(cleanedBytes.buffer, cleanedBytes.byteOffset, cleanedBytes.byteLength);
    const entryCount = view.getUint32(stcoPositions[0] + 12, false);
    expect(entryCount).toBe(chunkRelOffsets.length);
    for (let i = 0; i < entryCount; i++) {
      const relocatedOffset = view.getUint32(stcoPositions[0] + 16 + i * 4, false);
      const expectedSlice = mdatPayload.subarray(chunkRelOffsets[i], chunkRelOffsets[i] + 8);
      const actualSlice = cleanedBytes.subarray(relocatedOffset, relocatedOffset + 8);
      expect(Array.from(actualSlice)).toEqual(Array.from(expectedSlice));
    }
  });

  it('relocates 64-bit co64 chunk offsets accurately on moov-first MP4 (Review Focus #2)', async () => {
    const c2paUuid = makeUuidBox(C2PA_UUID_BYTES, asciiBytes('jumb c2pa OpenAI Sora'));
    const { bytes, chunkRelOffsets, mdatPayload } = buildMp4Fixture({
      moovFirst: true,
      useCo64: true,
      topLevelBeforeMoov: [c2paUuid],
    });

    const source = new MemoryByteSource(bytes);
    const cleanedBlob = await stripMp4(source, 'mp4');
    const cleanedBytes = new Uint8Array(await cleanedBlob.arrayBuffer());

    const co64Positions = findBoxOffsetsInBuffer(cleanedBytes, 'co64');
    expect(co64Positions).toHaveLength(1);
    const view = new DataView(cleanedBytes.buffer, cleanedBytes.byteOffset, cleanedBytes.byteLength);
    const entryCount = view.getUint32(co64Positions[0] + 12, false);
    expect(entryCount).toBe(chunkRelOffsets.length);
    for (let i = 0; i < entryCount; i++) {
      const relocatedOffset = Number(view.getBigUint64(co64Positions[0] + 16 + i * 8, false));
      const expectedSlice = mdatPayload.subarray(chunkRelOffsets[i], chunkRelOffsets[i] + 8);
      const actualSlice = cleanedBytes.subarray(relocatedOffset, relocatedOffset + 8);
      expect(Array.from(actualSlice)).toEqual(Array.from(expectedSlice));
    }
  });

  it('handles QuickTime MOV with mdat-first and non-FullBox meta + mdta keys (Review Focus #3)', async () => {
    const movMeta = makeMdtaMetaBox(
      [{ key: 'com.apple.quicktime.software', value: 'Kling AI Studio' }],
      false, // QuickTime non-FullBox meta (no 4-byte version/flags!)
    );
    const { bytes } = buildMp4Fixture({
      brand: 'qt  ',
      compatibleBrands: ['qt  '],
      moovFirst: false,
      moovExtraBoxes: [movMeta],
    });

    const source = new BlobByteSource(new Blob([new Uint8Array(bytes)]));
    const before = await inspectMp4(source, 'mov');
    expect(before.format).toBe('mov');
    expect(before.aiCount).toBe(1);
    expect(before.entries[0].summary).toContain('Kling AI');

    const cleanedBlob = await stripMp4(source, 'mov');
    const after = await inspectMp4(new BlobByteSource(cleanedBlob), 'mov');
    expect(after.entries).toHaveLength(0);
    expect(after.pixelDigest).toBe(before.pixelDigest);
  });

  it('preserves exact moof/mdat offsets on fragmented MP4 via free-box zero-fill and removes post-fragment metadata (Review Focus #4)', async () => {
    const preC2pa = makeUuidBox(C2PA_UUID_BYTES, asciiBytes('jumb c2pa OpenAI Sora pre-fragment'));
    const moovUdta = makeIsoBox('udta', makeItunesMetaBox([{ fourCC: '\xA9too', value: 'Sora' }]));
    const postXmp = makeUuidBox(
      XMP_UUID_BYTES,
      asciiBytes('<x:xmpmeta><rdf:Description iptcExt:DigitalSourceType="trainedAlgorithmicMedia"/></x:xmpmeta>'),
    );

    const { bytes } = buildMp4Fixture({
      moovFirst: true,
      fragmented: true,
      topLevelBeforeMoov: [preC2pa],
      moovExtraBoxes: [moovUdta],
      topLevelAfterMdat: [postXmp],
      trailingBytes: asciiBytes('TRAILING'),
    });

    const origMoofPos = findBoxOffsetsInBuffer(bytes, 'moof')[0];
    const origMdatPos = findBoxOffsetsInBuffer(bytes, 'mdat')[0];

    const source = new MemoryByteSource(bytes);
    const before = await inspectMp4(source, 'mp4');
    expect(before.aiCount).toBe(3);

    const cleanedBlob = await stripMp4(source, 'mp4');
    const cleanedBytes = new Uint8Array(await cleanedBlob.arrayBuffer());

    // moof and mdat MUST NOT shift by even 1 byte!
    expect(findBoxOffsetsInBuffer(cleanedBytes, 'moof')[0]).toBe(origMoofPos);
    expect(findBoxOffsetsInBuffer(cleanedBytes, 'mdat')[0]).toBe(origMdatPos);
    // Post-fragment XMP and trailing bytes MUST be removed (file is strictly smaller)
    expect(cleanedBytes.length).toBeLessThan(bytes.length);
    // Zero-filled free boxes must contain no surviving 'Sora' or 'c2pa' text!
    const text = new TextDecoder('latin1').decode(cleanedBytes);
    expect(text).not.toContain('Sora');
    expect(text).not.toContain('c2pa');

    const after = await inspectMp4(new BlobByteSource(cleanedBlob), 'mp4');
    expect(after.entries).toHaveLength(0);
    expect(after.pixelDigest).toBe(before.pixelDigest);
  });

  it('throws ImageParseError CORRUPT_FILE on missing moov/mdat or truncated box', async () => {
    const ftypOnly = makeIsoBox('ftyp', asciiBytes('isom\0\0\x02\0isom'));
    await expect(inspectMp4(new MemoryByteSource(ftypOnly), 'mp4')).rejects.toThrow(ImageParseError);

    const badSize = new Uint8Array([0, 0, 0, 2, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(inspectMp4(new MemoryByteSource(badSize), 'mp4')).rejects.toThrow(ImageParseError);
  });
});
