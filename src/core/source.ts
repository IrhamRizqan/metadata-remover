export interface ByteSource {
  readonly size: number;
  sliceBytes(start: number, end: number): Promise<Uint8Array>;
  toBlobPart(start: number, end: number): Blob | Uint8Array<ArrayBuffer>;
}

export class MemoryByteSource implements ByteSource {
  readonly size: number;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.size = bytes.byteLength;
  }

  async sliceBytes(start: number, end: number): Promise<Uint8Array> {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    return this.bytes.subarray(s, e);
  }

  toBlobPart(start: number, end: number): Uint8Array<ArrayBuffer> {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    const copy = new Uint8Array(e - s);
    copy.set(this.bytes.subarray(s, e));
    return copy;
  }
}

export class BlobByteSource implements ByteSource {
  readonly size: number;
  private readonly blob: Blob;

  constructor(blob: Blob) {
    this.blob = blob;
    this.size = blob.size;
  }

  async sliceBytes(start: number, end: number): Promise<Uint8Array> {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    const buffer = await this.blob.slice(s, e).arrayBuffer();
    return new Uint8Array(buffer);
  }

  toBlobPart(start: number, end: number): Blob {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    return this.blob.slice(s, e);
  }
}

export function isByteSource(input: unknown): input is ByteSource {
  return (
    typeof input === 'object' &&
    input !== null &&
    'size' in input &&
    'sliceBytes' in input &&
    'toBlobPart' in input
  );
}

export function toByteSource(input: ByteSource | Uint8Array | Blob): ByteSource {
  if (isByteSource(input)) return input;
  if (input instanceof Uint8Array) return new MemoryByteSource(input);
  return new BlobByteSource(input);
}
