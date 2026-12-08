import { parseC2pa } from './c2pa';
import {
  classifyVideoTag,
  classifyXmpResult,
  createC2paEntry,
  isAiSignature,
} from './classifier';
import { formatToMime } from './detect';
import { digestByteRanges } from './hash';
import type { ByteSource } from './source';
import {
  ImageParseError,
  type ImageDimensions,
  type InspectionReport,
  type MetadataEntry,
  type VideoFormat,
} from './types';
import { parseXmp } from './xmp';

const MAX_METADATA_BOX_BYTES = 64 * 1024 * 1024; // 64 MB safety cap

const C2PA_UUID_HEX = 'd8fec3d61b0e483c92975828877ec481';
const XMP_UUID_HEX = 'be7acfcb97a942e89c71999491e3afac';

const STRIP_MOOV_CHILD_TYPES = new Set(['udta', 'meta', 'uuid', 'free', 'skip']);
const STRIP_TOP_LEVEL_TYPES = new Set(['uuid', 'meta', 'udta', 'free', 'skip']);
const FRAGMENT_BOX_TYPES = new Set(['moof', 'sidx', 'mfra']);
const STRUCTURAL_BOX_TYPES = new Set(['ftyp', 'moov', 'mdat', 'moof', 'sidx', 'mfra']);
const KNOWN_META_CHILDREN = new Set(['hdlr', 'keys', 'ilst', 'free', 'skip', 'udta', 'mhdr', 'pitm', 'iinf', 'iloc']);

const ITUNES_ATOM_LABELS: Record<string, string> = {
  '\u00a9too': 'Encoder / Tool',
  '\u00a9cmt': 'Comment',
  '\u00a9des': 'Description',
  '\u00a9nam': 'Title',
  '\u00a9ART': 'Artist',
  '\u00a9alb': 'Album',
  '\u00a9day': 'Creation Date',
  '\u00a9gen': 'Genre',
  '\u00a9wrt': 'Writer',
  '\u00a9xyz': 'GPS Location',
  desc: 'Description',
  ldes: 'Long Description',
  cprt: 'Copyright',
  purl: 'Podcast URL',
  loci: 'Location',
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('latin1');

interface BoxSpan {
  type: string;
  start: number;
  end: number;
  headerSize: number;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function readUint64AsNumber(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  const value = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(value)) {
    throw new ImageParseError('CORRUPT_FILE', 'ISOBMFF 64-bit box size exceeds safe integer range.');
  }
  return value;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function scanTopLevelBoxes(source: ByteSource): Promise<{ boxes: BoxSpan[]; trailingBytes: number }> {
  const boxes: BoxSpan[] = [];
  let offset = 0;

  while (offset < source.size) {
    if (source.size - offset < 8) {
      break;
    }
    const hdr = await source.sliceBytes(offset, Math.min(source.size, offset + 16));
    if (hdr.length < 8) break;

    const view = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
    const rawSize = view.getUint32(0, false);
    const type = readFourCC(hdr, 4);

    // If trailing garbage after valid boxes starts with non-printable type or invalid size, treat as trailing
    const validTypeChars =
      hdr[4] >= 0x20 && hdr[4] <= 0x7e &&
      hdr[5] >= 0x20 && hdr[5] <= 0x7e &&
      hdr[6] >= 0x20 && hdr[6] <= 0x7e &&
      hdr[7] >= 0x20 && hdr[7] <= 0x7e;

    if (!validTypeChars && boxes.length > 0) {
      break;
    }

    let size: number;
    let headerSize = 8;

    if (rawSize === 0) {
      size = source.size - offset;
    } else if (rawSize === 1) {
      if (hdr.length < 16) {
        if (boxes.length > 0) break;
        throw new ImageParseError('CORRUPT_FILE', 'Truncated 64-bit ISOBMFF box header.');
      }
      size = readUint64AsNumber(view, 8);
      headerSize = 16;
    } else {
      size = rawSize;
    }

    if (size < headerSize || offset + size > source.size) {
      if (
        !STRUCTURAL_BOX_TYPES.has(type) &&
        boxes.length > 0 &&
        boxes.some((b) => b.type === 'moov') &&
        boxes.some((b) => b.type === 'mdat')
      ) {
        // Non-structural trailing bytes appended after complete file
        break;
      }
      throw new ImageParseError('CORRUPT_FILE', `Invalid or truncated ISOBMFF box (${type}).`);
    }

    boxes.push({ type, start: offset, end: offset + size, headerSize });
    offset += size;
  }

  const hasFtyp = boxes.some((b) => b.type === 'ftyp');
  const hasMoov = boxes.some((b) => b.type === 'moov');
  const hasMdat = boxes.some((b) => b.type === 'mdat');
  if (!hasFtyp || !hasMoov || !hasMdat) {
    throw new ImageParseError(
      'CORRUPT_FILE',
      'MP4/MOV file is missing required ftyp, moov, or mdat box.',
    );
  }

  return { boxes, trailingBytes: source.size - offset };
}

function parseChildBoxes(buf: Uint8Array, start: number, end: number): BoxSpan[] {
  const children: BoxSpan[] = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;

  while (pos + 8 <= end) {
    const rawSize = view.getUint32(pos, false);
    const type = readFourCC(buf, pos + 4);
    let size: number;
    let headerSize = 8;

    if (rawSize === 0) {
      size = end - pos;
    } else if (rawSize === 1) {
      if (pos + 16 > end) break;
      size = readUint64AsNumber(view, pos + 8);
      headerSize = 16;
    } else {
      size = rawSize;
    }

    if (size < headerSize || pos + size > end) break;
    children.push({ type, start: pos, end: pos + size, headerSize });
    pos += size;
  }

  return children;
}

function readMetaChildrenOffset(buf: Uint8Array, payloadStart: number, payloadEnd: number): number {
  const checkAt = (pos: number): boolean => {
    if (pos + 8 > payloadEnd) return false;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const sz = view.getUint32(pos, false);
    const type = readFourCC(buf, pos + 4);
    return sz >= 8 && pos + sz <= payloadEnd && KNOWN_META_CHILDREN.has(type);
  };

  if (checkAt(payloadStart + 4)) return payloadStart + 4; // Standard ISO FullBox meta
  if (checkAt(payloadStart)) return payloadStart; // QuickTime MOV non-FullBox meta
  return payloadStart + 4;
}

function decodeDataAtomValue(buf: Uint8Array, dataBox: BoxSpan): string | null {
  const payloadStart = dataBox.start + dataBox.headerSize;
  const payloadEnd = dataBox.end;
  if (payloadEnd - payloadStart < 8) return null;

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dataType = view.getUint32(payloadStart, false) & 0x00ffffff;
  const valBytes = buf.subarray(payloadStart + 8, payloadEnd);

  if (dataType === 1) {
    return utf8Decoder.decode(valBytes).replace(/\0+$/, '').trim();
  }
  if (dataType === 2) {
    try {
      return new TextDecoder('utf-16be').decode(valBytes).replace(/\0+$/, '').trim();
    } catch {
      return utf8Decoder.decode(valBytes).replace(/\0+$/, '').trim();
    }
  }
  if (dataType === 13) {
    return `Embedded JPEG image (${valBytes.length} bytes)`;
  }
  if (dataType === 14) {
    return `Embedded PNG image (${valBytes.length} bytes)`;
  }
  if (dataType === 27) {
    return `Embedded BMP image (${valBytes.length} bytes)`;
  }
  if (dataType === 0) {
    return `Binary payload (${valBytes.length} bytes)`;
  }
  if (dataType === 21 || dataType === 22) {
    if (valBytes.length === 1) return String(valBytes[0]);
    if (valBytes.length === 2) return String(new DataView(valBytes.buffer, valBytes.byteOffset, 2).getUint16(0, false));
    if (valBytes.length === 4) return String(new DataView(valBytes.buffer, valBytes.byteOffset, 4).getUint32(0, false));
  }
  // Fallback UTF-8 (bounded to prevent huge binary blobs from flooding the drawer)
  const fallback = utf8Decoder.decode(valBytes.subarray(0, Math.min(valBytes.length, 4096))).replace(/\0+$/, '').trim();
  return fallback.length > 0 ? fallback : `Binary payload (${valBytes.length} bytes)`;
}

function inspectUuidBox(
  buf: Uint8Array,
  box: BoxSpan,
  sourceLabel: string,
  entries: MetadataEntry[],
): void {
  const totalSize = box.end - box.start;
  const payloadStart = box.start + box.headerSize;
  if (box.end - payloadStart < 16) {
    entries.push({
      category: 'other',
      kind: 'chunk',
      label: 'ISOBMFF UUID Box',
      summary: `${totalSize} bytes`,
      rawValue: `UUID box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize,
    });
    return;
  }

  const uuidHex = bytesToHex(buf.subarray(payloadStart, payloadStart + 16));
  const body = buf.subarray(payloadStart + 16, box.end);

  if (uuidHex === C2PA_UUID_HEX) {
    const c2pa = parseC2pa(body);
    if (c2pa.isC2pa) {
      entries.push(createC2paEntry(c2pa, `${sourceLabel} (C2PA)`, totalSize));
    } else {
      entries.push({
        category: 'ai',
        kind: 'c2pa',
        label: 'C2PA Content Credentials',
        summary: `ISOBMFF C2PA UUID (${totalSize} bytes)`,
        rawValue: `C2PA UUID box (${totalSize} bytes)`,
        source: `${sourceLabel} (C2PA)`,
        byteSize: totalSize,
      });
    }
    return;
  }

  if (uuidHex === XMP_UUID_HEX) {
    const xml = utf8Decoder.decode(body);
    entries.push(...classifyXmpResult(parseXmp(xml), `${sourceLabel} (XMP)`, totalSize));
    return;
  }

  // Fallback check if another UUID carries C2PA/JUMBF or XMP
  const c2pa = parseC2pa(body);
  if (c2pa.isC2pa) {
    entries.push(createC2paEntry(c2pa, `${sourceLabel} (C2PA)`, totalSize));
    return;
  }

  const preview = utf8Decoder.decode(body.subarray(0, Math.min(body.length, 2048))).trim();
  if (preview.includes('<x:xmpmeta') || preview.includes('<rdf:RDF')) {
    entries.push(...classifyXmpResult(parseXmp(preview), `${sourceLabel} (XMP)`, totalSize));
    return;
  }

  entries.push({
    category: isAiSignature(preview) ? 'ai' : 'other',
    kind: 'chunk',
    label: isAiSignature(preview) ? 'Video UUID (AI Trace)' : 'ISOBMFF UUID Box',
    summary: preview ? preview.slice(0, 120) : `UUID ${uuidHex.slice(0, 8)}… (${totalSize} bytes)`,
    rawValue: preview || `UUID ${uuidHex} (${totalSize} bytes)`,
    source: sourceLabel,
    byteSize: totalSize,
  });
}

function inspectMetaBox(
  buf: Uint8Array,
  box: BoxSpan,
  sourceLabel: string,
  entries: MetadataEntry[],
): void {
  const payloadStart = box.start + box.headerSize;
  const childStart = readMetaChildrenOffset(buf, payloadStart, box.end);
  const children = parseChildBoxes(buf, childStart, box.end);

  const mdtaKeys: string[] = [];
  const keysBox = children.find((c) => c.type === 'keys');
  if (keysBox) {
    const kPayload = keysBox.start + keysBox.headerSize;
    if (keysBox.end - kPayload >= 8) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const entryCount = Math.min(view.getUint32(kPayload + 4, false), 512);
      let pos = kPayload + 8;
      for (let i = 0; i < entryCount && pos + 8 <= keysBox.end; i++) {
        const keySize = view.getUint32(pos, false);
        if (keySize < 8 || pos + keySize > keysBox.end) break;
        const keyName = utf8Decoder.decode(buf.subarray(pos + 8, pos + keySize)).trim();
        mdtaKeys.push(keyName);
        pos += keySize;
      }
    }
  }

  const initialCount = entries.length;
  const ilstBox = children.find((c) => c.type === 'ilst');
  if (ilstBox) {
    const items = parseChildBoxes(buf, ilstBox.start + ilstBox.headerSize, ilstBox.end);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    for (const item of items) {
      const itemSize = item.end - item.start;
      const subBoxes = parseChildBoxes(buf, item.start + item.headerSize, item.end);

      // Freeform ---- atom (mean + name + data)
      if (item.type === '----') {
        const nameBox = subBoxes.find((b) => b.type === 'name');
        const meanBox = subBoxes.find((b) => b.type === 'mean');
        const dataBox = subBoxes.find((b) => b.type === 'data');
        const meanText = meanBox
          ? utf8Decoder.decode(buf.subarray(meanBox.start + meanBox.headerSize + 4, meanBox.end)).trim()
          : '';
        const nameText = nameBox
          ? utf8Decoder.decode(buf.subarray(nameBox.start + nameBox.headerSize + 4, nameBox.end)).trim()
          : 'custom';
        const key = meanText ? `${meanText}:${nameText}` : nameText;
        const val = dataBox ? decodeDataAtomValue(buf, dataBox) : null;
        if (val) {
          entries.push(classifyVideoTag(key, val, sourceLabel, itemSize));
        }
        continue;
      }

      // Check mdta numeric 1-based key index in item type bytes
      const numericIndex = view.getUint32(item.start + 4, false);
      let keyLabel: string;
      if (numericIndex >= 1 && numericIndex <= mdtaKeys.length) {
        keyLabel = mdtaKeys[numericIndex - 1];
      } else {
        keyLabel = ITUNES_ATOM_LABELS[item.type] ?? item.type;
      }

      const dataBox = subBoxes.find((b) => b.type === 'data');
      const val = dataBox ? decodeDataAtomValue(buf, dataBox) : null;
      if (val) {
        entries.push(classifyVideoTag(keyLabel, val, sourceLabel, itemSize));
      }
    }
  }

  // If meta contained no decoded ilst entries (e.g., proprietary/empty meta box), still report it
  if (entries.length === initialCount) {
    const totalSize = box.end - box.start;
    entries.push({
      category: 'other',
      kind: 'chunk',
      label: 'Container Meta Box',
      summary: `${totalSize} bytes`,
      rawValue: `ISOBMFF meta box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize,
    });
  }
}

function inspectUdtaBox(
  buf: Uint8Array,
  box: BoxSpan,
  sourceLabel: string,
  entries: MetadataEntry[],
): void {
  const children = parseChildBoxes(buf, box.start + box.headerSize, box.end);
  const initialCount = entries.length;

  for (const child of children) {
    const childSize = child.end - child.start;
    const payloadStart = child.start + child.headerSize;

    if (child.type === 'meta') {
      inspectMetaBox(buf, child, `${sourceLabel}/meta`, entries);
      continue;
    }

    if (child.type === 'uuid') {
      inspectUuidBox(buf, child, `${sourceLabel}/uuid`, entries);
      continue;
    }

    if (child.type === 'XMP_') {
      const xml = utf8Decoder.decode(buf.subarray(payloadStart, child.end));
      entries.push(...classifyXmpResult(parseXmp(xml), `${sourceLabel}/XMP_`, childSize));
      continue;
    }

    // Legacy QuickTime ©* / text atoms inside udta: [2-byte strLen][2-byte lang][text]
    if (child.end - payloadStart >= 4 && (child.type.charCodeAt(0) === 0xa9 || ITUNES_ATOM_LABELS[child.type])) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const strLen = view.getUint16(payloadStart, false);
      const label = ITUNES_ATOM_LABELS[child.type] ?? child.type;
      let text = '';
      if (strLen > 0 && payloadStart + 4 + strLen <= child.end) {
        text = utf8Decoder.decode(buf.subarray(payloadStart + 4, payloadStart + 4 + strLen)).trim();
      } else {
        text = utf8Decoder.decode(buf.subarray(payloadStart, child.end)).replace(/\0+$/, '').trim();
      }
      if (text) {
        entries.push(classifyVideoTag(label, text, `${sourceLabel}/${child.type}`, childSize));
        continue;
      }
    }

    const preview = latin1Decoder.decode(buf.subarray(payloadStart, Math.min(child.end, payloadStart + 512))).trim();
    entries.push({
      category: isAiSignature(preview) ? 'ai' : 'other',
      kind: 'chunk',
      label: `User Data (${child.type})`,
      summary: preview ? preview.slice(0, 120) : `${childSize} bytes`,
      rawValue: preview || `udta/${child.type} (${childSize} bytes)`,
      source: `${sourceLabel}/${child.type}`,
      byteSize: childSize,
    });
  }

  if (entries.length === initialCount) {
    const totalSize = box.end - box.start;
    entries.push({
      category: 'other',
      kind: 'chunk',
      label: 'User Data Box (udta)',
      summary: `${totalSize} bytes`,
      rawValue: `udta box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize,
    });
  }
}

function readMvhdDuration(buf: Uint8Array, mvhd: BoxSpan): number | undefined {
  const p = mvhd.start + mvhd.headerSize;
  if (p + 20 > mvhd.end) return undefined;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = buf[p];
  if (version === 0 && p + 20 <= mvhd.end) {
    const timescale = view.getUint32(p + 12, false);
    const duration = view.getUint32(p + 16, false);
    if (duration === 0xffffffff) return undefined; // ISO 14496-12 unknown duration sentinel
    return timescale > 0 ? duration / timescale : undefined;
  }
  if (version === 1 && p + 32 <= mvhd.end) {
    const timescale = view.getUint32(p + 20, false);
    const hi = view.getUint32(p + 24, false);
    const lo = view.getUint32(p + 28, false);
    if (hi === 0xffffffff && lo === 0xffffffff) return undefined; // ISO 14496-12 unknown duration sentinel
    const duration = hi * 0x100000000 + lo;
    if (!Number.isSafeInteger(duration)) return undefined;
    return timescale > 0 ? duration / timescale : undefined;
  }
  return undefined;
}

function readTrakVideoDimensions(buf: Uint8Array, trak: BoxSpan): ImageDimensions | null {
  const trakChildren = parseChildBoxes(buf, trak.start + trak.headerSize, trak.end);
  const mdia = trakChildren.find((c) => c.type === 'mdia');
  if (!mdia) return null;

  const mdiaChildren = parseChildBoxes(buf, mdia.start + mdia.headerSize, mdia.end);
  const hdlr = mdiaChildren.find((c) => c.type === 'hdlr');
  if (!hdlr) return null;
  const hdlrPayload = hdlr.start + hdlr.headerSize;
  if (hdlrPayload + 12 > hdlr.end) return null;
  const handlerType = readFourCC(buf, hdlrPayload + 8);
  if (handlerType !== 'vide') return null;

  const tkhd = trakChildren.find((c) => c.type === 'tkhd');
  if (!tkhd || tkhd.end - (tkhd.start + tkhd.headerSize) < 84) return null;

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const widthFixed = view.getUint32(tkhd.end - 8, false);
  const heightFixed = view.getUint32(tkhd.end - 4, false);
  const width = Math.round(widthFixed / 65536);
  const height = Math.round(heightFixed / 65536);
  return width > 0 && height > 0 ? { width, height } : null;
}

function isNonZeroFreeBox(buf: Uint8Array, box: BoxSpan): boolean {
  const start = box.start + box.headerSize;
  const limit = Math.min(box.end, start + 4096);
  for (let i = start; i < limit; i++) {
    if (buf[i] !== 0) return true;
  }
  return false;
}

function tagEntriesFrom(entries: MetadataEntry[], startIndex: number, unitId: string): void {
  for (let i = startIndex; i < entries.length; i++) {
    entries[i] = {
      ...entries[i],
      unitId,
      id: `${unitId}#${i - startIndex}`,
    };
  }
}

export async function inspectMp4(source: ByteSource, format: VideoFormat): Promise<InspectionReport> {
  const { boxes, trailingBytes } = await scanTopLevelBoxes(source);
  const entries: MetadataEntry[] = [];
  const mdatRanges: Array<{ start: number; end: number }> = [];
  let dimensions: ImageDimensions | null = null;
  let durationSeconds: number | undefined;

  const prefix = format.toUpperCase();

  for (const box of boxes) {
    const size = box.end - box.start;

    if (box.type === 'mdat') {
      mdatRanges.push({ start: box.start + box.headerSize, end: box.end });
      continue;
    }

    if (box.type === 'moov') {
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError('CORRUPT_FILE', 'MP4 moov atom exceeds 64 MB safety limit.');
      }
      const moovBytes = await source.sliceBytes(box.start, box.end);
      const moovChildren = parseChildBoxes(moovBytes, box.headerSize, moovBytes.length);

      for (const child of moovChildren) {
        const beforeLen = entries.length;
        if (child.type === 'mvhd') {
          durationSeconds = readMvhdDuration(moovBytes, child);
        } else if (child.type === 'udta') {
          inspectUdtaBox(moovBytes, child, `${prefix} moov/udta`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === 'meta') {
          inspectMetaBox(moovBytes, child, `${prefix} moov/meta`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === 'uuid') {
          inspectUuidBox(moovBytes, child, `${prefix} moov/uuid`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === 'trak') {
          if (!dimensions) {
            dimensions = readTrakVideoDimensions(moovBytes, child);
          }
          const trakChildren = parseChildBoxes(moovBytes, child.start + child.headerSize, child.end);
          for (const tc of trakChildren) {
            const trakBefore = entries.length;
            if (tc.type === 'udta') {
              inspectUdtaBox(moovBytes, tc, `${prefix} trak/udta`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            } else if (tc.type === 'meta') {
              inspectMetaBox(moovBytes, tc, `${prefix} trak/meta`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            } else if (tc.type === 'uuid') {
              inspectUuidBox(moovBytes, tc, `${prefix} trak/uuid`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            }
          }
        }
      }
      continue;
    }

    if (box.type === 'uuid' || box.type === 'meta' || box.type === 'udta') {
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError('CORRUPT_FILE', `MP4 ${box.type} box exceeds 64 MB safety limit.`);
      }
      const boxBytes = await source.sliceBytes(box.start, box.end);
      const localBox: BoxSpan = { type: box.type, start: 0, end: boxBytes.length, headerSize: box.headerSize };
      const beforeLen = entries.length;
      if (box.type === 'uuid') {
        inspectUuidBox(boxBytes, localBox, `${prefix} uuid`, entries);
      } else if (box.type === 'meta') {
        inspectMetaBox(boxBytes, localBox, `${prefix} meta`, entries);
      } else {
        inspectUdtaBox(boxBytes, localBox, `${prefix} udta`, entries);
      }
      tagEntriesFrom(entries, beforeLen, `mp4:top:${box.start}`);
      continue;
    }

    if ((box.type === 'free' || box.type === 'skip') && size <= 1024 * 1024) {
      const boxBytes = await source.sliceBytes(box.start, box.end);
      const localBox: BoxSpan = { type: box.type, start: 0, end: boxBytes.length, headerSize: box.headerSize };
      if (isNonZeroFreeBox(boxBytes, localBox)) {
        const preview = utf8Decoder.decode(boxBytes.subarray(box.headerSize, Math.min(boxBytes.length, 2048))).trim();
        if (isAiSignature(preview)) {
          const beforeLen = entries.length;
          entries.push(classifyVideoTag(box.type, preview, `${prefix} ${box.type}`, size));
          tagEntriesFrom(entries, beforeLen, `mp4:top:${box.start}`);
        }
      }
    }
  }

  if (trailingBytes > 0) {
    const beforeLen = entries.length;
    entries.push({
      category: 'other',
      kind: 'trailing',
      label: 'Trailing Data After Container',
      summary: `${trailingBytes} trailing bytes`,
      rawValue: `${trailingBytes} bytes appended after last ISOBMFF box`,
      source: `${prefix} Post-Box`,
      byteSize: trailingBytes,
    });
    tagEntriesFrom(entries, beforeLen, 'mp4:trailing');
  }

  const aiCount = entries.filter((e) => e.category === 'ai').length;
  const otherCount = entries.length - aiCount;
  const pixelDigest = await digestByteRanges(source, mdatRanges);

  return {
    format,
    mediaKind: 'video',
    dimensions,
    durationSeconds,
    fileSize: source.size,
    entries,
    aiCount,
    otherCount,
    hasIccProfile: false,
    orientationWarning: false,
    pixelDigest,
  };
}

const ZERO_CHUNK_BYTES = 1024 * 1024; // 1 MB shared zero buffer for memory-safe free boxes
let sharedZeroChunk: Uint8Array<ArrayBuffer> | null = null;

function getSharedZeroChunk(): Uint8Array<ArrayBuffer> {
  if (!sharedZeroChunk) {
    sharedZeroChunk = new Uint8Array(ZERO_CHUNK_BYTES);
  }
  return sharedZeroChunk;
}

function makeZeroFreeParts(totalSize: number): Uint8Array<ArrayBuffer>[] {
  if (totalSize < 8) {
    throw new ImageParseError('CORRUPT_FILE', 'Cannot replace ISOBMFF box smaller than 8 bytes.');
  }
  const useLarge = totalSize > 0xffffffff;
  const headerSize = useLarge ? 16 : 8;
  const header = new Uint8Array(headerSize);
  const view = new DataView(header.buffer);
  if (useLarge) {
    view.setUint32(0, 1, false);
    header[4] = 0x66; // f
    header[5] = 0x72; // r
    header[6] = 0x65; // e
    header[7] = 0x65; // e
    view.setUint32(8, Math.floor(totalSize / 0x100000000), false);
    view.setUint32(12, totalSize >>> 0, false);
  } else {
    view.setUint32(0, totalSize, false);
    header[4] = 0x66;
    header[5] = 0x72;
    header[6] = 0x65;
    header[7] = 0x65;
  }

  const parts: Uint8Array<ArrayBuffer>[] = [header];
  let remaining = totalSize - headerSize;
  if (remaining > 0) {
    const zeros = getSharedZeroChunk();
    while (remaining >= ZERO_CHUNK_BYTES) {
      parts.push(zeros);
      remaining -= ZERO_CHUNK_BYTES;
    }
    if (remaining > 0) {
      parts.push(zeros.subarray(0, remaining));
    }
  }
  return parts;
}

function makeZeroFreeBox(totalSize: number): Uint8Array<ArrayBuffer> {
  if (totalSize < 8) {
    throw new ImageParseError('CORRUPT_FILE', 'Cannot replace ISOBMFF box smaller than 8 bytes.');
  }
  const out = new Uint8Array(totalSize);
  const parts = makeZeroFreeParts(totalSize);
  out.set(parts[0], 0);
  return out;
}

function wrapContainerBox(type: string, childSlices: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let payloadLen = 0;
  for (const s of childSlices) payloadLen += s.length;

  const useLargeSize = payloadLen + 8 > 0xffffffff;
  const headerSize = useLargeSize ? 16 : 8;
  const totalSize = headerSize + payloadLen;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  if (useLargeSize) {
    view.setUint32(0, 1, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
    view.setUint32(8, Math.floor(totalSize / 0x100000000), false);
    view.setUint32(12, totalSize >>> 0, false);
  } else {
    view.setUint32(0, totalSize, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  }

  let pos = headerSize;
  for (const s of childSlices) {
    out.set(s, pos);
    pos += s.length;
  }
  return out;
}

function rebuildMoovBytes(
  moovBytes: Uint8Array,
  moovHeaderSize: number,
  stripUnitIds?: Set<string>,
): Uint8Array<ArrayBuffer> {
  const moovChildren = parseChildBoxes(moovBytes, moovHeaderSize, moovBytes.length);
  const keptMoovParts: Uint8Array[] = [];

  for (const child of moovChildren) {
    if (
      STRIP_MOOV_CHILD_TYPES.has(child.type) &&
      (stripUnitIds === undefined || stripUnitIds.has(`mp4:moov:${child.start}`))
    ) {
      continue;
    }
    if (child.type === 'trak') {
      const trakChildren = parseChildBoxes(moovBytes, child.start + child.headerSize, child.end);
      const keptTrakParts: Uint8Array[] = [];
      let strippedAny = false;
      for (const tc of trakChildren) {
        if (
          STRIP_MOOV_CHILD_TYPES.has(tc.type) &&
          (stripUnitIds === undefined || stripUnitIds.has(`mp4:trak:${child.start}:${tc.start}`))
        ) {
          strippedAny = true;
          continue;
        }
        keptTrakParts.push(moovBytes.subarray(tc.start, tc.end));
      }
      keptMoovParts.push(
        strippedAny ? wrapContainerBox('trak', keptTrakParts) : moovBytes.subarray(child.start, child.end),
      );
      continue;
    }
    keptMoovParts.push(moovBytes.subarray(child.start, child.end));
  }

  return wrapContainerBox('moov', keptMoovParts);
}

function zeroFillMoovInPlace(
  moovBytes: Uint8Array,
  moovHeaderSize: number,
  stripUnitIds?: Set<string>,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(moovBytes.byteLength);
  out.set(moovBytes);
  const moovChildren = parseChildBoxes(out, moovHeaderSize, out.length);

  for (const child of moovChildren) {
    if (
      STRIP_MOOV_CHILD_TYPES.has(child.type) &&
      (stripUnitIds === undefined || stripUnitIds.has(`mp4:moov:${child.start}`))
    ) {
      out.set(makeZeroFreeBox(child.end - child.start), child.start);
      continue;
    }
    if (child.type === 'trak') {
      const trakChildren = parseChildBoxes(out, child.start + child.headerSize, child.end);
      for (const tc of trakChildren) {
        if (
          STRIP_MOOV_CHILD_TYPES.has(tc.type) &&
          (stripUnitIds === undefined || stripUnitIds.has(`mp4:trak:${child.start}:${tc.start}`))
        ) {
          out.set(makeZeroFreeBox(tc.end - tc.start), tc.start);
        }
      }
    }
  }

  return out;
}

interface MdatRelocation {
  oldStart: number;
  oldEnd: number;
  delta: number;
}

function relocateChunkOffsetsInMoov(moov: Uint8Array, relocations: MdatRelocation[]): void {
  if (relocations.length === 0 || relocations.every((r) => r.delta === 0)) {
    return;
  }

  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const findDelta = (oldOffset: number): number => {
    for (const r of relocations) {
      if (oldOffset >= r.oldStart && oldOffset < r.oldEnd) {
        return r.delta;
      }
    }
    return relocations[0].delta;
  };

  const walk = (start: number, end: number): void => {
    const children = parseChildBoxes(moov, start, end);
    for (const child of children) {
      if (
        child.type === 'trak' ||
        child.type === 'mdia' ||
        child.type === 'minf' ||
        child.type === 'stbl'
      ) {
        walk(child.start + child.headerSize, child.end);
        continue;
      }

      if (child.type === 'stco') {
        const p = child.start + child.headerSize;
        if (p + 8 > child.end) continue;
        const count = view.getUint32(p + 4, false);
        for (let i = 0; i < count; i++) {
          const entryPos = p + 8 + i * 4;
          if (entryPos + 4 > child.end) break;
          const oldOff = view.getUint32(entryPos, false);
          const newOff = oldOff + findDelta(oldOff);
          if (newOff < 0 || newOff > 0xffffffff) {
            throw new ImageParseError('CORRUPT_FILE', 'Relocated MP4 stco offset is out of 32-bit range.');
          }
          view.setUint32(entryPos, newOff >>> 0, false);
        }
        continue;
      }

      if (child.type === 'co64') {
        const p = child.start + child.headerSize;
        if (p + 8 > child.end) continue;
        const count = view.getUint32(p + 4, false);
        for (let i = 0; i < count; i++) {
          const entryPos = p + 8 + i * 8;
          if (entryPos + 8 > child.end) break;
          const oldOff = readUint64AsNumber(view, entryPos);
          const newOff = oldOff + findDelta(oldOff);
          if (newOff < 0 || !Number.isSafeInteger(newOff)) {
            throw new ImageParseError('CORRUPT_FILE', 'Relocated MP4 co64 offset is out of safe range.');
          }
          view.setUint32(entryPos, Math.floor(newOff / 0x100000000), false);
          view.setUint32(entryPos + 4, newOff >>> 0, false);
        }
      }
    }
  };

  const moovHeaderSize = view.getUint32(0, false) === 1 ? 16 : 8;
  walk(moovHeaderSize, moov.length);
}

export async function stripMp4(
  source: ByteSource,
  format: VideoFormat,
  stripUnitIds?: Set<string>,
): Promise<Blob> {
  const { boxes, trailingBytes } = await scanTopLevelBoxes(source);
  const isFragmented = boxes.some((b) => FRAGMENT_BOX_TYPES.has(b.type));

  if (isFragmented) {
    // Fragmented MP4 safe mode: zero-fill pre-fragment metadata boxes in place so 0 offsets shift
    let lastFragmentEnd = 0;
    for (const box of boxes) {
      if (box.type === 'mdat' || FRAGMENT_BOX_TYPES.has(box.type)) {
        lastFragmentEnd = Math.max(lastFragmentEnd, box.end);
      }
    }

    const parts: Array<Blob | Uint8Array<ArrayBuffer>> = [];
    for (const box of boxes) {
      const size = box.end - box.start;
      if (box.type === 'moov') {
        if (size > MAX_METADATA_BOX_BYTES) {
          throw new ImageParseError('CORRUPT_FILE', 'MP4 moov atom exceeds 64 MB safety limit.');
        }
        const moovBytes = await source.sliceBytes(box.start, box.end);
        parts.push(zeroFillMoovInPlace(moovBytes, box.headerSize, stripUnitIds));
        continue;
      }

      if (
        STRIP_TOP_LEVEL_TYPES.has(box.type) &&
        (stripUnitIds === undefined || stripUnitIds.has(`mp4:top:${box.start}`))
      ) {
        if (box.end <= lastFragmentEnd) {
          // Assemble using shared zero chunks so even huge pre-fragment free/uuid boxes stay low-RAM
          parts.push(...makeZeroFreeParts(size));
        }
        // Strictly after last fragment/mdat -> drop cleanly
        continue;
      }

      parts.push(source.toBlobPart(box.start, box.end));
    }

    if (stripUnitIds !== undefined && !stripUnitIds.has('mp4:trailing') && trailingBytes > 0) {
      parts.push(source.toBlobPart(source.size - trailingBytes, source.size));
    }

    return new Blob(parts, { type: formatToMime(format) });
  }

  // Standard non-fragmented MP4/MOV: remove metadata boxes & relocate stco/co64 offsets accurately
  const rebuiltMoovMap = new Map<BoxSpan, Uint8Array<ArrayBuffer>>();
  const keptTopBoxes: BoxSpan[] = [];

  for (const box of boxes) {
    if (
      STRIP_TOP_LEVEL_TYPES.has(box.type) &&
      (stripUnitIds === undefined || stripUnitIds.has(`mp4:top:${box.start}`))
    ) {
      continue;
    }
    if (box.type === 'moov') {
      const size = box.end - box.start;
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError('CORRUPT_FILE', 'MP4 moov atom exceeds 64 MB safety limit.');
      }
      const moovBytes = await source.sliceBytes(box.start, box.end);
      rebuiltMoovMap.set(box, rebuildMoovBytes(moovBytes, box.headerSize, stripUnitIds));
    }
    keptTopBoxes.push(box);
  }

  // Compute exact new positions of every kept top-level box and record mdat shifts
  const mdatRelocations: MdatRelocation[] = [];
  let newPos = 0;
  for (const box of keptTopBoxes) {
    const rebuilt = rebuiltMoovMap.get(box);
    const newLen = rebuilt ? rebuilt.length : box.end - box.start;
    if (box.type === 'mdat') {
      mdatRelocations.push({
        oldStart: box.start,
        oldEnd: box.end,
        delta: newPos - box.start,
      });
    }
    newPos += newLen;
  }

  // Relocate stco/co64 inside rebuilt moov(s)
  for (const rebuiltMoov of rebuiltMoovMap.values()) {
    relocateChunkOffsetsInMoov(rebuiltMoov, mdatRelocations);
  }

  // Assemble zero-copy Blob parts (mdat never copied into JS heap!)
  const parts: Array<Blob | Uint8Array<ArrayBuffer>> = [];
  for (const box of keptTopBoxes) {
    const rebuilt = rebuiltMoovMap.get(box);
    if (rebuilt) {
      parts.push(rebuilt);
    } else {
      parts.push(source.toBlobPart(box.start, box.end));
    }
  }

  if (stripUnitIds !== undefined && !stripUnitIds.has('mp4:trailing') && trailingBytes > 0) {
    parts.push(source.toBlobPart(source.size - trailingBytes, source.size));
  }

  return new Blob(parts, { type: formatToMime(format) });
}
