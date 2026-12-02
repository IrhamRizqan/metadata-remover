# AI Image Metadata Remover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a fast, lightweight, 100% client-side Inspector + Cleaner web app that detects and losslessly strips AI-generation metadata (C2PA, IPTC `DigitalSourceType`, XMP, EXIF, PNG prompt/workflow chunks) from PNG, JPEG, and WebP images without re-encoding pixels.

**Architecture:** Pure TypeScript + Vite static application with zero runtime dependencies. A DOM-free binary core (`src/core/`) parses and strips container chunks/segments directly on `Uint8Array`/`DataView`, re-inspects cleaned output to verify 0 metadata remains and pixel payload hashes are identical, and packs batch outputs into a STORE-only ZIP archive. A minimal modular vanilla TS/CSS UI (`src/ui/`) handles drag/drop/paste, metadata inspection drawers, toggles, and downloads.

**Tech Stack:** TypeScript 5, Vite 6, Vitest 3, Vanilla HTML/CSS/DOM, native Web APIs (`Uint8Array`, `DataView`, `DecompressionStream`, `Blob`, `URL.createObjectURL`).

**Spec:** `docs/superpowers/specs/2026-12-02-ai-metadata-cleaner-design.md`

## Global Constraints

- Zero runtime dependencies (`dependencies: {}` in `package.json`; only `devDependencies`).
- Target production bundle size: `< 35 KB` gzipped total JS + CSS.
- 100% lossless pixel preservation: never use `<canvas>` `drawImage`/`toBlob` to generate cleaned output.
- Format detection MUST inspect binary magic bytes, not file extensions alone.
- Supported formats in v1: PNG, JPEG, WebP. Unsupported/corrupt files MUST fail gracefully per-file without crashing a batch.
- Preserve ICC color profiles by default (`keepIccProfile: true`) with user toggle to strip ICC.
- Automatically re-inspect cleaned bytes and verify pixel payload digest equality after every clean.
- UI copy defaults to concise English and includes an honest 1-line note that pixel-embedded invisible watermarks (e.g. SynthID) are not affected by lossless metadata removal.
- Memory hygiene: revoke every `URL.createObjectURL` when a file item is removed or cleared.

## Review Focus

1. **Misnamed file extensions** (e.g., a WebP or JPEG saved with `.png` extension) - detect by magic bytes, process using the true format, and generate `<stem>-clean.<detectedExt>` so OS viewers open the file reliably. *(Pinned in Task 1 & Task 6)*
2. **Multi-segment JPEG `APP2` ICC profiles & multi-segment `APP11` C2PA boxes** - keep all `APP2 ICC_PROFILE\0` segments in original order when `keepIccProfile: true`, strip all `APP11` C2PA segments, and report multi-segment `APP11` as one logical C2PA finding with combined byte size. *(Pinned in Task 4)*
3. **Progressive multi-scan JPEG with `0xFF 0x00` byte-stuffing and `0xFFD0–0xFFD7` restart markers** - scan walker must skip stuffed bytes and RST markers across multiple `SOS` scans up to `EOI` (`0xFFD9`) without corrupting scan data, and drop any trailing bytes after `EOI`. *(Pinned in Task 4)*
4. **Odd-length WebP RIFF chunks & `VP8X` flag synchronization** - honor 2-byte even padding on odd payloads, clear EXIF (`0x08`), XMP (`0x04`), and stripped ICC (`0x20`) bits in `VP8X`, and omit `VP8X` when all flags become `0` on a single simple `VP8 `/`VP8L` frame. *(Pinned in Task 5)*
5. **Truncated, empty, or corrupted files mixed into a valid batch** - 0-byte files, truncated PNG chunks, or non-image bytes must return structured per-file errors without throwing uncaught exceptions or blocking valid siblings in the batch. *(Pinned in Task 3, Task 6 & Task 7)*

---

### Task 1: Project Scaffolding, Core Types, Format Detection, Hashing & Test Fixtures

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `.gitignore`
- Create: `src/core/types.ts`
- Create: `src/core/hash.ts`
- Create: `src/core/detect.ts`
- Create: `tests/fixtures.ts`
- Create: `tests/detect.test.ts`

**Interfaces:**
- Consumes: none (foundation task)
- Produces:
  - `src/core/types.ts`:
    - `export type ImageFormat = 'png' | 'jpeg' | 'webp';`
    - `export type MetadataCategory = 'ai' | 'other';`
    - `export type MetadataKind = 'c2pa' | 'iptc_ai' | 'png_prompt' | 'xmp' | 'exif' | 'iptc' | 'comment' | 'chunk' | 'trailing';`
    - `export interface MetadataEntry { category: MetadataCategory; kind: MetadataKind; label: string; summary: string; rawValue: string; source: string; byteSize: number; }`
    - `export interface ImageDimensions { width: number; height: number; }`
    - `export interface InspectionReport { format: ImageFormat; dimensions: ImageDimensions | null; fileSize: number; entries: MetadataEntry[]; aiCount: number; otherCount: number; hasIccProfile: boolean; iccProfileName?: string; orientationWarning: boolean; pixelDigest: string; }`
    - `export interface CleanOptions { keepIccProfile: boolean; }`
    - `export interface CleanResult { format: ImageFormat; originalBytes: number; cleanedBytes: number; bytesRemoved: number; output: Uint8Array; outputFileName: string; before: InspectionReport; after: InspectionReport; pixelDigestMatched: boolean; iccPreserved: boolean; }`
    - `export class ImageParseError extends Error { readonly code: 'UNSUPPORTED_FORMAT' | 'CORRUPT_FILE' | 'EMPTY_FILE'; }`
  - `src/core/hash.ts`:
    - `export function crc32(data: Uint8Array, start?: number, length?: number): number;`
    - `export function digestChunks(chunks: Uint8Array[]): string;` (deterministic hex digest over chunk contents for lossless pixel payload proof)
  - `src/core/detect.ts`:
    - `export function detectFormat(bytes: Uint8Array): ImageFormat | null;`
    - `export function formatToExtension(format: ImageFormat): 'png' | 'jpg' | 'webp';`
    - `export function formatToMime(format: ImageFormat): 'image/png' | 'image/jpeg' | 'image/webp';`
    - `export function readDimensions(bytes: Uint8Array, format: ImageFormat): ImageDimensions | null;`
  - `tests/fixtures.ts`:
    - `export function buildPngFixture(options?: { width?: number; height?: number; extraChunks?: Array<{ type: string; data: Uint8Array }>; idatData?: Uint8Array }): Uint8Array;`
    - `export function buildJpegFixture(options?: { width?: number; height?: number; segments?: Array<{ marker: number; payload: Uint8Array }>; scans?: Uint8Array[]; trailingBytes?: Uint8Array }): Uint8Array;`
    - `export function buildWebpFixture(options?: { width?: number; height?: number; vp8xFlags?: number; chunks?: Array<{ fourCC: string; payload: Uint8Array }>; bitstreamChunk?: { fourCC: 'VP8 ' | 'VP8L'; payload: Uint8Array } }): Uint8Array;`

- [ ] **Step 1: Scaffold project config (`package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `.gitignore`) and install devDependencies**

  - `package.json`: `"type": "module"`, scripts `"dev": "vite"`, `"build": "tsc --noEmit && vite build"`, `"preview": "vite preview"`, `"test": "vitest run"`, `"test:watch": "vitest"`. Zero `dependencies`. `devDependencies`: `typescript`, `vite`, `vitest`.
  - `tsconfig.json`: strict mode, `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `noUnusedLocals: true`, `noUnusedParameters: true`.
  - `vite.config.ts`: standard Vite config with `build.target = 'es2022'`.
  - `index.html`: minimal shell mounting `<div id="app"></div>` and `<script type="module" src="/src/main.ts"></script>`.
  - Run: `npm install`

- [ ] **Step 2: Create `src/core/types.ts` and `tests/fixtures.ts`**

  - Implement all exported types and `ImageParseError` in `src/core/types.ts`.
  - Implement programmatic valid PNG (with real CRC-32 computed inline or via `hash.ts`), JPEG (baseline & progressive multi-scan with `SOF0`/`SOF2`, `SOS`, `EOI`), and WebP (RIFF header + `VP8X` + odd-byte padding + `VP8 `/`VP8L`) binary builders in `tests/fixtures.ts`.

- [ ] **Step 3: Write failing tests in `tests/detect.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { crc32, digestChunks } from '../src/core/hash';
import { detectFormat, readDimensions, formatToExtension } from '../src/core/detect';
import { buildPngFixture, buildJpegFixture, buildWebpFixture } from './fixtures';

describe('hash & format detection', () => {
  it('computes standard IEEE CRC-32 ("123456789" === 0xcbf43926)', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it('produces identical pixel digests regardless of chunk splitting', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5]);
    const b = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
    expect(digestChunks([a])).toBe(digestChunks(b));
  });

  it('detects PNG, JPEG, WebP from magic bytes (even when file extension would lie)', () => {
    expect(detectFormat(buildPngFixture({ width: 64, height: 48 }))).toBe('png');
    expect(detectFormat(buildJpegFixture({ width: 320, height: 240 }))).toBe('jpeg');
    expect(detectFormat(buildWebpFixture({ width: 512, height: 256 }))).toBe('webp');
    expect(detectFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
    expect(detectFormat(new Uint8Array([]))).toBeNull();
  });

  it('reads dimensions for PNG, JPEG, and WebP (VP8X and VP8L)', () => {
    expect(readDimensions(buildPngFixture({ width: 1024, height: 768 }), 'png')).toEqual({ width: 1024, height: 768 });
    expect(readDimensions(buildJpegFixture({ width: 800, height: 600 }), 'jpeg')).toEqual({ width: 800, height: 600 });
    expect(readDimensions(buildWebpFixture({ width: 640, height: 480, vp8xFlags: 0x08 }), 'webp')).toEqual({ width: 640, height: 480 });
    expect(formatToExtension('jpeg')).toBe('jpg');
  });
});
```

- [ ] **Step 4: Run tests to verify failure**

  Run: `npx vitest run tests/detect.test.ts`
  Expected: FAIL (missing `src/core/hash.ts` and `src/core/detect.ts`).

- [ ] **Step 5: Implement `src/core/hash.ts` and `src/core/detect.ts`**

  - `hash.ts`: precomputed 256-entry IEEE 802.3 CRC-32 table returning unsigned 32-bit (`>>> 0`); `digestChunks` computes a 64-bit split FNV-1a (two independent 32-bit hashes + total byte length) streamed byte-by-byte across chunks so chunk boundaries do not affect the digest.
  - `detect.ts`: magic-byte checks for PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8`), WebP (`RIFF....WEBP`); dimension readers for PNG `IHDR`, JPEG `SOF0–SOF3`/`SOF5–SOF7`/`SOF9–SOF11`/`SOF13–SOF15`, WebP `VP8X` (24-bit LE width-1/height-1), `VP8 ` (frame header), and `VP8L` (bit-packed 14-bit width-1/height-1).

- [ ] **Step 6: Run tests to verify pass**

  Run: `npx vitest run tests/detect.test.ts`
  Expected: PASS (all 4 tests pass).

- [ ] **Step 7: Commit**

```bash
git add .gitignore package.json package-lock.json tsconfig.json vite.config.ts index.html docs/ src/core/types.ts src/core/hash.ts src/core/detect.ts tests/fixtures.ts tests/detect.test.ts
git commit -m "feat: scaffold project, core types, hashing, format detection, and binary fixtures"
```

---

### Task 2: Metadata Decoders & AI Trace Classifier

**Files:**
- Create: `src/core/exif.ts`
- Create: `src/core/xmp.ts`
- Create: `src/core/c2pa.ts`
- Create: `src/core/classifier.ts`
- Create: `tests/metadata.test.ts`

**Interfaces:**
- Consumes: `MetadataEntry`, `MetadataCategory`, `MetadataKind` from `src/core/types.ts`
- Produces:
  - `src/core/exif.ts`:
    - `export interface ExifParseResult { fields: Record<string, string>; orientation?: number; hasGps: boolean; }`
    - `export function parseExif(tiffBytes: Uint8Array): ExifParseResult;`
  - `src/core/xmp.ts`:
    - `export interface XmpParseResult { digitalSourceType?: string; creatorTool?: string; software?: string; credit?: string; description?: string; rawXml: string; }`
    - `export function parseXmp(xmlText: string): XmpParseResult;`
    - `export function parsePhotoshopIptc(app13Payload: Uint8Array): Record<string, string>;`
  - `src/core/c2pa.ts`:
    - `export interface C2paParseResult { isC2pa: boolean; claimGenerator?: string; softwareAgent?: string; actions: string[]; readableExcerpt: string; }`
    - `export function parseC2pa(bytes: Uint8Array): C2paParseResult;`
  - `src/core/classifier.ts`:
    - `export function isAiSignature(text: string): boolean;`
    - `export function classifyPngTextChunk(keyword: string, text: string, source: string, byteSize: number): MetadataEntry;`
    - `export function classifyExifResult(exif: ExifParseResult, source: string, byteSize: number): MetadataEntry[];`
    - `export function classifyXmpResult(xmp: XmpParseResult, source: string, byteSize: number): MetadataEntry[];`
    - `export function classifyIptcFields(fields: Record<string, string>, source: string, byteSize: number): MetadataEntry[];`
    - `export function createC2paEntry(c2pa: C2paParseResult, source: string, byteSize: number): MetadataEntry;`

- [ ] **Step 1: Write failing tests in `tests/metadata.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { parseExif } from '../src/core/exif';
import { parseXmp, parsePhotoshopIptc } from '../src/core/xmp';
import { parseC2pa } from '../src/core/c2pa';
import {
  classifyPngTextChunk,
  classifyExifResult,
  classifyXmpResult,
  classifyIptcFields,
  createC2paEntry,
} from '../src/core/classifier';

describe('metadata decoders & AI classifier', () => {
  it('parses little-endian TIFF/EXIF tags including Software and Orientation', () => {
    // Build minimal TIFF LE with IFD0: Orientation=6 (0x0112), Software="Adobe Firefly" (0x0131)
    // Assert exif.orientation === 6, exif.fields.Software === 'Adobe Firefly'
    // Assert classifyExifResult marks Software as category: 'ai'
  });

  it('extracts IPTC DigitalSourceType and CreatorTool from XMP XML and classifies trainedAlgorithmicMedia as AI', () => {
    const xmpXml = `<x:xmpmeta><rdf:RDF><rdf:Description
      iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
      xmp:CreatorTool="ChatGPT / DALL-E 3" /></rdf:RDF></x:xmpmeta>`;
    const parsed = parseXmp(xmpXml);
    expect(parsed.digitalSourceType).toContain('trainedAlgorithmicMedia');
    const entries = classifyXmpResult(parsed, 'JPEG APP1 (XMP)', xmpXml.length);
    expect(entries.some((e) => e.category === 'ai' && e.kind === 'iptc_ai')).toBe(true);
  });

  it('parses Photoshop APP13 8BIM 0x0404 IPTC-IIM records', () => {
    // Construct "Photoshop 3.0\0" + "8BIM" + 0x0404 + pascal name + IPTC record (2:110 Credit="Made with Google AI")
    // Assert parsePhotoshopIptc returns { Credit: 'Made with Google AI' }
    // Assert classifyIptcFields classifies it as category: 'ai'
  });

  it('detects C2PA JUMBF bytes and extracts readable claim generator text', () => {
    const fakeJumbf = new TextEncoder().encode('....jumb....c2pa....claim_generator..OpenAI GPT-4o..c2pa.created....');
    const parsed = parseC2pa(fakeJumbf);
    expect(parsed.isC2pa).toBe(true);
    expect(parsed.claimGenerator).toContain('OpenAI');
    const entry = createC2paEntry(parsed, 'PNG caBX', fakeJumbf.length);
    expect(entry.category).toBe('ai');
    expect(entry.kind).toBe('c2pa');
  });

  it('classifies ComfyUI/SD/Midjourney PNG chunks as AI and generic comment as Other', () => {
    const comfy = classifyPngTextChunk('workflow', '{"nodes":[{"type":"KSampler"}]}', 'PNG tEXt', 32);
    expect(comfy.category).toBe('ai');
    expect(comfy.kind).toBe('png_prompt');

    const sd = classifyPngTextChunk('parameters', 'masterpiece\nNegative prompt: blurry\nSteps: 20', 'PNG tEXt', 48);
    expect(sd.category).toBe('ai');

    const generic = classifyPngTextChunk('Title', 'Sunset Vacation', 'PNG tEXt', 20);
    expect(generic.category).toBe('other');
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/metadata.test.ts`
  Expected: FAIL (missing modules).

- [ ] **Step 3: Implement `exif.ts`, `xmp.ts`, `c2pa.ts`, `classifier.ts`**

  - `exif.ts`: Support both `II` (`0x4949`, little-endian) and `MM` (`0x4D4D`, big-endian) TIFF headers with magic `42`. Walk IFD0 + ExifIFD (`0x8769`) + GPSIFD presence (`0x8825`). Extract `Make` (`0x010F`), `Model` (`0x0110`), `Orientation` (`0x0112`), `Software` (`0x0131`), `DateTime` (`0x0132`), `Artist` (`0x013B`), `ImageDescription` (`0x010E`), `Copyright` (`0x8298`), `UserComment` (`0x9286`, handling ASCII/UTF-16 8-byte prefix). Guard all offsets against out-of-bounds reads so malformed EXIF never throws.
  - `xmp.ts`: Pure regex/string extraction (no DOMParser dependency so it runs identically in Node/Vitest and browsers) for `DigitalSourceType`, `CreatorTool`, `Software`, `Credit`, `description`, `Caption`. `parsePhotoshopIptc` walks `8BIM` blocks looking for resource ID `0x0404`, then parses `0x1C 0x02 <dataset>` IPTC-IIM records (Caption `120`, By-line `80`, Credit `110`, Source `115`, DigitalSourceType/SpecialInstructions `40`/`201`).
  - `c2pa.ts`: Scans binary payload for JUMBF/C2PA markers (`c2pa`, `jumb`, `c2ma`, `c2cl`, `c2as`) and extracts printable ASCII/UTF-8 tokens near `claim_generator`, `softwareAgent`, and `c2pa.created`/`c2pa.edited`/`trainedAlgorithmicMedia` without needing a full CBOR/ASN.1 verifier.
  - `classifier.ts`: Implements the spec's AI signature list (`openai`, `dall-e`, `chatgpt`, `midjourney`, `stable diffusion`, `automatic1111`, `comfyui`, `adobe firefly`, `firefly`, `imagen`, `google ai`, `made with google ai`, `gemini`, `flux`, `ideogram`, `leonardo`, `runway`, `invokeai`, `novelai`, `recraft`, `bing image creator`, `c2pa`, `trainedAlgorithmicMedia`, `compositeWithTrainedAlgorithmicMedia`, `algorithmicMedia`, `compositeSynthetic`, `ai generated`, `ai-generated`) and PNG AI chunk keywords (`parameters`, `prompt`, `workflow`, `sd-metadata`, `invokeai_metadata`, `dream`, `generation_data`, plus Midjourney/NovelAI keyword combinations).

- [ ] **Step 4: Run tests to verify pass**

  Run: `npx vitest run tests/metadata.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/exif.ts src/core/xmp.ts src/core/c2pa.ts src/core/classifier.ts tests/metadata.test.ts
git commit -m "feat: add EXIF, XMP, IPTC, C2PA decoders and AI metadata classifier"
```

---

### Task 3: Lossless PNG Inspector & Binary Stripper

**Files:**
- Create: `src/core/png.ts`
- Create: `tests/png.test.ts`

**Interfaces:**
- Consumes: `InspectionReport`, `CleanOptions`, `ImageParseError`, `MetadataEntry` (`types.ts`), `digestChunks` (`hash.ts`), `parseExif` (`exif.ts`), `parseXmp` (`xmp.ts`), `parseC2pa` (`c2pa.ts`), classifier functions (`classifier.ts`)
- Produces:
  - `src/core/png.ts`:
    - `export async function inspectPng(bytes: Uint8Array): Promise<InspectionReport>;`
    - `export function stripPng(bytes: Uint8Array, options: CleanOptions): Uint8Array;`

- [ ] **Step 1: Write failing tests in `tests/png.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { inspectPng, stripPng } from '../src/core/png';
import { ImageParseError } from '../src/core/types';
import { buildPngFixture } from './fixtures';

describe('PNG inspector & lossless stripper', () => {
  it('detects caBX C2PA, tEXt ComfyUI prompt, compressed zTXt SD parameters, iTXt XMP, eXIf, tIME, and iCCP', async () => {
    // Build PNG with caBX, tEXt(prompt), zTXt(parameters, zlib-compressed via CompressionStream), iTXt(XML:com.adobe.xmp), tIME, iCCP
    // Assert report.aiCount >= 3, report.hasIccProfile === true, report.iccProfileName === 'Display P3'
  });

  it('strips all metadata losslessly while keeping iCCP when keepIccProfile=true and preserving exact IDAT digest', async () => {
    // Strip with { keepIccProfile: true }
    // Re-inspect cleaned bytes: expect entries.length === 0, hasIccProfile === true, pixelDigest === before.pixelDigest
  });

  it('strips iCCP when keepIccProfile=false', async () => {
    // Strip with { keepIccProfile: false }
    // Re-inspect cleaned bytes: expect entries.length === 0, hasIccProfile === false, pixelDigest === before.pixelDigest
  });

  it('throws ImageParseError CORRUPT_FILE on truncated PNG chunk (Review Focus #5)', async () => {
    const valid = buildPngFixture();
    const truncated = valid.subarray(0, valid.length - 10);
    await expect(inspectPng(truncated)).rejects.toThrow(ImageParseError);
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/png.test.ts`
  Expected: FAIL (missing `src/core/png.ts`).

- [ ] **Step 3: Implement `src/core/png.ts`**

  - Walk chunks from byte 8 until `IEND`; validate chunk length bounds (throw `ImageParseError('CORRUPT_FILE')` if truncated or missing `IHDR`/`IEND`).
  - `inspectPng`: decode `caBX`, `tEXt`, `zTXt` (async inflate via `DecompressionStream('deflate')` with graceful fallback note if corrupt deflate), `iTXt` (raw or inflated; route `XML:com.adobe.xmp` through `parseXmp`), `eXIf`, `tIME`, `iCCP` (record `hasIccProfile` & profile name, do not add to strippable metadata entries). Compute `pixelDigest` over concatenated `IDAT` + `fdAT` payloads.
  - `stripPng`: keep PNG signature + critical chunks (uppercase first letter: bit `0x20 === 0`, covering `IHDR`, `PLTE`, `IDAT`, `IEND` and any unknown critical chunk) + safe visual/APNG ancillary chunks (`tRNS`, `cHRM`, `gAMA`, `sBIT`, `sRGB`, `pHYs`, `bKGD`, `hIST`, `acTL`, `fcTL`, `fdAT`) + `iCCP` iff `options.keepIccProfile`. Copy kept chunks verbatim (`length + type + data + CRC` untouched).

- [ ] **Step 4: Run tests to verify pass**

  Run: `npx vitest run tests/png.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/png.ts tests/png.test.ts
git commit -m "feat: implement lossless PNG metadata inspector and binary stripper"
```

---

### Task 4: Lossless JPEG Inspector & Binary Stripper

**Files:**
- Create: `src/core/jpeg.ts`
- Create: `tests/jpeg.test.ts`

**Interfaces:**
- Consumes: `InspectionReport`, `CleanOptions`, `ImageParseError`, `MetadataEntry` (`types.ts`), `digestChunks` (`hash.ts`), `parseExif`, `parseXmp`, `parsePhotoshopIptc`, `parseC2pa`, classifier functions
- Produces:
  - `src/core/jpeg.ts`:
    - `export function inspectJpeg(bytes: Uint8Array): InspectionReport;`
    - `export function stripJpeg(bytes: Uint8Array, options: CleanOptions): Uint8Array;`

- [ ] **Step 1: Write failing tests in `tests/jpeg.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { inspectJpeg, stripJpeg } from '../src/core/jpeg';
import { buildJpegFixture } from './fixtures';

describe('JPEG inspector & lossless stripper', () => {
  it('detects APP1 EXIF (+ orientationWarning), APP1 XMP, multi-segment APP11 C2PA, APP13 IPTC, COM, and trailing bytes (Review Focus #2)', () => {
    // Build JPEG with:
    // - APP1 EXIF (Orientation=6, Software="Midjourney")
    // - APP1 XMP (trainedAlgorithmicMedia)
    // - Two APP11 segments containing JUMBF/C2PA bytes
    // - APP13 Photoshop IPTC
    // - Two APP2 ICC_PROFILE\0 segments (multi-segment ICC!)
    // - APP14 Adobe marker (must survive stripping!)
    // - COM comment + trailing bytes after EOI
    // Assert orientationWarning === true, only ONE logical C2PA entry with combined byteSize, hasIccProfile === true
  });

  it('handles progressive multi-scan JPEG with 0xFF 0x00 stuffing and RST0-RST7 markers losslessly (Review Focus #3)', () => {
    // Build multi-scan JPEG where scan 1 contains 0xFF 0x00 and 0xFF 0xD0, scan 2 contains 0xFF 0xD7, plus trailing garbage after EOI
    // Strip with { keepIccProfile: true }
    // Re-inspect cleaned bytes: expect entries.length === 0, pixelDigest === before.pixelDigest, trailing bytes removed
  });

  it('preserves ALL multi-segment APP2 ICC_PROFILE chunks and APP14 Adobe when keepIccProfile=true, strips ICC when false (Review Focus #2)', () => {
    // Verify multi-segment APP2 ICC survives in order when keepIccProfile=true, removed when false; APP14 preserved in both cases
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/jpeg.test.ts`
  Expected: FAIL (missing `src/core/jpeg.ts`).

- [ ] **Step 3: Implement `src/core/jpeg.ts`**

  - Walk JPEG markers starting at `0xFFD8` (`SOI`). Handle fill bytes (`0xFF 0xFF...`).
  - For `SOS` (`0xFFDA`): read header length, then scan entropy data byte-by-byte until a real marker (`0xFF` followed by byte not `0x00`, not `0xFF`, and not `0xD0..0xD7`). Record the entropy slice for `pixelDigest` and keep the entire `SOS` header + entropy data verbatim. Continue loop (handles progressive multi-scan JPEGs with `DHT`/`DRI`/`SOS` between scans) until `EOI` (`0xFFD9`).
  - Record any non-empty bytes remaining after `EOI` as a `trailing` metadata entry during inspection and omit them during stripping.
  - Aggregate all C2PA-bearing `APP11` (`0xFFEB`) segments into one combined buffer for `parseC2pa()` so multi-segment C2PA manifests appear as a single logical finding with combined byte size.
  - Keep verbatim on strip: `SOI`, `APP0` (`0xFFE0`), `APP2` (`0xFFE2`) starting with `ICC_PROFILE\0` iff `options.keepIccProfile`, `APP14` (`0xFFEE`), `DQT`, `DHT`, `DRI`, `SOF*`, `DAC`, `SOS` + entropy scan data, `EOI`. Strip `APP1`, non-ICC `APP2`, `APP3–APP13`, `APP15`, `COM`, and trailing post-`EOI` bytes.

- [ ] **Step 4: Run tests to verify pass**

  Run: `npx vitest run tests/jpeg.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/jpeg.ts tests/jpeg.test.ts
git commit -m "feat: implement lossless JPEG metadata inspector and binary stripper"
```

---

### Task 5: Lossless WebP Inspector & Binary Stripper

**Files:**
- Create: `src/core/webp.ts`
- Create: `tests/webp.test.ts`

**Interfaces:**
- Consumes: `InspectionReport`, `CleanOptions`, `ImageParseError` (`types.ts`), `digestChunks` (`hash.ts`), `parseExif`, `parseXmp`, `parseC2pa`, classifier functions
- Produces:
  - `src/core/webp.ts`:
    - `export function inspectWebp(bytes: Uint8Array): InspectionReport;`
    - `export function stripWebp(bytes: Uint8Array, options: CleanOptions): Uint8Array;`

- [ ] **Step 1: Write failing tests in `tests/webp.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { inspectWebp, stripWebp } from '../src/core/webp';
import { buildWebpFixture } from './fixtures';

describe('WebP inspector & lossless stripper', () => {
  it('inspects EXIF (with or without Exif\\0\\0 prefix), XMP , C2PA, and odd-length chunks (Review Focus #4)', () => {
    // Build VP8X WebP with odd-length XMP chunk (requires RIFF 1-byte pad), EXIF chunk, C2PA chunk, and ICCP chunk
    // Assert aiCount >= 2, hasIccProfile === true
  });

  it('updates VP8X flags (clears EXIF/XMP bits, keeps ICC bit when keepIccProfile=true) and recomputes RIFF size (Review Focus #4)', () => {
    // Strip with { keepIccProfile: true }
    // Assert output RIFF header uint32LE size === output.length - 8
    // Assert VP8X flags byte has bit 0x08 (EXIF) === 0, bit 0x04 (XMP) === 0, bit 0x20 (ICC) === 0x20
    // Re-inspect: entries.length === 0, hasIccProfile === true, pixelDigest unchanged
  });

  it('omits VP8X when all flags become 0 on a simple single-frame bitstream and keepIccProfile=false (Review Focus #4)', () => {
    // Build VP8X WebP with only VP8L + EXIF + XMP + ICCP (no ALPH/ANIM)
    // Strip with { keepIccProfile: false }
    // Assert output starts directly with RIFF...WEBPVP8L (VP8X omitted) and pixelDigest unchanged
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/webp.test.ts`
  Expected: FAIL (missing `src/core/webp.ts`).

- [ ] **Step 3: Implement `src/core/webp.ts`**

  - Validate `RIFF` + `WEBP` header and chunk bounds (respecting RIFF 2-byte alignment: `nextOffset = payloadEnd + (chunkSize & 1)`).
  - `inspectWebp`: parse `EXIF` (strip optional 6-byte `Exif\0\0` prefix before `parseExif`), `XMP `, `C2PA`, and record `ICCP` presence. Compute `pixelDigest` over `VP8 `, `VP8L`, `ALPH`, `ANMF` payloads.
  - `stripWebp`: keep `VP8 `, `VP8L`, `ALPH`, `ANIM`, `ANMF`, plus `ICCP` iff `options.keepIccProfile`. If `VP8X` exists, clone its 10-byte payload, clear `0x08` (EXIF) and `0x04` (XMP), clear `0x20` (ICC) if `!options.keepIccProfile`; if resulting flags byte is `0` and kept non-VP8X chunks consist solely of a single `VP8 ` or `VP8L`, omit `VP8X`. Pad any odd kept chunk with a single `0x00` byte and write accurate uint32LE RIFF size (`totalLength - 8`).

- [ ] **Step 4: Run tests to verify pass**

  Run: `npx vitest run tests/webp.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/webp.ts tests/webp.test.ts
git commit -m "feat: implement lossless WebP metadata inspector and binary stripper"
```

---

### Task 6: Unified Engine Facade & Store-Only ZIP Builder

**Files:**
- Create: `src/core/engine.ts`
- Create: `src/core/zip.ts`
- Create: `tests/engine.test.ts`
- Create: `tests/zip.test.ts`

**Interfaces:**
- Consumes: `detectFormat`, `formatToExtension` (`detect.ts`), `inspectPng`/`stripPng` (`png.ts`), `inspectJpeg`/`stripJpeg` (`jpeg.ts`), `inspectWebp`/`stripWebp` (`webp.ts`), `crc32` (`hash.ts`), `CleanOptions`, `CleanResult`, `InspectionReport`, `ImageParseError` (`types.ts`)
- Produces:
  - `src/core/engine.ts`:
    - `export function buildCleanFileName(originalName: string, format: ImageFormat): string;`
    - `export async function inspectImage(bytes: Uint8Array): Promise<InspectionReport>;`
    - `export async function cleanImage(bytes: Uint8Array, options: CleanOptions, originalName?: string): Promise<CleanResult>;`
  - `src/core/zip.ts`:
    - `export interface ZipEntryInput { name: string; data: Uint8Array; }`
    - `export function buildZip(entries: ZipEntryInput[]): Uint8Array;`

- [ ] **Step 1: Write failing tests in `tests/engine.test.ts` and `tests/zip.test.ts`**

```ts
// tests/engine.test.ts
import { describe, it, expect } from 'vitest';
import { inspectImage, cleanImage, buildCleanFileName } from '../src/core/engine';
import { ImageParseError } from '../src/core/types';
import { buildPngFixture, buildJpegFixture, buildWebpFixture } from './fixtures';

describe('unified engine', () => {
  it('cleans PNG, JPEG, WebP end-to-end with verified 0 metadata and pixelDigestMatched=true', async () => {
    // Run cleanImage on each format fixture with AI metadata
    // Assert result.before.aiCount > 0, result.after.entries.length === 0, result.pixelDigestMatched === true
  });

  it('uses true detected format extension for misnamed files and avoids -clean-clean (Review Focus #1)', async () => {
    const webpBytes = buildWebpFixture({ vp8xFlags: 0x04 });
    const res = await cleanImage(webpBytes, { keepIccProfile: true }, 'generated.png');
    expect(res.format).toBe('webp');
    expect(res.outputFileName).toBe('generated-clean.webp');
    expect(buildCleanFileName('photo-clean.jpeg', 'jpeg')).toBe('photo-clean.jpg');
  });

  it('rejects empty and unsupported files with structured ImageParseError codes (Review Focus #5)', async () => {
    await expect(inspectImage(new Uint8Array())).rejects.toMatchObject({ code: 'EMPTY_FILE' });
    await expect(inspectImage(new TextEncoder().encode('not an image'))).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });
});

// tests/zip.test.ts
import { describe, it, expect } from 'vitest';
import { buildZip } from '../src/core/zip';

describe('STORE-only ZIP builder', () => {
  it('writes valid Local File Headers, Central Directory, EOCD, CRC-32, and deduplicates names', () => {
    const zip = buildZip([
      { name: 'img-clean.png', data: new Uint8Array([1, 2, 3, 4]) },
      { name: 'img-clean.png', data: new Uint8Array([5, 6, 7]) },
    ]);
    // Verify PK\x03\x04 local header signatures, PK\x01\x02 central dir, PK\x05\x06 EOCD with entry count === 2
    // Verify deduplicated second filename "img-clean (2).png" appears in headers
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/engine.test.ts tests/zip.test.ts`
  Expected: FAIL (missing `engine.ts` and `zip.ts`).

- [ ] **Step 3: Implement `src/core/engine.ts` and `src/core/zip.ts`**

  - `engine.ts`: `inspectImage` checks `bytes.length === 0` (`EMPTY_FILE`), detects magic bytes (`UNSUPPORTED_FORMAT`), dispatches to format inspector. `cleanImage` inspects before, strips, re-inspects `output`, asserts `before.pixelDigest === after.pixelDigest` (`pixelDigestMatched`), computes `bytesRemoved = before.fileSize - output.length`, and builds `outputFileName` via `buildCleanFileName`.
  - `zip.ts`: Pure STORE-only (`compressionMethod = 0`) ZIP encoder with UTF-8 flag (`0x0800`), DOS timestamp, IEEE CRC-32 via `crc32()`, and case-insensitive filename deduplication (`stem (2).ext`, `stem (3).ext`).

- [ ] **Step 4: Run tests to verify pass**

  Run: `npx vitest run tests/engine.test.ts tests/zip.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/engine.ts src/core/zip.ts tests/engine.test.ts tests/zip.test.ts
git commit -m "feat: add unified inspect/clean engine and zero-dependency STORE ZIP builder"
```

---

### Task 7: Inspector + Cleaner UI, Batch State & End-to-End Verification

**Files:**
- Create: `src/ui/state.ts`
- Create: `src/ui/app.ts`
- Create: `src/ui/styles.css`
- Create: `src/main.ts`
- Modify: `index.html`
- Create: `tests/state.test.ts`

**Interfaces:**
- Consumes: `inspectImage`, `cleanImage`, `buildCleanFileName` (`src/core/engine.ts`), `buildZip` (`src/core/zip.ts`), `formatToMime` (`src/core/detect.ts`), `CleanOptions`, `CleanResult`, `InspectionReport`, `ImageParseError` (`src/core/types.ts`)
- Produces:
  - `src/ui/state.ts`:
    - `export type FileItemStatus = 'inspecting' | 'ready' | 'cleaning' | 'cleaned' | 'error';`
    - `export interface FileItem { id: string; fileName: string; bytes: Uint8Array; previewUrl: string | null; status: FileItemStatus; report: InspectionReport | null; cleanResult: CleanResult | null; errorMessage: string | null; detailsOpen: boolean; }`
    - `export interface AppSettings { keepIccProfile: boolean; autoClean: boolean; }`
    - `export class AppStore { addFiles(files: File[]): Promise<void>; addEntries(entries: Array<{ name: string; bytes: Uint8Array }>): Promise<void>; cleanItem(id: string): Promise<CleanResult | null>; cleanAll(): Promise<void>; removeItem(id: string): void; clearAll(): void; setKeepIccProfile(value: boolean): Promise<void>; setAutoClean(value: boolean): Promise<void>; toggleDetails(id: string): void; getItems(): readonly FileItem[]; getSettings(): AppSettings; subscribe(listener: () => void): () => void; }`
  - `src/ui/app.ts`:
    - `export function mountApp(root: HTMLElement): void;`

- [ ] **Step 1: Write failing tests in `tests/state.test.ts`**

```ts
import { describe, it, expect, vi } from 'vitest';
import { AppStore } from '../src/ui/state';
import { buildPngFixture } from './fixtures';

describe('AppStore batch state & lifecycle', () => {
  it('isolates corrupt files from valid files in the same batch (Review Focus #5)', async () => {
    const revoke = vi.fn();
    const store = new AppStore({ createObjectUrl: () => 'blob:mock', revokeObjectUrl: revoke });
    await store.addEntries([
      { name: 'bad.png', bytes: new Uint8Array([0, 1, 2]) },
      { name: 'good.png', bytes: buildPngFixture() },
    ]);
    const items = store.getItems();
    expect(items[0].status).toBe('error');
    expect(items[1].status).toBe('ready');
  });

  it('invalidates cleaned results when keepIccProfile toggles and auto-cleans when autoClean=true', async () => {
    const store = new AppStore({ createObjectUrl: () => 'blob:mock', revokeObjectUrl: vi.fn() });
    await store.addEntries([{ name: 'a.png', bytes: buildPngFixture() }]);
    await store.cleanItem(store.getItems()[0].id);
    expect(store.getItems()[0].status).toBe('cleaned');

    await store.setKeepIccProfile(false);
    expect(store.getItems()[0].status).toBe('ready');
    expect(store.getItems()[0].cleanResult).toBeNull();

    await store.setAutoClean(true);
    expect(store.getItems()[0].status).toBe('cleaned');
  });

  it('revokes object URLs on removeItem and clearAll', async () => {
    const revoke = vi.fn();
    let idx = 0;
    const store = new AppStore({ createObjectUrl: () => `blob:mock-${++idx}`, revokeObjectUrl: revoke });
    await store.addEntries([
      { name: '1.png', bytes: buildPngFixture() },
      { name: '2.png', bytes: buildPngFixture() },
    ]);
    store.removeItem(store.getItems()[0].id);
    expect(revoke).toHaveBeenCalledWith('blob:mock-1');
    store.clearAll();
    expect(revoke).toHaveBeenCalledWith('blob:mock-2');
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

  Run: `npx vitest run tests/state.test.ts`
  Expected: FAIL (missing `src/ui/state.ts`).

- [ ] **Step 3: Implement `src/ui/state.ts`, `src/ui/app.ts`, `src/ui/styles.css`, `src/main.ts`, and update `index.html`**

  - `state.ts`: Injectable URL lifecycle hooks (defaulting to `URL.createObjectURL` / `URL.revokeObjectURL`), per-file error isolation, setting toggles (`keepIccProfile: true`, `autoClean: false`), re-clean/invalidation when `keepIccProfile` changes, event-loop yielding between files in large batches.
  - `app.ts`: Clean semantic DOM rendering (escape all metadata text safely via `textContent` - never `innerHTML` with untrusted metadata strings!), drag-and-drop on dropzone + full-window drag overlay, file input picker (`accept="image/png,image/jpeg,image/webp"`), `window` `paste` listener for clipboard images, per-card Inspector + Cleaner view (thumbnail, dimensions, size, AI Traces badges, Other Metadata badges, ICC preserved pill, EXIF orientation warning banner, collapsible metadata inspector drawer with copy-to-clipboard button, 1-click **Clean & Download** + post-clean verified `0 metadata remaining` + byte delta + `Pixel data 100% identical`), batch bar (**Clean All**, **Download All (.zip)**, **Clear All**), and concise footer note explaining lossless metadata removal vs invisible pixel watermarks (SynthID).
  - `styles.css`: Crisp, restrained, fast-loading visual design (light/dark-aware or clean studio-tool aesthetic, responsive desktop & mobile, accessible focus rings & contrast, no external font requests required).
  - `index.html`: Proper page title, meta description, inline SVG favicon.

- [ ] **Step 4: Run full test suite & verify production build + bundle size**

  - Run: `npm test` -> Expected: ALL tests pass.
  - Run: `npm run build` -> Expected: zero TypeScript/Vite errors; inspect Vite output confirming total gzipped JS + CSS `< 35 KB`.

- [ ] **Step 5: Browser smoke test**

  - Start Vite dev/preview server, test in real browser (drop/upload PNG with AI metadata + JPEG + WebP, inspect drawer, verify Clean & Download, toggles, and ZIP download) with zero console errors.

- [ ] **Step 6: Commit**

```bash
git add index.html src/main.ts src/ui/ tests/state.test.ts
git commit -m "feat: build Inspector + Cleaner UI and verify end-to-end"
```
