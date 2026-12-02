import { crc32 } from './hash';

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const utf8Encoder = new TextEncoder();

function deduplicateNames(entries: ZipEntryInput[]): Array<{ nameBytes: Uint8Array; data: Uint8Array }> {
  const seen = new Set<string>();
  return entries.map((entry) => {
    const cleanName = entry.name.replace(/^.*[\\/]/, '') || 'image';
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
      data: entry.data,
    };
  });
}

function getDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosTime, dosDate };
}

/**
 * Zero-dependency STORE-only (compression method 0) ZIP archive writer.
 * Ideal for PNG/JPEG/WebP which are already compressed.
 */
export function buildZip(entries: ZipEntryInput[]): Uint8Array {
  const normalized = deduplicateNames(entries);
  const { dosTime, dosDate } = getDosDateTime();

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const { nameBytes, data } of normalized) {
    const checksum = crc32(data);
    const size = data.length;

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034750, true); // signature
    lfhView.setUint16(4, 20, true); // version needed (2.0)
    lfhView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lfhView.setUint16(8, 0, true); // compression method: STORE
    lfhView.setUint16(10, dosTime, true);
    lfhView.setUint16(12, dosDate, true);
    lfhView.setUint32(14, checksum, true);
    lfhView.setUint32(18, size, true);
    lfhView.setUint32(22, size, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfhView.setUint16(28, 0, true); // extra length
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014750, true); // signature
    cdhView.setUint16(4, 20, true); // version made by
    cdhView.setUint16(6, 20, true); // version needed
    cdhView.setUint16(8, 0x0800, true); // UTF-8 flag
    cdhView.setUint16(10, 0, true); // STORE
    cdhView.setUint16(12, dosTime, true);
    cdhView.setUint16(14, dosDate, true);
    cdhView.setUint32(16, checksum, true);
    cdhView.setUint32(20, size, true);
    cdhView.setUint32(24, size, true);
    cdhView.setUint16(28, nameBytes.length, true);
    cdhView.setUint16(30, 0, true); // extra length
    cdhView.setUint16(32, 0, true); // comment length
    cdhView.setUint16(34, 0, true); // disk number start
    cdhView.setUint16(36, 0, true); // internal attrs
    cdhView.setUint32(38, 0, true); // external attrs
    cdhView.setUint32(42, localOffset, true); // relative offset of LFH
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    localOffset += lfh.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054750, true);
  eocdView.setUint16(4, 0, true); // disk number
  eocdView.setUint16(6, 0, true); // CD start disk
  eocdView.setUint16(8, normalized.length, true);
  eocdView.setUint16(10, normalized.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, localOffset, true);
  eocdView.setUint16(20, 0, true); // comment length

  const totalLength = localOffset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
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
