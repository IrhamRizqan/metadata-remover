// src/core/detect.ts
var PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
var NON_VIDEO_ISOBMFF_BRANDS = /* @__PURE__ */ new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "heif",
  "miaf",
  "mif1",
  "msf1",
  "avif",
  "avis",
  "M4A ",
  "M4B ",
  "M4P ",
  "jp2 ",
  "jpx ",
  "jxl ",
  "crx "
]);
var MP4_VIDEO_BRANDS = /* @__PURE__ */ new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "mp71",
  "avc1",
  "hev1",
  "hvc1",
  "av01",
  "M4V ",
  "M4VH",
  "M4VP",
  "dash",
  "msdh",
  "msix",
  "f4v ",
  "3gp4",
  "3gp5",
  "3gp6",
  "3g2a"
]);
function readFourCC(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}
function isVideoFormat(format) {
  return format === "mp4" || format === "mov";
}
function detectFormat(bytes) {
  if (bytes.length >= 8) {
    let isPng = true;
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        isPng = false;
        break;
      }
    }
    if (isPng) return "png";
  }
  if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 216) {
    return "jpeg";
  }
  if (bytes.length >= 12 && bytes[0] === 82 && // R
  bytes[1] === 73 && // I
  bytes[2] === 70 && // F
  bytes[3] === 70 && // F
  bytes[8] === 87 && // W
  bytes[9] === 69 && // E
  bytes[10] === 66 && // B
  bytes[11] === 80) {
    return "webp";
  }
  if (bytes.length >= 16 && bytes[4] === 102 && // f
  bytes[5] === 116 && // t
  bytes[6] === 121 && // y
  bytes[7] === 112) {
    return detectIsobmffVideo(bytes);
  }
  return null;
}
function detectIsobmffVideo(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawSize = view.getUint32(0, false);
  let headerSize = 8;
  let boxSize = rawSize;
  if (rawSize === 1) {
    if (bytes.length < 24) return null;
    const hi = view.getUint32(8, false);
    const lo = view.getUint32(12, false);
    boxSize = hi * 4294967296 + lo;
    headerSize = 16;
  }
  if (boxSize !== 0 && boxSize < headerSize + 8) return null;
  const majorBrand = readFourCC(bytes, headerSize);
  if (NON_VIDEO_ISOBMFF_BRANDS.has(majorBrand)) {
    return null;
  }
  const scanLimit = Math.min(bytes.length, boxSize === 0 ? 64 : Math.min(boxSize, 64));
  const compatBrands = [];
  let offset = headerSize + 8;
  while (offset + 4 <= scanLimit) {
    const brand = readFourCC(bytes, offset);
    if (NON_VIDEO_ISOBMFF_BRANDS.has(brand)) {
      return null;
    }
    compatBrands.push(brand);
    offset += 4;
  }
  if (majorBrand === "qt  ") {
    return "mov";
  }
  if (MP4_VIDEO_BRANDS.has(majorBrand)) {
    return "mp4";
  }
  for (const brand of compatBrands) {
    if (brand === "qt  ") return "mov";
    if (MP4_VIDEO_BRANDS.has(brand)) return "mp4";
  }
  return null;
}
function formatToExtension(format) {
  switch (format) {
    case "png":
      return "png";
    case "jpeg":
      return "jpg";
    case "webp":
      return "webp";
    case "mp4":
      return "mp4";
    case "mov":
      return "mov";
  }
}
function formatToMime(format) {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
  }
}
function readDimensions(bytes, format) {
  switch (format) {
    case "png":
      return readPngDimensions(bytes);
    case "jpeg":
      return readJpegDimensions(bytes);
    case "webp":
      return readWebpDimensions(bytes);
    case "mp4":
    case "mov":
      return null;
  }
}
function readPngDimensions(bytes) {
  if (bytes.length < 24) return null;
  if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : null;
}
function isJpegSofMarker(marker) {
  return marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204;
}
function readJpegDimensions(bytes) {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 255) return null;
    while (offset < bytes.length && bytes[offset] === 255) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++];
    if (marker === 217 || marker === 218) return null;
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    if (offset + 2 > bytes.length) return null;
    const segmentLength = bytes[offset] << 8 | bytes[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    if (isJpegSofMarker(marker) && segmentLength >= 7) {
      const height = bytes[offset + 3] << 8 | bytes[offset + 4];
      const width = bytes[offset + 5] << 8 | bytes[offset + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += segmentLength;
  }
  return null;
}
function readWebpDimensions(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourCC = readFourCC(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > bytes.length) return null;
    if (fourCC === "VP8X" && size >= 10) {
      const width = 1 + (bytes[payloadStart + 4] | bytes[payloadStart + 5] << 8 | bytes[payloadStart + 6] << 16);
      const height = 1 + (bytes[payloadStart + 7] | bytes[payloadStart + 8] << 8 | bytes[payloadStart + 9] << 16);
      return { width, height };
    }
    if (fourCC === "VP8L" && size >= 5 && bytes[payloadStart] === 47) {
      const bits = view.getUint32(payloadStart + 1, true);
      const width = (bits & 16383) + 1;
      const height = (bits >>> 14 & 16383) + 1;
      return { width, height };
    }
    if (fourCC === "VP8 " && size >= 10 && bytes[payloadStart + 3] === 157 && bytes[payloadStart + 4] === 1 && bytes[payloadStart + 5] === 42) {
      const width = view.getUint16(payloadStart + 6, true) & 16383;
      const height = view.getUint16(payloadStart + 8, true) & 16383;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset = payloadEnd + (size & 1);
  }
  return null;
}

// src/core/c2pa.ts
var C2PA_MARKERS = ["c2pa", "jumb", "c2ma", "c2cl", "c2as", "c2cs"];
var C2PA_ACTIONS = [
  "c2pa.created",
  "c2pa.edited",
  "c2pa.converted",
  "c2pa.placed",
  "trainedAlgorithmicMedia",
  "compositeWithTrainedAlgorithmicMedia"
];
function extractPrintableRuns(bytes, maxScanBytes = 262144) {
  const limit = Math.min(bytes.length, maxScanBytes);
  const runs = [];
  let current = "";
  for (let i = 0; i < limit; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= 4) {
        runs.push(current);
      }
      current = "";
    }
  }
  if (current.length >= 4) {
    runs.push(current);
  }
  return runs;
}
function findValueAfterKey(runs, keyPattern) {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const match = keyPattern.exec(run);
    if (!match) continue;
    const afterKey = run.slice(match.index + match[0].length);
    const cleanedInline = afterKey.replace(/^[^A-Za-z0-9]+/, "").split(/\.\.|c2pa\./i)[0].trim();
    if (cleanedInline.length >= 3 && cleanedInline.length <= 120) {
      return cleanedInline;
    }
    if (i + 1 < runs.length) {
      const next = runs[i + 1].replace(/^[^A-Za-z0-9]+/, "").trim();
      if (next.length >= 3 && next.length <= 120 && !/^c2pa\./i.test(next)) {
        return next;
      }
    }
  }
  return void 0;
}
function parseC2pa(bytes) {
  const runs = extractPrintableRuns(bytes);
  const joined = runs.join("\n");
  const lower = joined.toLowerCase();
  const isC2pa = C2PA_MARKERS.some((marker) => lower.includes(marker));
  if (!isC2pa) {
    return { isC2pa: false, actions: [], readableExcerpt: "" };
  }
  const claimGenerator = findValueAfterKey(runs, /claim_generator(?:_info)?/i);
  const softwareAgent = findValueAfterKey(runs, /softwareAgent/i);
  const actions = C2PA_ACTIONS.filter((a) => lower.includes(a.toLowerCase()));
  const summaryLines = [];
  if (claimGenerator) summaryLines.push(`Claim Generator: ${claimGenerator}`);
  if (softwareAgent) summaryLines.push(`Software Agent: ${softwareAgent}`);
  if (actions.length > 0) summaryLines.push(`Assertions/Actions: ${actions.join(", ")}`);
  if (summaryLines.length === 0) {
    const previewTokens = runs.filter((r) => /c2pa|jumb|openai|adobe|google|firefly|midjourney|trained/i.test(r)).slice(0, 8);
    if (previewTokens.length > 0) {
      summaryLines.push(`Detected markers: ${previewTokens.join(" \xB7 ")}`);
    } else {
      summaryLines.push("JUMBF / C2PA Content Credentials box detected");
    }
  }
  return {
    isC2pa: true,
    claimGenerator,
    softwareAgent,
    actions,
    readableExcerpt: summaryLines.join("\n")
  };
}

// src/core/classifier.ts
function pushTaggedEntries(target, unitId, items) {
  for (let i = 0; i < items.length; i++) {
    target.push({
      ...items[i],
      unitId,
      id: `${unitId}#${i}`
    });
  }
}
var AI_SIGNATURE_PATTERNS = [
  /\bopenai\b/i,
  /\bdall-?e\b/i,
  /\bchatgpt\b/i,
  /\bmidjourney\b/i,
  /\bstable\s*diffusion\b/i,
  /\bautomatic1111\b/i,
  /\bcomfyui\b/i,
  /\badobe\s*firefly\b/i,
  /\bfirefly\b/i,
  /\bimagen\b/i,
  /\bmade\s+with\s+google\s+ai\b/i,
  /\bgoogle\s+ai\b/i,
  /\bgemini\b/i,
  /\bflux(?:\.\d|\s*(?:dev|pro|schnell))?\b/i,
  /\bideogram\b/i,
  /\bleonardo(?:\.ai)?\b/i,
  /\brunway(?:ml)?\b/i,
  /\binvokeai\b/i,
  /\bnovelai\b/i,
  /\brecraft\b/i,
  /\bbing\s+image\s+creator\b/i,
  /\bfooocus\b/i,
  /\bswarmui\b/i,
  /\bc2pa\b/i,
  /trainedAlgorithmicMedia/i,
  /compositeWithTrainedAlgorithmicMedia/i,
  /algorithmicMedia/i,
  /compositeSynthetic/i,
  /trainedAlgorithmicData/i,
  /\bai[\s-]*generated\b/i,
  /\bnegative\s+prompt:[\s\S]*\bsteps:\s*\d+/i,
  /\bsteps:\s*\d+\s*,\s*sampler:/i,
  // Video AI generators
  /\bsora\b/i,
  /\bveo(?:\s*\d)?\b/i,
  /\bkling(?:\s*ai)?\b/i,
  /\bluma(?:\s*dream\s*machine)?\b/i,
  /\bpika(?:\s*labs|\s*art)?\b/i,
  /\bhailuo\b/i,
  /\bminimax\b/i,
  /\bwan\s*2\.\d\b/i,
  /\bhunyuan\b/i,
  /\bgen-[234]\b/i,
  /\bkrea\b/i,
  /\bvidu\b/i,
  /\bseedance\b/i,
  /\bvideohelpersuite\b/i
];
var IPTC_AI_SOURCE_RE = /(trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic|trainedAlgorithmicData)/i;
var PNG_AI_KEYWORDS = /* @__PURE__ */ new Set([
  "parameters",
  "prompt",
  "workflow",
  "sd-metadata",
  "invokeai_metadata",
  "dream",
  "generation_data",
  "postprocessing",
  "extras",
  "job id"
]);
function truncate(text, maxLen = 120) {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}\u2026`;
}
function isAiSignature(text) {
  return AI_SIGNATURE_PATTERNS.some((re) => re.test(text));
}
function classifyPngTextChunk(keyword, text, source, byteSize) {
  const lowerKey = keyword.trim().toLowerCase();
  const isKnownAiKey = PNG_AI_KEYWORDS.has(lowerKey);
  const looksLikeMidjourney = (lowerKey === "description" || lowerKey === "author") && (/--\w+|midjourney|job id/i.test(text) || isAiSignature(text));
  const looksLikeComfyJson = (lowerKey === "prompt" || lowerKey === "workflow") && text.trim().startsWith("{");
  const hasAiSignature = isAiSignature(text);
  if (isKnownAiKey || looksLikeMidjourney || hasAiSignature) {
    let label = `PNG ${keyword}`;
    if (lowerKey === "workflow") label = "ComfyUI Workflow";
    else if (lowerKey === "prompt") label = looksLikeComfyJson ? "ComfyUI Prompt" : "AI Prompt Metadata";
    else if (lowerKey === "parameters") label = "Stable Diffusion Parameters";
    else if (lowerKey === "sd-metadata" || lowerKey === "invokeai_metadata") label = "AI Generator Metadata";
    else if (hasAiSignature) label = `AI Signature (${keyword})`;
    return {
      category: "ai",
      kind: "png_prompt",
      label,
      summary: truncate(text),
      rawValue: `${keyword}: ${text}`,
      source,
      byteSize
    };
  }
  return {
    category: "other",
    kind: "chunk",
    label: `PNG Text (${keyword})`,
    summary: truncate(text),
    rawValue: `${keyword}: ${text}`,
    source,
    byteSize
  };
}
function classifyExifResult(exif, source, byteSize) {
  const keys = Object.keys(exif.fields);
  const lines = keys.map((k) => `${k}: ${exif.fields[k]}`);
  if (exif.orientation !== void 0) {
    lines.push(`Orientation: ${exif.orientation}`);
  }
  if (exif.hasGps) {
    lines.push("GPS: Coordinates present");
  }
  const aiMatches = keys.filter((k) => isAiSignature(exif.fields[k]));
  const rawValue = lines.length > 0 ? lines.join("\n") : "EXIF binary block";
  if (aiMatches.length > 0) {
    const firstKey = aiMatches[0];
    return [
      {
        category: "ai",
        kind: "exif",
        label: `EXIF ${firstKey} (AI Trace)`,
        summary: truncate(`${firstKey}: ${exif.fields[firstKey]}`),
        rawValue,
        source,
        byteSize
      }
    ];
  }
  const summaryParts = [];
  if (exif.fields.Make || exif.fields.Model) {
    summaryParts.push([exif.fields.Make, exif.fields.Model].filter(Boolean).join(" "));
  }
  if (exif.fields.Software) summaryParts.push(exif.fields.Software);
  if (exif.hasGps) summaryParts.push("GPS data");
  if (exif.fields.DateTimeOriginal || exif.fields.DateTime) {
    summaryParts.push(exif.fields.DateTimeOriginal ?? exif.fields.DateTime);
  }
  return [
    {
      category: "other",
      kind: "exif",
      label: "EXIF Metadata",
      summary: summaryParts.length > 0 ? truncate(summaryParts.join(" \xB7 ")) : `${byteSize} bytes of EXIF data`,
      rawValue,
      source,
      byteSize
    }
  ];
}
function classifyXmpResult(xmp, source, byteSize) {
  const entries = [];
  if (xmp.digitalSourceType && IPTC_AI_SOURCE_RE.test(xmp.digitalSourceType)) {
    const shortType = xmp.digitalSourceType.split("/").pop() ?? xmp.digitalSourceType;
    entries.push({
      category: "ai",
      kind: "iptc_ai",
      label: "IPTC DigitalSourceType",
      summary: truncate(shortType),
      rawValue: xmp.rawXml,
      source,
      byteSize
    });
    return entries;
  }
  const candidateFields = [
    xmp.creatorTool ? `CreatorTool: ${xmp.creatorTool}` : null,
    xmp.software ? `Software: ${xmp.software}` : null,
    xmp.credit ? `Credit: ${xmp.credit}` : null,
    xmp.description ? `Description: ${xmp.description}` : null
  ].filter((v) => v !== null);
  const aiMatched = candidateFields.find((line) => isAiSignature(line)) ?? (isAiSignature(xmp.rawXml) ? "AI marker found in XMP packet" : null);
  if (aiMatched) {
    entries.push({
      category: "ai",
      kind: "xmp",
      label: "XMP AI Metadata",
      summary: truncate(aiMatched),
      rawValue: xmp.rawXml,
      source,
      byteSize
    });
    return entries;
  }
  entries.push({
    category: "other",
    kind: "xmp",
    label: "XMP Metadata",
    summary: candidateFields.length > 0 ? truncate(candidateFields.join(" \xB7 ")) : `${byteSize} bytes of XMP XML`,
    rawValue: xmp.rawXml,
    source,
    byteSize
  });
  return entries;
}
function classifyIptcFields(fields, source, byteSize) {
  const keys = Object.keys(fields);
  const lines = keys.map((k) => `${k}: ${fields[k]}`);
  const rawValue = lines.length > 0 ? lines.join("\n") : "Photoshop / IPTC block";
  const aiKey = keys.find((k) => IPTC_AI_SOURCE_RE.test(fields[k]) || isAiSignature(fields[k]));
  if (aiKey) {
    return [
      {
        category: "ai",
        kind: "iptc_ai",
        label: `IPTC ${aiKey} (AI Trace)`,
        summary: truncate(`${aiKey}: ${fields[aiKey]}`),
        rawValue,
        source,
        byteSize
      }
    ];
  }
  return [
    {
      category: "other",
      kind: "iptc",
      label: "IPTC / Photoshop Metadata",
      summary: lines.length > 0 ? truncate(lines.join(" \xB7 ")) : `${byteSize} bytes`,
      rawValue,
      source,
      byteSize
    }
  ];
}
function createC2paEntry(c2pa, source, byteSize) {
  const summaryParts = [];
  if (c2pa.claimGenerator) summaryParts.push(c2pa.claimGenerator);
  else if (c2pa.softwareAgent) summaryParts.push(c2pa.softwareAgent);
  if (c2pa.actions.length > 0) summaryParts.push(c2pa.actions.slice(0, 2).join(", "));
  return {
    category: "ai",
    kind: "c2pa",
    label: "C2PA Content Credentials",
    summary: summaryParts.length > 0 ? truncate(summaryParts.join(" \xB7 ")) : `JUMBF C2PA manifest (${byteSize.toLocaleString("en-US")} bytes)`,
    rawValue: `${c2pa.readableExcerpt}

Raw payload size: ${byteSize} bytes`,
    source,
    byteSize
  };
}
var VIDEO_AI_KEY_RE = /(^|[.\-_/\s])(prompt|workflow|comfyui|digital_?source_?type|ai_?generated|sora|veo|kling|runway|midjourney)($|[.\-_/\s])/i;
var COMFY_JSON_RE = /"(?:class_type|KSampler|VHS_VideoCombine|nodes)"\s*:/;
function classifyVideoTag(key, value, source, byteSize) {
  const cleanKey = key.trim() || "Metadata";
  const cleanVal = value.trim();
  if (IPTC_AI_SOURCE_RE.test(cleanVal)) {
    const shortType = cleanVal.split("/").pop() ?? cleanVal;
    return {
      category: "ai",
      kind: "iptc_ai",
      label: "IPTC DigitalSourceType",
      summary: truncate(shortType),
      rawValue: `${cleanKey}: ${cleanVal}`,
      source,
      byteSize
    };
  }
  const isComfyJson = cleanVal.startsWith("{") && COMFY_JSON_RE.test(cleanVal);
  if (isComfyJson || VIDEO_AI_KEY_RE.test(cleanKey) || isAiSignature(cleanVal) || isAiSignature(cleanKey)) {
    const label = isComfyJson ? "ComfyUI Video Workflow" : `Video AI Tag (${cleanKey})`;
    return {
      category: "ai",
      kind: "chunk",
      label,
      summary: truncate(cleanVal),
      rawValue: `${cleanKey}: ${cleanVal}`,
      source,
      byteSize
    };
  }
  return {
    category: "other",
    kind: "chunk",
    label: `Video Tag (${cleanKey})`,
    summary: truncate(cleanVal),
    rawValue: `${cleanKey}: ${cleanVal}`,
    source,
    byteSize
  };
}

// src/core/exif.ts
var IFD0_STRING_TAGS = {
  270: "ImageDescription",
  271: "Make",
  272: "Model",
  305: "Software",
  306: "DateTime",
  315: "Artist",
  33432: "Copyright"
};
var EXIF_STRING_TAGS = {
  36867: "DateTimeOriginal",
  36868: "DateTimeDigitized",
  42033: "BodySerialNumber",
  42036: "LensModel"
};
var utf8Decoder = new TextDecoder("utf-8", { fatal: false });
var latin1Decoder = new TextDecoder("latin1");
function decodeNullTrimmed(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return utf8Decoder.decode(bytes.subarray(0, end)).trim();
}
function decodeUserComment(bytes) {
  if (bytes.length <= 8) return decodeNullTrimmed(bytes);
  const prefix = latin1Decoder.decode(bytes.subarray(0, 8));
  const body = bytes.subarray(8);
  if (prefix.startsWith("ASCII")) {
    return decodeNullTrimmed(body);
  }
  if (prefix.startsWith("UNICODE")) {
    let zeroEven = 0;
    let zeroOdd = 0;
    for (let i = 0; i < Math.min(body.length, 64); i++) {
      if (body[i] === 0) {
        if ((i & 1) === 0) zeroEven++;
        else zeroOdd++;
      }
    }
    const encoding = zeroEven > zeroOdd ? "utf-16be" : "utf-16le";
    try {
      return new TextDecoder(encoding).decode(body).replace(/\0+$/, "").trim();
    } catch {
      return decodeNullTrimmed(body);
    }
  }
  return decodeNullTrimmed(bytes);
}
function readTagBytes(tiff, view, entryOffset, byteLength, littleEndian) {
  if (byteLength <= 0 || byteLength > 65536) return null;
  if (byteLength <= 4) {
    return tiff.subarray(entryOffset + 8, entryOffset + 8 + byteLength);
  }
  const valueOffset = view.getUint32(entryOffset + 8, littleEndian);
  if (valueOffset + byteLength > tiff.length) return null;
  return tiff.subarray(valueOffset, valueOffset + byteLength);
}
function parseExif(tiffBytes) {
  const result = { fields: {}, hasGps: false };
  if (tiffBytes.length < 8) return result;
  const isLittle = tiffBytes[0] === 73 && tiffBytes[1] === 73;
  const isBig = tiffBytes[0] === 77 && tiffBytes[1] === 77;
  if (!isLittle && !isBig) return result;
  const view = new DataView(tiffBytes.buffer, tiffBytes.byteOffset, tiffBytes.byteLength);
  if (view.getUint16(2, isLittle) !== 42) return result;
  const ifd0Offset = view.getUint32(4, isLittle);
  let exifIfdOffset = null;
  const parseIfd = (offset, isExifSubIfd) => {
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
        if (tag === 274 && type === 3 && valueCount >= 1) {
          result.orientation = view.getUint16(entryOffset + 8, isLittle);
          continue;
        }
        if (tag === 34665 && (type === 4 || type === 13)) {
          exifIfdOffset = view.getUint32(entryOffset + 8, isLittle);
          continue;
        }
        if (tag === 34853) {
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
        if (tag === 37510 && (type === 7 || type === 2)) {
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

// src/core/hash.ts
var CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 3988292384 ^ c >>> 1 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}
function digestChunks(chunks) {
  let h1 = 2166136261;
  let h2 = 84696351;
  let totalBytes = 0;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      h1 ^= b;
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 ^= b ^ totalBytes & 255;
      h2 = Math.imul(h2, 16777619) >>> 0;
      totalBytes++;
    }
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${totalBytes}`;
}
var STREAM_CHUNK_SIZE = 4 * 1024 * 1024;
var FULL_HASH_MAX_BYTES = 64 * 1024 * 1024;
var SAMPLE_WINDOW_BYTES = 1 * 1024 * 1024;
async function digestByteRanges(source, ranges) {
  let declaredTotal = 0;
  for (const r of ranges) {
    declaredTotal += Math.max(0, r.end - r.start);
  }
  let h1 = 2166136261;
  let h2 = 84696351;
  let hashedBytes = 0;
  const feedSlice = async (start, end) => {
    let pos = start;
    while (pos < end) {
      const next = Math.min(end, pos + STREAM_CHUNK_SIZE);
      const chunk = await source.sliceBytes(pos, next);
      for (let i = 0; i < chunk.length; i++) {
        const b = chunk[i];
        h1 ^= b;
        h1 = Math.imul(h1, 16777619) >>> 0;
        h2 ^= b ^ hashedBytes & 255;
        h2 = Math.imul(h2, 16777619) >>> 0;
        hashedBytes++;
      }
      pos = next;
    }
  };
  if (declaredTotal <= FULL_HASH_MAX_BYTES) {
    for (const r of ranges) {
      if (r.end > r.start) {
        await feedSlice(r.start, r.end);
      }
    }
    return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${hashedBytes}`;
  }
  for (const r of ranges) {
    const len = Math.max(0, r.end - r.start);
    if (len <= SAMPLE_WINDOW_BYTES * 3) {
      await feedSlice(r.start, r.end);
    } else {
      const midStart = r.start + Math.floor((len - SAMPLE_WINDOW_BYTES) / 2);
      await feedSlice(r.start, r.start + SAMPLE_WINDOW_BYTES);
      await feedSlice(midStart, midStart + SAMPLE_WINDOW_BYTES);
      await feedSlice(r.end - SAMPLE_WINDOW_BYTES, r.end);
    }
  }
  return `s:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${declaredTotal}`;
}

// src/core/types.ts
var ImageParseError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "ImageParseError";
    this.code = code;
  }
};

// src/core/xmp.ts
var utf8Decoder2 = new TextDecoder("utf-8", { fatal: false });
function decodeXmlEntities(value) {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}
function extractXmpField(xml, localNames) {
  for (const local of localNames) {
    const attrRe = new RegExp(
      `(?:^|[\\s<])(?:[a-zA-Z0-9_-]+:)?${local}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`,
      "i"
    );
    const attrMatch = attrRe.exec(xml);
    const attrVal = attrMatch?.[1] ?? attrMatch?.[2];
    if (attrVal) {
      return decodeXmlEntities(attrVal);
    }
    const resourceRe = new RegExp(
      `<(?:[a-zA-Z0-9_-]+:)?${local}\\s+[^>]*?rdf:resource\\s*=\\s*(?:"([^"]+)"|'([^']+)')`,
      "i"
    );
    const resMatch = resourceRe.exec(xml);
    const resVal = resMatch?.[1] ?? resMatch?.[2];
    if (resVal) {
      return decodeXmlEntities(resVal);
    }
    const elemRe = new RegExp(
      `<(?:[a-zA-Z0-9_-]+:)?${local}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${local}>`,
      "i"
    );
    const elemMatch = elemRe.exec(xml);
    if (elemMatch?.[1]) {
      const inner = elemMatch[1];
      const liResMatch = /<rdf:li\s+[^>]*?rdf:resource\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(inner);
      const liResVal = liResMatch?.[1] ?? liResMatch?.[2];
      if (liResVal) return decodeXmlEntities(liResVal);
      const liMatch = /<rdf:li(?:\s[^>]*)?>([\s\S]*?)<\/rdf:li>/i.exec(inner);
      const text = (liMatch ? liMatch[1] : inner).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      const decoded = decodeXmlEntities(text);
      if (decoded) return decoded;
    }
  }
  return void 0;
}
function parseXmp(xmlText) {
  return {
    digitalSourceType: extractXmpField(xmlText, ["DigitalSourceType"]),
    creatorTool: extractXmpField(xmlText, ["CreatorTool"]),
    software: extractXmpField(xmlText, ["Software", "SoftwareAgent"]),
    credit: extractXmpField(xmlText, ["Credit", "Source"]),
    description: extractXmpField(xmlText, ["description", "UserComment"]),
    rawXml: xmlText
  };
}
var IPTC_DATASETS = {
  40: "SpecialInstructions",
  80: "Byline",
  105: "Headline",
  110: "Credit",
  115: "Source",
  116: "CopyrightNotice",
  120: "Caption",
  201: "DigitalSourceType"
};
var PHOTOSHOP_HEADER = "Photoshop 3.0\0";
function parsePhotoshopIptc(app13Payload) {
  const fields = {};
  if (app13Payload.length < PHOTOSHOP_HEADER.length + 12) return fields;
  let offset = 0;
  const headerStr = utf8Decoder2.decode(app13Payload.subarray(0, PHOTOSHOP_HEADER.length));
  if (headerStr === PHOTOSHOP_HEADER) {
    offset = PHOTOSHOP_HEADER.length;
  }
  const view = new DataView(app13Payload.buffer, app13Payload.byteOffset, app13Payload.byteLength);
  while (offset + 12 <= app13Payload.length) {
    if (app13Payload[offset] !== 56 || app13Payload[offset + 1] !== 66 || app13Payload[offset + 2] !== 73 || app13Payload[offset + 3] !== 77) {
      break;
    }
    const resourceId = view.getUint16(offset + 4, false);
    offset += 6;
    if (offset >= app13Payload.length) break;
    const nameLen = app13Payload[offset];
    const pascalSize = 1 + nameLen + (1 + nameLen & 1);
    offset += pascalSize;
    if (offset + 4 > app13Payload.length) break;
    const dataSize = view.getUint32(offset, false);
    offset += 4;
    if (offset + dataSize > app13Payload.length) break;
    if (resourceId === 1028) {
      parseIptcIimBlock(app13Payload.subarray(offset, offset + dataSize), fields);
    }
    offset += dataSize + (dataSize & 1);
  }
  return fields;
}
function parseIptcIimBlock(block, fields) {
  let pos = 0;
  while (pos + 5 <= block.length) {
    if (block[pos] !== 28) {
      pos++;
      continue;
    }
    const recordNumber = block[pos + 1];
    const datasetNumber = block[pos + 2];
    let size = block[pos + 3] << 8 | block[pos + 4];
    pos += 5;
    if ((size & 32768) !== 0) {
      const lenBytes = size & 32767;
      if (lenBytes > 4 || pos + lenBytes > block.length) break;
      size = 0;
      for (let i = 0; i < lenBytes; i++) {
        size = size << 8 | block[pos + i];
      }
      pos += lenBytes;
    }
    if (pos + size > block.length) break;
    if (recordNumber === 2) {
      const name = IPTC_DATASETS[datasetNumber];
      if (name) {
        const val = utf8Decoder2.decode(block.subarray(pos, pos + size)).replace(/\0+$/, "").trim();
        if (val) {
          fields[name] = fields[name] ? `${fields[name]}; ${val}` : val;
        }
      }
    }
    pos += size;
  }
}

// src/core/jpeg.ts
var utf8Decoder3 = new TextDecoder("utf-8", { fatal: false });
var latin1Decoder2 = new TextDecoder("latin1");
var EXIF_PREFIX = "Exif\0\0";
var XMP_PREFIX = "http://ns.adobe.com/xap/1.0/\0";
var EXTENDED_XMP_PREFIX = "http://ns.adobe.com/xmp/extension/\0";
var ICC_PREFIX = "ICC_PROFILE\0";
function startsWithAscii(bytes, prefix) {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}
function parseJpegStructure(bytes) {
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) {
    throw new ImageParseError("CORRUPT_FILE", "Invalid JPEG SOI header.");
  }
  const parts = [];
  let offset = 2;
  let seenEoi = false;
  while (offset < bytes.length) {
    if (bytes[offset] !== 255) {
      throw new ImageParseError("CORRUPT_FILE", "Expected JPEG marker byte 0xFF.");
    }
    const segmentStart = offset;
    while (offset < bytes.length && bytes[offset] === 255) {
      offset++;
    }
    if (offset >= bytes.length) {
      throw new ImageParseError("CORRUPT_FILE", "Truncated JPEG marker.");
    }
    const marker = bytes[offset++];
    if (marker === 217) {
      parts.push({ kind: "eoi", start: segmentStart, end: offset });
      seenEoi = true;
      break;
    }
    if (marker === 1 || marker >= 208 && marker <= 215) {
      parts.push({
        kind: "marker",
        marker,
        start: segmentStart,
        end: offset,
        payload: new Uint8Array(0)
      });
      continue;
    }
    if (offset + 2 > bytes.length) {
      throw new ImageParseError("CORRUPT_FILE", "Truncated JPEG segment length.");
    }
    const segLen = bytes[offset] << 8 | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new ImageParseError("CORRUPT_FILE", "Invalid or truncated JPEG segment payload.");
    }
    const payloadStart = offset + 2;
    const segmentEnd = offset + segLen;
    if (marker === 218) {
      let scanPos = segmentEnd;
      while (scanPos < bytes.length) {
        if (bytes[scanPos] !== 255) {
          scanPos++;
          continue;
        }
        let ffEnd = scanPos;
        while (ffEnd < bytes.length && bytes[ffEnd] === 255) {
          ffEnd++;
        }
        if (ffEnd >= bytes.length) {
          scanPos = bytes.length;
          break;
        }
        const nextByte = bytes[ffEnd];
        if (nextByte === 0 || nextByte >= 208 && nextByte <= 215) {
          scanPos = ffEnd + 1;
          continue;
        }
        break;
      }
      if (scanPos >= bytes.length) {
        throw new ImageParseError("CORRUPT_FILE", "JPEG entropy scan ended without EOI marker.");
      }
      parts.push({
        kind: "scan",
        start: segmentStart,
        end: scanPos,
        entropyData: bytes.subarray(segmentEnd, scanPos)
      });
      offset = scanPos;
      continue;
    }
    parts.push({
      kind: "marker",
      marker,
      start: segmentStart,
      end: segmentEnd,
      payload: bytes.subarray(payloadStart, segmentEnd)
    });
    offset = segmentEnd;
  }
  if (!seenEoi) {
    throw new ImageParseError("CORRUPT_FILE", "JPEG is missing EOI marker.");
  }
  return { parts, trailingBytes: bytes.length - offset };
}
function concatApp11Payloads(payloads) {
  const cleaned = payloads.map((p, idx) => {
    if (idx > 0 && p.length > 4 && p[0] === 74 && p[1] === 80) {
      return p.subarray(4);
    }
    return p;
  });
  let total = 0;
  for (const c of cleaned) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of cleaned) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
function inspectJpeg(bytes) {
  const { parts, trailingBytes } = parseJpegStructure(bytes);
  const entries = [];
  const scanPayloads = [];
  const app11Payloads = [];
  let app11TotalBytes = 0;
  let hasIccProfile = false;
  let orientationWarning = false;
  for (let partIdx = 0; partIdx < parts.length; partIdx++) {
    const part = parts[partIdx];
    if (part.kind === "scan") {
      scanPayloads.push(part.entropyData);
      continue;
    }
    if (part.kind !== "marker") continue;
    const { marker, payload, start, end } = part;
    const totalSize = end - start;
    const unitId = `jpeg:seg:${partIdx}`;
    if (marker === 225) {
      if (startsWithAscii(payload, EXIF_PREFIX)) {
        const exif = parseExif(payload.subarray(EXIF_PREFIX.length));
        if (exif.orientation !== void 0 && exif.orientation !== 1) {
          orientationWarning = true;
        }
        pushTaggedEntries(entries, unitId, classifyExifResult(exif, "JPEG APP1 (EXIF)", totalSize));
      } else if (startsWithAscii(payload, XMP_PREFIX)) {
        const xml = utf8Decoder3.decode(payload.subarray(XMP_PREFIX.length));
        pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(xml), "JPEG APP1 (XMP)", totalSize));
      } else if (startsWithAscii(payload, EXTENDED_XMP_PREFIX)) {
        const preview = utf8Decoder3.decode(payload.subarray(EXTENDED_XMP_PREFIX.length));
        pushTaggedEntries(entries, unitId, [
          {
            category: isAiSignature(preview) ? "ai" : "other",
            kind: "xmp",
            label: "Extended XMP Segment",
            summary: `${totalSize} bytes of Extended XMP`,
            rawValue: preview.slice(0, 4e3),
            source: "JPEG APP1 (ExtendedXMP)",
            byteSize: totalSize
          }
        ]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: "other",
            kind: "chunk",
            label: "JPEG APP1 Segment",
            summary: `${totalSize} bytes`,
            rawValue: latin1Decoder2.decode(payload.subarray(0, Math.min(payload.length, 512))),
            source: "JPEG APP1",
            byteSize: totalSize
          }
        ]);
      }
      continue;
    }
    if (marker === 226) {
      if (startsWithAscii(payload, ICC_PREFIX)) {
        hasIccProfile = true;
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: "other",
            kind: "chunk",
            label: "JPEG APP2 Metadata",
            summary: `${totalSize} bytes (non-ICC APP2)`,
            rawValue: latin1Decoder2.decode(payload.subarray(0, Math.min(payload.length, 512))),
            source: "JPEG APP2",
            byteSize: totalSize
          }
        ]);
      }
      continue;
    }
    if (marker === 235) {
      app11Payloads.push(payload);
      app11TotalBytes += totalSize;
      continue;
    }
    if (marker === 237) {
      const fields = parsePhotoshopIptc(payload);
      pushTaggedEntries(entries, unitId, classifyIptcFields(fields, "JPEG APP13 (IPTC)", totalSize));
      continue;
    }
    if (marker === 254) {
      const text = utf8Decoder3.decode(payload).trim();
      pushTaggedEntries(entries, unitId, [
        {
          category: isAiSignature(text) ? "ai" : "other",
          kind: "comment",
          label: isAiSignature(text) ? "JPEG Comment (AI Trace)" : "JPEG Comment",
          summary: text.length > 120 ? `${text.slice(0, 119)}\u2026` : text || `${totalSize} bytes`,
          rawValue: text || "(empty comment)",
          source: "JPEG COM",
          byteSize: totalSize
        }
      ]);
      continue;
    }
    if (marker >= 227 && marker <= 234 || marker === 236 || marker === 239) {
      const appNum = marker - 224;
      const preview = utf8Decoder3.decode(payload.subarray(0, Math.min(payload.length, 512)));
      pushTaggedEntries(entries, unitId, [
        {
          category: isAiSignature(preview) ? "ai" : "other",
          kind: "chunk",
          label: `JPEG APP${appNum} Segment`,
          summary: `${totalSize} bytes`,
          rawValue: preview,
          source: `JPEG APP${appNum}`,
          byteSize: totalSize
        }
      ]);
    }
  }
  if (app11Payloads.length > 0) {
    const combined = concatApp11Payloads(app11Payloads);
    const c2pa = parseC2pa(combined);
    const segLabel = app11Payloads.length > 1 ? `JPEG APP11 (${app11Payloads.length} segments)` : "JPEG APP11";
    if (c2pa.isC2pa) {
      pushTaggedEntries(entries, "jpeg:app11", [createC2paEntry(c2pa, segLabel, app11TotalBytes)]);
    } else {
      pushTaggedEntries(entries, "jpeg:app11", [
        {
          category: "other",
          kind: "chunk",
          label: "JPEG APP11 JUMBF Segment",
          summary: `${app11TotalBytes} bytes`,
          rawValue: `JPEG APP11 payload (${app11TotalBytes} bytes across ${app11Payloads.length} segment(s))`,
          source: segLabel,
          byteSize: app11TotalBytes
        }
      ]);
    }
  }
  if (trailingBytes > 0) {
    pushTaggedEntries(entries, "jpeg:trailing", [
      {
        category: "other",
        kind: "trailing",
        label: "Trailing Data After EOI",
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after JPEG EOI marker`,
        source: "JPEG Post-EOI",
        byteSize: trailingBytes
      }
    ]);
  }
  const aiCount = entries.filter((e) => e.category === "ai").length;
  const otherCount = entries.length - aiCount;
  return {
    format: "jpeg",
    mediaKind: "image",
    dimensions: readDimensions(bytes, "jpeg"),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    orientationWarning,
    pixelDigest: digestChunks(scanPayloads)
  };
}
function shouldKeepJpegMarker(marker, payload, options) {
  if (marker === 224) return true;
  if (marker === 238) return true;
  if (marker === 226) {
    return options.keepIccProfile && startsWithAscii(payload, ICC_PREFIX);
  }
  if (marker >= 225 && marker <= 239 || marker === 254) {
    return false;
  }
  return true;
}
function stripJpeg(bytes, options, stripUnitIds) {
  const { parts, trailingBytes } = parseJpegStructure(bytes);
  const kept = [bytes.subarray(0, 2)];
  let totalLength = 2;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.kind === "scan" || part.kind === "eoi") {
      const slice = bytes.subarray(part.start, part.end);
      kept.push(slice);
      totalLength += slice.length;
      continue;
    }
    const defaultKeep = shouldKeepJpegMarker(part.marker, part.payload, options);
    let keep = defaultKeep;
    if (!defaultKeep && stripUnitIds !== void 0) {
      const unitId = part.marker === 235 ? "jpeg:app11" : `jpeg:seg:${i}`;
      keep = !stripUnitIds.has(unitId);
    }
    if (keep) {
      const slice = bytes.subarray(part.start, part.end);
      kept.push(slice);
      totalLength += slice.length;
    }
  }
  if (stripUnitIds !== void 0 && !stripUnitIds.has("jpeg:trailing") && trailingBytes > 0) {
    const trailing = bytes.subarray(bytes.length - trailingBytes);
    kept.push(trailing);
    totalLength += trailing.length;
  }
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const chunk of kept) {
    output.set(chunk, pos);
    pos += chunk.length;
  }
  return output;
}

// src/core/mp4.ts
var MAX_METADATA_BOX_BYTES = 64 * 1024 * 1024;
var C2PA_UUID_HEX = "d8fec3d61b0e483c92975828877ec481";
var XMP_UUID_HEX = "be7acfcb97a942e89c71999491e3afac";
var STRIP_MOOV_CHILD_TYPES = /* @__PURE__ */ new Set(["udta", "meta", "uuid", "free", "skip"]);
var STRIP_TOP_LEVEL_TYPES = /* @__PURE__ */ new Set(["uuid", "meta", "udta", "free", "skip"]);
var FRAGMENT_BOX_TYPES = /* @__PURE__ */ new Set(["moof", "sidx", "mfra"]);
var STRUCTURAL_BOX_TYPES = /* @__PURE__ */ new Set(["ftyp", "moov", "mdat", "moof", "sidx", "mfra"]);
var KNOWN_META_CHILDREN = /* @__PURE__ */ new Set(["hdlr", "keys", "ilst", "free", "skip", "udta", "mhdr", "pitm", "iinf", "iloc"]);
var ITUNES_ATOM_LABELS = {
  "\xA9too": "Encoder / Tool",
  "\xA9cmt": "Comment",
  "\xA9des": "Description",
  "\xA9nam": "Title",
  "\xA9ART": "Artist",
  "\xA9alb": "Album",
  "\xA9day": "Creation Date",
  "\xA9gen": "Genre",
  "\xA9wrt": "Writer",
  "\xA9xyz": "GPS Location",
  desc: "Description",
  ldes: "Long Description",
  cprt: "Copyright",
  purl: "Podcast URL",
  loci: "Location"
};
var utf8Decoder4 = new TextDecoder("utf-8", { fatal: false });
var latin1Decoder3 = new TextDecoder("latin1");
function readFourCC2(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}
function readUint64AsNumber(view, offset) {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  const value = hi * 4294967296 + lo;
  if (!Number.isSafeInteger(value)) {
    throw new ImageParseError("CORRUPT_FILE", "ISOBMFF 64-bit box size exceeds safe integer range.");
  }
  return value;
}
function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
async function scanTopLevelBoxes(source) {
  const boxes = [];
  let offset = 0;
  while (offset < source.size) {
    if (source.size - offset < 8) {
      break;
    }
    const hdr = await source.sliceBytes(offset, Math.min(source.size, offset + 16));
    if (hdr.length < 8) break;
    const view = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
    const rawSize = view.getUint32(0, false);
    const type = readFourCC2(hdr, 4);
    const validTypeChars = hdr[4] >= 32 && hdr[4] <= 126 && hdr[5] >= 32 && hdr[5] <= 126 && hdr[6] >= 32 && hdr[6] <= 126 && hdr[7] >= 32 && hdr[7] <= 126;
    if (!validTypeChars && boxes.length > 0) {
      break;
    }
    let size;
    let headerSize = 8;
    if (rawSize === 0) {
      size = source.size - offset;
    } else if (rawSize === 1) {
      if (hdr.length < 16) {
        if (boxes.length > 0) break;
        throw new ImageParseError("CORRUPT_FILE", "Truncated 64-bit ISOBMFF box header.");
      }
      size = readUint64AsNumber(view, 8);
      headerSize = 16;
    } else {
      size = rawSize;
    }
    if (size < headerSize || offset + size > source.size) {
      if (!STRUCTURAL_BOX_TYPES.has(type) && boxes.length > 0 && boxes.some((b) => b.type === "moov") && boxes.some((b) => b.type === "mdat")) {
        break;
      }
      throw new ImageParseError("CORRUPT_FILE", `Invalid or truncated ISOBMFF box (${type}).`);
    }
    boxes.push({ type, start: offset, end: offset + size, headerSize });
    offset += size;
  }
  const hasFtyp = boxes.some((b) => b.type === "ftyp");
  const hasMoov = boxes.some((b) => b.type === "moov");
  const hasMdat = boxes.some((b) => b.type === "mdat");
  if (!hasFtyp || !hasMoov || !hasMdat) {
    throw new ImageParseError(
      "CORRUPT_FILE",
      "MP4/MOV file is missing required ftyp, moov, or mdat box."
    );
  }
  return { boxes, trailingBytes: source.size - offset };
}
function parseChildBoxes(buf, start, end) {
  const children = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    const rawSize = view.getUint32(pos, false);
    const type = readFourCC2(buf, pos + 4);
    let size;
    let headerSize = 8;
    if (rawSize === 0) {
      size = end - pos;
    } else if (rawSize === 1) {
      if (pos + 16 > end) break;
      size = readUint64AsNumber(view, pos + 8);
      headerSize = 16;
    } else {
      size = rawSize;
    }
    if (size < headerSize || pos + size > end) break;
    children.push({ type, start: pos, end: pos + size, headerSize });
    pos += size;
  }
  return children;
}
function readMetaChildrenOffset(buf, payloadStart, payloadEnd) {
  const checkAt = (pos) => {
    if (pos + 8 > payloadEnd) return false;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const sz = view.getUint32(pos, false);
    const type = readFourCC2(buf, pos + 4);
    return sz >= 8 && pos + sz <= payloadEnd && KNOWN_META_CHILDREN.has(type);
  };
  if (checkAt(payloadStart + 4)) return payloadStart + 4;
  if (checkAt(payloadStart)) return payloadStart;
  return payloadStart + 4;
}
function decodeDataAtomValue(buf, dataBox) {
  const payloadStart = dataBox.start + dataBox.headerSize;
  const payloadEnd = dataBox.end;
  if (payloadEnd - payloadStart < 8) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dataType = view.getUint32(payloadStart, false) & 16777215;
  const valBytes = buf.subarray(payloadStart + 8, payloadEnd);
  if (dataType === 1) {
    return utf8Decoder4.decode(valBytes).replace(/\0+$/, "").trim();
  }
  if (dataType === 2) {
    try {
      return new TextDecoder("utf-16be").decode(valBytes).replace(/\0+$/, "").trim();
    } catch {
      return utf8Decoder4.decode(valBytes).replace(/\0+$/, "").trim();
    }
  }
  if (dataType === 13) {
    return `Embedded JPEG image (${valBytes.length} bytes)`;
  }
  if (dataType === 14) {
    return `Embedded PNG image (${valBytes.length} bytes)`;
  }
  if (dataType === 27) {
    return `Embedded BMP image (${valBytes.length} bytes)`;
  }
  if (dataType === 0) {
    return `Binary payload (${valBytes.length} bytes)`;
  }
  if (dataType === 21 || dataType === 22) {
    if (valBytes.length === 1) return String(valBytes[0]);
    if (valBytes.length === 2) return String(new DataView(valBytes.buffer, valBytes.byteOffset, 2).getUint16(0, false));
    if (valBytes.length === 4) return String(new DataView(valBytes.buffer, valBytes.byteOffset, 4).getUint32(0, false));
  }
  const fallback = utf8Decoder4.decode(valBytes.subarray(0, Math.min(valBytes.length, 4096))).replace(/\0+$/, "").trim();
  return fallback.length > 0 ? fallback : `Binary payload (${valBytes.length} bytes)`;
}
function inspectUuidBox(buf, box, sourceLabel, entries) {
  const totalSize = box.end - box.start;
  const payloadStart = box.start + box.headerSize;
  if (box.end - payloadStart < 16) {
    entries.push({
      category: "other",
      kind: "chunk",
      label: "ISOBMFF UUID Box",
      summary: `${totalSize} bytes`,
      rawValue: `UUID box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize
    });
    return;
  }
  const uuidHex = bytesToHex(buf.subarray(payloadStart, payloadStart + 16));
  const body = buf.subarray(payloadStart + 16, box.end);
  if (uuidHex === C2PA_UUID_HEX) {
    const c2pa2 = parseC2pa(body);
    if (c2pa2.isC2pa) {
      entries.push(createC2paEntry(c2pa2, `${sourceLabel} (C2PA)`, totalSize));
    } else {
      entries.push({
        category: "ai",
        kind: "c2pa",
        label: "C2PA Content Credentials",
        summary: `ISOBMFF C2PA UUID (${totalSize} bytes)`,
        rawValue: `C2PA UUID box (${totalSize} bytes)`,
        source: `${sourceLabel} (C2PA)`,
        byteSize: totalSize
      });
    }
    return;
  }
  if (uuidHex === XMP_UUID_HEX) {
    const xml = utf8Decoder4.decode(body);
    entries.push(...classifyXmpResult(parseXmp(xml), `${sourceLabel} (XMP)`, totalSize));
    return;
  }
  const c2pa = parseC2pa(body);
  if (c2pa.isC2pa) {
    entries.push(createC2paEntry(c2pa, `${sourceLabel} (C2PA)`, totalSize));
    return;
  }
  const preview = utf8Decoder4.decode(body.subarray(0, Math.min(body.length, 2048))).trim();
  if (preview.includes("<x:xmpmeta") || preview.includes("<rdf:RDF")) {
    entries.push(...classifyXmpResult(parseXmp(preview), `${sourceLabel} (XMP)`, totalSize));
    return;
  }
  entries.push({
    category: isAiSignature(preview) ? "ai" : "other",
    kind: "chunk",
    label: isAiSignature(preview) ? "Video UUID (AI Trace)" : "ISOBMFF UUID Box",
    summary: preview ? preview.slice(0, 120) : `UUID ${uuidHex.slice(0, 8)}\u2026 (${totalSize} bytes)`,
    rawValue: preview || `UUID ${uuidHex} (${totalSize} bytes)`,
    source: sourceLabel,
    byteSize: totalSize
  });
}
function inspectMetaBox(buf, box, sourceLabel, entries) {
  const payloadStart = box.start + box.headerSize;
  const childStart = readMetaChildrenOffset(buf, payloadStart, box.end);
  const children = parseChildBoxes(buf, childStart, box.end);
  const mdtaKeys = [];
  const keysBox = children.find((c) => c.type === "keys");
  if (keysBox) {
    const kPayload = keysBox.start + keysBox.headerSize;
    if (keysBox.end - kPayload >= 8) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const entryCount = Math.min(view.getUint32(kPayload + 4, false), 512);
      let pos = kPayload + 8;
      for (let i = 0; i < entryCount && pos + 8 <= keysBox.end; i++) {
        const keySize = view.getUint32(pos, false);
        if (keySize < 8 || pos + keySize > keysBox.end) break;
        const keyName = utf8Decoder4.decode(buf.subarray(pos + 8, pos + keySize)).trim();
        mdtaKeys.push(keyName);
        pos += keySize;
      }
    }
  }
  const initialCount = entries.length;
  const ilstBox = children.find((c) => c.type === "ilst");
  if (ilstBox) {
    const items = parseChildBoxes(buf, ilstBox.start + ilstBox.headerSize, ilstBox.end);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (const item of items) {
      const itemSize = item.end - item.start;
      const subBoxes = parseChildBoxes(buf, item.start + item.headerSize, item.end);
      if (item.type === "----") {
        const nameBox = subBoxes.find((b) => b.type === "name");
        const meanBox = subBoxes.find((b) => b.type === "mean");
        const dataBox2 = subBoxes.find((b) => b.type === "data");
        const meanText = meanBox ? utf8Decoder4.decode(buf.subarray(meanBox.start + meanBox.headerSize + 4, meanBox.end)).trim() : "";
        const nameText = nameBox ? utf8Decoder4.decode(buf.subarray(nameBox.start + nameBox.headerSize + 4, nameBox.end)).trim() : "custom";
        const key = meanText ? `${meanText}:${nameText}` : nameText;
        const val2 = dataBox2 ? decodeDataAtomValue(buf, dataBox2) : null;
        if (val2) {
          entries.push(classifyVideoTag(key, val2, sourceLabel, itemSize));
        }
        continue;
      }
      const numericIndex = view.getUint32(item.start + 4, false);
      let keyLabel;
      if (numericIndex >= 1 && numericIndex <= mdtaKeys.length) {
        keyLabel = mdtaKeys[numericIndex - 1];
      } else {
        keyLabel = ITUNES_ATOM_LABELS[item.type] ?? item.type;
      }
      const dataBox = subBoxes.find((b) => b.type === "data");
      const val = dataBox ? decodeDataAtomValue(buf, dataBox) : null;
      if (val) {
        entries.push(classifyVideoTag(keyLabel, val, sourceLabel, itemSize));
      }
    }
  }
  if (entries.length === initialCount) {
    const totalSize = box.end - box.start;
    entries.push({
      category: "other",
      kind: "chunk",
      label: "Container Meta Box",
      summary: `${totalSize} bytes`,
      rawValue: `ISOBMFF meta box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize
    });
  }
}
function inspectUdtaBox(buf, box, sourceLabel, entries) {
  const children = parseChildBoxes(buf, box.start + box.headerSize, box.end);
  const initialCount = entries.length;
  for (const child of children) {
    const childSize = child.end - child.start;
    const payloadStart = child.start + child.headerSize;
    if (child.type === "meta") {
      inspectMetaBox(buf, child, `${sourceLabel}/meta`, entries);
      continue;
    }
    if (child.type === "uuid") {
      inspectUuidBox(buf, child, `${sourceLabel}/uuid`, entries);
      continue;
    }
    if (child.type === "XMP_") {
      const xml = utf8Decoder4.decode(buf.subarray(payloadStart, child.end));
      entries.push(...classifyXmpResult(parseXmp(xml), `${sourceLabel}/XMP_`, childSize));
      continue;
    }
    if (child.end - payloadStart >= 4 && (child.type.charCodeAt(0) === 169 || ITUNES_ATOM_LABELS[child.type])) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const strLen = view.getUint16(payloadStart, false);
      const label = ITUNES_ATOM_LABELS[child.type] ?? child.type;
      let text = "";
      if (strLen > 0 && payloadStart + 4 + strLen <= child.end) {
        text = utf8Decoder4.decode(buf.subarray(payloadStart + 4, payloadStart + 4 + strLen)).trim();
      } else {
        text = utf8Decoder4.decode(buf.subarray(payloadStart, child.end)).replace(/\0+$/, "").trim();
      }
      if (text) {
        entries.push(classifyVideoTag(label, text, `${sourceLabel}/${child.type}`, childSize));
        continue;
      }
    }
    const preview = latin1Decoder3.decode(buf.subarray(payloadStart, Math.min(child.end, payloadStart + 512))).trim();
    entries.push({
      category: isAiSignature(preview) ? "ai" : "other",
      kind: "chunk",
      label: `User Data (${child.type})`,
      summary: preview ? preview.slice(0, 120) : `${childSize} bytes`,
      rawValue: preview || `udta/${child.type} (${childSize} bytes)`,
      source: `${sourceLabel}/${child.type}`,
      byteSize: childSize
    });
  }
  if (entries.length === initialCount) {
    const totalSize = box.end - box.start;
    entries.push({
      category: "other",
      kind: "chunk",
      label: "User Data Box (udta)",
      summary: `${totalSize} bytes`,
      rawValue: `udta box (${totalSize} bytes)`,
      source: sourceLabel,
      byteSize: totalSize
    });
  }
}
function readMvhdDuration(buf, mvhd) {
  const p = mvhd.start + mvhd.headerSize;
  if (p + 20 > mvhd.end) return void 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = buf[p];
  if (version === 0 && p + 20 <= mvhd.end) {
    const timescale = view.getUint32(p + 12, false);
    const duration = view.getUint32(p + 16, false);
    if (duration === 4294967295) return void 0;
    return timescale > 0 ? duration / timescale : void 0;
  }
  if (version === 1 && p + 32 <= mvhd.end) {
    const timescale = view.getUint32(p + 20, false);
    const hi = view.getUint32(p + 24, false);
    const lo = view.getUint32(p + 28, false);
    if (hi === 4294967295 && lo === 4294967295) return void 0;
    const duration = hi * 4294967296 + lo;
    if (!Number.isSafeInteger(duration)) return void 0;
    return timescale > 0 ? duration / timescale : void 0;
  }
  return void 0;
}
function readTrakVideoDimensions(buf, trak) {
  const trakChildren = parseChildBoxes(buf, trak.start + trak.headerSize, trak.end);
  const mdia = trakChildren.find((c) => c.type === "mdia");
  if (!mdia) return null;
  const mdiaChildren = parseChildBoxes(buf, mdia.start + mdia.headerSize, mdia.end);
  const hdlr = mdiaChildren.find((c) => c.type === "hdlr");
  if (!hdlr) return null;
  const hdlrPayload = hdlr.start + hdlr.headerSize;
  if (hdlrPayload + 12 > hdlr.end) return null;
  const handlerType = readFourCC2(buf, hdlrPayload + 8);
  if (handlerType !== "vide") return null;
  const tkhd = trakChildren.find((c) => c.type === "tkhd");
  if (!tkhd || tkhd.end - (tkhd.start + tkhd.headerSize) < 84) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const widthFixed = view.getUint32(tkhd.end - 8, false);
  const heightFixed = view.getUint32(tkhd.end - 4, false);
  const width = Math.round(widthFixed / 65536);
  const height = Math.round(heightFixed / 65536);
  return width > 0 && height > 0 ? { width, height } : null;
}
function isNonZeroFreeBox(buf, box) {
  const start = box.start + box.headerSize;
  const limit = Math.min(box.end, start + 4096);
  for (let i = start; i < limit; i++) {
    if (buf[i] !== 0) return true;
  }
  return false;
}
function tagEntriesFrom(entries, startIndex, unitId) {
  for (let i = startIndex; i < entries.length; i++) {
    entries[i] = {
      ...entries[i],
      unitId,
      id: `${unitId}#${i - startIndex}`
    };
  }
}
async function inspectMp4(source, format) {
  const { boxes, trailingBytes } = await scanTopLevelBoxes(source);
  const entries = [];
  const mdatRanges = [];
  let dimensions = null;
  let durationSeconds;
  const prefix = format.toUpperCase();
  for (const box of boxes) {
    const size = box.end - box.start;
    if (box.type === "mdat") {
      mdatRanges.push({ start: box.start + box.headerSize, end: box.end });
      continue;
    }
    if (box.type === "moov") {
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError("CORRUPT_FILE", "MP4 moov atom exceeds 64 MB safety limit.");
      }
      const moovBytes = await source.sliceBytes(box.start, box.end);
      const moovChildren = parseChildBoxes(moovBytes, box.headerSize, moovBytes.length);
      for (const child of moovChildren) {
        const beforeLen = entries.length;
        if (child.type === "mvhd") {
          durationSeconds = readMvhdDuration(moovBytes, child);
        } else if (child.type === "udta") {
          inspectUdtaBox(moovBytes, child, `${prefix} moov/udta`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === "meta") {
          inspectMetaBox(moovBytes, child, `${prefix} moov/meta`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === "uuid") {
          inspectUuidBox(moovBytes, child, `${prefix} moov/uuid`, entries);
          tagEntriesFrom(entries, beforeLen, `mp4:moov:${child.start}`);
        } else if (child.type === "trak") {
          if (!dimensions) {
            dimensions = readTrakVideoDimensions(moovBytes, child);
          }
          const trakChildren = parseChildBoxes(moovBytes, child.start + child.headerSize, child.end);
          for (const tc of trakChildren) {
            const trakBefore = entries.length;
            if (tc.type === "udta") {
              inspectUdtaBox(moovBytes, tc, `${prefix} trak/udta`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            } else if (tc.type === "meta") {
              inspectMetaBox(moovBytes, tc, `${prefix} trak/meta`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            } else if (tc.type === "uuid") {
              inspectUuidBox(moovBytes, tc, `${prefix} trak/uuid`, entries);
              tagEntriesFrom(entries, trakBefore, `mp4:trak:${child.start}:${tc.start}`);
            }
          }
        }
      }
      continue;
    }
    if (box.type === "uuid" || box.type === "meta" || box.type === "udta") {
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError("CORRUPT_FILE", `MP4 ${box.type} box exceeds 64 MB safety limit.`);
      }
      const boxBytes = await source.sliceBytes(box.start, box.end);
      const localBox = { type: box.type, start: 0, end: boxBytes.length, headerSize: box.headerSize };
      const beforeLen = entries.length;
      if (box.type === "uuid") {
        inspectUuidBox(boxBytes, localBox, `${prefix} uuid`, entries);
      } else if (box.type === "meta") {
        inspectMetaBox(boxBytes, localBox, `${prefix} meta`, entries);
      } else {
        inspectUdtaBox(boxBytes, localBox, `${prefix} udta`, entries);
      }
      tagEntriesFrom(entries, beforeLen, `mp4:top:${box.start}`);
      continue;
    }
    if ((box.type === "free" || box.type === "skip") && size <= 1024 * 1024) {
      const boxBytes = await source.sliceBytes(box.start, box.end);
      const localBox = { type: box.type, start: 0, end: boxBytes.length, headerSize: box.headerSize };
      if (isNonZeroFreeBox(boxBytes, localBox)) {
        const preview = utf8Decoder4.decode(boxBytes.subarray(box.headerSize, Math.min(boxBytes.length, 2048))).trim();
        if (isAiSignature(preview)) {
          const beforeLen = entries.length;
          entries.push(classifyVideoTag(box.type, preview, `${prefix} ${box.type}`, size));
          tagEntriesFrom(entries, beforeLen, `mp4:top:${box.start}`);
        }
      }
    }
  }
  if (trailingBytes > 0) {
    const beforeLen = entries.length;
    entries.push({
      category: "other",
      kind: "trailing",
      label: "Trailing Data After Container",
      summary: `${trailingBytes} trailing bytes`,
      rawValue: `${trailingBytes} bytes appended after last ISOBMFF box`,
      source: `${prefix} Post-Box`,
      byteSize: trailingBytes
    });
    tagEntriesFrom(entries, beforeLen, "mp4:trailing");
  }
  const aiCount = entries.filter((e) => e.category === "ai").length;
  const otherCount = entries.length - aiCount;
  const pixelDigest = await digestByteRanges(source, mdatRanges);
  return {
    format,
    mediaKind: "video",
    dimensions,
    durationSeconds,
    fileSize: source.size,
    entries,
    aiCount,
    otherCount,
    hasIccProfile: false,
    orientationWarning: false,
    pixelDigest
  };
}
var ZERO_CHUNK_BYTES = 1024 * 1024;
var sharedZeroChunk = null;
function getSharedZeroChunk() {
  if (!sharedZeroChunk) {
    sharedZeroChunk = new Uint8Array(ZERO_CHUNK_BYTES);
  }
  return sharedZeroChunk;
}
function makeZeroFreeParts(totalSize) {
  if (totalSize < 8) {
    throw new ImageParseError("CORRUPT_FILE", "Cannot replace ISOBMFF box smaller than 8 bytes.");
  }
  const useLarge = totalSize > 4294967295;
  const headerSize = useLarge ? 16 : 8;
  const header = new Uint8Array(headerSize);
  const view = new DataView(header.buffer);
  if (useLarge) {
    view.setUint32(0, 1, false);
    header[4] = 102;
    header[5] = 114;
    header[6] = 101;
    header[7] = 101;
    view.setUint32(8, Math.floor(totalSize / 4294967296), false);
    view.setUint32(12, totalSize >>> 0, false);
  } else {
    view.setUint32(0, totalSize, false);
    header[4] = 102;
    header[5] = 114;
    header[6] = 101;
    header[7] = 101;
  }
  const parts = [header];
  let remaining = totalSize - headerSize;
  if (remaining > 0) {
    const zeros = getSharedZeroChunk();
    while (remaining >= ZERO_CHUNK_BYTES) {
      parts.push(zeros);
      remaining -= ZERO_CHUNK_BYTES;
    }
    if (remaining > 0) {
      parts.push(zeros.subarray(0, remaining));
    }
  }
  return parts;
}
function makeZeroFreeBox(totalSize) {
  if (totalSize < 8) {
    throw new ImageParseError("CORRUPT_FILE", "Cannot replace ISOBMFF box smaller than 8 bytes.");
  }
  const out = new Uint8Array(totalSize);
  const parts = makeZeroFreeParts(totalSize);
  out.set(parts[0], 0);
  return out;
}
function wrapContainerBox(type, childSlices) {
  let payloadLen = 0;
  for (const s of childSlices) payloadLen += s.length;
  const useLargeSize = payloadLen + 8 > 4294967295;
  const headerSize = useLargeSize ? 16 : 8;
  const totalSize = headerSize + payloadLen;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  if (useLargeSize) {
    view.setUint32(0, 1, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 255;
    view.setUint32(8, Math.floor(totalSize / 4294967296), false);
    view.setUint32(12, totalSize >>> 0, false);
  } else {
    view.setUint32(0, totalSize, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 255;
  }
  let pos = headerSize;
  for (const s of childSlices) {
    out.set(s, pos);
    pos += s.length;
  }
  return out;
}
function rebuildMoovBytes(moovBytes, moovHeaderSize, stripUnitIds) {
  const moovChildren = parseChildBoxes(moovBytes, moovHeaderSize, moovBytes.length);
  const keptMoovParts = [];
  for (const child of moovChildren) {
    if (STRIP_MOOV_CHILD_TYPES.has(child.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:moov:${child.start}`))) {
      continue;
    }
    if (child.type === "trak") {
      const trakChildren = parseChildBoxes(moovBytes, child.start + child.headerSize, child.end);
      const keptTrakParts = [];
      let strippedAny = false;
      for (const tc of trakChildren) {
        if (STRIP_MOOV_CHILD_TYPES.has(tc.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:trak:${child.start}:${tc.start}`))) {
          strippedAny = true;
          continue;
        }
        keptTrakParts.push(moovBytes.subarray(tc.start, tc.end));
      }
      keptMoovParts.push(
        strippedAny ? wrapContainerBox("trak", keptTrakParts) : moovBytes.subarray(child.start, child.end)
      );
      continue;
    }
    keptMoovParts.push(moovBytes.subarray(child.start, child.end));
  }
  return wrapContainerBox("moov", keptMoovParts);
}
function zeroFillMoovInPlace(moovBytes, moovHeaderSize, stripUnitIds) {
  const out = new Uint8Array(moovBytes.byteLength);
  out.set(moovBytes);
  const moovChildren = parseChildBoxes(out, moovHeaderSize, out.length);
  for (const child of moovChildren) {
    if (STRIP_MOOV_CHILD_TYPES.has(child.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:moov:${child.start}`))) {
      out.set(makeZeroFreeBox(child.end - child.start), child.start);
      continue;
    }
    if (child.type === "trak") {
      const trakChildren = parseChildBoxes(out, child.start + child.headerSize, child.end);
      for (const tc of trakChildren) {
        if (STRIP_MOOV_CHILD_TYPES.has(tc.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:trak:${child.start}:${tc.start}`))) {
          out.set(makeZeroFreeBox(tc.end - tc.start), tc.start);
        }
      }
    }
  }
  return out;
}
function relocateChunkOffsetsInMoov(moov, relocations) {
  if (relocations.length === 0 || relocations.every((r) => r.delta === 0)) {
    return;
  }
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const findDelta = (oldOffset) => {
    for (const r of relocations) {
      if (oldOffset >= r.oldStart && oldOffset < r.oldEnd) {
        return r.delta;
      }
    }
    return relocations[0].delta;
  };
  const walk = (start, end) => {
    const children = parseChildBoxes(moov, start, end);
    for (const child of children) {
      if (child.type === "trak" || child.type === "mdia" || child.type === "minf" || child.type === "stbl") {
        walk(child.start + child.headerSize, child.end);
        continue;
      }
      if (child.type === "stco") {
        const p = child.start + child.headerSize;
        if (p + 8 > child.end) continue;
        const count = view.getUint32(p + 4, false);
        for (let i = 0; i < count; i++) {
          const entryPos = p + 8 + i * 4;
          if (entryPos + 4 > child.end) break;
          const oldOff = view.getUint32(entryPos, false);
          const newOff = oldOff + findDelta(oldOff);
          if (newOff < 0 || newOff > 4294967295) {
            throw new ImageParseError("CORRUPT_FILE", "Relocated MP4 stco offset is out of 32-bit range.");
          }
          view.setUint32(entryPos, newOff >>> 0, false);
        }
        continue;
      }
      if (child.type === "co64") {
        const p = child.start + child.headerSize;
        if (p + 8 > child.end) continue;
        const count = view.getUint32(p + 4, false);
        for (let i = 0; i < count; i++) {
          const entryPos = p + 8 + i * 8;
          if (entryPos + 8 > child.end) break;
          const oldOff = readUint64AsNumber(view, entryPos);
          const newOff = oldOff + findDelta(oldOff);
          if (newOff < 0 || !Number.isSafeInteger(newOff)) {
            throw new ImageParseError("CORRUPT_FILE", "Relocated MP4 co64 offset is out of safe range.");
          }
          view.setUint32(entryPos, Math.floor(newOff / 4294967296), false);
          view.setUint32(entryPos + 4, newOff >>> 0, false);
        }
      }
    }
  };
  const moovHeaderSize = view.getUint32(0, false) === 1 ? 16 : 8;
  walk(moovHeaderSize, moov.length);
}
async function stripMp4(source, format, stripUnitIds) {
  const { boxes, trailingBytes } = await scanTopLevelBoxes(source);
  const isFragmented = boxes.some((b) => FRAGMENT_BOX_TYPES.has(b.type));
  if (isFragmented) {
    let lastFragmentEnd = 0;
    for (const box of boxes) {
      if (box.type === "mdat" || FRAGMENT_BOX_TYPES.has(box.type)) {
        lastFragmentEnd = Math.max(lastFragmentEnd, box.end);
      }
    }
    const parts2 = [];
    for (const box of boxes) {
      const size = box.end - box.start;
      if (box.type === "moov") {
        if (size > MAX_METADATA_BOX_BYTES) {
          throw new ImageParseError("CORRUPT_FILE", "MP4 moov atom exceeds 64 MB safety limit.");
        }
        const moovBytes = await source.sliceBytes(box.start, box.end);
        parts2.push(zeroFillMoovInPlace(moovBytes, box.headerSize, stripUnitIds));
        continue;
      }
      if (STRIP_TOP_LEVEL_TYPES.has(box.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:top:${box.start}`))) {
        if (box.end <= lastFragmentEnd) {
          parts2.push(...makeZeroFreeParts(size));
        }
        continue;
      }
      parts2.push(source.toBlobPart(box.start, box.end));
    }
    if (stripUnitIds !== void 0 && !stripUnitIds.has("mp4:trailing") && trailingBytes > 0) {
      parts2.push(source.toBlobPart(source.size - trailingBytes, source.size));
    }
    return new Blob(parts2, { type: formatToMime(format) });
  }
  const rebuiltMoovMap = /* @__PURE__ */ new Map();
  const keptTopBoxes = [];
  for (const box of boxes) {
    if (STRIP_TOP_LEVEL_TYPES.has(box.type) && (stripUnitIds === void 0 || stripUnitIds.has(`mp4:top:${box.start}`))) {
      continue;
    }
    if (box.type === "moov") {
      const size = box.end - box.start;
      if (size > MAX_METADATA_BOX_BYTES) {
        throw new ImageParseError("CORRUPT_FILE", "MP4 moov atom exceeds 64 MB safety limit.");
      }
      const moovBytes = await source.sliceBytes(box.start, box.end);
      rebuiltMoovMap.set(box, rebuildMoovBytes(moovBytes, box.headerSize, stripUnitIds));
    }
    keptTopBoxes.push(box);
  }
  const mdatRelocations = [];
  let newPos = 0;
  for (const box of keptTopBoxes) {
    const rebuilt = rebuiltMoovMap.get(box);
    const newLen = rebuilt ? rebuilt.length : box.end - box.start;
    if (box.type === "mdat") {
      mdatRelocations.push({
        oldStart: box.start,
        oldEnd: box.end,
        delta: newPos - box.start
      });
    }
    newPos += newLen;
  }
  for (const rebuiltMoov of rebuiltMoovMap.values()) {
    relocateChunkOffsetsInMoov(rebuiltMoov, mdatRelocations);
  }
  const parts = [];
  for (const box of keptTopBoxes) {
    const rebuilt = rebuiltMoovMap.get(box);
    if (rebuilt) {
      parts.push(rebuilt);
    } else {
      parts.push(source.toBlobPart(box.start, box.end));
    }
  }
  if (stripUnitIds !== void 0 && !stripUnitIds.has("mp4:trailing") && trailingBytes > 0) {
    parts.push(source.toBlobPart(source.size - trailingBytes, source.size));
  }
  return new Blob(parts, { type: formatToMime(format) });
}

// src/core/png.ts
var SAFE_ANCILLARY_CHUNKS = /* @__PURE__ */ new Set([
  "tRNS",
  "cHRM",
  "gAMA",
  "sBIT",
  "sRGB",
  "pHYs",
  "bKGD",
  "hIST",
  // APNG animation chunks
  "acTL",
  "fcTL",
  "fdAT"
]);
var latin1Decoder4 = new TextDecoder("latin1");
var utf8Decoder5 = new TextDecoder("utf-8", { fatal: false });
function parsePngChunks(bytes) {
  if (bytes.length < 20) {
    throw new ImageParseError("CORRUPT_FILE", "PNG file is truncated.");
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new ImageParseError("CORRUPT_FILE", "Invalid PNG signature.");
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let offset = 8;
  let seenIhdr = false;
  let seenIend = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new ImageParseError("CORRUPT_FILE", "Truncated PNG chunk header.");
    }
    const length = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + length;
    if (length > 2147483647 || chunkEnd > bytes.length) {
      throw new ImageParseError("CORRUPT_FILE", "Truncated PNG chunk payload.");
    }
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const isCritical = (bytes[offset + 4] & 32) === 0;
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, start: offset, end: chunkEnd, data, isCritical });
    if (type === "IHDR") seenIhdr = true;
    offset = chunkEnd;
    if (type === "IEND") {
      seenIend = true;
      break;
    }
  }
  if (!seenIhdr || !seenIend) {
    throw new ImageParseError("CORRUPT_FILE", "PNG is missing required IHDR or IEND chunk.");
  }
  return chunks;
}
async function inflateZlib(compressed) {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate"));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}
function findNullByte(bytes, start = 0) {
  for (let i = start; i < bytes.length; i++) {
    if (bytes[i] === 0) return i;
  }
  return -1;
}
async function inspectPng(bytes) {
  const chunks = parsePngChunks(bytes);
  const entries = [];
  const pixelPayloads = [];
  let hasIccProfile = false;
  let iccProfileName;
  let orientationWarning = false;
  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    const unitId = `png:chunk:${chunkIdx}`;
    if (chunk.type === "IDAT" || chunk.type === "fdAT") {
      pixelPayloads.push(chunk.data);
      continue;
    }
    if (chunk.type === "iCCP") {
      hasIccProfile = true;
      const nullIdx = findNullByte(chunk.data);
      if (nullIdx > 0) {
        iccProfileName = latin1Decoder4.decode(chunk.data.subarray(0, nullIdx)).trim() || void 0;
      }
      continue;
    }
    if (chunk.isCritical || SAFE_ANCILLARY_CHUNKS.has(chunk.type)) {
      continue;
    }
    const totalSize = chunk.end - chunk.start;
    if (chunk.type === "caBX") {
      const c2pa = parseC2pa(chunk.data);
      if (c2pa.isC2pa) {
        pushTaggedEntries(entries, unitId, [createC2paEntry(c2pa, "PNG caBX", totalSize)]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: "ai",
            kind: "c2pa",
            label: "C2PA Content Credentials",
            summary: `PNG caBX credentials chunk (${totalSize} bytes)`,
            rawValue: `PNG caBX chunk (${totalSize} bytes)`,
            source: "PNG caBX",
            byteSize: totalSize
          }
        ]);
      }
      continue;
    }
    if (chunk.type === "tEXt") {
      const nullIdx = findNullByte(chunk.data);
      const keyword = nullIdx >= 0 ? latin1Decoder4.decode(chunk.data.subarray(0, nullIdx)) : "tEXt";
      const text = nullIdx >= 0 ? latin1Decoder4.decode(chunk.data.subarray(nullIdx + 1)) : "";
      pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, "PNG tEXt", totalSize)]);
      continue;
    }
    if (chunk.type === "zTXt") {
      const nullIdx = findNullByte(chunk.data);
      const keyword = nullIdx >= 0 ? latin1Decoder4.decode(chunk.data.subarray(0, nullIdx)) : "zTXt";
      let text = "";
      if (nullIdx >= 0 && nullIdx + 2 <= chunk.data.length) {
        const inflated = await inflateZlib(chunk.data.subarray(nullIdx + 2));
        text = inflated ? latin1Decoder4.decode(inflated) : "(compressed zTXt payload)";
      }
      pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, "PNG zTXt", totalSize)]);
      continue;
    }
    if (chunk.type === "iTXt") {
      const kEnd = findNullByte(chunk.data);
      if (kEnd >= 0 && kEnd + 3 <= chunk.data.length) {
        const keyword = latin1Decoder4.decode(chunk.data.subarray(0, kEnd));
        const compressionFlag = chunk.data[kEnd + 1];
        const langEnd = findNullByte(chunk.data, kEnd + 3);
        const transEnd = langEnd >= 0 ? findNullByte(chunk.data, langEnd + 1) : -1;
        const textBytes = transEnd >= 0 ? chunk.data.subarray(transEnd + 1) : new Uint8Array(0);
        let text = "";
        if (compressionFlag === 1) {
          const inflated = await inflateZlib(textBytes);
          text = inflated ? utf8Decoder5.decode(inflated) : "(compressed iTXt payload)";
        } else {
          text = utf8Decoder5.decode(textBytes);
        }
        if (keyword === "XML:com.adobe.xmp" || text.includes("<x:xmpmeta") || text.includes("<rdf:RDF")) {
          pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(text), "PNG iTXt (XMP)", totalSize));
        } else {
          pushTaggedEntries(entries, unitId, [classifyPngTextChunk(keyword, text, "PNG iTXt", totalSize)]);
        }
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: "other",
            kind: "chunk",
            label: "PNG iTXt Chunk",
            summary: `${totalSize} bytes`,
            rawValue: `Malformed iTXt chunk (${totalSize} bytes)`,
            source: "PNG iTXt",
            byteSize: totalSize
          }
        ]);
      }
      continue;
    }
    if (chunk.type === "eXIf") {
      const exif = parseExif(chunk.data);
      if (exif.orientation !== void 0 && exif.orientation !== 1) {
        orientationWarning = true;
      }
      pushTaggedEntries(entries, unitId, classifyExifResult(exif, "PNG eXIf", totalSize));
      continue;
    }
    if (chunk.type === "tIME" && chunk.data.length >= 7) {
      const v = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
      const year = v.getUint16(0, false);
      const mon = String(chunk.data[2]).padStart(2, "0");
      const day = String(chunk.data[3]).padStart(2, "0");
      const hr = String(chunk.data[4]).padStart(2, "0");
      const min = String(chunk.data[5]).padStart(2, "0");
      const sec = String(chunk.data[6]).padStart(2, "0");
      const stamp = `${year}-${mon}-${day} ${hr}:${min}:${sec} UTC`;
      pushTaggedEntries(entries, unitId, [
        {
          category: "other",
          kind: "chunk",
          label: "PNG Modification Time (tIME)",
          summary: stamp,
          rawValue: `tIME: ${stamp}`,
          source: "PNG tIME",
          byteSize: totalSize
        }
      ]);
      continue;
    }
    pushTaggedEntries(entries, unitId, [
      {
        category: "other",
        kind: "chunk",
        label: `PNG Ancillary Chunk (${chunk.type})`,
        summary: `${totalSize} bytes`,
        rawValue: `PNG chunk ${chunk.type} (${totalSize} bytes)`,
        source: `PNG ${chunk.type}`,
        byteSize: totalSize
      }
    ]);
  }
  const lastChunk = chunks[chunks.length - 1];
  if (lastChunk && lastChunk.end < bytes.length) {
    const trailingBytes = bytes.length - lastChunk.end;
    pushTaggedEntries(entries, "png:trailing", [
      {
        category: "other",
        kind: "trailing",
        label: "Trailing Data After IEND",
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after PNG IEND chunk`,
        source: "PNG Post-IEND",
        byteSize: trailingBytes
      }
    ]);
  }
  const aiCount = entries.filter((e) => e.category === "ai").length;
  const otherCount = entries.length - aiCount;
  return {
    format: "png",
    mediaKind: "image",
    dimensions: readDimensions(bytes, "png"),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    iccProfileName,
    orientationWarning,
    pixelDigest: digestChunks(pixelPayloads)
  };
}
function stripPng(bytes, options, stripUnitIds) {
  const chunks = parsePngChunks(bytes);
  const kept = [bytes.subarray(0, 8)];
  let totalLength = 8;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const isSafe = chunk.isCritical || SAFE_ANCILLARY_CHUNKS.has(chunk.type);
    const keepChunk = isSafe || (chunk.type === "iCCP" ? options.keepIccProfile : stripUnitIds !== void 0 && !stripUnitIds.has(`png:chunk:${i}`));
    if (keepChunk) {
      const slice = bytes.subarray(chunk.start, chunk.end);
      kept.push(slice);
      totalLength += slice.length;
    }
  }
  const lastChunk = chunks[chunks.length - 1];
  if (stripUnitIds !== void 0 && !stripUnitIds.has("png:trailing") && lastChunk && lastChunk.end < bytes.length) {
    const trailing = bytes.subarray(lastChunk.end);
    kept.push(trailing);
    totalLength += trailing.length;
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of kept) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

// src/core/source.ts
var MemoryByteSource = class {
  size;
  bytes;
  constructor(bytes) {
    this.bytes = bytes;
    this.size = bytes.byteLength;
  }
  async sliceBytes(start, end) {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    return this.bytes.subarray(s, e);
  }
  toBlobPart(start, end) {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    const copy = new Uint8Array(e - s);
    copy.set(this.bytes.subarray(s, e));
    return copy;
  }
};
var BlobByteSource = class {
  size;
  blob;
  constructor(blob) {
    this.blob = blob;
    this.size = blob.size;
  }
  async sliceBytes(start, end) {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    const buffer = await this.blob.slice(s, e).arrayBuffer();
    return new Uint8Array(buffer);
  }
  toBlobPart(start, end) {
    const s = Math.max(0, Math.min(start, this.size));
    const e = Math.max(s, Math.min(end, this.size));
    return this.blob.slice(s, e);
  }
};
function isByteSource(input) {
  return typeof input === "object" && input !== null && "size" in input && "sliceBytes" in input && "toBlobPart" in input;
}
function toByteSource(input) {
  if (isByteSource(input)) return input;
  if (input instanceof Uint8Array) return new MemoryByteSource(input);
  return new BlobByteSource(input);
}

// src/core/webp.ts
var BITSTREAM_CHUNKS = /* @__PURE__ */ new Set(["VP8 ", "VP8L", "ALPH", "ANMF"]);
var KEEP_IMAGE_CHUNKS = /* @__PURE__ */ new Set(["VP8 ", "VP8L", "ALPH", "ANIM", "ANMF"]);
var utf8Decoder6 = new TextDecoder("utf-8", { fatal: false });
function parseWebpChunks(bytes) {
  if (bytes.length < 20 || bytes[0] !== 82 || bytes[1] !== 73 || bytes[2] !== 70 || bytes[3] !== 70 || bytes[8] !== 87 || bytes[9] !== 69 || bytes[10] !== 66 || bytes[11] !== 80) {
    throw new ImageParseError("CORRUPT_FILE", "Invalid WebP RIFF header.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  const riffEnd = Math.min(bytes.length, 8 + riffSize);
  if (8 + riffSize > bytes.length) {
    throw new ImageParseError("CORRUPT_FILE", "WebP RIFF container size exceeds file length.");
  }
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= riffEnd) {
    const fourCC = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const size = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    const paddedEnd = payloadEnd + (size & 1);
    if (payloadEnd > riffEnd) {
      throw new ImageParseError("CORRUPT_FILE", `Truncated WebP chunk (${fourCC}).`);
    }
    chunks.push({
      fourCC,
      start: offset,
      end: Math.min(paddedEnd, riffEnd),
      size,
      payload: bytes.subarray(payloadStart, payloadEnd)
    });
    offset = paddedEnd;
  }
  if (chunks.length === 0) {
    throw new ImageParseError("CORRUPT_FILE", "WebP contains no image chunks.");
  }
  return { chunks, trailingBytes: bytes.length - riffEnd };
}
function hasExifPrefix(payload) {
  return payload.length >= 6 && payload[0] === 69 && payload[1] === 120 && payload[2] === 105 && payload[3] === 102 && payload[4] === 0 && payload[5] === 0;
}
function inspectWebp(bytes) {
  const { chunks, trailingBytes } = parseWebpChunks(bytes);
  const entries = [];
  const pixelPayloads = [];
  let hasIccProfile = false;
  let orientationWarning = false;
  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    const unitId = `webp:chunk:${chunkIdx}`;
    if (BITSTREAM_CHUNKS.has(chunk.fourCC)) {
      pixelPayloads.push(chunk.payload);
      continue;
    }
    if (chunk.fourCC === "VP8X" || chunk.fourCC === "ANIM") {
      continue;
    }
    if (chunk.fourCC === "ICCP") {
      hasIccProfile = true;
      continue;
    }
    const totalSize = chunk.end - chunk.start;
    if (chunk.fourCC === "EXIF") {
      const tiff = hasExifPrefix(chunk.payload) ? chunk.payload.subarray(6) : chunk.payload;
      const exif = parseExif(tiff);
      if (exif.orientation !== void 0 && exif.orientation !== 1) {
        orientationWarning = true;
      }
      pushTaggedEntries(entries, unitId, classifyExifResult(exif, "WebP EXIF", totalSize));
      continue;
    }
    if (chunk.fourCC === "XMP ") {
      const xml = utf8Decoder6.decode(chunk.payload);
      pushTaggedEntries(entries, unitId, classifyXmpResult(parseXmp(xml), "WebP XMP", totalSize));
      continue;
    }
    if (chunk.fourCC === "C2PA") {
      const c2pa = parseC2pa(chunk.payload);
      if (c2pa.isC2pa) {
        pushTaggedEntries(entries, unitId, [createC2paEntry(c2pa, "WebP C2PA", totalSize)]);
      } else {
        pushTaggedEntries(entries, unitId, [
          {
            category: "ai",
            kind: "c2pa",
            label: "C2PA Content Credentials",
            summary: `WebP C2PA chunk (${totalSize} bytes)`,
            rawValue: `WebP C2PA chunk (${totalSize} bytes)`,
            source: "WebP C2PA",
            byteSize: totalSize
          }
        ]);
      }
      continue;
    }
    const preview = utf8Decoder6.decode(chunk.payload.subarray(0, Math.min(chunk.payload.length, 512)));
    pushTaggedEntries(entries, unitId, [
      {
        category: isAiSignature(preview) ? "ai" : "other",
        kind: "chunk",
        label: `WebP Chunk (${chunk.fourCC.trim()})`,
        summary: `${totalSize} bytes`,
        rawValue: preview || `WebP chunk ${chunk.fourCC} (${totalSize} bytes)`,
        source: `WebP ${chunk.fourCC}`,
        byteSize: totalSize
      }
    ]);
  }
  if (trailingBytes > 0) {
    pushTaggedEntries(entries, "webp:trailing", [
      {
        category: "other",
        kind: "trailing",
        label: "Trailing Data After RIFF",
        summary: `${trailingBytes} trailing bytes`,
        rawValue: `${trailingBytes} bytes appended after WebP RIFF container`,
        source: "WebP Post-RIFF",
        byteSize: trailingBytes
      }
    ]);
  }
  const aiCount = entries.filter((e) => e.category === "ai").length;
  const otherCount = entries.length - aiCount;
  return {
    format: "webp",
    mediaKind: "image",
    dimensions: readDimensions(bytes, "webp"),
    fileSize: bytes.length,
    entries,
    aiCount,
    otherCount,
    hasIccProfile,
    orientationWarning,
    pixelDigest: digestChunks(pixelPayloads)
  };
}
function serializeRiffChunk(fourCC, payload) {
  const paddedSize = payload.length + (payload.length & 1);
  const out = new Uint8Array(8 + paddedSize);
  out[0] = fourCC.charCodeAt(0);
  out[1] = fourCC.charCodeAt(1);
  out[2] = fourCC.charCodeAt(2);
  out[3] = fourCC.charCodeAt(3);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}
function stripWebp(bytes, options, stripUnitIds) {
  const { chunks } = parseWebpChunks(bytes);
  let vp8xChunk = null;
  const keptNonVp8x = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.fourCC === "VP8X") {
      vp8xChunk = chunk;
      continue;
    }
    if (KEEP_IMAGE_CHUNKS.has(chunk.fourCC)) {
      keptNonVp8x.push(chunk);
      continue;
    }
    if (chunk.fourCC === "ICCP") {
      if (options.keepIccProfile) keptNonVp8x.push(chunk);
      continue;
    }
    if (stripUnitIds !== void 0 && !stripUnitIds.has(`webp:chunk:${i}`)) {
      keptNonVp8x.push(chunk);
    }
  }
  const outputParts = [];
  if (vp8xChunk && vp8xChunk.payload.length >= 10) {
    const updatedPayload = new Uint8Array(vp8xChunk.payload);
    const hasKeptExif = keptNonVp8x.some((c) => c.fourCC === "EXIF");
    const hasKeptXmp = keptNonVp8x.some((c) => c.fourCC === "XMP ");
    const hasKeptIcc = keptNonVp8x.some((c) => c.fourCC === "ICCP");
    if (!hasKeptExif) updatedPayload[0] &= ~8;
    if (!hasKeptXmp) updatedPayload[0] &= ~4;
    if (!hasKeptIcc) updatedPayload[0] &= ~32;
    const isSimpleSingleFrame = updatedPayload[0] === 0 && keptNonVp8x.length === 1 && (keptNonVp8x[0].fourCC === "VP8 " || keptNonVp8x[0].fourCC === "VP8L");
    if (!isSimpleSingleFrame) {
      outputParts.push(serializeRiffChunk("VP8X", updatedPayload));
    }
  }
  for (const chunk of keptNonVp8x) {
    outputParts.push(serializeRiffChunk(chunk.fourCC, chunk.payload));
  }
  let bodyLength = 0;
  for (const part of outputParts) bodyLength += part.length;
  const output = new Uint8Array(12 + bodyLength);
  output[0] = 82;
  output[1] = 73;
  output[2] = 70;
  output[3] = 70;
  new DataView(output.buffer).setUint32(4, 4 + bodyLength, true);
  output[8] = 87;
  output[9] = 69;
  output[10] = 66;
  output[11] = 80;
  let offset = 12;
  for (const part of outputParts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

// src/core/engine.ts
function buildCleanFileName(originalName, format) {
  const ext = formatToExtension(format);
  const trimmed = originalName.trim();
  const baseName = trimmed.replace(/^.*[\\/]/, "");
  const dotIdx = baseName.lastIndexOf(".");
  let stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  stem = stem.trim();
  if (!stem) stem = isVideoFormat(format) ? "video" : "image";
  if (/-clean$/i.test(stem)) {
    return `${stem}.${ext}`;
  }
  return `${stem}-clean.${ext}`;
}
async function inspectMedia(input) {
  const source = toByteSource(input);
  if (source.size === 0) {
    throw new ImageParseError("EMPTY_FILE", "File is empty (0 bytes).");
  }
  const head = await source.sliceBytes(0, Math.min(source.size, 64));
  const format = detectFormat(head);
  if (!format) {
    throw new ImageParseError(
      "UNSUPPORTED_FORMAT",
      "Unsupported file format. Supported formats: PNG, JPEG, WebP, MP4, and MOV."
    );
  }
  if (isVideoFormat(format)) {
    return inspectMp4(source, format);
  }
  const fullBytes = input instanceof Uint8Array ? input : await source.sliceBytes(0, source.size);
  switch (format) {
    case "png":
      return inspectPng(fullBytes);
    case "jpeg":
      return inspectJpeg(fullBytes);
    case "webp":
      return inspectWebp(fullBytes);
  }
}
function resolveStripUnitIds(before, selectedIds) {
  if (selectedIds === void 0) return void 0;
  const selected = new Set(selectedIds);
  const unitIds = /* @__PURE__ */ new Set();
  for (const entry of before.entries) {
    if (!entry.unitId) continue;
    if (selected.has(entry.unitId) || entry.id && selected.has(entry.id)) {
      unitIds.add(entry.unitId);
    }
  }
  for (const id of selectedIds) {
    if (!id.includes("#")) {
      unitIds.add(id);
    }
  }
  return unitIds;
}
async function cleanMedia(input, options, originalName = "media") {
  const source = toByteSource(input);
  const before = await inspectMedia(source);
  const stripUnitIds = resolveStripUnitIds(before, options.selectedIds);
  if (isVideoFormat(before.format)) {
    const outputBlob2 = await stripMp4(source, before.format, stripUnitIds);
    const after2 = await inspectMp4(new BlobByteSource(outputBlob2), before.format);
    return {
      format: before.format,
      mediaKind: "video",
      originalBytes: source.size,
      cleanedBytes: outputBlob2.size,
      bytesRemoved: Math.max(0, source.size - outputBlob2.size),
      output: new Uint8Array(0),
      outputBlob: outputBlob2,
      outputFileName: buildCleanFileName(originalName, before.format),
      before,
      after: after2,
      pixelDigestMatched: before.pixelDigest === after2.pixelDigest,
      iccPreserved: false
    };
  }
  const fullBytes = input instanceof Uint8Array ? input : await source.sliceBytes(0, source.size);
  let output;
  switch (before.format) {
    case "png":
      output = stripPng(fullBytes, options, stripUnitIds);
      break;
    case "jpeg":
      output = stripJpeg(fullBytes, options, stripUnitIds);
      break;
    case "webp":
      output = stripWebp(fullBytes, options, stripUnitIds);
      break;
  }
  const after = await inspectMedia(output);
  const copy = new Uint8Array(output.byteLength);
  copy.set(output);
  const outputBlob = new Blob([copy], { type: formatToMime(before.format) });
  return {
    format: before.format,
    mediaKind: "image",
    originalBytes: fullBytes.length,
    cleanedBytes: output.length,
    bytesRemoved: Math.max(0, fullBytes.length - output.length),
    output,
    outputBlob,
    outputFileName: buildCleanFileName(originalName, before.format),
    before,
    after,
    pixelDigestMatched: before.pixelDigest === after.pixelDigest,
    iccPreserved: options.keepIccProfile && after.hasIccProfile
  };
}

// src/mcp/handler.ts
var MAX_REMOTE_FETCH_BYTES = 25 * 1024 * 1024;
var MAX_BASE64_RESPONSE_BYTES = 3 * 1024 * 1024;
var CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id"
};
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS
    }
  });
}
function isBlockedHostname(hostname) {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0" || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}
function decodeBase64(b64) {
  const cleaned = b64.includes(",") ? b64.split(",").pop() ?? "" : b64;
  const bin = atob(cleaned.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}
function encodeBase64(bytes) {
  let binary = "";
  const chunkSize = 32768;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
async function loadInputBytes(args) {
  const url = typeof args.url === "string" ? args.url.trim() : "";
  const base64 = typeof args.base64 === "string" ? args.base64.trim() : "";
  const customName = typeof args.fileName === "string" && args.fileName.trim() ? args.fileName.trim() : "";
  if (base64) {
    return {
      bytes: decodeBase64(base64),
      fileName: customName || "media"
    };
  }
  if (!url) {
    throw new Error('Provide either "url" (HTTP/HTTPS media URL) or "base64" (base64-encoded media).');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid media URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported.");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error("Private or local network URLs are not allowed.");
  }
  const res = await fetch(parsed.toString(), {
    signal: AbortSignal.timeout(15e3)
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch media URL (HTTP ${res.status}).`);
  }
  const contentLength = Number(res.headers.get("content-length") || "0");
  if (contentLength > MAX_REMOTE_FETCH_BYTES) {
    throw new Error(`Remote file exceeds ${MAX_REMOTE_FETCH_BYTES / (1024 * 1024)} MB serverless limit.`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_REMOTE_FETCH_BYTES) {
    throw new Error(`Remote file exceeds ${MAX_REMOTE_FETCH_BYTES / (1024 * 1024)} MB serverless limit.`);
  }
  const pathName = parsed.pathname.split("/").pop() || "media";
  return {
    bytes: buf,
    fileName: customName || pathName
  };
}
var TOOLS = [
  {
    name: "inspect_media_metadata",
    description: "Inspect a PNG, JPEG, WebP, MP4, or MOV file from a URL or base64 payload for AI-generation and container metadata (C2PA, IPTC DigitalSourceType, ComfyUI/SD prompts, XMP, EXIF, QuickTime tags). Returns each entry with its id and unitId for selective removal.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public HTTP/HTTPS URL of the image or video" },
        base64: { type: "string", description: "Base64-encoded image or video bytes (or data URI)" }
      }
    }
  },
  {
    name: "strip_media_metadata",
    description: "Losslessly remove AI-generation and container metadata from a PNG, JPEG, WebP, MP4, or MOV file without re-encoding. Supports selective per-metadata removal via selectedIds.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public HTTP/HTTPS URL of the image or video" },
        base64: { type: "string", description: "Base64-encoded image or video bytes (or data URI)" },
        fileName: { type: "string", description: "Optional original filename for naming the cleaned output" },
        selectedIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of metadata entry id or unitId values from inspect_media_metadata to remove. When omitted, all metadata is removed."
        },
        keepIccProfile: {
          type: "boolean",
          default: true,
          description: "Whether to preserve ICC color profiles on images (default: true)."
        }
      }
    }
  }
];
async function handleRpc(req) {
  const id = req.id ?? null;
  const method = req.method;
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "purepixel-metadata-remover", version: "1.0.0" }
      }
    };
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (method === "tools/call") {
    const params = req.params ?? {};
    const toolName = params.name;
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    try {
      if (toolName === "inspect_media_metadata") {
        const { bytes } = await loadInputBytes(args);
        const report = await inspectMedia(bytes);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    format: report.format,
                    mediaKind: report.mediaKind,
                    dimensions: report.dimensions,
                    durationSeconds: report.durationSeconds,
                    fileSize: report.fileSize,
                    hasIccProfile: report.hasIccProfile,
                    iccProfileName: report.iccProfileName,
                    orientationWarning: report.orientationWarning,
                    aiCount: report.aiCount,
                    otherCount: report.otherCount,
                    entries: report.entries.map((e) => ({
                      id: e.id,
                      unitId: e.unitId,
                      category: e.category,
                      kind: e.kind,
                      label: e.label,
                      summary: e.summary,
                      source: e.source,
                      byteSize: e.byteSize
                    }))
                  },
                  null,
                  2
                )
              }
            ]
          }
        };
      }
      if (toolName === "strip_media_metadata") {
        const { bytes, fileName } = await loadInputBytes(args);
        const keepIccProfile = typeof args.keepIccProfile === "boolean" ? args.keepIccProfile : true;
        const selectedIds = Array.isArray(args.selectedIds) ? args.selectedIds.filter((v) => typeof v === "string") : void 0;
        const result = await cleanMedia(bytes, { keepIccProfile, selectedIds }, fileName);
        const outBytes = result.output.length > 0 ? result.output : new Uint8Array(await result.outputBlob.arrayBuffer());
        const mime = formatToMime(result.format);
        const canEmbedBase64 = outBytes.length <= MAX_BASE64_RESPONSE_BYTES;
        const cleanedBase64 = canEmbedBase64 ? encodeBase64(outBytes) : void 0;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    format: result.format,
                    mediaKind: result.mediaKind,
                    outputFileName: result.outputFileName,
                    mimeType: mime,
                    originalBytes: result.originalBytes,
                    cleanedBytes: result.cleanedBytes,
                    bytesRemoved: result.bytesRemoved,
                    pixelDigestMatched: result.pixelDigestMatched,
                    iccPreserved: result.iccPreserved,
                    remainingCount: result.after.entries.length,
                    remainingEntries: result.after.entries.map((e) => ({
                      id: e.id,
                      unitId: e.unitId,
                      category: e.category,
                      label: e.label,
                      source: e.source
                    })),
                    ...canEmbedBase64 ? {
                      cleanedBase64,
                      dataUri: `data:${mime};base64,${cleanedBase64}`
                    } : {
                      note: `Cleaned file (${result.cleanedBytes} bytes) exceeds 3 MB inline base64 limit for Vercel serverless responses.`
                    }
                  },
                  null,
                  2
                )
              }
            ]
          }
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${String(toolName)}` }
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: err instanceof Error ? err.message : "Failed to process media."
            }
          ]
        }
      };
    }
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` }
  };
}
async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
async function GET() {
  return jsonResponse({
    name: "purepixel-metadata-remover",
    version: "1.0.0",
    protocol: "MCP Streamable HTTP (stateless JSON-RPC 2.0 via POST)",
    endpoint: "https://metadataremover.my.id/mcp",
    tools: TOOLS.map((t) => t.name)
  });
}
async function POST(request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } },
      400
    );
  }
  if (Array.isArray(payload)) {
    const responses = (await Promise.all(payload.map((item) => handleRpc(item)))).filter(
      (r) => r !== null
    );
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    return jsonResponse(responses);
  }
  const response = await handleRpc(payload);
  if (response === null) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }
  return jsonResponse(response);
}
export {
  GET,
  OPTIONS,
  POST
};
