import { describe, it, expect } from 'vitest';
import { inspectPng, stripPng } from '../src/core/png';
import { ImageParseError } from '../src/core/types';
import { asciiBytes, buildMinimalTiffExif, buildPngFixture, concatBytes } from './fixtures';

async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe('PNG inspector & lossless stripper', () => {
  it('detects caBX C2PA, tEXt ComfyUI prompt, compressed zTXt SD parameters, iTXt XMP, eXIf, tIME, and iCCP', async () => {
    const ztxtCompressed = await deflateBytes(
      asciiBytes('cinematic portrait\nNegative prompt: blurry\nSteps: 28, Sampler: Euler a'),
    );
    const ztxtData = concatBytes([asciiBytes('parameters\0'), new Uint8Array([0]), ztxtCompressed]);

    const xmpXml = `<x:xmpmeta><rdf:RDF><rdf:Description iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>`;
    const itxtData = concatBytes([
      asciiBytes('XML:com.adobe.xmp\0'),
      new Uint8Array([0, 0]), // uncompressed, method 0
      asciiBytes('\0\0'), // empty language tag & translated keyword
      asciiBytes(xmpXml),
    ]);

    const cabxData = asciiBytes('....jumb....c2pa....claim_generator: OpenAI GPT-4o\0c2pa.created');
    const iccpData = concatBytes([asciiBytes('Display P3\0'), new Uint8Array([0, 0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])]);
    const exifData = buildMinimalTiffExif({ software: 'ComfyUI' });
    const timeData = new Uint8Array([0x07, 0xea, 12, 2, 10, 30, 0]); // 2026-12-02 10:30:00

    const png = buildPngFixture({
      width: 512,
      height: 512,
      extraChunks: [
        { type: 'iCCP', data: iccpData },
        { type: 'caBX', data: cabxData },
        { type: 'tEXt', data: asciiBytes('prompt\0{"3":{"class_type":"KSampler"}}') },
        { type: 'zTXt', data: ztxtData },
        { type: 'iTXt', data: itxtData },
        { type: 'eXIf', data: exifData },
        { type: 'tIME', data: timeData },
      ],
    });

    const report = await inspectPng(png);
    expect(report.format).toBe('png');
    expect(report.dimensions).toEqual({ width: 512, height: 512 });
    expect(report.hasIccProfile).toBe(true);
    expect(report.iccProfileName).toBe('Display P3');
    expect(report.aiCount).toBe(5); // caBX, tEXt prompt, zTXt parameters, iTXt XMP, eXIf ComfyUI
    expect(report.otherCount).toBe(1); // tIME
    expect(report.entries.some((e) => e.kind === 'c2pa')).toBe(true);
    expect(report.entries.some((e) => e.kind === 'iptc_ai')).toBe(true);
    expect(report.entries.some((e) => e.label === 'Stable Diffusion Parameters')).toBe(true);
  });

  it('strips all metadata losslessly while keeping iCCP when keepIccProfile=true and preserving exact IDAT digest', async () => {
    const iccpData = concatBytes([asciiBytes('Display P3\0'), new Uint8Array([0, 0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])]);
    const png = buildPngFixture({
      extraChunks: [
        { type: 'iCCP', data: iccpData },
        { type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') },
        { type: 'tEXt', data: asciiBytes('workflow\0{"nodes":[]}') },
        { type: 'sRGB', data: new Uint8Array([0]) },
      ],
    });

    const before = await inspectPng(png);
    const cleaned = stripPng(png, { keepIccProfile: true });
    const after = await inspectPng(cleaned);

    expect(after.entries).toHaveLength(0);
    expect(after.aiCount).toBe(0);
    expect(after.hasIccProfile).toBe(true);
    expect(after.pixelDigest).toBe(before.pixelDigest);
    expect(cleaned.length).toBeLessThan(png.length);
  });

  it('strips iCCP when keepIccProfile=false while preserving exact IDAT digest', async () => {
    const iccpData = concatBytes([asciiBytes('Display P3\0'), new Uint8Array([0, 0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])]);
    const png = buildPngFixture({
      extraChunks: [
        { type: 'iCCP', data: iccpData },
        { type: 'tEXt', data: asciiBytes('parameters\0Steps: 20') },
      ],
    });

    const before = await inspectPng(png);
    const cleaned = stripPng(png, { keepIccProfile: false });
    const after = await inspectPng(cleaned);

    expect(after.entries).toHaveLength(0);
    expect(after.hasIccProfile).toBe(false);
    expect(after.pixelDigest).toBe(before.pixelDigest);
  });

  it('throws ImageParseError CORRUPT_FILE on truncated PNG chunk (Review Focus #5)', async () => {
    const valid = buildPngFixture();
    const truncated = valid.subarray(0, valid.length - 10);
    await expect(inspectPng(truncated)).rejects.toThrow(ImageParseError);
    expect(() => stripPng(truncated, { keepIccProfile: true })).toThrow(ImageParseError);
  });
});
