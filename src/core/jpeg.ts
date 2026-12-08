import { parseC2pa } from './c2pa';
import {
  classifyExifResult,
  classifyIptcFields,
  classifyXmpResult,
  createC2paEntry,
  isAiSignature,
  pushTaggedEntries,
} from './classifier';
import { readDimensions } from './detect';
import { parseExif } from './exif';
import { digestChunks } from './hash';
import { ImageParseError, type CleanOptions, type InspectionReport, type MetadataEntry } from './types';
import { parsePhotoshopIptc, parseXmp } from './xmp';

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('latin1');

const EXIF_PREFIX = 'Exif\0\0';
const XMP_PREFIX = 'http://ns.adobe.com/xap/1.0/\0';
const EXTENDED_XMP_PREFIX = 'http://ns.adobe.com/xmp/extension/\0';
const ICC_PREFIX = 'ICC_PROFILE\0';

type JpegPart =
  | { kind: 'marker'; marker: number; start: number; end: number; payload: Uint8Array }
  | { kind: 'scan'; start: number; end: number; entropyData: Uint8Array }
  | { kind: 'eoi'; start: number; end: number };

function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

function parseJpegStructure(bytes: Uint8Array): { parts: JpegPart[]; trailingBytes: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ImageParseError('CORRUPT_FILE', 'Invalid JPEG SOI header.');
  }

  const parts: JpegPart[] = [];
  let offset = 2;
  let seenEoi = false;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new ImageParseError('CORRUPT_FILE', 'Expected JPEG marker byte 0xFF.');
    }

    const segmentStart = offset;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.length) {
      throw new ImageParseError('CORRUPT_FILE', 'Truncated JPEG marker.');
    }

    const marker = bytes[offset++];

    // Standalone markers without length field
    if (marker === 0xd9) {
      parts.push({ kind: 'eoi', start: segmentStart, end: offset });
      seenEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push({
        kind: 'marker',
        marker,
        start: segmentStart,
        end: offset,
        payload: new Uint8Array(0),
      });
      continue;
    }

    if (offset + 2 > bytes.length) {
      throw new ImageParseError('CORRUPT_FILE', 'Truncated JPEG segment length.');
    }
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new ImageParseError('CORRUPT_FILE', 'Invalid or truncated JPEG segment payload.');
    }

    const payloadStart = offset + 2;
    const segmentEnd = offset + segLen;

    if (marker === 0xda) {
      // SOS: advance through entropy-coded scan data until next real marker
      let scanPos = segmentEnd;
      while (scanPos < bytes.length) {
        if (bytes[scanPos] !== 0xff) {
          scanPos++;
          continue;
        }
        // Check what follows one or more 0xFF bytes
        let ffEnd = scanPos;
        while (ffEnd < bytes.length && bytes[ffEnd] === 0xff) {
          ffEnd++;
        }
        if (ffEnd >= bytes.length) {
          // Truncated at end of buffer
          scanPos = bytes.length;
          break;
        }
        const nextByte = bytes[ffEnd];
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          // Byte-stuffed 0xFF 0x00 or restart marker RST0..RST7 - still inside entropy scan
          scanPos = ffEnd + 1;
          continue;
        }
        // Found next real marker at scanPos
        break;
      }

      if (scanPos >= bytes.length) {
        throw new ImageParseError('CORRUPT_FILE', 'JPEG entropy scan ended without EOI marker.');
      }

      parts.push({
        kind: 'scan',
        start: segmentStart,
        end: scanPos,
        entropyData: bytes.subarray(segmentEnd, scanPos),
      });
      offset = scanPos;
      continue;
    }

    parts.push({
      kind: 'marker',
      marker,
      start: segmentStart,
      end: segmentEnd,
      payload: bytes.subarray(payloadStart, segmentEnd),
    });
    offset = segmentEnd;
  }

  if (!seenEoi) {
    throw new ImageParseError('CORRUPT_FILE', 'JPEG is missing EOI marker.');
  }

  return { parts, trailingBytes: bytes.length - offset };
}

function concatApp11Payloads(payloads: Uint8Array[]): Uint8Array {
  const cleaned: Uint8Array[] = payloads.map((p, idx) => {
    // Strip 4-byte JPEG XT APP11 continuation prefix ("JP" + 2-byte En) on subsequent segments
    if (idx > 0 && p.length > 4 && p[0] === 0x4a && p[1] === 0x50) {
      return p.subarray(4);
    }
    return p;
  });

  let total = 0;
  for (const c of cleaned) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of cleaned) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function inspectJpeg(bytes: Uint8Array): InspectionReport {
  const { parts, trailingBytes } = parseJpegStructure(bytes);
  const entries: MetadataEntry[] = [];
  const scanPayloads: Uint8Array[] = [];
  const app11Payloads: Uint8Array[] = [];
  let app11TotalBytes = 0;
  let hasIccProfile = false;
  let orientationWarning = false;

  for (let partIdx = 0; partIdx < parts.length; partIdx++) {
    const part = parts[partIdx];
    if (part.kind === 'scan') {
      scanPayloads.push(part.entropyData);
      continue;
    }
    if (part.kind !== 'marker') continue;

    const { marker, payload, start, end } = part;
    const totalSize = end - start;
    const unitId = `jpeg:seg:${partIdx}`;

    if (marker === 0xe1) {
      if (startsWithAscii(payload, EXIF_PREFIX)) {
        const exif = parseExif(payload.subarray(EXIF_PREFIX.length));
        if (exif.orientation !== undefined && exif.orientation !== 1) {
          orientationWarning = true;
        }
        pushTaggedEntries(entries, unitId, classifyExifResult(exif, 'JPEG APP1 (EXIF)', totalSize));
      } else if (startsWithAscii(payload, XMP_PREFIX)) {
        const xml = utf8Decoder.decode(payload.subarray(XMP_PREFIX.length));
        pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(xml), 'JPEG APP1 (XMP)', totalSize));
      } else if (startsWithAscii(payload, EXTENDED_XMP_PREFIX)) {
        const preview = utf8Decoder.decode(payload.subarray(EXTENDED_XMP_PREFIX.length));
        pushTaggedEntries(entries, unitId, [
          {
            category: isAiSignature(preview) ? 'ai' : 'other',
            kind: 'xmp',
            label: 'Extended XMP Segment',
            summary: `${totalSize} bytes of Extended XMP`,
            rawValue: preview.slice(0, 4000),
            source: 'JPEG APP1 (ExtendedXMP)',
            byteSize: totalSize,
          },
        ]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: 'other',
            kind: 'chunk',
            label: 'JPEG APP1 Segment',
            summary: `${totalSize} bytes`,
            rawValue: latin1Decoder.decode(payload.subarray(0, Math.min(payload.length, 512))),
            source: 'JPEG APP1',
            byteSize: totalSize,
          },
        ]);
      }
      continue;
    }

    if (marker === 0xe2) {
      if (startsWithAscii(payload, ICC_PREFIX)) {
        hasIccProfile = true;
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: 'other',
            kind: 'chunk',
            label: 'JPEG APP2 Metadata',
            summary: `${totalSize} bytes (non-ICC APP2)`,
            rawValue: latin1Decoder.decode(payload.subarray(0, Math.min(payload.length, 512))),
            source: 'JPEG APP2',
            byteSize: totalSize,
          },
        ]);
      }
      continue;
    }

    if (marker === 0xeb) {
      app11Payloads.push(payload);
      app11TotalBytes += totalSize;
      continue;
    }

    if (marker === 0xed) {
      const fields = parsePhotoshopIptc(payload);
      pushTaggedEntries(entries, unitId, classifyIptcFields(fields, 'JPEG APP13 (IPTC)', totalSize));
      continue;
    }

    if (marker === 0xfe) {
      const text = utf8Decoder.decode(payload).trim();
      pushTaggedEntries(entries, unitId, [
        {
          category: isAiSignature(text) ? 'ai' : 'other',
          kind: 'comment',
          label: isAiSignature(text) ? 'JPEG Comment (AI Trace)' : 'JPEG Comment',
          summary: text.length > 120 ? `${text.slice(0, 119)}…` : text || `${totalSize} bytes`,
          rawValue: text || '(empty comment)',
          source: 'JPEG COM',
          byteSize: totalSize,
        },
      ]);
      continue;
    }

    // APP3..APP10, APP12, APP15 (keep APP0=0xE0 and APP14=0xEE untouched as non-metadata)
    if (
      (marker >= 0xe3 && marker <= 0xea) ||
      marker === 0xec ||
      marker === 0xef
    ) {
      const appNum = marker - 0xe0;
      const preview = utf8Decoder.decode(payload.subarray(0, Math.min(payload.length, 512)));
      pushTaggedEntries(entries, unitId, [
        {
          category: isAiSignature(preview) ? 'ai' : 'other',
          kind: 'chunk',
          label: `JPEG APP${appNum} Segment`,
          summary: `${totalSize} bytes`,
          rawValue: preview,
          source: `JPEG APP${appNum}`,
          byteSize: totalSize,
        },
      ]);
    }
  }

  if (app11Payloads.length > 0) {
    const combined = concatApp11Payloads(app11Payloads);
    const c2pa = parseC2pa(combined);
    const segLabel =
      app11Payloads.length > 1 ? `JPEG APP11 (${app11Payloads.length} segments)` : 'JPEG APP11';
    if (c2pa.isC2pa) {
      pushTaggedEntries(entries, 'jpeg:app11', [createC2paEntry(c2pa, segLabel, app11TotalBytes)]);
    } else {
      pushTaggedEntries(entries, 'jpeg:app11', [
        {
          category: 'other',
          kind: 'chunk',
          label: 'JPEG APP11 JUMBF Segment',
          summary: `${app11TotalBytes} bytes`,
          rawValue: `JPEG APP11 payload (${app11TotalBytes} bytes across ${app11Payloads.length} segment(s))`,
          source: segLabel,
          byteSize: app11TotalBytes,
        },
      ]);
    }
  }

  if (trailingBytes > 0) {
    pushTaggedEntries(entries, 'jpeg:trailing', [
      {
        category: 'other',
        kind: 'trailing',
        label: 'Trailing Data After EOI',
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after JPEG EOI marker`,
        source: 'JPEG Post-EOI',
        byteSize: trailingBytes,
      },
    ]);
  }

  const aiCount = entries.filter((e) => e.category === 'ai').length;
  const otherCount = entries.length - aiCount;

  return {
    format: 'jpeg',
    mediaKind: 'image',
    dimensions: readDimensions(bytes, 'jpeg'),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    orientationWarning,
    pixelDigest: digestChunks(scanPayloads),
  };
}

function shouldKeepJpegMarker(marker: number, payload: Uint8Array, options: CleanOptions): boolean {
  if (marker === 0xe0) return true; // APP0 JFIF
  if (marker === 0xee) return true; // APP14 Adobe color transform
  if (marker === 0xe2) {
    return options.keepIccProfile && startsWithAscii(payload, ICC_PREFIX);
  }
  // Strip all other APP markers (APP1, APP3..APP13, APP15) and COM (0xFE)
  if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
    return false;
  }
  return true;
}

export function stripJpeg(
  bytes: Uint8Array,
  options: CleanOptions,
  stripUnitIds?: Set<string>,
): Uint8Array {
  const { parts, trailingBytes } = parseJpegStructure(bytes);
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let totalLength = 2;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.kind === 'scan' || part.kind === 'eoi') {
      const slice = bytes.subarray(part.start, part.end);
      kept.push(slice);
      totalLength += slice.length;
      continue;
    }

    const defaultKeep = shouldKeepJpegMarker(part.marker, part.payload, options);
    let keep = defaultKeep;
    if (!defaultKeep && stripUnitIds !== undefined) {
      const unitId = part.marker === 0xeb ? 'jpeg:app11' : `jpeg:seg:${i}`;
      keep = !stripUnitIds.has(unitId);
    }

    if (keep) {
      const slice = bytes.subarray(part.start, part.end);
      kept.push(slice);
      totalLength += slice.length;
    }
  }

  if (stripUnitIds !== undefined && !stripUnitIds.has('jpeg:trailing') && trailingBytes > 0) {
    const trailing = bytes.subarray(bytes.length - trailingBytes);
    kept.push(trailing);
    totalLength += trailing.length;
  }

  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const chunk of kept) {
    output.set(chunk, pos);
    pos += chunk.length;
  }
  return output;
}
