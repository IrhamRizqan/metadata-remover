import { describe, it, expect } from 'vitest';
import { inspectImage, cleanImage, inspectMedia, cleanMedia, buildCleanFileName } from '../src/core/engine';
import { BlobByteSource } from '../src/core/source';
import {
  asciiBytes,
  buildJpegFixture,
  buildMp4Fixture,
  buildPngFixture,
  buildWebpFixture,
  C2PA_UUID_BYTES,
  makeIsoBox,
  makeUuidBox,
} from './fixtures';

describe('unified engine', () => {
  it('cleans PNG, JPEG, and WebP end-to-end with verified 0 metadata and pixelDigestMatched=true', async () => {
    const png = buildPngFixture({
      extraChunks: [
        { type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') },
        { type: 'tEXt', data: asciiBytes('prompt\0{"1":{"class_type":"KSampler"}}') },
      ],
    });
    const jpeg = buildJpegFixture({
      segments: [
        { marker: 0xeb, payload: asciiBytes('jumb c2pa Adobe Firefly') },
        { marker: 0xfe, payload: asciiBytes('AI generated') },
      ],
    });
    const webp = buildWebpFixture({
      vp8xFlags: 0x04,
      chunks: [
        { fourCC: 'XMP ', payload: asciiBytes('<x:xmpmeta><rdf:Description iptcExt:DigitalSourceType="trainedAlgorithmicMedia"/></x:xmpmeta>') },
      ],
    });

    for (const [bytes, name] of [
      [png, 'render.png'],
      [jpeg, 'photo.jpg'],
      [webp, 'art.webp'],
    ] as const) {
      const res = await cleanImage(bytes, { keepIccProfile: true }, name);
      expect(res.before.aiCount).toBeGreaterThan(0);
      expect(res.after.entries).toHaveLength(0);
      expect(res.after.aiCount).toBe(0);
      expect(res.pixelDigestMatched).toBe(true);
      expect(res.bytesRemoved).toBeGreaterThan(0);
      expect(res.cleanedBytes).toBe(res.output.length);
    }
  });

  it('uses true detected format extension for misnamed files and avoids -clean-clean (Review Focus #1)', async () => {
    const webpBytes = buildWebpFixture({
      vp8xFlags: 0x04,
      chunks: [{ fourCC: 'XMP ', payload: asciiBytes('<x:xmpmeta/>') }],
    });
    const res = await cleanImage(webpBytes, { keepIccProfile: true }, 'generated.png');
    expect(res.format).toBe('webp');
    expect(res.outputFileName).toBe('generated-clean.webp');

    expect(buildCleanFileName('photo-clean.jpeg', 'jpeg')).toBe('photo-clean.jpg');
    expect(buildCleanFileName('untitled', 'png')).toBe('untitled-clean.png');
    expect(buildCleanFileName('', 'webp')).toBe('image-clean.webp');
  });

  it('rejects empty and unsupported files with structured ImageParseError codes (Review Focus #5)', async () => {
    await expect(inspectImage(new Uint8Array())).rejects.toMatchObject({ code: 'EMPTY_FILE' });
    await expect(inspectImage(asciiBytes('not an image at all'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
  });

  it('cleans MP4 and MOV via cleanMedia (BlobByteSource), fixes misnamed extensions, and rejects HEIC/AVIF ftyp', async () => {
    const { bytes: mp4Bytes } = buildMp4Fixture({
      topLevelBeforeMoov: [makeUuidBox(C2PA_UUID_BYTES, asciiBytes('jumb c2pa OpenAI Sora'))],
    });
    const res = await cleanMedia(
      new BlobByteSource(new Blob([new Uint8Array(mp4Bytes)])),
      { keepIccProfile: true },
      'clip.png', // misnamed extension!
    );
    expect(res.format).toBe('mp4');
    expect(res.mediaKind).toBe('video');
    expect(res.outputFileName).toBe('clip-clean.mp4');
    expect(res.before.aiCount).toBe(1);
    expect(res.after.entries).toHaveLength(0);
    expect(res.pixelDigestMatched).toBe(true);
    expect(res.outputBlob.size).toBe(res.cleanedBytes);

    const heicFake = makeIsoBox('ftyp', asciiBytes('heic\0\0\0\0mif1heic'));
    await expect(inspectMedia(heicFake)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });

  it('supports selective per-metadata removal across PNG, JPEG, WebP, and MP4', async () => {
    // PNG: 2 chunks (AI prompt + other comment) -> strip only AI prompt
    const png = buildPngFixture({
      extraChunks: [
        { type: 'tEXt', data: asciiBytes('prompt\0{"1":{"class_type":"KSampler"}}') },
        { type: 'tEXt', data: asciiBytes('Author\0Irham') },
      ],
    });
    const pngReport = await inspectMedia(png);
    expect(pngReport.entries).toHaveLength(2);
    const pngAiId = pngReport.entries.find((e) => e.category === 'ai')!.id!;
    const pngRes = await cleanMedia(png, { keepIccProfile: true, selectedIds: [pngAiId] }, 'art.png');
    expect(pngRes.after.aiCount).toBe(0);
    expect(pngRes.after.entries).toHaveLength(1);
    expect(pngRes.after.entries[0].rawValue).toContain('Irham');
    expect(pngRes.pixelDigestMatched).toBe(true);

    // JPEG: APP11 (C2PA) + COM (camera note) -> strip only APP11
    const jpeg = buildJpegFixture({
      segments: [
        { marker: 0xeb, payload: asciiBytes('jumb c2pa OpenAI') },
        { marker: 0xfe, payload: asciiBytes('Vacation photo') },
      ],
    });
    const jpegReport = await inspectMedia(jpeg);
    const jpegAiId = jpegReport.entries.find((e) => e.category === 'ai')!.unitId!;
    const jpegRes = await cleanMedia(jpeg, { keepIccProfile: true, selectedIds: [jpegAiId] }, 'photo.jpg');
    expect(jpegRes.after.aiCount).toBe(0);
    expect(jpegRes.after.entries).toHaveLength(1);
    expect(jpegRes.after.entries[0].rawValue).toBe('Vacation photo');
    expect(jpegRes.pixelDigestMatched).toBe(true);

    // WebP: EXIF + XMP -> strip only XMP and verify VP8X EXIF flag stays set
    const webp = buildWebpFixture({
      vp8xFlags: 0x08 | 0x04,
      chunks: [
        { fourCC: 'EXIF', payload: asciiBytes('Exif\0\0MM\0*\0\0\0\x08\0\0') },
        { fourCC: 'XMP ', payload: asciiBytes('<x:xmpmeta><rdf:Description iptcExt:DigitalSourceType="trainedAlgorithmicMedia"/></x:xmpmeta>') },
      ],
    });
    const webpReport = await inspectMedia(webp);
    const webpAiId = webpReport.entries.find((e) => e.category === 'ai')!.id!;
    const webpRes = await cleanMedia(webp, { keepIccProfile: true, selectedIds: [webpAiId] }, 'pic.webp');
    expect(webpRes.after.aiCount).toBe(0);
    expect(webpRes.after.entries).toHaveLength(1);
    expect(webpRes.after.entries[0].kind).toBe('exif');
    expect(webpRes.pixelDigestMatched).toBe(true);

    // MP4: C2PA uuid + udta -> strip only C2PA uuid
    const { bytes: mp4 } = buildMp4Fixture({
      topLevelBeforeMoov: [makeUuidBox(C2PA_UUID_BYTES, asciiBytes('jumb c2pa Sora'))],
      moovExtraBoxes: [makeIsoBox('udta', makeIsoBox('XMP_', asciiBytes('<x:xmpmeta><dc:creator>User</dc:creator></x:xmpmeta>')))],
    });
    const mp4Report = await inspectMedia(mp4);
    expect(mp4Report.entries.length).toBeGreaterThanOrEqual(2);
    const mp4AiId = mp4Report.entries.find((e) => e.category === 'ai')!.unitId!;
    const mp4Res = await cleanMedia(
      new BlobByteSource(new Blob([new Uint8Array(mp4)])),
      { keepIccProfile: true, selectedIds: [mp4AiId] },
      'vid.mp4',
    );
    expect(mp4Res.after.aiCount).toBe(0);
    expect(mp4Res.after.entries.length).toBeGreaterThanOrEqual(1);
    expect(mp4Res.pixelDigestMatched).toBe(true);
  });
});
