import { describe, it, expect } from 'vitest';
import { inspectMp4, stripMp4 } from '../src/core/mp4';
import { BlobByteSource, MemoryByteSource } from '../src/core/source';
import { ImageParseError } from '../src/core/types';
import {
  asciiBytes,
  buildMp4Fixture,
  C2PA_UUID_BYTES,
  concatBytes,
  makeIsoBox,
  makeIsoFullBox,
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

  it('handles mvhd v0 and v1 indeterminate duration sentinels without crashing or bogus duration', async () => {
    // v0 sentinel: 0xffffffff
    const { bytes: v0Bytes } = buildMp4Fixture({ durationSec: 5 });
    const mvhdV0Pos = findBoxOffsetsInBuffer(v0Bytes, 'mvhd')[0];
    new DataView(v0Bytes.buffer, v0Bytes.byteOffset, v0Bytes.byteLength).setUint32(
      mvhdV0Pos + 8 + 16,
      0xffffffff,
      false,
    );
    const v0Report = await inspectMp4(new MemoryByteSource(v0Bytes), 'mp4');
    expect(v0Report.durationSeconds).toBeUndefined();

    // v1 sentinel: 0xffffffffffffffff (standard in fMP4)
    const mvhdV1Body = new Uint8Array(108);
    const v1View = new DataView(mvhdV1Body.buffer);
    v1View.setUint32(16, 1000, false); // timescale at offset 16 after version+flags (offset 20 of fullbox payload)
    v1View.setUint32(20, 0xffffffff, false); // duration hi
    v1View.setUint32(24, 0xffffffff, false); // duration lo
    const mvhdV1 = makeIsoFullBox('mvhd', 1, 0, mvhdV1Body);
    const ftyp = makeIsoBox('ftyp', asciiBytes('isom\0\0\x02\0isom'));
    const moov = makeIsoBox('moov', mvhdV1);
    const mdat = makeIsoBox('mdat', new Uint8Array([1, 2, 3, 4]));
    const v1File = concatBytes([ftyp, moov, mdat]);
    const v1Report = await inspectMp4(new MemoryByteSource(v1File), 'mp4');
    expect(v1Report.durationSeconds).toBeUndefined();
  });

  it('formats binary covr image data atoms as compact placeholders instead of UTF-8 mojibake', async () => {
    const fakeJpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xde, 0xad, 0xbe, 0xef]);
    const dataPayload = new Uint8Array(8 + fakeJpegBytes.length);
    new DataView(dataPayload.buffer).setUint32(0, 13, false); // dataType 13 = JPEG
    dataPayload.set(fakeJpegBytes, 8);
    const covrItem = makeIsoBox('covr', makeIsoBox('data', dataPayload));
    const hdlr = makeIsoFullBox(
      'hdlr',
      0,
      0,
      concatBytes([new Uint8Array(4), asciiBytes('mdir'), asciiBytes('appl'), new Uint8Array(9)]),
    );
    const meta = makeIsoFullBox('meta', 0, 0, concatBytes([hdlr, makeIsoBox('ilst', covrItem)]));
    const { bytes } = buildMp4Fixture({ moovExtraBoxes: [makeIsoBox('udta', meta)] });

    const report = await inspectMp4(new MemoryByteSource(bytes), 'mp4');
    const covr = report.entries.find((e) => e.label.includes('covr') || e.rawValue.includes('JPEG'));
    expect(covr).toBeDefined();
    expect(covr!.rawValue).toContain('Embedded JPEG image (10 bytes)');
    expect(covr!.rawValue).not.toContain('\ufffd');
  });

  it('rejects truncated structural boxes (mdat/moof) after earlier moov+mdat instead of silently treating them as trailing bytes', async () => {
    const { bytes } = buildMp4Fixture({ moovFirst: true, fragmented: true });
    // Append a truncated second mdat claiming 500 bytes when only 12 exist
    const truncatedMdat2 = new Uint8Array(12);
    new DataView(truncatedMdat2.buffer).setUint32(0, 500, false);
    truncatedMdat2.set(asciiBytes('mdat'), 4);
    const broken = concatBytes([bytes, truncatedMdat2]);

    await expect(inspectMp4(new MemoryByteSource(broken), 'mp4')).rejects.toThrow(ImageParseError);
  });

  it('zero-fills non-zero free/skip boxes inside moov in fragmented mode', async () => {
    const leakyFree = makeIsoBox('free', asciiBytes('LEAKED_OPENAI_SORA_SECRET'));
    const { bytes } = buildMp4Fixture({
      moovFirst: true,
      fragmented: true,
      moovExtraBoxes: [leakyFree],
    });

    const cleanedBlob = await stripMp4(new MemoryByteSource(bytes), 'mp4');
    const cleanedBytes = new Uint8Array(await cleanedBlob.arrayBuffer());
    const text = new TextDecoder('latin1').decode(cleanedBytes);
    expect(text).not.toContain('LEAKED_OPENAI_SORA_SECRET');
    expect(cleanedBytes.length).toBe(bytes.length);
  });
});
