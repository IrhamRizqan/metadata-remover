import { describe, it, expect } from 'vitest';
import { parseExif } from '../src/core/exif';
import { parseXmp, parsePhotoshopIptc } from '../src/core/xmp';
import { parseC2pa } from '../src/core/c2pa';
import {
  classifyPngTextChunk,
  classifyExifResult,
  classifyXmpResult,
  classifyIptcFields,
  createC2paEntry,
  classifyVideoTag,
} from '../src/core/classifier';
import { asciiBytes, buildMinimalTiffExif, concatBytes } from './fixtures';

function buildApp13Iptc(records: Array<{ dataset: number; value: string }>): Uint8Array {
  const iptcParts: Uint8Array[] = [];
  for (const r of records) {
    const val = asciiBytes(r.value);
    const rec = new Uint8Array(5 + val.length);
    rec[0] = 0x1c;
    rec[1] = 0x02;
    rec[2] = r.dataset & 0xff;
    rec[3] = (val.length >>> 8) & 0xff;
    rec[4] = val.length & 0xff;
    rec.set(val, 5);
    iptcParts.push(rec);
  }
  const iptcData = concatBytes(iptcParts);
  const paddedLen = iptcData.length + (iptcData.length & 1);
  const block = new Uint8Array(12 + paddedLen);
  block.set(asciiBytes('8BIM'), 0);
  block[4] = 0x04;
  block[5] = 0x04; // IPTC-NAA resource ID
  block[6] = 0x00; // empty pascal string
  block[7] = 0x00; // pad to even
  new DataView(block.buffer).setUint32(8, iptcData.length, false);
  block.set(iptcData, 12);
  return concatBytes([asciiBytes('Photoshop 3.0\0'), block]);
}

describe('metadata decoders & AI classifier', () => {
  it('parses little-endian and big-endian TIFF/EXIF tags including Software, Orientation, and GPS', () => {
    const tiffLe = buildMinimalTiffExif({
      orientation: 6,
      software: 'Adobe Firefly',
      make: 'VirtualCam',
      hasGps: true,
    });
    const exif = parseExif(tiffLe);
    expect(exif.orientation).toBe(6);
    expect(exif.fields.Software).toBe('Adobe Firefly');
    expect(exif.fields.Make).toBe('VirtualCam');
    expect(exif.hasGps).toBe(true);

    const entries = classifyExifResult(exif, 'JPEG APP1 (EXIF)', tiffLe.length);
    expect(entries.some((e) => e.category === 'ai' && e.label.includes('EXIF'))).toBe(true);

    const tiffBe = buildMinimalTiffExif({ bigEndian: true, orientation: 1, software: 'Canon' });
    const exifBe = parseExif(tiffBe);
    expect(exifBe.orientation).toBe(1);
    expect(exifBe.fields.Software).toBe('Canon');
  });

  it('extracts IPTC DigitalSourceType and CreatorTool from XMP XML and classifies trainedAlgorithmicMedia as AI', () => {
    const xmpXml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF>
      <rdf:Description
        iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
        xmp:CreatorTool="ChatGPT / DALL-E 3"
        photoshop:Credit="Made with Google AI" />
    </rdf:RDF></x:xmpmeta>`;
    const parsed = parseXmp(xmpXml);
    expect(parsed.digitalSourceType).toContain('trainedAlgorithmicMedia');
    expect(parsed.creatorTool).toBe('ChatGPT / DALL-E 3');
    expect(parsed.credit).toBe('Made with Google AI');

    const entries = classifyXmpResult(parsed, 'JPEG APP1 (XMP)', xmpXml.length);
    expect(entries.some((e) => e.category === 'ai' && e.kind === 'iptc_ai')).toBe(true);
  });

  it('parses Photoshop APP13 8BIM 0x0404 IPTC-IIM records and classifies AI Credit', () => {
    const app13 = buildApp13Iptc([
      { dataset: 110, value: 'Made with Google AI' },
      { dataset: 120, value: 'A cyberpunk alley at dusk' },
    ]);
    const fields = parsePhotoshopIptc(app13);
    expect(fields.Credit).toBe('Made with Google AI');
    expect(fields.Caption).toBe('A cyberpunk alley at dusk');

    const entries = classifyIptcFields(fields, 'JPEG APP13 (IPTC)', app13.length);
    expect(entries.some((e) => e.category === 'ai')).toBe(true);
  });

  it('detects C2PA JUMBF bytes and extracts readable claim generator text', () => {
    const fakeJumbf = asciiBytes('....jumb....c2pa....claim_generator..OpenAI GPT-4o\0..c2pa.created..trainedAlgorithmicMedia..');
    const parsed = parseC2pa(fakeJumbf);
    expect(parsed.isC2pa).toBe(true);
    expect(parsed.claimGenerator).toContain('OpenAI');
    expect(parsed.actions).toContain('c2pa.created');

    const entry = createC2paEntry(parsed, 'PNG caBX', fakeJumbf.length);
    expect(entry.category).toBe('ai');
    expect(entry.kind).toBe('c2pa');
  });

  it('classifies ComfyUI/SD/Midjourney PNG chunks as AI and generic text as Other', () => {
    const comfy = classifyPngTextChunk('workflow', '{"nodes":[{"type":"KSampler"}]}', 'PNG tEXt', 32);
    expect(comfy.category).toBe('ai');
    expect(comfy.kind).toBe('png_prompt');

    const sd = classifyPngTextChunk('parameters', 'masterpiece\nNegative prompt: blurry\nSteps: 20', 'PNG tEXt', 48);
    expect(sd.category).toBe('ai');

    const generic = classifyPngTextChunk('Title', 'Sunset Vacation', 'PNG tEXt', 20);
    expect(generic.category).toBe('other');
  });

  it('extracts iptcExt:DigitalSourceType from rdf:resource attribute syntax in XMP', () => {
    const xmpRdfResource = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF>
      <rdf:Description xmlns:iptcExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <iptcExt:DigitalSourceType rdf:resource="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>
      </rdf:Description>
    </rdf:RDF></x:xmpmeta>`;
    const parsed = parseXmp(xmpRdfResource);
    expect(parsed.digitalSourceType).toBe(
      'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    );
    const entries = classifyXmpResult(parsed, 'JPEG APP1 (XMP)', xmpRdfResource.length);
    expect(entries).toHaveLength(1);
    expect(entries[0].category).toBe('ai');
    expect(entries[0].kind).toBe('iptc_ai');
    expect(entries[0].label).toBe('IPTC DigitalSourceType');
  });

  it('classifies A1111/Forge Stable Diffusion parameter blocks in EXIF UserComment as AI Traces', () => {
    const entries = classifyExifResult(
      {
        fields: {
          UserComment:
            'masterpiece, portrait of a cat\nNegative prompt: blurry, lowres\nSteps: 28, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 123456',
        },
        hasGps: false,
      },
      'JPEG APP1 (EXIF)',
      140,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].category).toBe('ai');
    expect(entries[0].label).toContain('UserComment');
  });

  it('classifies video AI tags (Sora, Veo, Kling, ComfyUI JSON, DigitalSourceType) vs generic encoder tags', () => {
    const sora = classifyVideoTag('com.apple.quicktime.software', 'OpenAI Sora 2', 'MP4 moov/meta', 32);
    expect(sora.category).toBe('ai');

    const kling = classifyVideoTag('Encoder / Tool', 'Kling AI v1.6', 'MP4 moov/udta/meta', 24);
    expect(kling.category).toBe('ai');

    const comfy = classifyVideoTag(
      'Comment',
      '{"1":{"class_type":"VHS_VideoCombine","inputs":{"frame_rate":24}}}',
      'MP4 moov/udta/meta',
      70,
    );
    expect(comfy.category).toBe('ai');

    const iptc = classifyVideoTag(
      'digital_source_type',
      'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      'MP4 moov/meta',
      80,
    );
    expect(iptc.category).toBe('ai');
    expect(iptc.kind).toBe('iptc_ai');

    const lavf = classifyVideoTag('Encoder / Tool', 'Lavf60.16.100', 'MP4 moov/udta/meta', 20);
    expect(lavf.category).toBe('other');
  });
});
