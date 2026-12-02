# AI Video Metadata Remover (MP4 & MOV) - Design Document

**Date:** 2026-12-02  
**Project Directory:** `C:\Users\irham\Documents\Portofolio\ai-metadata-remover`  
**Status:** Approved  
**Builds On:** `docs/superpowers/specs/2026-12-02-ai-metadata-cleaner-design.md` (PurePixel v1 - PNG, JPEG, WebP)

---

## 1. Intent & Why

PurePixel v1 inspects and losslessly strips AI-generation metadata from images (PNG, JPEG, WebP). Users generating AI videos (OpenAI Sora, Google Veo, Adobe Firefly Video, Runway, Kling, Luma, Pika, Hailuo, ComfyUI/Wan/Hunyuan) face the same problem: platforms and detectors read embedded container metadata - especially **C2PA Content Credentials**, **XMP / IPTC `DigitalSourceType`**, and **QuickTime/MP4 `udta`/`meta` tags** (encoder strings, ComfyUI workflow JSON, generator keys) - to flag videos as AI-generated.

This feature extends PurePixel with **lossless, zero-dependency, 100% client-side MP4 & MOV metadata inspection and removal** in the same unified dropzone, without shipping `ffmpeg.wasm` (~30 MB) and without re-encoding video or audio streams.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **100% Lossless Media Preservation:** Never decode or re-encode video/audio streams (`mdat`). Media payload bytes remain bit-for-bit identical.
- **Format Coverage (Video v1):** **MP4** and **MOV** (ISO Base Media File Format / ISOBMFF), detected via binary `ftyp` magic bytes (distinguishing `qt  ` brand as `mov`, other ISO brands as `mp4`).
- **Fast & Memory-Safe on Large Clips:** Use random-access `Blob.slice()` reading and zero-copy `Blob` part assembly so inspecting and cleaning 50–300 MB AI video clips only loads metadata/header boxes into JS memory - never duplicating `mdat` in JS heap.
- **Zero Runtime Dependencies & Tiny Footprint:** Pure TypeScript ISOBMFF parser/rebuilder keeping `dependencies: {}` and total app bundle `< 30 KB` gzipped (well under PurePixel's 35 KB ceiling).
- **AI-Aware Video Inspection:** Detect and classify **AI Traces** vs **Other Metadata**, reusing existing `parseC2pa`, `parseXmp`, and `classifier.ts` (extended with video AI generator signatures: Sora, Veo, Kling, Luma, Pika, Hailuo, Minimax, Wan, Hunyuan, Runway, Firefly, ComfyUI).
- **Playback-Safe Offset Relocation:**
  - For standard MP4/MOV (`moov` + `mdat`): fully remove metadata boxes (`udta`, `meta`, `uuid`, `free`/`skip`, trailing bytes), rebuild `moov`/`trak` container lengths, and relocate every `stco`/`co64` chunk offset accurately so files genuinely shrink and play cleanly everywhere.
  - For fragmented MP4 (`moof` boxes present): automatically fall back to in-place zero-filled `free` box replacement for stripped boxes before/between fragments so `sidx`/`tfhd`/`mfra` fragment offsets can never break.
- **Unified Inspector + Cleaner UX:** Drop images and videos together into the same dropzone; video cards show format, resolution, duration, size, detected AI traces, expandable metadata drawer, 1-click **Clean & Download**, verified post-clean proof (`0 metadata remaining` + `Media streams 100% identical`), and batch `.zip` support via streaming `Blob`-backed ZIP assembly.

### Non-Goals
- No WebM, MKV, AVI, or GIF video support in this release (architecture remains modular for future containers).
- No visible watermark removal (corner logos from Sora/Kling/Runway) and no invisible pixel/audio watermark removal (e.g., Google SynthID Video). The UI footer must state this honestly.
- No codec-bitstream SEI NAL rewriting inside `mdat` (e.g., H.264/HEVC `x264` SEI strings). Only container-level metadata boxes are modified so `mdat` stays 100% untouched.
- No video transcoding, trimming, or compression.

### Anti-Goals
- Loading an entire 200 MB video into a contiguous `Uint8Array` via `file.arrayBuffer()` during inspection or cleaning.
- Using `ffmpeg.wasm`, `mp4box.js`, or any heavy third-party runtime dependency.
- Shifting `mdat` without updating `stco`/`co64` offsets (causes unplayable corrupted videos).
- Corrupting fragmented MP4 (`moof`) offsets by deleting bytes before fragments.
- Invalidating already-cleaned video items when the image-only **Keep ICC color profile** toggle changes.

---

## 3. Approaches Considered

Rejected early:
- **`ffmpeg.wasm`:** ~30 MB download + slow startup; violates PurePixel's fast & lightweight constraint.
- **`MediaRecorder` / `<video>` re-encoding:** lossy re-compression; violates lossless requirement.

Three viable approaches were evaluated:

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. Pure TS ISOBMFF Engine - Rebuild `moov` + Relocate `stco`/`co64` + Zero-Copy `Blob.slice()`** *(Chosen)* | Custom zero-dep ISOBMFF box parser/rebuilder with `ByteSource` slice I/O, exact `stco`/`co64` relocation for standard MP4/MOV, automatic `free`-box fallback for fragmented MP4 (`moof`), and `Blob`-part zero-copy `mdat` assembly. | Zero runtime deps (+~6–8 KB gzip), files genuinely shrink with no dead `free` padding, instant & low-RAM on large clips, 100% bit-for-bit `mdat` preservation. Requires careful binary box-tree & offset relocation tests. |
| **2. Pure TS In-Place `free`-Box Zero-Fill Only** | Overwrite every stripped metadata box in place with a same-sized zero-filled `free` box. | Simpler code and zero offset shift, but output file size never shrinks and leaves large empty `free` boxes behind. |
| **3. `mp4box.js` Library + Custom AI Classifier** | Use npm `mp4box` (~50 KB gzip) for box parsing/remuxing plus custom C2PA/XMP/ComfyUI inspection. | Breaks zero-runtime-dep constraint, triples bundle size (~70+ KB gzip), and still needs custom AI metadata parsers. |

**Selected Approach:** **Approach 1** - approved by user.

---

## 4. Technical & Functional Specification

### 4.1 Random-Access `ByteSource` Abstraction (`src/core/source.ts`)

To support both in-memory `Uint8Array` (images & unit tests) and zero-copy `Blob`/`File` slicing (large MP4/MOV videos):

```ts
export interface ByteSource {
  readonly size: number;
  sliceBytes(start: number, end: number): Promise<Uint8Array>;
  toBlobPart(start: number, end: number): Blob | Uint8Array;
}
```

- `MemoryByteSource(bytes: Uint8Array)`: wraps `bytes.subarray(start, end)` synchronously as a resolved Promise.
- `BlobByteSource(blob: Blob)`: reads small ranges via `blob.slice(start, end).arrayBuffer()` and emits zero-copy `blob.slice(start, end)` for output assembly.
- **Media Stream Digest (`digestRanges`):**
  - Streams bytes in 4 MB chunks over all `mdat` payload ranges (`<= 4 MB` peak RAM).
  - If total `mdat` size `<= 64 MB`: hashes 100% of `mdat` bytes with the existing dual-lane FNV-1a algorithm.
  - If total `mdat` size `> 64 MB`: hashes exact total `mdat` length + first 1 MB + middle 1 MB + last 1 MB of each large `mdat` so even multi-hundred-MB videos finish in milliseconds without stalling the tab.

### 4.2 Format Detection & Core Type Extensions (`src/core/types.ts`, `src/core/detect.ts`)

- Keep `export type ImageFormat = 'png' | 'jpeg' | 'webp';`
- Add `export type VideoFormat = 'mp4' | 'mov';`
- Add `export type MediaFormat = ImageFormat | VideoFormat;`
- Add `export type MediaKind = 'image' | 'video';`
- Extend `InspectionReport`:
  - `format: MediaFormat`
  - `mediaKind: MediaKind`
  - `durationSeconds?: number` (populated for videos from `mvhd` duration / timescale)
- Extend `CleanResult`:
  - `format: MediaFormat`
  - `mediaKind: MediaKind`
  - `output: Uint8Array` (for images; for videos or large outputs provide `outputBlob: Blob` on `CleanResult` so video output never forces `mdat` into a contiguous `Uint8Array`! Images also populate `outputBlob` cleanly, while keeping `output?: Uint8Array` optional or populated for images and small `MemoryByteSource` callers).
  - Wait - let's make this crystal clear for all callers:
    - `outputBlob: Blob` is ALWAYS present on `CleanResult` (zero-copy `Blob` for video, `Blob` wrapping `Uint8Array` for images).
    - `output?: Uint8Array` is populated for images (and when cleaning via `cleanImage(bytes, ...)`), while `cleanMedia(source, ...)` returns `CleanResult` with `outputBlob: Blob` (and `output: Uint8Array` when `source` is `MemoryByteSource` or an image). Existing `cleanImage(bytes, options, originalName?)` keeps its exact signature and return contract so zero existing image tests break!
- **ISOBMFF Magic-Byte Detection (`detectFormat`):** *(Resolved from builder check - our call)*
  - Requires `bytes.length >= 16`, bytes `4..7 === 'ftyp'`, and valid box size (`size >= 16` or `size === 1` with valid `largesize >= 24`).
  - Read major brand (bytes `8..11`, or `16..19` if `largesize`) and compatible brands (remaining 4-byte entries inside `ftyp`, up to 64 bytes read).
  - **Explicitly reject non-video ISOBMFF major brands** (`'heic'`, `'heix'`, `'hevc'`, `'hevx'`, `'heim'`, `'heis'`, `'mif1'`, `'msf1'`, `'avif'`, `'avis'`, `'M4A '`, `'M4B '`, `'M4P '`, `'jp2 '`, `'jpx '`, `'crx '`) by returning `null` so they fail cleanly as `UNSUPPORTED_FORMAT` (never misparsed as MP4 or corrupting animated AVIF `avis`).
  - **Video brand allowlist:**
    - Major brand `'qt  '` → `'mov'` (extension `'mov'`, MIME `'video/quicktime'`).
    - Major brand OR compatible brand in `{ 'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'mp71', 'avc1', 'hev1', 'hvc1', 'av01', 'M4V ', 'M4VH', 'M4VP', 'dash', 'msdh', 'msix', 'f4v ', '3gp4', '3gp5', '3gp6', '3g2a' }` (and not denylisted above) → `'mp4'` (extension `'mp4'`, MIME `'video/mp4'`).
    - Any other `ftyp` brand → `null` (`UNSUPPORTED_FORMAT`).
  - Add `isVideoFormat(format: MediaFormat): format is VideoFormat`.

### 4.3 ISOBMFF Box Parser & Video Inspector (`src/core/mp4.ts`)

- **Box Header Parsing:**
  - Standard 32-bit `size` (bytes `0..3`, big-endian) + 4-byte ASCII `type` (bytes `4..7`).
  - `size === 1`: 64-bit unsigned `largesize` in bytes `8..15` (guard `<= Number.MAX_SAFE_INTEGER`, else throw `ImageParseError('CORRUPT_FILE')`).
  - `size === 0`: box extends to the end of its parent container (valid per ISO 14496-12 for top-level last box).
  - `size < 8` (except `0` and `1`) or box extends past parent end → throw `ImageParseError('CORRUPT_FILE')`.
  - Guard `moov` size when loading into memory (cap single metadata/moov box read at e.g. 64 MB; if malformed `moov` exceeds that, throw `CORRUPT_FILE`).
  - Require at least `ftyp`, `moov`, and at least one `mdat` box (else throw `ImageParseError('CORRUPT_FILE')`).
- **Video Technical Metadata (non-strippable display info):**
  - `mvhd` inside `moov`: version 0 (32-bit timescale at offset 12, duration at offset 16) or version 1 (32-bit timescale at offset 20, 64-bit duration at offset 24) → `durationSeconds = duration / timescale`.
  - Video `trak`: identify tracks whose `mdia/hdlr` handler type (bytes 8..11 of `hdlr` payload) is `'vide'`; read display `width` and `height` from `tkhd` (last 8 bytes of `tkhd`, 16.16 unsigned fixed-point, rounded).
- **Inspected Metadata Boxes:**
  1. **`uuid` boxes (top-level, inside `moov`, or inside `trak`):**
     - UUID `d8fec3d6-1b0e-483c-9297-5828877ec481` (C2PA / JUMBF) → `parseC2pa(payload)` → `category: 'ai', kind: 'c2pa'`.
     - UUID `be7acfcb-97a9-42e8-9c71-999491e3afac` (Adobe XMP) → `parseXmp(utf8)` → `classifyXmpResult(...)`.
     - Other `uuid` boxes → check `parseC2pa(payload)` first (some tools use variant JUMBF UUIDs), else check `isAiSignature(preview)` and classify as `'ai'` or `'other'`.
  2. **`meta` boxes (top-level, inside `moov`, inside `moov/udta`, or inside `trak` / `trak/udta`):**
     - Handle both ISO FullBox `meta` (4-byte version/flags before children) and QuickTime `.mov` `meta` (children immediately at payload offset 0) by checking whether offset 0 or offset 4 starts with a valid child box (`hdlr`, `keys`, `ilst`, `free`, `udta`, `mhdr`).
     - Parse `keys` (`mdta` key index table: 1-based uint32 index → UTF-8 key string) and `ilst`:
       - For `mdta` numeric item IDs (`1..N`), map to the corresponding `keys` name and decode `data` child atom (skipping 8-byte `data` type+locale header: type `1` = UTF-8, type `2` = UTF-16BE, type `21`/`22` = integer).
       - For 4CC iTunes/QuickTime atoms (`©too`, `©cmt`, `©des`, `©nam`, `©ART`, `©day`, `©wrt`, `desc`, `ldes`, `purl`, `cprt`, `©xyz`), map to readable field names (`Encoder / Tool`, `Comment`, `Description`, `Title`, `Artist`, `Creation Date`, etc.) and decode `data` child atom (or legacy QuickTime string payload `[2-byte len][2-byte lang][text]`).
       - For freeform `----` atoms, extract `mean` + `name` + `data` children.
     - Classify each decoded entry (and flag raw JSON workflows like ComfyUI/VHS in `©cmt` or `comment` or `workflow` or `prompt`, plus `DigitalSourceType` / AI generator signatures!).
  3. **`udta` boxes (top-level, inside `moov`, or inside `trak`):**
     - Walk child boxes: route child `meta` to the `meta` parser above, `XMP_` to `parseXmp`, `©*` / `desc` / `loci` atoms to text decoder + classifier, and any remaining unknown `udta` children as metadata entries so nothing inside `udta` goes unreported.
  4. **Trailing bytes after the last valid top-level box:** report as `trailing` (`category: 'other'`).
  5. **Non-empty `free` / `skip` boxes containing AI markers:** standard all-zero `free`/`skip` boxes are ignored during inspection (not reported as metadata) unless they contain printable AI signatures; stripped automatically in non-fragmented mode.

### 4.4 Lossless Video Stripping Rules (`stripMp4`)

- **Fragmented Detection:** scan top-level box types for `'moof'` or `'sidx'` or `'mfra'`.
- **Boxes to Strip:**
  - Top-level: `uuid`, `meta`, `udta`, and trailing bytes after the last box. (Also drop `free`/`skip` in non-fragmented mode.)
  - Inside `moov`: `udta`, `meta`, `uuid`, `free`, `skip`.
  - Inside every `trak` (inside `moov`): `udta`, `meta`, `uuid`, `free`, `skip`.
- **Non-Fragmented Mode (Standard MP4/MOV):**
  1. Recursively rebuild `moov` bytes excluding stripped boxes inside `moov` and inside each `trak`, updating the 32-bit/64-bit box header sizes of `trak` and `moov`.
  2. Determine the kept top-level sequence (e.g., `ftyp`, rebuilt `moov`, `mdat`, etc.) and record each `mdat` box's `(oldStart, oldEnd, newStart)` mapping.
  3. Locate every `stco` and `co64` box inside the rebuilt `moov` (`moov -> trak -> mdia -> minf -> stbl -> stco|co64`):
     - For each chunk offset `oldOffset`, find the `mdat` containing `oldOffset` (`oldStart <= oldOffset < oldEnd`, or fallback to the single `mdat`'s delta `newStart - oldStart`), compute `newOffset = oldOffset + (newMdatStart - oldMdatStart)`.
     - Validate `newOffset >= 0` (and `<= 0xffffffff` for `stco`; if a shifted offset ever exceeds uint32, throw `CORRUPT_FILE`). Write updated big-endian uint32 (`stco`) or uint64 (`co64`).
  4. Assemble output `Blob` from `[keptHeaderChunks, source.toBlobPart(mdat.start, mdat.end), keptTailChunks]`. Never copy `mdat` into JS heap!
- **Fragmented Mode (`moof` / `sidx` / `mfra` present):**
  - Any stripped top-level box located **before the end of the last `moof`/`mdat`** is replaced with a zero-filled `free` box of identical byte length (`[size][free][0x00...]`, using 64-bit `largesize` if original was `largesize`, or if a box is `< 8` bytes which is impossible in valid ISOBMFF).
  - Inside `moov`, any stripped box (`udta`, `meta`, `uuid`) is similarly replaced in place with a zero-filled `free` box of identical byte length so `moov` size never changes and zero fragment offsets shift!
  - Stripped top-level boxes **strictly after the last `moof`/`mdat`** and trailing post-box bytes are removed cleanly.
- **Note on `free` boxes in fragmented mode:** Because zero-filled `free` boxes are not reported as metadata entries during `inspectMp4`, re-inspecting a cleaned fragmented MP4 still verifies `0 metadata remaining` and `pixelDigestMatched === true`!

### 4.5 AI Classifier Extensions (`src/core/classifier.ts`)

Add video AI generator patterns to `AI_SIGNATURE_PATTERNS`:
- `\bsora\b`, `\bveo(?:\s*\d)?\b`, `\bkling(?:\s*ai)?\b`, `\bluma(?:\s*dream\s*machine)?\b`, `\bpika(?:\s*labs|\s*art)?\b`, `\bhailuo\b`, `\bminimax\b`, `\bwan\s*2\.\d\b`, `\bhunyuan\b`, `\bgen-[234]\b`, `\bkrea\b`, `\bvidu\b`, `\bseedance\b`, `\bcomfyui\b`, `\bvideohelpersuite\b`.
Add `classifyVideoTag(key: string, value: string, source: string, byteSize: number): MetadataEntry`:
- Keys like `prompt`, `workflow`, `comfyui`, `digital_source_type`, `digitalsourcetype` or JSON payloads containing `"class_type"`/`"KSampler"`/`"nodes"` classify directly as `category: 'ai'`.
- Values matching `IPTC_AI_SOURCE_RE` classify as `kind: 'iptc_ai'`, values matching `isAiSignature` classify as `category: 'ai', kind: 'chunk'` (or `'xmp'`), all other tags classify as `category: 'other'`.

### 4.6 Streaming `Blob`-Backed ZIP Builder (`src/core/zip.ts`)

Keep existing synchronous `buildZip(entries: ZipEntryInput[]): Uint8Array` untouched for backward compatibility, and add:
- `export interface ZipBlobEntryInput { name: string; data: Blob | Uint8Array; }`
- `export async function buildZipBlob(entries: ZipBlobEntryInput[]): Promise<Blob>;`
  - Streams CRC-32 calculation in 4 MB slices for `Blob` entries (zero full-file heap copy).
  - Returns `new Blob([...localHeadersAndBlobParts, ...centralDirParts, eocd], { type: 'application/zip' })` using STORE (`method 0`) and the same filename deduplication.
  - **4 GiB 32-bit ZIP Guard *(Resolved from builder check - our call)*:** Before building, validate that no single entry and no total archive offset exceeds `0xffffffff` (~4 GiB) and `entries.length <= 65535`; if exceeded, throw a clear `Error` (surfaced in the UI toolbar as a concise notice advising the user to download large videos individually rather than shipping ZIP64 bloat).

### 4.7 Unified UI & State Updates (`src/ui/state.ts`, `src/ui/app.ts`, `src/ui/styles.css`)

- `FileItem` stores `source: ByteSource` (wrapping the dropped `File` via `BlobByteSource` without calling `file.arrayBuffer()` upfront! For unreadable/folder `File` entries, `source.sliceBytes(0, 16)` rejects and is caught per-item in `inspectAndMaybeAutoClean`, preserving full batch isolation!).
- `fileInput.accept = 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,.mp4,.mov'`.
- Video thumbnail in `.thumb`: render a muted `<video src="..." preload="metadata" muted playsinline>` (with `pointer-events: none; object-fit: cover`) showing the first frame - clean fallback badge `MP4`/`MOV` if browser cannot render codec.
- Meta line for video: `MP4 · 1280×720 · 0:08 · 14.2 MB`.
- Proof line: `Media streams 100% identical` for video, `Pixels 100% identical` for image.
- `setKeepIccProfile(value)` only resets `status` from `'cleaned'` → `'ready'` for items where `item.report?.mediaKind === 'image'`.
- `Download All (.zip)` uses `await buildZipBlob(...)` and downloads the resulting `Blob` directly.
- Update page title/tagline/dropzone/footer copy to reflect **images & videos (PNG, JPEG, WebP, MP4, MOV)** and explicitly note that visible corner watermarks and invisible pixel/audio watermarks (such as SynthID) are not removed.

---

## 5. Verification & Testing Strategy

- **Unit & Integration Tests (`vitest`):**
  - Programmatic valid ISOBMFF binary fixture builders in `tests/fixtures.ts`:
    - `moov`-first (fast-start) MP4 with `stco` offsets pointing into `mdat`, containing C2PA `uuid` (`d8fec3d6-...`), XMP `uuid` (`be7acfcb-...` with `iptcExt:DigitalSourceType="trainedAlgorithmicMedia"`), `moov/udta/meta/ilst` (`©too`, `©cmt` ComfyUI JSON), `moov/meta` (`keys`/`ilst` `mdta` QuickTime keys), `trak/udta`, `mvhd` duration, `tkhd` dimensions, and post-box trailing bytes.
    - `mdat`-first MP4 & QuickTime `.mov` (major brand `qt  `, non-FullBox `meta`).
    - 64-bit `co64` chunk offset table MP4.
    - Fragmented MP4 (`ftyp` + `moov` + `moof` + `mdat` + trailing `uuid`).
    - Corrupted/truncated MP4 (invalid box size, missing `moov`, missing `mdat`).
  - Verify `inspectMp4` accurately detects all AI traces, dimensions, and duration without reading `mdat` into a single buffer.
  - Verify `stripMp4` removes all metadata in non-fragmented mode, shrinks file size, shifts every `stco`/`co64` offset by the exact `mdat` delta so every chunk offset still points to the exact same bytes inside `mdat`, and verifies `0 metadata remaining` + `pixelDigestMatched === true` on re-inspection.
  - Verify fragmented MP4 replaces stripped pre-fragment boxes with zero-filled `free` boxes of identical length (0 byte shift on `moof`/`mdat`), removes post-fragment metadata, and re-inspects to `0 metadata remaining` + `pixelDigestMatched === true`.
  - Verify `buildZipBlob` packs mixed `Uint8Array` + `Blob` entries with accurate CRC-32 and valid ZIP structure.
  - Verify `AppStore` handles mixed image + video batches, isolates folder/unreadable files, and does NOT invalidate cleaned videos when `keepIccProfile` toggles.
- **Build & Bundle Budget Verification:**
  - `npm test` - all existing image tests (32) + new video/ZIP/state tests pass.
  - `npm run build` - zero TypeScript errors, total gzipped bundle `< 30 KB` (under the 35 KB ceiling).

---

## 6. What's Left to the Builder

- Exact helper decomposition inside `src/core/mp4.ts` and `src/core/source.ts`.
- Minor CSS adjustments for the `<video>` thumbnail and video duration chip in `src/ui/styles.css`.
- Additional edge-case tests (e.g., multiple `mdat` boxes, nested 64-bit `largesize` boxes, empty `udta`).
