export interface ExifParseResult {
  fields: Record<string, string>;
  orientation?: number;
  hasGps: boolean;
}

const IFD0_STRING_TAGS: Record<number, string> = {
  0x010e: 'ImageDescription',
  0x010f: 'Make',
  0x0110: 'Model',
  0x0131: 'Software',
  0x0132: 'DateTime',
  0x013b: 'Artist',
  0x8298: 'Copyright',
};

const EXIF_STRING_TAGS: Record<number, string> = {
  0x9003: 'DateTimeOriginal',
  0x9004: 'DateTimeDigitized',
  0xa431: 'BodySerialNumber',
  0xa434: 'LensModel',
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('latin1');

function decodeNullTrimmed(bytes: Uint8Array): string {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return utf8Decoder.decode(bytes.subarray(0, end)).trim();
}

function decodeUserComment(bytes: Uint8Array): string {
  if (bytes.length <= 8) return decodeNullTrimmed(bytes);
  const prefix = latin1Decoder.decode(bytes.subarray(0, 8));
  const body = bytes.subarray(8);
  if (prefix.startsWith('ASCII')) {
    return decodeNullTrimmed(body);
  }
  if (prefix.startsWith('UNICODE')) {
    // Detect UTF-16LE vs UTF-16BE heuristically
    let zeroEven = 0;
    let zeroOdd = 0;
    for (let i = 0; i < Math.min(body.length, 64); i++) {
      if (body[i] === 0) {
        if ((i & 1) === 0) zeroEven++;
        else zeroOdd++;
      }
    }
    const encoding = zeroEven > zeroOdd ? 'utf-16be' : 'utf-16le';
    try {
      return new TextDecoder(encoding).decode(body).replace(/\0+$/, '').trim();
    } catch {
      return decodeNullTrimmed(body);
    }
  }
  return decodeNullTrimmed(bytes);
}

function readTagBytes(
  tiff: Uint8Array,
  view: DataView,
  entryOffset: number,
  byteLength: number,
  littleEndian: boolean,
): Uint8Array | null {
  if (byteLength <= 0 || byteLength > 65536) return null;
  if (byteLength <= 4) {
    return tiff.subarray(entryOffset + 8, entryOffset + 8 + byteLength);
  }
  const valueOffset = view.getUint32(entryOffset + 8, littleEndian);
  if (valueOffset + byteLength > tiff.length) return null;
  return tiff.subarray(valueOffset, valueOffset + byteLength);
}

export function parseExif(tiffBytes: Uint8Array): ExifParseResult {
  const result: ExifParseResult = { fields: {}, hasGps: false };
  if (tiffBytes.length < 8) return result;

  const isLittle = tiffBytes[0] === 0x49 && tiffBytes[1] === 0x49;
  const isBig = tiffBytes[0] === 0x4d && tiffBytes[1] === 0x4d;
  if (!isLittle && !isBig) return result;

  const view = new DataView(tiffBytes.buffer, tiffBytes.byteOffset, tiffBytes.byteLength);
  if (view.getUint16(2, isLittle) !== 42) return result;

  const ifd0Offset = view.getUint32(4, isLittle);
  let exifIfdOffset: number | null = null;

  const parseIfd = (offset: number, isExifSubIfd: boolean): void => {
    if (offset < 8 || offset + 2 > tiffBytes.length) return;
    const count = view.getUint16(offset, isLittle);
    const maxCount = Math.min(count, 256);

    for (let i = 0; i < maxCount; i++) {
      const entryOffset = offset + 2 + i * 12;
      if (entryOffset + 12 > tiffBytes.length) break;

      const tag = view.getUint16(entryOffset, isLittle);
      const type = view.getUint16(entryOffset + 2, isLittle);
      const valueCount = view.getUint32(entryOffset + 4, isLittle);

      if (!isExifSubIfd) {
        if (tag === 0x0112 && type === 3 && valueCount >= 1) {
          result.orientation = view.getUint16(entryOffset + 8, isLittle);
          continue;
        }
        if (tag === 0x8769 && (type === 4 || type === 13)) {
          exifIfdOffset = view.getUint32(entryOffset + 8, isLittle);
          continue;
        }
        if (tag === 0x8825) {
          result.hasGps = true;
          continue;
        }
        const name = IFD0_STRING_TAGS[tag];
        if (name && type === 2) {
          const raw = readTagBytes(tiffBytes, view, entryOffset, valueCount, isLittle);
          if (raw) {
            const val = decodeNullTrimmed(raw);
            if (val) result.fields[name] = val;
          }
        }
      } else {
        if (tag === 0x9286 && (type === 7 || type === 2)) {
          const raw = readTagBytes(tiffBytes, view, entryOffset, valueCount, isLittle);
          if (raw) {
            const val = decodeUserComment(raw);
            if (val) result.fields.UserComment = val;
          }
          continue;
        }
        const name = EXIF_STRING_TAGS[tag];
        if (name && type === 2) {
          const raw = readTagBytes(tiffBytes, view, entryOffset, valueCount, isLittle);
          if (raw) {
            const val = decodeNullTrimmed(raw);
            if (val) result.fields[name] = val;
          }
        }
      }
    }
  };

  parseIfd(ifd0Offset, false);
  if (exifIfdOffset !== null) {
    parseIfd(exifIfdOffset, true);
  }

  return result;
}
