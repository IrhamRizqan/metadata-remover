import { parseC2pa } from './c2pa';
import {
  classifyExifResult,
  classifyPngTextChunk,
  classifyXmpResult,
  createC2paEntry,
  pushTaggedEntries,
} from './classifier';
import { PNG_SIGNATURE, readDimensions } from './detect';
import { parseExif } from './exif';
import { digestChunks } from './hash';
import { ImageParseError, type CleanOptions, type InspectionReport, type MetadataEntry } from './types';
import { parseXmp } from './xmp';

const SAFE_ANCILLARY_CHUNKS = new Set([
  'tRNS',
  'cHRM',
  'gAMA',
  'sBIT',
  'sRGB',
  'pHYs',
  'bKGD',
  'hIST',
  // APNG animation chunks
  'acTL',
  'fcTL',
  'fdAT',
]);

const latin1Decoder = new TextDecoder('latin1');
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

interface PngChunkView {
  type: string;
  start: number;
  end: number;
  data: Uint8Array;
  isCritical: boolean;
}

function parsePngChunks(bytes: Uint8Array): PngChunkView[] {
  if (bytes.length < 20) {
    throw new ImageParseError('CORRUPT_FILE', 'PNG file is truncated.');
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new ImageParseError('CORRUPT_FILE', 'Invalid PNG signature.');
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: PngChunkView[] = [];
  let offset = 8;
  let seenIhdr = false;
  let seenIend = false;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new ImageParseError('CORRUPT_FILE', 'Truncated PNG chunk header.');
    }
    const length = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + length;
    if (length > 0x7fffffff || chunkEnd > bytes.length) {
      throw new ImageParseError('CORRUPT_FILE', 'Truncated PNG chunk payload.');
    }

    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const isCritical = (bytes[offset + 4] & 0x20) === 0;
    const data = bytes.subarray(offset + 8, offset + 8 + length);

    chunks.push({ type, start: offset, end: chunkEnd, data, isCritical });
    if (type === 'IHDR') seenIhdr = true;
    offset = chunkEnd;

    if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIend) {
    throw new ImageParseError('CORRUPT_FILE', 'PNG is missing required IHDR or IEND chunk.');
  }

  return chunks;
}

async function inflateZlib(compressed: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

function findNullByte(bytes: Uint8Array, start = 0): number {
  for (let i = start; i < bytes.length; i++) {
    if (bytes[i] === 0) return i;
  }
  return -1;
}

export async function inspectPng(bytes: Uint8Array): Promise<InspectionReport> {
  const chunks = parsePngChunks(bytes);
  const entries: MetadataEntry[] = [];
  const pixelPayloads: Uint8Array[] = [];
  let hasIccProfile = false;
  let iccProfileName: string | undefined;
  let orientationWarning = false;

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    const unitId = `png:chunk:${chunkIdx}`;
    if (chunk.type === 'IDAT' || chunk.type === 'fdAT') {
      pixelPayloads.push(chunk.data);
      continue;
    }

    if (chunk.type === 'iCCP') {
      hasIccProfile = true;
      const nullIdx = findNullByte(chunk.data);
      if (nullIdx > 0) {
        iccProfileName = latin1Decoder.decode(chunk.data.subarray(0, nullIdx)).trim() || undefined;
      }
      continue;
    }

    if (chunk.isCritical || SAFE_ANCILLARY_CHUNKS.has(chunk.type)) {
      continue;
    }

    const totalSize = chunk.end - chunk.start;

    if (chunk.type === 'caBX') {
      const c2pa = parseC2pa(chunk.data);
      if (c2pa.isC2pa) {
        pushTaggedEntries(entries, unitId, [createC2paEntry(c2pa, 'PNG caBX', totalSize)]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: 'ai',
            kind: 'c2pa',
            label: 'C2PA Content Credentials',
            summary: `PNG caBX credentials chunk (${totalSize} bytes)`,
            rawValue: `PNG caBX chunk (${totalSize} bytes)`,
            source: 'PNG caBX',
            byteSize: totalSize,
          },
        ]);
      }
      continue;
    }

    if (chunk.type === 'tEXt') {
      const nullIdx = findNullByte(chunk.data);
      const keyword = nullIdx >= 0 ? latin1Decoder.decode(chunk.data.subarray(0, nullIdx)) : 'tEXt';
      const text = nullIdx >= 0 ? latin1Decoder.decode(chunk.data.subarray(nullIdx + 1)) : '';
      pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, 'PNG tEXt', totalSize)]);
      continue;
    }

    if (chunk.type === 'zTXt') {
      const nullIdx = findNullByte(chunk.data);
      const keyword = nullIdx >= 0 ? latin1Decoder.decode(chunk.data.subarray(0, nullIdx)) : 'zTXt';
      let text = '';
      if (nullIdx >= 0 && nullIdx + 2 <= chunk.data.length) {
        const inflated = await inflateZlib(chunk.data.subarray(nullIdx + 2));
        text = inflated ? latin1Decoder.decode(inflated) : '(compressed zTXt payload)';
      }
      pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, 'PNG zTXt', totalSize)]);
      continue;
    }

    if (chunk.type === 'iTXt') {
      const kEnd = findNullByte(chunk.data);
      if (kEnd >= 0 && kEnd + 3 <= chunk.data.length) {
        const keyword = latin1Decoder.decode(chunk.data.subarray(0, kEnd));
        const compressionFlag = chunk.data[kEnd + 1];
        const langEnd = findNullByte(chunk.data, kEnd + 3);
        const transEnd = langEnd >= 0 ? findNullByte(chunk.data, langEnd + 1) : -1;
        const textBytes = transEnd >= 0 ? chunk.data.subarray(transEnd + 1) : new Uint8Array(0);
        let text = '';
        if (compressionFlag === 1) {
          const inflated = await inflateZlib(textBytes);
          text = inflated ? utf8Decoder.decode(inflated) : '(compressed iTXt payload)';
        } else {
          text = utf8Decoder.decode(textBytes);
        }

        if (keyword === 'XML:com.adobe.xmp' || text.includes('<x:xmpmeta') || text.includes('<rdf:RDF')) {
          pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(text), 'PNG iTXt (XMP)', totalSize));
        } else {
          pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, 'PNG iTXt', totalSize)]);
        }
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: 'other',
            kind: 'chunk',
            label: 'PNG iTXt Chunk',
            summary: `${totalSize} bytes`,
            rawValue: `Malformed iTXt chunk (${totalSize} bytes)`,
            source: 'PNG iTXt',
            byteSize: totalSize,
          },
        ]);
      }
      continue;
    }

    if (chunk.type === 'eXIf') {
      const exif = parseExif(chunk.data);
      if (exif.orientation !== undefined && exif.orientation !== 1) {
        orientationWarning = true;
      }
      pushTaggedEntries(entries, unitId, classifyExifResult(exif, 'PNG eXIf', totalSize));
      continue;
    }

    if (chunk.type === 'tIME' && chunk.data.length >= 7) {
      const v = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
      const year = v.getUint16(0, false);
      const mon = String(chunk.data[2]).padStart(2, '0');
      const day = String(chunk.data[3]).padStart(2, '0');
      const hr = String(chunk.data[4]).padStart(2, '0');
      const min = String(chunk.data[5]).padStart(2, '0');
      const sec = String(chunk.data[6]).padStart(2, '0');
      const stamp = `${year}-${mon}-${day} ${hr}:${min}:${sec} UTC`;
      pushTaggedEntries(entries, unitId, [
        {
          category: 'other',
          kind: 'chunk',
          label: 'PNG Modification Time (tIME)',
          summary: stamp,
          rawValue: `tIME: ${stamp}`,
          source: 'PNG tIME',
          byteSize: totalSize,
        },
      ]);
      continue;
    }

    pushTaggedEntries(entries, unitId, [
      {
        category: 'other',
        kind: 'chunk',
        label: `PNG Ancillary Chunk (${chunk.type})`,
        summary: `${totalSize} bytes`,
        rawValue: `PNG chunk ${chunk.type} (${totalSize} bytes)`,
        source: `PNG ${chunk.type}`,
        byteSize: totalSize,
      },
    ]);
  }

  const lastChunk = chunks[chunks.length - 1];
  if (lastChunk && lastChunk.end < bytes.length) {
    const trailingBytes = bytes.length - lastChunk.end;
    pushTaggedEntries(entries, 'png:trailing', [
      {
        category: 'other',
        kind: 'trailing',
        label: 'Trailing Data After IEND',
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after PNG IEND chunk`,
        source: 'PNG Post-IEND',
        byteSize: trailingBytes,
      },
    ]);
  }

  const aiCount = entries.filter((e) => e.category === 'ai').length;
  const otherCount = entries.length - aiCount;

  return {
    format: 'png',
    mediaKind: 'image',
    dimensions: readDimensions(bytes, 'png'),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    iccProfileName,
    orientationWarning,
    pixelDigest: digestChunks(pixelPayloads),
  };
}

export function stripPng(
  bytes: Uint8Array,
  options: CleanOptions,
  stripUnitIds?: Set<string>,
): Uint8Array {
  const chunks = parsePngChunks(bytes);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let totalLength = 8;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const isSafe = chunk.isCritical || SAFE_ANCILLARY_CHUNKS.has(chunk.type);
    const keepChunk =
      isSafe ||
      (chunk.type === 'iCCP'
        ? options.keepIccProfile
        : stripUnitIds !== undefined && !stripUnitIds.has(`png:chunk:${i}`));

    if (keepChunk) {
      const slice = bytes.subarray(chunk.start, chunk.end);
      kept.push(slice);
      totalLength += slice.length;
    }
  }

  const lastChunk = chunks[chunks.length - 1];
  if (stripUnitIds !== undefined && !stripUnitIds.has('png:trailing') && lastChunk && lastChunk.end < bytes.length) {
    const trailing = bytes.subarray(lastChunk.end);
    kept.push(trailing);
    totalLength += trailing.length;
  }

  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of kept) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
