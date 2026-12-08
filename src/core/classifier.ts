import type { C2paParseResult } from './c2pa';
import type { ExifParseResult } from './exif';
import type { MetadataEntry } from './types';

export function pushTaggedEntries(target: MetadataEntry[], unitId: string, items: MetadataEntry[]): void {
  for (let i = 0; i < items.length; i++) {
    target.push({
      ...items[i],
      unitId,
      id: `${unitId}#${i}`,
    });
  }
}
import type { XmpParseResult } from './xmp';

const AI_SIGNATURE_PATTERNS: RegExp[] = [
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
  /\bvideohelpersuite\b/i,
];

const IPTC_AI_SOURCE_RE =
  /(trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic|trainedAlgorithmicData)/i;

const PNG_AI_KEYWORDS = new Set([
  'parameters',
  'prompt',
  'workflow',
  'sd-metadata',
  'invokeai_metadata',
  'dream',
  'generation_data',
  'postprocessing',
  'extras',
  'job id',
]);

function truncate(text: string, maxLen = 120): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

export function isAiSignature(text: string): boolean {
  return AI_SIGNATURE_PATTERNS.some((re) => re.test(text));
}

export function classifyPngTextChunk(
  keyword: string,
  text: string,
  source: string,
  byteSize: number,
): MetadataEntry {
  const lowerKey = keyword.trim().toLowerCase();
  const isKnownAiKey = PNG_AI_KEYWORDS.has(lowerKey);
  const looksLikeMidjourney =
    (lowerKey === 'description' || lowerKey === 'author') &&
    (/--\w+|midjourney|job id/i.test(text) || isAiSignature(text));
  const looksLikeComfyJson =
    (lowerKey === 'prompt' || lowerKey === 'workflow') && text.trim().startsWith('{');
  const hasAiSignature = isAiSignature(text);

  if (isKnownAiKey || looksLikeMidjourney || hasAiSignature) {
    let label = `PNG ${keyword}`;
    if (lowerKey === 'workflow') label = 'ComfyUI Workflow';
    else if (lowerKey === 'prompt') label = looksLikeComfyJson ? 'ComfyUI Prompt' : 'AI Prompt Metadata';
    else if (lowerKey === 'parameters') label = 'Stable Diffusion Parameters';
    else if (lowerKey === 'sd-metadata' || lowerKey === 'invokeai_metadata') label = 'AI Generator Metadata';
    else if (hasAiSignature) label = `AI Signature (${keyword})`;

    return {
      category: 'ai',
      kind: 'png_prompt',
      label,
      summary: truncate(text),
      rawValue: `${keyword}: ${text}`,
      source,
      byteSize,
    };
  }

  return {
    category: 'other',
    kind: 'chunk',
    label: `PNG Text (${keyword})`,
    summary: truncate(text),
    rawValue: `${keyword}: ${text}`,
    source,
    byteSize,
  };
}

export function classifyExifResult(
  exif: ExifParseResult,
  source: string,
  byteSize: number,
): MetadataEntry[] {
  const keys = Object.keys(exif.fields);
  const lines = keys.map((k) => `${k}: ${exif.fields[k]}`);
  if (exif.orientation !== undefined) {
    lines.push(`Orientation: ${exif.orientation}`);
  }
  if (exif.hasGps) {
    lines.push('GPS: Coordinates present');
  }

  const aiMatches = keys.filter((k) => isAiSignature(exif.fields[k]));
  const rawValue = lines.length > 0 ? lines.join('\n') : 'EXIF binary block';

  if (aiMatches.length > 0) {
    const firstKey = aiMatches[0];
    return [
      {
        category: 'ai',
        kind: 'exif',
        label: `EXIF ${firstKey} (AI Trace)`,
        summary: truncate(`${firstKey}: ${exif.fields[firstKey]}`),
        rawValue,
        source,
        byteSize,
      },
    ];
  }

  const summaryParts: string[] = [];
  if (exif.fields.Make || exif.fields.Model) {
    summaryParts.push([exif.fields.Make, exif.fields.Model].filter(Boolean).join(' '));
  }
  if (exif.fields.Software) summaryParts.push(exif.fields.Software);
  if (exif.hasGps) summaryParts.push('GPS data');
  if (exif.fields.DateTimeOriginal || exif.fields.DateTime) {
    summaryParts.push(exif.fields.DateTimeOriginal ?? exif.fields.DateTime);
  }

  return [
    {
      category: 'other',
      kind: 'exif',
      label: 'EXIF Metadata',
      summary: summaryParts.length > 0 ? truncate(summaryParts.join(' · ')) : `${byteSize} bytes of EXIF data`,
      rawValue,
      source,
      byteSize,
    },
  ];
}

export function classifyXmpResult(
  xmp: XmpParseResult,
  source: string,
  byteSize: number,
): MetadataEntry[] {
  const entries: MetadataEntry[] = [];

  if (xmp.digitalSourceType && IPTC_AI_SOURCE_RE.test(xmp.digitalSourceType)) {
    const shortType = xmp.digitalSourceType.split('/').pop() ?? xmp.digitalSourceType;
    entries.push({
      category: 'ai',
      kind: 'iptc_ai',
      label: 'IPTC DigitalSourceType',
      summary: truncate(shortType),
      rawValue: xmp.rawXml,
      source,
      byteSize,
    });
    return entries;
  }

  const candidateFields = [
    xmp.creatorTool ? `CreatorTool: ${xmp.creatorTool}` : null,
    xmp.software ? `Software: ${xmp.software}` : null,
    xmp.credit ? `Credit: ${xmp.credit}` : null,
    xmp.description ? `Description: ${xmp.description}` : null,
  ].filter((v): v is string => v !== null);

  const aiMatched =
    candidateFields.find((line) => isAiSignature(line)) ??
    (isAiSignature(xmp.rawXml) ? 'AI marker found in XMP packet' : null);

  if (aiMatched) {
    entries.push({
      category: 'ai',
      kind: 'xmp',
      label: 'XMP AI Metadata',
      summary: truncate(aiMatched),
      rawValue: xmp.rawXml,
      source,
      byteSize,
    });
    return entries;
  }

  entries.push({
    category: 'other',
    kind: 'xmp',
    label: 'XMP Metadata',
    summary: candidateFields.length > 0 ? truncate(candidateFields.join(' · ')) : `${byteSize} bytes of XMP XML`,
    rawValue: xmp.rawXml,
    source,
    byteSize,
  });
  return entries;
}

export function classifyIptcFields(
  fields: Record<string, string>,
  source: string,
  byteSize: number,
): MetadataEntry[] {
  const keys = Object.keys(fields);
  const lines = keys.map((k) => `${k}: ${fields[k]}`);
  const rawValue = lines.length > 0 ? lines.join('\n') : 'Photoshop / IPTC block';

  const aiKey = keys.find((k) => IPTC_AI_SOURCE_RE.test(fields[k]) || isAiSignature(fields[k]));
  if (aiKey) {
    return [
      {
        category: 'ai',
        kind: 'iptc_ai',
        label: `IPTC ${aiKey} (AI Trace)`,
        summary: truncate(`${aiKey}: ${fields[aiKey]}`),
        rawValue,
        source,
        byteSize,
      },
    ];
  }

  return [
    {
      category: 'other',
      kind: 'iptc',
      label: 'IPTC / Photoshop Metadata',
      summary: lines.length > 0 ? truncate(lines.join(' · ')) : `${byteSize} bytes`,
      rawValue,
      source,
      byteSize,
    },
  ];
}

export function createC2paEntry(
  c2pa: C2paParseResult,
  source: string,
  byteSize: number,
): MetadataEntry {
  const summaryParts: string[] = [];
  if (c2pa.claimGenerator) summaryParts.push(c2pa.claimGenerator);
  else if (c2pa.softwareAgent) summaryParts.push(c2pa.softwareAgent);
  if (c2pa.actions.length > 0) summaryParts.push(c2pa.actions.slice(0, 2).join(', '));

  return {
    category: 'ai',
    kind: 'c2pa',
    label: 'C2PA Content Credentials',
    summary:
      summaryParts.length > 0
        ? truncate(summaryParts.join(' · '))
        : `JUMBF C2PA manifest (${byteSize.toLocaleString('en-US')} bytes)`,
    rawValue: `${c2pa.readableExcerpt}\n\nRaw payload size: ${byteSize} bytes`,
    source,
    byteSize,
  };
}

const VIDEO_AI_KEY_RE =
  /(^|[.\-_/\s])(prompt|workflow|comfyui|digital_?source_?type|ai_?generated|sora|veo|kling|runway|midjourney)($|[.\-_/\s])/i;

const COMFY_JSON_RE = /"(?:class_type|KSampler|VHS_VideoCombine|nodes)"\s*:/;

export function classifyVideoTag(
  key: string,
  value: string,
  source: string,
  byteSize: number,
): MetadataEntry {
  const cleanKey = key.trim() || 'Metadata';
  const cleanVal = value.trim();

  if (IPTC_AI_SOURCE_RE.test(cleanVal)) {
    const shortType = cleanVal.split('/').pop() ?? cleanVal;
    return {
      category: 'ai',
      kind: 'iptc_ai',
      label: 'IPTC DigitalSourceType',
      summary: truncate(shortType),
      rawValue: `${cleanKey}: ${cleanVal}`,
      source,
      byteSize,
    };
  }

  const isComfyJson = cleanVal.startsWith('{') && COMFY_JSON_RE.test(cleanVal);
  if (isComfyJson || VIDEO_AI_KEY_RE.test(cleanKey) || isAiSignature(cleanVal) || isAiSignature(cleanKey)) {
    const label = isComfyJson
      ? 'ComfyUI Video Workflow'
      : `Video AI Tag (${cleanKey})`;
    return {
      category: 'ai',
      kind: 'chunk',
      label,
      summary: truncate(cleanVal),
      rawValue: `${cleanKey}: ${cleanVal}`,
      source,
      byteSize,
    };
  }

  return {
    category: 'other',
    kind: 'chunk',
    label: `Video Tag (${cleanKey})`,
    summary: truncate(cleanVal),
    rawValue: `${cleanKey}: ${cleanVal}`,
    source,
    byteSize,
  };
}
