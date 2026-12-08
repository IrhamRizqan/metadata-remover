import { detectFormat, formatToExtension, formatToMime, isVideoFormat } from './detect';
import { inspectJpeg, stripJpeg } from './jpeg';
import { inspectMp4, stripMp4 } from './mp4';
import { inspectPng, stripPng } from './png';
import { BlobByteSource, toByteSource, type ByteSource } from './source';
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
  if (!stem) stem = isVideoFormat(format) ? 'video' : 'image';

  if (/-clean$/i.test(stem)) {
    return `${stem}.${ext}`;
  }
  return `${stem}-clean.${ext}`;
}

export async function inspectMedia(input: ByteSource | Uint8Array | Blob): Promise<InspectionReport> {
  const source = toByteSource(input);
  if (source.size === 0) {
    throw new ImageParseError('EMPTY_FILE', 'File is empty (0 bytes).');
  }

  const head = await source.sliceBytes(0, Math.min(source.size, 64));
  const format = detectFormat(head);
  if (!format) {
    throw new ImageParseError(
      'UNSUPPORTED_FORMAT',
      'Unsupported file format. Supported formats: PNG, JPEG, WebP, MP4, and MOV.',
    );
  }

  if (isVideoFormat(format)) {
    return inspectMp4(source, format);
  }

  const fullBytes = input instanceof Uint8Array ? input : await source.sliceBytes(0, source.size);
  switch (format) {
    case 'png':
      return inspectPng(fullBytes);
    case 'jpeg':
      return inspectJpeg(fullBytes);
    case 'webp':
      return inspectWebp(fullBytes);
  }
}

function resolveStripUnitIds(
  before: InspectionReport,
  selectedIds?: string[],
): Set<string> | undefined {
  if (selectedIds === undefined) return undefined;
  const selected = new Set(selectedIds);
  const unitIds = new Set<string>();
  for (const entry of before.entries) {
    if (!entry.unitId) continue;
    if (selected.has(entry.unitId) || (entry.id && selected.has(entry.id))) {
      unitIds.add(entry.unitId);
    }
  }
  for (const id of selectedIds) {
    if (!id.includes('#')) {
      unitIds.add(id);
    }
  }
  return unitIds;
}

export async function cleanMedia(
  input: ByteSource | Uint8Array | Blob,
  options: CleanOptions,
  originalName = 'media',
): Promise<CleanResult> {
  const source = toByteSource(input);
  const before = await inspectMedia(source);
  const stripUnitIds = resolveStripUnitIds(before, options.selectedIds);

  if (isVideoFormat(before.format)) {
    const outputBlob = await stripMp4(source, before.format, stripUnitIds);
    const after = await inspectMp4(new BlobByteSource(outputBlob), before.format);
    return {
      format: before.format,
      mediaKind: 'video',
      originalBytes: source.size,
      cleanedBytes: outputBlob.size,
      bytesRemoved: Math.max(0, source.size - outputBlob.size),
      output: new Uint8Array(0),
      outputBlob,
      outputFileName: buildCleanFileName(originalName, before.format),
      before,
      after,
      pixelDigestMatched: before.pixelDigest === after.pixelDigest,
      iccPreserved: false,
    };
  }

  const fullBytes = input instanceof Uint8Array ? input : await source.sliceBytes(0, source.size);
  let output: Uint8Array;
  switch (before.format) {
    case 'png':
      output = stripPng(fullBytes, options, stripUnitIds);
      break;
    case 'jpeg':
      output = stripJpeg(fullBytes, options, stripUnitIds);
      break;
    case 'webp':
      output = stripWebp(fullBytes, options, stripUnitIds);
      break;
  }

  const after = await inspectMedia(output);
  const copy = new Uint8Array(output.byteLength);
  copy.set(output);
  const outputBlob = new Blob([copy], { type: formatToMime(before.format) });

  return {
    format: before.format,
    mediaKind: 'image',
    originalBytes: fullBytes.length,
    cleanedBytes: output.length,
    bytesRemoved: Math.max(0, fullBytes.length - output.length),
    output,
    outputBlob,
    outputFileName: buildCleanFileName(originalName, before.format),
    before,
    after,
    pixelDigestMatched: before.pixelDigest === after.pixelDigest,
    iccPreserved: options.keepIccProfile && after.hasIccProfile,
  };
}

export async function inspectImage(bytes: Uint8Array): Promise<InspectionReport> {
  return inspectMedia(bytes);
}

export async function cleanImage(
  bytes: Uint8Array,
  options: CleanOptions,
  originalName = 'image',
): Promise<CleanResult> {
  return cleanMedia(bytes, options, originalName);
}
