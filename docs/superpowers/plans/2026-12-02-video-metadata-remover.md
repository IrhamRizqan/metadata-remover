# AI Video Metadata Remover (MP4 & MOV) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or superpowers:subagent-driven-development) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend PurePixel with fast, lightweight, 100% client-side lossless MP4 & MOV metadata inspection and removal using zero-copy `Blob.slice()` I/O, exact `stco`/`co64` offset relocation, fragmented MP4 safe fallback, streaming `Blob`-backed ZIP packaging, and unified image + video UI.

**Architecture:** Add a `ByteSource` random-access abstraction (`src/core/source.ts`) so image and video pipelines share one unified media engine while keeping large video `mdat` payloads out of JS heap. Implement a zero-dependency ISOBMFF parser and lossless stripper (`src/core/mp4.ts`) reusing existing `parseC2pa`, `parseXmp`, and `classifier.ts`, add `buildZipBlob` with a 4 GiB guard (`src/core/zip.ts`), and upgrade `AppStore` + UI (`src/ui/`) to handle mixed image/video batches seamlessly.

**Tech Stack:** TypeScript 5, Vite 6, Vitest 3, Vanilla HTML/CSS/DOM, native `Blob`/`Uint8Array`/`DataView`. Zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-02-video-metadata-remover-design.md`

## Global Constraints

- Zero runtime dependencies (`dependencies: {}`).
- Total production bundle size `< 30 KB` gzipped (hard ceiling `< 35 KB`).
- 100% lossless media preservation: never re-encode video/audio streams (`mdat`) or image pixels.
- Zero-copy `Blob.slice()` I/O: never call `file.arrayBuffer()` on full video files.
- Strict `ftyp` video brand filtering: reject non-video ISOBMFF containers (`heic`, `avif`, `avis`, `M4A `, `jp2 `, `crx `) as `UNSUPPORTED_FORMAT`.
- Existing 32 image/state/ZIP tests must remain 100% green (`cleanImage` & `buildZip` contracts preserved).
- `buildZipBlob` must enforce the 32-bit ZIP `< 4 GiB` & `<= 65,535` entry guard with a clear UI error rather than silently overflowing.
- Toggling `Keep ICC color profile` must NOT invalidate already-cleaned video items.

## Review Focus

1. **Non-video ISOBMFF `ftyp` files (HEIC, AVIF, animated AVIF `avis`, M4A, JP2)** - must return `null` from `detectFormat` (`UNSUPPORTED_FORMAT`) even when listing `isom`/`mif1` in compatible brands, never misparsed as MP4 or corrupting `avis`. *(Pinned in Task 1)*
2. **`moov`-first (fast-start) MP4 with `stco` AND 64-bit `co64` chunk offsets** - stripping `uuid`/`udta`/`meta` before `mdat` shrinks `moov` and shifts `mdat` earlier; every `stco`/`co64` offset must be relocated by the exact negative byte delta so every offset still points to the exact same payload bytes inside `mdat`. *(Pinned in Task 3)*
3. **QuickTime `.mov` non-FullBox `meta` + `mdta` `keys`/`ilst` + ComfyUI JSON in `©cmt`** - `.mov` files often omit the 4-byte version/flags header inside `meta` and store AI tool tags under `mdta` `keys` (`com.apple.quicktime.software`, `com.openai.sora`) or raw workflow JSON in `©cmt`. *(Pinned in Task 2 & Task 3)*
4. **Fragmented MP4 (`moof` + `mdat`) with pre-fragment and post-fragment metadata** - pre-fragment stripped boxes must become same-size zero-filled `free` boxes (0 byte shift on `moof`/`mdat`), while post-fragment metadata & trailing bytes are removed cleanly; re-inspection proves `0 metadata remaining` and identical `mdat` digest. *(Pinned in Task 3)*
5. **Mixed image + video batches, ICC toggle isolation, and 4 GiB ZIP guard** - toggling `Keep ICC color profile` invalidates cleaned images only (not cleaned videos), unreadable/folder `File` entries isolate cleanly via lazy `BlobByteSource` reads, and exceeding 4 GiB in `buildZipBlob` rejects cleanly without overflowing uint32. *(Pinned in Task 4 & Task 5)*

---

### Task 1: `ByteSource` Abstraction, Streaming Hashing & Video Format Detection

**Files:**
- Create: `src/core/source.ts`
- Modify: `src/core/types.ts`
- Modify: `src/core/hash.ts`
- Modify: `src/core/detect.ts`
- Modify: `tests/fixtures.ts`
- Modify: `tests/detect.test.ts`

**Interfaces:**
- Consumes: `ImageFormat`, `ImageDimensions` (`types.ts`), `crc32` (`hash.ts`)
- Produces:
  - `src/core/types.ts`: adds `VideoFormat = 'mp4' | 'mov'`, `MediaFormat = ImageFormat | VideoFormat`, `MediaKind = 'image' | 'video'`, `mediaKind` & optional `durationSeconds` on `InspectionReport`, `mediaKind` & `outputBlob: Blob` on `CleanResult` (`output: Uint8Array` retained for image callers, optional/populated for memory callers).
  - `src/core/source.ts`:
    - `export interface ByteSource { readonly size: number; sliceBytes(start: number, end: number): Promise<Uint8Array>; toBlobPart(start: number, end: number): Blob | Uint8Array; }`
    - `export class MemoryByteSource implements ByteSource`
    - `export class BlobByteSource implements ByteSource`
    - `export function toByteSource(input: ByteSource | Uint8Array | Blob): ByteSource;`
  - `src/core/hash.ts`:
    - `export function crc32Update(crc: number, data: Uint8Array, start?: number, length?: number): number;`
    - `export function digestByteRanges(source: ByteSource, ranges: Array<{ start: number; end: number }>): Promise<string>;`
  - `src/core/detect.ts`:
    - `export function isVideoFormat(format: MediaFormat): format is VideoFormat;`
    - `export function detectFormat(bytes: Uint8Array): MediaFormat | null;` (strict MP4/MOV brand allowlist + non-video ISOBMFF denylist)
    - `export function formatToExtension(format: MediaFormat): 'png' | 'jpg' | 'webp' | 'mp4' | 'mov';`
    - `export function formatToMime(format: MediaFormat): 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/quicktime';`
  - `tests/fixtures.ts`: adds `makeIsoBox`, `makeFullBox`, `buildMp4Fixture` (supporting `moovFirst`, `movBrand`, `useCo64`, `fragmented`, `c2pa`, `xmp`, `udtaAtoms`, `mdtaKeys`, `trakUdta`, `trailingBytes`, `width`, `height`, `durationSec`).

- [ ] **Step 1: Write failing tests in `tests/detect.test.ts`**
  - Assert `detectFormat` identifies `'mp4'` (`isom`/`mp42`) and `'mov'` (`qt  `), and returns `null` for `heic`, `avif`, `avis` (animated AVIF even with `isom` compatible brand), `M4A `, `jp2 `, and `crx ` (Review Focus #1).
  - Assert `MemoryByteSource` and `BlobByteSource` produce identical `digestByteRanges` outputs and `crc32Update` streamed across chunks matches `crc32`.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `npx vitest run tests/detect.test.ts` → FAIL.
- [ ] **Step 3: Implement `src/core/source.ts` and update `src/core/types.ts`, `src/core/hash.ts`, `src/core/detect.ts`, `tests/fixtures.ts`**
- [ ] **Step 4: Run full test suite to verify GREEN**
  - Run: `npm test` → PASS (all existing + new tests pass).
- [ ] **Step 5: Commit**
  - `git commit -m "feat: add ByteSource abstraction, streaming digest/CRC32, and strict MP4/MOV detection"`

---

### Task 2: Video AI Classifier Extensions (`src/core/classifier.ts`)

**Files:**
- Modify: `src/core/classifier.ts`
- Modify: `tests/metadata.test.ts`

**Interfaces:**
- Consumes: `MetadataEntry` (`types.ts`), existing `isAiSignature`
- Produces:
  - `export function classifyVideoTag(key: string, value: string, source: string, byteSize: number): MetadataEntry;`
  - Extended `AI_SIGNATURE_PATTERNS` covering Sora, Veo, Kling, Luma, Pika, Hailuo, Minimax, Wan, Hunyuan, Gen-2/3/4, Krea, Vidu, Seedance, VideoHelperSuite.

- [ ] **Step 1: Write failing tests in `tests/metadata.test.ts`**
  - Assert `classifyVideoTag` marks Sora/Veo/Kling/Runway/Luma software tags, ComfyUI JSON in `©cmt`, and `DigitalSourceType="trainedAlgorithmicMedia"` as `category: 'ai'`, while generic `©too: "Lavf60.16.100"` or `©nam: "Vacation Clip"` classifies as `category: 'other'`.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `npx vitest run tests/metadata.test.ts` → FAIL.
- [ ] **Step 3: Implement `classifyVideoTag` and video AI patterns in `src/core/classifier.ts`**
- [ ] **Step 4: Run full test suite to verify GREEN**
  - Run: `npm test` → PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat: extend AI metadata classifier for video generators and QuickTime tags"`

---

### Task 3: Lossless MP4 & MOV Inspector & Binary Stripper (`src/core/mp4.ts`)

**Files:**
- Create: `src/core/mp4.ts`
- Create: `tests/mp4.test.ts`

**Interfaces:**
- Consumes: `ByteSource` (`source.ts`), `InspectionReport`, `ImageParseError`, `MetadataEntry`, `VideoFormat` (`types.ts`), `digestByteRanges` (`hash.ts`), `parseC2pa` (`c2pa.ts`), `parseXmp` (`xmp.ts`), `classifyXmpResult`, `classifyVideoTag`, `createC2paEntry`, `isAiSignature` (`classifier.ts`)
- Produces:
  - `src/core/mp4.ts`:
    - `export async function inspectMp4(source: ByteSource, format: VideoFormat): Promise<InspectionReport>;`
    - `export async function stripMp4(source: ByteSource, format: VideoFormat): Promise<Blob>;`

- [ ] **Step 1: Write failing tests in `tests/mp4.test.ts`**
  - Test 1 (`moov`-first fast-start MP4 with `stco`, Review Focus #2): detects C2PA UUID (`d8fec3d6-...`), XMP UUID (`be7acfcb-...` with `trainedAlgorithmicMedia`), `moov/udta/meta/ilst` (`©too`, `©cmt` ComfyUI JSON), `moov/meta` (`keys`/`ilst` `mdta` tags), `trak/udta`, trailing post-box bytes, `mvhd` duration, and `tkhd` dimensions; strips all metadata, shrinks file size, verifies every `stco` chunk offset in output still points to the exact original `mdat` bytes, and re-inspects to `0` entries + identical `pixelDigest`.
  - Test 2 (64-bit `co64` MP4, Review Focus #2): verifies `co64` 64-bit offsets relocate accurately by exact `mdat` delta and point to original payload bytes.
  - Test 3 (QuickTime `.mov` with `mdat`-first + non-FullBox `meta` + `mdta` `keys`/`ilst`, Review Focus #3): detects `mov` format, decodes QuickTime `mdta` keys without 4-byte version/flags header, strips cleanly with `0` entries remaining and `mdat` unchanged.
  - Test 4 (Fragmented MP4 with `moof` + pre-fragment `uuid` C2PA + `moov/udta` + post-fragment `uuid` XMP + trailing bytes, Review Focus #4): replaces pre-fragment & `moov` stripped boxes with same-size zero-filled `free` boxes so `moof` and `mdat` start offsets do NOT shift by a single byte, removes post-fragment metadata & trailing bytes, and re-inspects to `0` entries + identical `pixelDigest`.
  - Test 5 (Corrupt/truncated MP4): missing `moov`, missing `mdat`, or invalid box size throws `ImageParseError('CORRUPT_FILE')`.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `npx vitest run tests/mp4.test.ts` → FAIL.
- [ ] **Step 3: Implement `src/core/mp4.ts`**
  - Implement top-level box scanner reading only box headers via `source.sliceBytes` (skipping `mdat` body).
  - Parse `mvhd` duration and video `trak` (`hdlr === 'vide'`) `tkhd` dimensions.
  - Inspect `uuid` (C2PA + XMP + unknown), `udta`, `meta` (both FullBox and QuickTime non-FullBox, `keys` + `ilst` + `----` freeform + legacy `©*` text), and trailing bytes.
  - Implement `stripMp4`: non-fragmented mode rebuilds `moov` excluding `udta`/`meta`/`uuid`/`free`/`skip` at `moov` & `trak` levels, relocates `stco`/`co64` offsets via per-`mdat` delta mapping, and assembles zero-copy `Blob` parts; fragmented mode (`moof`/`sidx`/`mfra`) overwrites stripped pre-fragment & `moov` boxes in-place with same-size zero-filled `free` boxes and drops post-fragment metadata & trailing bytes.
- [ ] **Step 4: Run full test suite to verify GREEN**
  - Run: `npm test` → PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat: implement lossless MP4/MOV ISOBMFF inspector and stripper with stco/co64 relocation"`

---

### Task 4: Unified Media Engine & Streaming `Blob` ZIP Builder

**Files:**
- Modify: `src/core/engine.ts`
- Modify: `src/core/zip.ts`
- Modify: `src/core/png.ts`, `src/core/jpeg.ts`, `src/core/webp.ts` (add `mediaKind: 'image'`)
- Modify: `tests/engine.test.ts`
- Modify: `tests/zip.test.ts`

**Interfaces:**
- Consumes: `ByteSource`, `toByteSource`, `BlobByteSource`, `MemoryByteSource` (`source.ts`), `inspectMp4`/`stripMp4` (`mp4.ts`), `crc32Update` (`hash.ts`)
- Produces:
  - `src/core/engine.ts`:
    - `export async function inspectMedia(input: ByteSource | Uint8Array | Blob): Promise<InspectionReport>;`
    - `export async function cleanMedia(input: ByteSource | Uint8Array | Blob, options: CleanOptions, originalName?: string): Promise<CleanResult>;`
    - Existing `inspectImage` & `cleanImage` retained as thin delegates preserving exact signatures.
  - `src/core/zip.ts`:
    - `export interface ZipBlobEntryInput { name: string; data: Blob | Uint8Array; }`
    - `export async function buildZipBlob(entries: ZipBlobEntryInput[], maxArchiveBytes?: number): Promise<Blob>;` (default `maxArchiveBytes = 0xffffffff`; streams CRC-32 in 4 MB chunks; rejects cleanly if entry or total size exceeds limit).

- [ ] **Step 1: Write failing tests in `tests/engine.test.ts` and `tests/zip.test.ts`**
  - `engine.test.ts`: end-to-end `cleanMedia` on MP4 and MOV (`BlobByteSource` and `MemoryByteSource`), misnamed `clip.png` containing MP4 magic bytes outputs `clip-clean.mp4`, and HEIC/AVIF `ftyp` files fail with `UNSUPPORTED_FORMAT`.
  - `zip.test.ts`: `buildZipBlob` packs mixed `Uint8Array` + `Blob` entries into a valid ZIP matching `buildZip` CRC-32/structure, and throws a clear error when exceeding the 4 GiB limit (tested via `maxArchiveBytes` override so the test is instant; Review Focus #5).
- [ ] **Step 2: Run tests to verify RED**
  - Run: `npx vitest run tests/engine.test.ts tests/zip.test.ts` → FAIL.
- [ ] **Step 3: Implement `inspectMedia`/`cleanMedia` in `engine.ts`, `mediaKind: 'image'` in image inspectors, and `buildZipBlob` in `zip.ts`**
- [ ] **Step 4: Run full test suite to verify GREEN**
  - Run: `npm test` → PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat: unify media inspect/clean engine and add streaming Blob ZIP builder"`

---

### Task 5: Unified Image + Video UI, Batch State & End-to-End Build Verification

**Files:**
- Modify: `src/ui/state.ts`
- Modify: `src/ui/app.ts`
- Modify: `src/ui/styles.css`
- Modify: `index.html`
- Modify: `tests/state.test.ts`

**Interfaces:**
- Consumes: `inspectMedia`, `cleanMedia` (`engine.ts`), `BlobByteSource`, `MemoryByteSource`, `ByteSource` (`source.ts`), `buildZipBlob` (`zip.ts`), `formatToMime` (`detect.ts`)
- Produces:
  - Updated `FileItem` storing `source: ByteSource` (no full `file.arrayBuffer()` upfront on video drop), `addFiles` wrapping `File` lazily via `BlobByteSource`.
  - Unified UI supporting PNG, JPEG, WebP, MP4, MOV with `<video>` thumbnail preview, duration formatting (`0:08`), `"Media streams 100% identical"` proof line, streaming `.zip` download with 4 GiB error notice, and honest image + video watermark disclaimer.

- [ ] **Step 1: Write failing tests in `tests/state.test.ts`**
  - Mixed batch with PNG + MP4 + unreadable folder-like `File` succeeds for PNG & MP4 while isolating the folder as `'error'`.
  - Toggling `setKeepIccProfile(false)` resets cleaned PNG to `'ready'` while keeping cleaned MP4 in `'cleaned'` status untouched (Review Focus #5).
- [ ] **Step 2: Run tests to verify RED**
  - Run: `npx vitest run tests/state.test.ts` → FAIL.
- [ ] **Step 3: Update `src/ui/state.ts`, `src/ui/app.ts`, `src/ui/styles.css`, and `index.html`**
- [ ] **Step 4: Run full test suite and production build + verify bundle budget (`< 30 KB` gzip)**
  - Run: `npm test` → PASS.
  - Run: `npm run build` → exit 0, confirm total gzipped JS + CSS + HTML `< 30 KB`.
- [ ] **Step 5: Commit**
  - `git commit -m "feat: add unified MP4/MOV video inspector and cleaner UI"`
