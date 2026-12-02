import { describe, it, expect } from 'vitest';
import { inspectImage, cleanImage, buildCleanFileName } from '../src/core/engine';
import { asciiBytes, buildJpegFixture, buildPngFixture, buildWebpFixture } from './fixtures';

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
});
