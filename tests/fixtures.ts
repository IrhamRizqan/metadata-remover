const textEncoder = new TextEncoder();

function fixtureCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function asciiBytes(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crc = fixtureCrc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

export function buildPngFixture(options?: {
  width?: number;
  height?: number;
  extraChunks?: Array<{ type: string; data: Uint8Array }>;
  idatData?: Uint8Array;
}): Uint8Array {
  const width = options?.width ?? 16;
  const height = options?.height ?? 16;
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB

  const idatData = options?.idatData ?? new Uint8Array([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);

  const chunks: Uint8Array[] = [sig, makePngChunk('IHDR', ihdrData)];
  for (const extra of options?.extraChunks ?? []) {
    chunks.push(makePngChunk(extra.type, extra.data));
  }
  chunks.push(makePngChunk('IDAT', idatData));
  chunks.push(makePngChunk('IEND', new Uint8Array(0)));
  return concatBytes(chunks);
}

export function makeJpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = marker & 0xff;
  const len = payload.length + 2;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(payload, 4);
  return out;
}

export function buildJpegFixture(options?: {
  width?: number;
  height?: number;
  progressive?: boolean;
  segments?: Array<{ marker: number; payload: Uint8Array }>;
  scans?: Uint8Array[];
  trailingBytes?: Uint8Array;
}): Uint8Array {
  const width = options?.width ?? 32;
  const height = options?.height ?? 24;
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];

  // Minimal JFIF APP0
  const jfif = new Uint8Array([
    0x4a, 0x46, 0x49, 0x46, 0x00, // JFIF\0
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  parts.push(makeJpegSegment(0xe0, jfif));

  for (const seg of options?.segments ?? []) {
    parts.push(makeJpegSegment(seg.marker, seg.payload));
  }

  // Minimal DQT
  parts.push(makeJpegSegment(0xdb, new Uint8Array(65).fill(1)));

  // SOF0 (baseline) or SOF2 (progressive)
  const sofPayload = new Uint8Array([
    8, // precision
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    1, // 1 component
    1, 0x11, 0,
  ]);
  parts.push(makeJpegSegment(options?.progressive ? 0xc2 : 0xc0, sofPayload));

  // Minimal DHT
  parts.push(makeJpegSegment(0xc4, new Uint8Array([0x00, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));

  const scans = options?.scans ?? [new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78])];
  const sosHeaderPayload = new Uint8Array([1, 1, 0x00, 0x00, 0x3f, 0x00]);
  for (let i = 0; i < scans.length; i++) {
    if (i > 0) {
      // Inter-scan DHT typical of progressive JPEGs
      parts.push(makeJpegSegment(0xc4, new Uint8Array([0x10, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])));
    }
    parts.push(makeJpegSegment(0xda, sosHeaderPayload));
    parts.push(scans[i]);
  }

  parts.push(new Uint8Array([0xff, 0xd9])); // EOI
  if (options?.trailingBytes) {
    parts.push(options.trailingBytes);
  }
  return concatBytes(parts);
}

export function makeRiffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const paddedLen = payload.length + (payload.length & 1);
  const out = new Uint8Array(8 + paddedLen);
  out.set(asciiBytes(fourCC), 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

export function makeVp8lPayload(width: number, height: number): Uint8Array {
  const out = new Uint8Array(9);
  out[0] = 0x2f; // VP8L signature
  const wMinus1 = (width - 1) & 0x3fff;
  const hMinus1 = (height - 1) & 0x3fff;
  const bits = (wMinus1) | (hMinus1 << 14);
  out[1] = bits & 0xff;
  out[2] = (bits >>> 8) & 0xff;
  out[3] = (bits >>> 16) & 0xff;
  out[4] = (bits >>> 24) & 0xff;
  out[5] = 0xaa;
  out[6] = 0xbb;
  out[7] = 0xcc;
  out[8] = 0xdd;
  return out;
}

export function buildWebpFixture(options?: {
  width?: number;
  height?: number;
  vp8xFlags?: number;
  chunks?: Array<{ fourCC: string; payload: Uint8Array }>;
  bitstreamChunk?: { fourCC: 'VP8 ' | 'VP8L'; payload: Uint8Array };
}): Uint8Array {
  const width = options?.width ?? 64;
  const height = options?.height ?? 48;
  const bodyChunks: Uint8Array[] = [];

  if (options?.vp8xFlags !== undefined) {
    const vp8x = new Uint8Array(10);
    vp8x[0] = options.vp8xFlags;
    const wm1 = width - 1;
    const hm1 = height - 1;
    vp8x[4] = wm1 & 0xff;
    vp8x[5] = (wm1 >>> 8) & 0xff;
    vp8x[6] = (wm1 >>> 16) & 0xff;
    vp8x[7] = hm1 & 0xff;
    vp8x[8] = (hm1 >>> 8) & 0xff;
    vp8x[9] = (hm1 >>> 16) & 0xff;
    bodyChunks.push(makeRiffChunk('VP8X', vp8x));
  }

  const extraBefore: Uint8Array[] = [];
  const extraAfter: Uint8Array[] = [];
  for (const ch of options?.chunks ?? []) {
    if (ch.fourCC === 'ICCP' || ch.fourCC === 'ALPH' || ch.fourCC === 'ANIM') {
      extraBefore.push(makeRiffChunk(ch.fourCC, ch.payload));
    } else {
      extraAfter.push(makeRiffChunk(ch.fourCC, ch.payload));
    }
  }

  const bitstream = options?.bitstreamChunk ?? {
    fourCC: 'VP8L' as const,
    payload: makeVp8lPayload(width, height),
  };

  bodyChunks.push(...extraBefore);
  bodyChunks.push(makeRiffChunk(bitstream.fourCC, bitstream.payload));
  bodyChunks.push(...extraAfter);

  const body = concatBytes(bodyChunks);
  const header = new Uint8Array(12);
  header.set(asciiBytes('RIFF'), 0);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  header.set(asciiBytes('WEBP'), 8);
  return concatBytes([header, body]);
}

export function buildMinimalTiffExif(options: {
  bigEndian?: boolean;
  orientation?: number;
  software?: string;
  imageDescription?: string;
  make?: string;
  hasGps?: boolean;
}): Uint8Array {
  const le = !options.bigEndian;
  const entries: Array<{ tag: number; type: number; count: number; valueBytes: Uint8Array }> = [];

  if (options.imageDescription !== undefined) {
    const b = asciiBytes(options.imageDescription + '\0');
    entries.push({ tag: 0x010e, type: 2, count: b.length, valueBytes: b });
  }
  if (options.make !== undefined) {
    const b = asciiBytes(options.make + '\0');
    entries.push({ tag: 0x010f, type: 2, count: b.length, valueBytes: b });
  }
  if (options.orientation !== undefined) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint16(0, options.orientation, le);
    entries.push({ tag: 0x0112, type: 3, count: 1, valueBytes: b });
  }
  if (options.software !== undefined) {
    const b = asciiBytes(options.software + '\0');
    entries.push({ tag: 0x0131, type: 2, count: b.length, valueBytes: b });
  }
  if (options.hasGps) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, 0, le);
    entries.push({ tag: 0x8825, type: 4, count: 1, valueBytes: b });
  }

  entries.sort((a, b) => a.tag - b.tag);

  const ifdStart = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  let dataOffset = ifdStart + ifdSize;
  const extraParts: Uint8Array[] = [];

  const ifd = new Uint8Array(ifdSize);
  const view = new DataView(ifd.buffer);
  view.setUint16(0, entries.length, le);

  let pos = 2;
  for (const e of entries) {
    view.setUint16(pos, e.tag, le);
    view.setUint16(pos + 2, e.type, le);
    view.setUint32(pos + 4, e.count, le);
    if (e.valueBytes.length <= 4) {
      ifd.set(e.valueBytes, pos + 8);
    } else {
      view.setUint32(pos + 8, dataOffset, le);
      extraParts.push(e.valueBytes);
      dataOffset += e.valueBytes.length;
    }
    pos += 12;
  }

  const header = new Uint8Array(8);
  header[0] = le ? 0x49 : 0x4d;
  header[1] = le ? 0x49 : 0x4d;
  const hView = new DataView(header.buffer);
  hView.setUint16(2, 42, le);
  hView.setUint32(4, ifdStart, le);

  return concatBytes([header, ifd, ...extraParts]);
}

export const C2PA_UUID_BYTES = new Uint8Array([
  0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c,
  0x92, 0x97, 0x58, 0x28, 0x87, 0x7e, 0xc4, 0x81,
]);

export const XMP_UUID_BYTES = new Uint8Array([
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8,
  0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac,
]);

export function makeIsoBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(payload, 8);
  return out;
}

export function makeIsoFullBox(
  type: string,
  version: number,
  flags: number,
  payload: Uint8Array,
): Uint8Array {
  const body = new Uint8Array(4 + payload.length);
  body[0] = version & 0xff;
  body[1] = (flags >>> 16) & 0xff;
  body[2] = (flags >>> 8) & 0xff;
  body[3] = flags & 0xff;
  body.set(payload, 4);
  return makeIsoBox(type, body);
}

export function makeUuidBox(uuid: Uint8Array, payload: Uint8Array): Uint8Array {
  return makeIsoBox('uuid', concatBytes([uuid, payload]));
}

function makeDataAtom(text: string): Uint8Array {
  const textBytes = asciiBytes(text);
  const body = new Uint8Array(8 + textBytes.length);
  new DataView(body.buffer).setUint32(0, 1, false); // UTF-8 type = 1
  body.set(textBytes, 8);
  return makeIsoBox('data', body);
}

export function makeItunesMetaBox(
  atoms: Array<{ fourCC: string; value: string }>,
  fullBox = true,
): Uint8Array {
  const hdlr = makeIsoFullBox(
    'hdlr',
    0,
    0,
    concatBytes([new Uint8Array(4), asciiBytes('mdir'), asciiBytes('appl'), new Uint8Array(9)]),
  );
  const ilstChildren = atoms.map((a) => makeIsoBox(a.fourCC, makeDataAtom(a.value)));
  const ilst = makeIsoBox('ilst', concatBytes(ilstChildren));
  const inner = concatBytes([hdlr, ilst]);
  return fullBox ? makeIsoFullBox('meta', 0, 0, inner) : makeIsoBox('meta', inner);
}

export function makeMdtaMetaBox(
  entries: Array<{ key: string; value: string }>,
  fullBox = true,
): Uint8Array {
  const hdlr = makeIsoFullBox(
    'hdlr',
    0,
    0,
    concatBytes([new Uint8Array(4), asciiBytes('mdta'), new Uint8Array(13)]),
  );
  const keyBoxes = entries.map((e) => makeIsoBox('mdta', asciiBytes(e.key)));
  const keysHeader = new Uint8Array(4);
  new DataView(keysHeader.buffer).setUint32(0, entries.length, false);
  const keys = makeIsoFullBox('keys', 0, 0, concatBytes([keysHeader, ...keyBoxes]));

  const ilstItems = entries.map((e, idx) => {
    const data = makeDataAtom(e.value);
    const item = new Uint8Array(8 + data.length);
    const v = new DataView(item.buffer);
    v.setUint32(0, item.length, false);
    v.setUint32(4, idx + 1, false); // 1-based key index
    item.set(data, 8);
    return item;
  });
  const ilst = makeIsoBox('ilst', concatBytes(ilstItems));
  const inner = concatBytes([hdlr, keys, ilst]);
  return fullBox ? makeIsoFullBox('meta', 0, 0, inner) : makeIsoBox('meta', inner);
}

export function buildMp4Fixture(options?: {
  brand?: string;
  compatibleBrands?: string[];
  width?: number;
  height?: number;
  durationSec?: number;
  moovFirst?: boolean;
  useCo64?: boolean;
  fragmented?: boolean;
  mdatPayload?: Uint8Array;
  topLevelBeforeMoov?: Uint8Array[];
  topLevelAfterMdat?: Uint8Array[];
  moovExtraBoxes?: Uint8Array[];
  trakExtraBoxes?: Uint8Array[];
  trailingBytes?: Uint8Array;
}): { bytes: Uint8Array; chunkRelOffsets: number[]; mdatPayload: Uint8Array } {
  const brand = options?.brand ?? 'isom';
  const compat = options?.compatibleBrands ?? ['iso2', 'avc1', 'mp41'];
  const width = options?.width ?? 1280;
  const height = options?.height ?? 720;
  const durationSec = options?.durationSec ?? 8;
  const moovFirst = options?.moovFirst ?? true;
  const mdatPayload =
    options?.mdatPayload ??
    new Uint8Array([
      0xde, 0xad, 0xbe, 0xef, 0x10, 0x20, 0x30, 0x40,
      0xaa, 0xbb, 0xcc, 0xdd, 0x55, 0x66, 0x77, 0x88,
      0x01, 0x02, 0x03, 0x04, 0x99, 0x88, 0x77, 0x66,
    ]);
  // Two chunks inside mdat payload at relative offsets 0 and 12
  const chunkRelOffsets = [0, 12];

  const ftyp = makeIsoBox(
    'ftyp',
    concatBytes([asciiBytes(brand), new Uint8Array([0, 0, 2, 0]), ...compat.map(asciiBytes)]),
  );

  // mvhd v0 (96 bytes payload after version+flags)
  const mvhdBody = new Uint8Array(96);
  const mvhdView = new DataView(mvhdBody.buffer);
  mvhdView.setUint32(8, 1000, false); // timescale = 1000
  mvhdView.setUint32(12, durationSec * 1000, false); // duration
  mvhdView.setUint32(92, 2, false); // next track id
  const mvhd = makeIsoFullBox('mvhd', 0, 0, mvhdBody);

  // tkhd v0 (80 bytes payload after version+flags; width/height at offsets 72 and 76 as 16.16 fixed point)
  const tkhdBody = new Uint8Array(80);
  const tkhdView = new DataView(tkhdBody.buffer);
  tkhdView.setUint32(8, 1, false); // track_ID
  tkhdView.setUint32(16, durationSec * 1000, false);
  tkhdView.setUint32(72, (width << 16) >>> 0, false);
  tkhdView.setUint32(76, (height << 16) >>> 0, false);
  const tkhd = makeIsoFullBox('tkhd', 0, 3, tkhdBody);

  const mdiaHdlr = makeIsoFullBox(
    'hdlr',
    0,
    0,
    concatBytes([new Uint8Array(4), asciiBytes('vide'), new Uint8Array(12), asciiBytes('VideoHandler\0')]),
  );

  const buildStcoOrCo64 = (mdatDataStart: number): Uint8Array => {
    if (options?.useCo64) {
      const body = new Uint8Array(4 + chunkRelOffsets.length * 8);
      const v = new DataView(body.buffer);
      v.setUint32(0, chunkRelOffsets.length, false);
      chunkRelOffsets.forEach((rel, i) => {
        const abs = BigInt(mdatDataStart + rel);
        v.setBigUint64(4 + i * 8, abs, false);
      });
      return makeIsoFullBox('co64', 0, 0, body);
    }
    const body = new Uint8Array(4 + chunkRelOffsets.length * 4);
    const v = new DataView(body.buffer);
    v.setUint32(0, chunkRelOffsets.length, false);
    chunkRelOffsets.forEach((rel, i) => {
      v.setUint32(4 + i * 4, mdatDataStart + rel, false);
    });
    return makeIsoFullBox('stco', 0, 0, body);
  };

  const buildMoov = (mdatDataStart: number): Uint8Array => {
    const stbl = makeIsoBox('stbl', buildStcoOrCo64(mdatDataStart));
    const minf = makeIsoBox('minf', stbl);
    const mdia = makeIsoBox('mdia', concatBytes([mdiaHdlr, minf]));
    const trak = makeIsoBox('trak', concatBytes([tkhd, mdia, ...(options?.trakExtraBoxes ?? [])]));
    return makeIsoBox('moov', concatBytes([mvhd, trak, ...(options?.moovExtraBoxes ?? [])]));
  };

  const mdat = makeIsoBox('mdat', mdatPayload);
  const moof = options?.fragmented
    ? makeIsoBox('moof', makeIsoFullBox('mfhd', 0, 0, new Uint8Array([0, 0, 0, 1])))
    : null;
  const beforeMoov = options?.topLevelBeforeMoov ?? [];
  const afterMdat = options?.topLevelAfterMdat ?? [];

  // Two-pass layout so stco/co64 points to the exact absolute mdat payload start
  const dummyMoov = buildMoov(0);
  const prefixLen = ftyp.length + beforeMoov.reduce((s, b) => s + b.length, 0);
  let mdatHeaderOffset: number;
  if (moovFirst) {
    mdatHeaderOffset = prefixLen + dummyMoov.length + (moof ? moof.length : 0);
  } else {
    mdatHeaderOffset = prefixLen + (moof ? moof.length : 0);
  }
  const realMoov = buildMoov(mdatHeaderOffset + 8);

  const parts: Uint8Array[] = [ftyp, ...beforeMoov];
  if (moovFirst) {
    parts.push(realMoov);
    if (moof) parts.push(moof);
    parts.push(mdat);
  } else {
    if (moof) parts.push(moof);
    parts.push(mdat);
    parts.push(realMoov);
  }
  parts.push(...afterMdat);
  if (options?.trailingBytes) parts.push(options.trailingBytes);

  return { bytes: concatBytes(parts), chunkRelOffsets, mdatPayload };
}
