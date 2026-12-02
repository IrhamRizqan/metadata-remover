import { crc32, crc32Update } from './hash';

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface ZipBlobEntryInput {
  name: string;
  data: Blob | Uint8Array;
}

const utf8Encoder = new TextEncoder();
const ZIP32_MAX_BYTES = 0xffffffff;
const ZIP32_MAX_ENTRIES = 0xffff;
const CRC_STREAM_CHUNK = 4 * 1024 * 1024;

function deduplicateNames<T extends { name: string }>(
  entries: T[],
): Array<{ nameBytes: Uint8Array; entry: T }> {
  const seen = new Set<string>();
  return entries.map((entry) => {
    const cleanName = entry.name.replace(/^.*[\\/]/, '') || 'file';
    let candidate = cleanName;
    if (seen.has(candidate.toLowerCase())) {
      const dotIdx = cleanName.lastIndexOf('.');
      const stem = dotIdx > 0 ? cleanName.slice(0, dotIdx) : cleanName;
      const ext = dotIdx > 0 ? cleanName.slice(dotIdx) : '';
      let counter = 2;
      while (seen.has(`${stem} (${counter})${ext}`.toLowerCase())) {
        counter++;
      }
      candidate = `${stem} (${counter})${ext}`;
    }
    seen.add(candidate.toLowerCase());
    return {
      nameBytes: utf8Encoder.encode(candidate),
      entry,
    };
  });
}

function getDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosTime, dosDate };
}

function makeLocalFileHeader(
  nameBytes: Uint8Array,
  checksum: number,
  size: number,
  dosTime: number,
  dosDate: number,
): Uint8Array<ArrayBuffer> {
  const lfh = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(lfh.buffer);
  view.setUint32(0, 0x04034750, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true); // STORE
  view.setUint16(10, dosTime, true);
  view.setUint16(12, dosDate, true);
  view.setUint32(14, checksum, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  lfh.set(nameBytes, 30);
  return lfh;
}

function makeCentralDirHeader(
  nameBytes: Uint8Array,
  checksum: number,
  size: number,
  localOffset: number,
  dosTime: number,
  dosDate: number,
): Uint8Array<ArrayBuffer> {
  const cdh = new Uint8Array(46 + nameBytes.length);
  const view = new DataView(cdh.buffer);
  view.setUint32(0, 0x02014750, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true); // STORE
  view.setUint16(12, dosTime, true);
  view.setUint16(14, dosDate, true);
  view.setUint32(16, checksum, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, localOffset, true);
  cdh.set(nameBytes, 46);
  return cdh;
}

function makeEocd(entryCount: number, centralSize: number, centralOffset: number): Uint8Array<ArrayBuffer> {
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054750, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, centralOffset, true);
  view.setUint16(20, 0, true);
  return eocd;
}

/**
 * Zero-dependency STORE-only (compression method 0) ZIP archive writer.
 */
export function buildZip(entries: ZipEntryInput[]): Uint8Array {
  const normalized = deduplicateNames(entries);
  const { dosTime, dosDate } = getDosDateTime();

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const { nameBytes, entry } of normalized) {
    const checksum = crc32(entry.data);
    const size = entry.data.length;
    const lfh = makeLocalFileHeader(nameBytes, checksum, size, dosTime, dosDate);
    const cdh = makeCentralDirHeader(nameBytes, checksum, size, localOffset, dosTime, dosDate);

    localParts.push(lfh, entry.data);
    centralParts.push(cdh);
    localOffset += lfh.length + size;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;
  const eocd = makeEocd(normalized.length, centralSize, localOffset);

  const output = new Uint8Array(localOffset + centralSize + eocd.length);
  let pos = 0;
  for (const part of localParts) {
    output.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    output.set(part, pos);
    pos += part.length;
  }
  output.set(eocd, pos);

  return output;
}

async function computeBlobCrc32(blob: Blob): Promise<number> {
  let state = 0xffffffff;
  let offset = 0;
  while (offset < blob.size) {
    const next = Math.min(blob.size, offset + CRC_STREAM_CHUNK);
    const buf = await blob.slice(offset, next).arrayBuffer();
    state = crc32Update(state, new Uint8Array(buf));
    offset = next;
  }
  return (state ^ 0xffffffff) >>> 0;
}

/**
 * Streaming zero-copy Blob-backed STORE ZIP builder for mixed image/video batches.
 * Enforces 32-bit ZIP limits (< 4 GiB, <= 65,535 entries) to prevent silent overflow.
 */
export async function buildZipBlob(
  entries: ZipBlobEntryInput[],
  maxArchiveBytes = ZIP32_MAX_BYTES,
): Promise<Blob> {
  if (entries.length > ZIP32_MAX_ENTRIES) {
    throw new Error('Batch exceeds the 65,535-file ZIP limit. Please split into smaller batches.');
  }

  const normalized = deduplicateNames(entries);

  // Pre-validate total 32-bit ZIP size before streaming CRC-32
  let estimatedTotal = 22;
  for (const { nameBytes, entry } of normalized) {
    const size = entry.data instanceof Uint8Array ? entry.data.byteLength : entry.data.size;
    if (size > maxArchiveBytes) {
      throw new Error(
        'A file exceeds the 4 GB ZIP limit. Please download large videos individually.',
      );
    }
    estimatedTotal += 30 + nameBytes.length + size + 46 + nameBytes.length;
    if (estimatedTotal > maxArchiveBytes) {
      throw new Error(
        'Total cleaned batch size exceeds the 4 GB ZIP limit. Please download large videos individually.',
      );
    }
  }

  const { dosTime, dosDate } = getDosDateTime();
  const localParts: Array<Blob | Uint8Array<ArrayBuffer>> = [];
  const centralParts: Uint8Array<ArrayBuffer>[] = [];
  let localOffset = 0;

  for (const { nameBytes, entry } of normalized) {
    const data = entry.data;
    const size = data instanceof Uint8Array ? data.byteLength : data.size;
    const checksum = data instanceof Uint8Array ? crc32(data) : await computeBlobCrc32(data);

    const lfh = makeLocalFileHeader(nameBytes, checksum, size, dosTime, dosDate);
    const cdh = makeCentralDirHeader(nameBytes, checksum, size, localOffset, dosTime, dosDate);

    localParts.push(lfh);
    if (data instanceof Uint8Array) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      localParts.push(copy);
    } else {
      localParts.push(data);
    }
    centralParts.push(cdh);
    localOffset += lfh.length + size;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;
  const eocd = makeEocd(normalized.length, centralSize, localOffset);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}
