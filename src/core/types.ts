export type ImageFormat = 'png' | 'jpeg' | 'webp';
export type VideoFormat = 'mp4' | 'mov';
export type MediaFormat = ImageFormat | VideoFormat;
export type MediaKind = 'image' | 'video';

export type MetadataCategory = 'ai' | 'other';

export type MetadataKind =
  | 'c2pa'
  | 'iptc_ai'
  | 'png_prompt'
  | 'xmp'
  | 'exif'
  | 'iptc'
  | 'comment'
  | 'chunk'
  | 'trailing';

export interface MetadataEntry {
  id?: string;
  unitId?: string;
  category: MetadataCategory;
  kind: MetadataKind;
  label: string;
  summary: string;
  rawValue: string;
  source: string;
  byteSize: number;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface InspectionReport {
  format: MediaFormat;
  mediaKind: MediaKind;
  dimensions: ImageDimensions | null;
  durationSeconds?: number;
  fileSize: number;
  entries: MetadataEntry[];
  aiCount: number;
  otherCount: number;
  hasIccProfile: boolean;
  iccProfileName?: string;
  orientationWarning: boolean;
  pixelDigest: string;
}

export interface CleanOptions {
  keepIccProfile: boolean;
  /** Optional list of entry `id` or `unitId` values to strip. When omitted, all metadata is stripped. */
  selectedIds?: string[];
}

export interface CleanResult {
  format: MediaFormat;
  mediaKind: MediaKind;
  originalBytes: number;
  cleanedBytes: number;
  bytesRemoved: number;
  output: Uint8Array;
  outputBlob: Blob;
  outputFileName: string;
  before: InspectionReport;
  after: InspectionReport;
  pixelDigestMatched: boolean;
  iccPreserved: boolean;
}

export type ImageParseErrorCode = 'UNSUPPORTED_FORMAT' | 'CORRUPT_FILE' | 'EMPTY_FILE';

export class ImageParseError extends Error {
  readonly code: ImageParseErrorCode;

  constructor(code: ImageParseErrorCode, message: string) {
    super(message);
    this.name = 'ImageParseError';
    this.code = code;
  }
}
