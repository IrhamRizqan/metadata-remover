import type { ImageDimensions, MediaFormat, VideoFormat } from './types';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const NON_VIDEO_ISOBMFF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'heif',
  'miaf',
  'mif1',
  'msf1',
  'avif',
  'avis',
  'M4A ',
  'M4B ',
  'M4P ',
  'jp2 ',
  'jpx ',
  'jxl ',
  'crx ',
]);

const MP4_VIDEO_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'mp71',
  'avc1',
  'hev1',
  'hvc1',
  'av01',
  'M4V ',
  'M4VH',
  'M4VP',
  'dash',
  'msdh',
  'msix',
  'f4v ',
  '3gp4',
  '3gp5',
  '3gp6',
  '3g2a',
]);

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

export function isVideoFormat(format: MediaFormat): format is VideoFormat {
  return format === 'mp4' || format === 'mov';
}

export function detectFormat(bytes: Uint8Array): MediaFormat | null {
  if (bytes.length >= 8) {
    let isPng = true;
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        isPng = false;
        break;
      }
    }
    if (isPng) return 'png';
  }

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'jpeg';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'webp';
  }

  if (
    bytes.length >= 16 &&
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  ) {
    return detectIsobmffVideo(bytes);
  }

  return null;
}

function detectIsobmffVideo(bytes: Uint8Array): VideoFormat | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawSize = view.getUint32(0, false);
  let headerSize = 8;
  let boxSize = rawSize;

  if (rawSize === 1) {
    if (bytes.length < 24) return null;
    const hi = view.getUint32(8, false);
    const lo = view.getUint32(12, false);
    boxSize = hi * 0x100000000 + lo;
    headerSize = 16;
  }

  if (boxSize !== 0 && boxSize < headerSize + 8) return null;

  const majorBrand = readFourCC(bytes, headerSize);
  if (NON_VIDEO_ISOBMFF_BRANDS.has(majorBrand)) {
    return null;
  }

  // Scan compatible brands first so non-video ISOBMFF containers (e.g., miaf/heif/M4A with isom) are rejected
  const scanLimit = Math.min(bytes.length, boxSize === 0 ? 64 : Math.min(boxSize, 64));
  const compatBrands: string[] = [];
  let offset = headerSize + 8;
  while (offset + 4 <= scanLimit) {
    const brand = readFourCC(bytes, offset);
    if (NON_VIDEO_ISOBMFF_BRANDS.has(brand)) {
      return null;
    }
    compatBrands.push(brand);
    offset += 4;
  }

  if (majorBrand === 'qt  ') {
    return 'mov';
  }
  if (MP4_VIDEO_BRANDS.has(majorBrand)) {
    return 'mp4';
  }

  for (const brand of compatBrands) {
    if (brand === 'qt  ') return 'mov';
    if (MP4_VIDEO_BRANDS.has(brand)) return 'mp4';
  }

  return null;
}

export function formatToExtension(format: MediaFormat): 'png' | 'jpg' | 'webp' | 'mp4' | 'mov' {
  switch (format) {
    case 'png':
      return 'png';
    case 'jpeg':
      return 'jpg';
    case 'webp':
      return 'webp';
    case 'mp4':
      return 'mp4';
    case 'mov':
      return 'mov';
  }
}

export function formatToMime(
  format: MediaFormat,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/quicktime' {
  switch (format) {
    case 'png':
      return 'image/png';
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
  }
}

export function readDimensions(bytes: Uint8Array, format: MediaFormat): ImageDimensions | null {
  switch (format) {
    case 'png':
      return readPngDimensions(bytes);
    case 'jpeg':
      return readJpegDimensions(bytes);
    case 'webp':
      return readWebpDimensions(bytes);
    case 'mp4':
    case 'mov':
      return null;
  }
}

function readPngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : null;
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function readJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;

    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > bytes.length) return null;
    const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;

    if (isJpegSofMarker(marker) && segmentLength >= 7) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }

    offset += segmentLength;
  }
  return null;
}

function readWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const fourCC = readFourCC(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > bytes.length) return null;

    if (fourCC === 'VP8X' && size >= 10) {
      const width =
        1 + (bytes[payloadStart + 4] | (bytes[payloadStart + 5] << 8) | (bytes[payloadStart + 6] << 16));
      const height =
        1 + (bytes[payloadStart + 7] | (bytes[payloadStart + 8] << 8) | (bytes[payloadStart + 9] << 16));
      return { width, height };
    }

    if (fourCC === 'VP8L' && size >= 5 && bytes[payloadStart] === 0x2f) {
      const bits = view.getUint32(payloadStart + 1, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }

    if (
      fourCC === 'VP8 ' &&
      size >= 10 &&
      bytes[payloadStart + 3] === 0x9d &&
      bytes[payloadStart + 4] === 0x01 &&
      bytes[payloadStart + 5] === 0x2a
    ) {
      const width = view.getUint16(payloadStart + 6, true) & 0x3fff;
      const height = view.getUint16(payloadStart + 8, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }

    offset = payloadEnd + (size & 1);
  }
  return null;
}
