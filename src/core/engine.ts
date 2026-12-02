import { detectFormat, formatToExtension, formatToMime } from './detect';
import { inspectJpeg, stripJpeg } from './jpeg';
import { inspectPng, stripPng } from './png';
import {
  ImageParseError,
  type CleanOptions,
  type CleanResult,
  type InspectionReport,
  type MediaFormat,
} from './types';
import { inspectWebp, stripWebp } from './webp';

export function buildCleanFileName(originalName: string, format: MediaFormat): string {
  const ext = formatToExtension(format);
  const trimmed = originalName.trim();
  const baseName = trimmed.replace(/^.*[\\/]/, '');
  const dotIdx = baseName.lastIndexOf('.');
  let stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  stem = stem.trim();
  if (!stem) stem = 'image';

  if (/-clean$/i.test(stem)) {
    return `${stem}.${ext}`;
  }
  return `${stem}-clean.${ext}`;
}

export async function inspectImage(bytes: Uint8Array): Promise<InspectionReport> {
  if (bytes.length === 0) {
    throw new ImageParseError('EMPTY_FILE', 'File is empty (0 bytes).');
  }

  const format = detectFormat(bytes);
  if (!format || format === 'mp4' || format === 'mov') {
    throw new ImageParseError(
      'UNSUPPORTED_FORMAT',
      'Unsupported file format. Only PNG, JPEG, WebP, MP4, and MOV files are supported.',
    );
  }

  switch (format) {
    case 'png':
      return inspectPng(bytes);
    case 'jpeg':
      return inspectJpeg(bytes);
    case 'webp':
      return inspectWebp(bytes);
  }
}

export async function cleanImage(
  bytes: Uint8Array,
  options: CleanOptions,
  originalName = 'image',
): Promise<CleanResult> {
  const before = await inspectImage(bytes);

  let output: Uint8Array;
  switch (before.format) {
    case 'png':
      output = stripPng(bytes, options);
      break;
    case 'jpeg':
      output = stripJpeg(bytes, options);
      break;
    case 'webp':
      output = stripWebp(bytes, options);
      break;
    default:
      throw new ImageParseError('UNSUPPORTED_FORMAT', 'Unsupported image format.');
  }

  const after = await inspectImage(output);
  const copy = new Uint8Array(output.byteLength);
  copy.set(output);
  const outputBlob = new Blob([copy], { type: formatToMime(before.format) });

  return {
    format: before.format,
    mediaKind: 'image',
    originalBytes: bytes.length,
    cleanedBytes: output.length,
    bytesRemoved: Math.max(0, bytes.length - output.length),
    output,
    outputBlob,
    outputFileName: buildCleanFileName(originalName, before.format),
    before,
    after,
    pixelDigestMatched: before.pixelDigest === after.pixelDigest,
    iccPreserved: options.keepIccProfile && after.hasIccProfile,
  };
}
