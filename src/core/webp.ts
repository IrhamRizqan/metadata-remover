import { parseC2pa } from './c2pa';
import {
  classifyExifResult,
  classifyXmpResult,
  createC2paEntry,
  isAiSignature,
  pushTaggedEntries,
} from './classifier';
import { readDimensions } from './detect';
import { parseExif } from './exif';
import { digestChunks } from './hash';
import { ImageParseError, type CleanOptions, type InspectionReport, type MetadataEntry } from './types';
import { parseXmp } from './xmp';

const BITSTREAM_CHUNKS = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANMF']);
const KEEP_IMAGE_CHUNKS = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF']);

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

interface WebpChunkView {
  fourCC: string;
  start: number;
  end: number; // includes padding byte if odd size
  size: number;
  payload: Uint8Array;
}

function parseWebpChunks(bytes: Uint8Array): { chunks: WebpChunkView[]; trailingBytes: number } {
  if (
    bytes.length < 20 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    throw new ImageParseError('CORRUPT_FILE', 'Invalid WebP RIFF header.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  const riffEnd = Math.min(bytes.length, 8 + riffSize);

  if (8 + riffSize > bytes.length) {
    throw new ImageParseError('CORRUPT_FILE', 'WebP RIFF container size exceeds file length.');
  }

  const chunks: WebpChunkView[] = [];
  let offset = 12;

  while (offset + 8 <= riffEnd) {
    const fourCC = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    const paddedEnd = payloadEnd + (size & 1);

    if (payloadEnd > riffEnd) {
      throw new ImageParseError('CORRUPT_FILE', `Truncated WebP chunk (${fourCC}).`);
    }

    chunks.push({
      fourCC,
      start: offset,
      end: Math.min(paddedEnd, riffEnd),
      size,
      payload: bytes.subarray(payloadStart, payloadEnd),
    });

    offset = paddedEnd;
  }

  if (chunks.length === 0) {
    throw new ImageParseError('CORRUPT_FILE', 'WebP contains no image chunks.');
  }

  return { chunks, trailingBytes: bytes.length - riffEnd };
}

function hasExifPrefix(payload: Uint8Array): boolean {
  return (
    payload.length >= 6 &&
    payload[0] === 0x45 &&
    payload[1] === 0x78 &&
    payload[2] === 0x69 &&
    payload[3] === 0x66 &&
    payload[4] === 0x00 &&
    payload[5] === 0x00
  );
}

export function inspectWebp(bytes: Uint8Array): InspectionReport {
  const { chunks, trailingBytes } = parseWebpChunks(bytes);
  const entries: MetadataEntry[] = [];
  const pixelPayloads: Uint8Array[] = [];
  let hasIccProfile = false;
  let orientationWarning = false;

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    const unitId = `webp:chunk:${chunkIdx}`;
    if (BITSTREAM_CHUNKS.has(chunk.fourCC)) {
      pixelPayloads.push(chunk.payload);
      continue;
    }

    if (chunk.fourCC === 'VP8X' || chunk.fourCC === 'ANIM') {
      continue;
    }

    if (chunk.fourCC === 'ICCP') {
      hasIccProfile = true;
      continue;
    }

    const totalSize = chunk.end - chunk.start;

    if (chunk.fourCC === 'EXIF') {
      const tiff = hasExifPrefix(chunk.payload) ? chunk.payload.subarray(6) : chunk.payload;
      const exif = parseExif(tiff);
      if (exif.orientation !== undefined && exif.orientation !== 1) {
        orientationWarning = true;
      }
      pushTaggedEntries(entries, unitId, classifyExifResult(exif, 'WebP EXIF', totalSize));
      continue;
    }

    if (chunk.fourCC === 'XMP ') {
      const xml = utf8Decoder.decode(chunk.payload);
      pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(xml), 'WebP XMP', totalSize));
      continue;
    }

    if (chunk.fourCC === 'C2PA') {
      const c2pa = parseC2pa(chunk.payload);
      if (c2pa.isC2pa) {
        pushTaggedEntries(entries, unitId, [createC2paEntry(c2pa, 'WebP C2PA', totalSize)]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: 'ai',
            kind: 'c2pa',
            label: 'C2PA Content Credentials',
            summary: `WebP C2PA chunk (${totalSize} bytes)`,
            rawValue: `WebP C2PA chunk (${totalSize} bytes)`,
            source: 'WebP C2PA',
            byteSize: totalSize,
          },
        ]);
      }
      continue;
    }

    const preview = utf8Decoder.decode(chunk.payload.subarray(0, Math.min(chunk.payload.length, 512)));
    pushTaggedEntries(entries, unitId, [
      {
        category: isAiSignature(preview) ? 'ai' : 'other',
        kind: 'chunk',
        label: `WebP Chunk (${chunk.fourCC.trim()})`,
        summary: `${totalSize} bytes`,
        rawValue: preview || `WebP chunk ${chunk.fourCC} (${totalSize} bytes)`,
        source: `WebP ${chunk.fourCC}`,
        byteSize: totalSize,
      },
    ]);
  }

  if (trailingBytes > 0) {
    pushTaggedEntries(entries, 'webp:trailing', [
      {
        category: 'other',
        kind: 'trailing',
        label: 'Trailing Data After RIFF',
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after WebP RIFF container`,
        source: 'WebP Post-RIFF',
        byteSize: trailingBytes,
      },
    ]);
  }

  const aiCount = entries.filter((e) => e.category === 'ai').length;
  const otherCount = entries.length - aiCount;

  return {
    format: 'webp',
    mediaKind: 'image',
    dimensions: readDimensions(bytes, 'webp'),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    orientationWarning,
    pixelDigest: digestChunks(pixelPayloads),
  };
}

function serializeRiffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const paddedSize = payload.length + (payload.length & 1);
  const out = new Uint8Array(8 + paddedSize);
  out[0] = fourCC.charCodeAt(0);
  out[1] = fourCC.charCodeAt(1);
  out[2] = fourCC.charCodeAt(2);
  out[3] = fourCC.charCodeAt(3);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

export function stripWebp(
  bytes: Uint8Array,
  options: CleanOptions,
  stripUnitIds?: Set<string>,
): Uint8Array {
  const { chunks } = parseWebpChunks(bytes);

  let vp8xChunk: WebpChunkView | null = null;
  const keptNonVp8x: WebpChunkView[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.fourCC === 'VP8X') {
      vp8xChunk = chunk;
      continue;
    }
    if (KEEP_IMAGE_CHUNKS.has(chunk.fourCC)) {
      keptNonVp8x.push(chunk);
      continue;
    }
    if (chunk.fourCC === 'ICCP') {
      if (options.keepIccProfile) keptNonVp8x.push(chunk);
      continue;
    }
    if (stripUnitIds !== undefined && !stripUnitIds.has(`webp:chunk:${i}`)) {
      keptNonVp8x.push(chunk);
    }
  }

  const outputParts: Uint8Array[] = [];

  if (vp8xChunk && vp8xChunk.payload.length >= 10) {
    const updatedPayload = new Uint8Array(vp8xChunk.payload);
    const hasKeptExif = keptNonVp8x.some((c) => c.fourCC === 'EXIF');
    const hasKeptXmp = keptNonVp8x.some((c) => c.fourCC === 'XMP ');
    const hasKeptIcc = keptNonVp8x.some((c) => c.fourCC === 'ICCP');

    if (!hasKeptExif) updatedPayload[0] &= ~0x08;
    if (!hasKeptXmp) updatedPayload[0] &= ~0x04;
    if (!hasKeptIcc) updatedPayload[0] &= ~0x20;

    const isSimpleSingleFrame =
      updatedPayload[0] === 0 &&
      keptNonVp8x.length === 1 &&
      (keptNonVp8x[0].fourCC === 'VP8 ' || keptNonVp8x[0].fourCC === 'VP8L');

    if (!isSimpleSingleFrame) {
      outputParts.push(serializeRiffChunk('VP8X', updatedPayload));
    }
  }

  for (const chunk of keptNonVp8x) {
    outputParts.push(serializeRiffChunk(chunk.fourCC, chunk.payload));
  }

  let bodyLength = 0;
  for (const part of outputParts) bodyLength += part.length;

  const output = new Uint8Array(12 + bodyLength);
  output[0] = 0x52; // R
  output[1] = 0x49; // I
  output[2] = 0x46; // F
  output[3] = 0x46; // F
  new DataView(output.buffer).setUint32(4, 4 + bodyLength, true);
  output[8] = 0x57; // W
  output[9] = 0x45; // E
  output[10] = 0x42; // B
  output[11] = 0x50; // P

  let offset = 12;
  for (const part of outputParts) {
    output.set(part, offset);
    offset += part.length;
  }

  return output;
}
