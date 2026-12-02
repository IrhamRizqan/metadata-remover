import type { ImageDimensions, ImageFormat } from './types';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function detectFormat(bytes: Uint8Array): ImageFormat | null {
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

  return null;
}

export function formatToExtension(format: ImageFormat): 'png' | 'jpg' | 'webp' {
  switch (format) {
    case 'png':
      return 'png';
    case 'jpeg':
      return 'jpg';
    case 'webp':
      return 'webp';
  }
}

export function formatToMime(format: ImageFormat): 'image/png' | 'image/jpeg' | 'image/webp' {
  switch (format) {
    case 'png':
      return 'image/png';
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
  }
}

export function readDimensions(bytes: Uint8Array, format: ImageFormat): ImageDimensions | null {
  switch (format) {
    case 'png':
      return readPngDimensions(bytes);
    case 'jpeg':
      return readJpegDimensions(bytes);
    case 'webp':
      return readWebpDimensions(bytes);
  }
}

function readPngDimensions(bytes: Uint8Array): ImageDimensions | null {
  // 8-byte sig + 4-byte length + 4-byte 'IHDR' + 8-byte width/height = 24 bytes minimum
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
    const fourCC = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > bytes.length) return null;

    if (fourCC === 'VP8X' && size >= 10) {
      const width = 1 + (bytes[payloadStart + 4] | (bytes[payloadStart + 5] << 8) | (bytes[payloadStart + 6] << 16));
      const height = 1 + (bytes[payloadStart + 7] | (bytes[payloadStart + 8] << 8) | (bytes[payloadStart + 9] << 16));
      return { width, height };
    }

    if (fourCC === 'VP8L' && size >= 5 && bytes[payloadStart] === 0x2f) {
      const bits = view.getUint32(payloadStart + 1, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }

    if (fourCC === 'VP8 ' && size >= 10 && bytes[payloadStart + 3] === 0x9d && bytes[payloadStart + 4] === 0x01 && bytes[payloadStart + 5] === 0x2a) {
      const width = view.getUint16(payloadStart + 6, true) & 0x3fff;
      const height = view.getUint16(payloadStart + 8, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }

    offset = payloadEnd + (size & 1);
  }
  return null;
}
