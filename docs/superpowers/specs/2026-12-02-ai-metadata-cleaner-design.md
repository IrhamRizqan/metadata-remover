# AI Image Metadata Cleaner - Design Document

**Date:** 2026-12-02  
**Project Directory:** `C:\Users\irham\Documents\Portofolio\ai-metadata-remover`  
**Status:** Approved

---

## 1. Intent & Why

Users generating images with AI tools (ChatGPT/DALL-E, Midjourney, Stable Diffusion, ComfyUI, Adobe Firefly, etc.) often want to strip embedded AI-origin metadata so their images are not automatically flagged as "AI-generated" by platforms or metadata scanners - **without losing any image quality**.

Existing web tools either upload images to a backend server (slow, privacy-invasive, hosting cost), re-encode images through HTML `<canvas>` (lossy quality degradation and file bloat), or ship heavy WASM/framework bundles.

This project solves that with a **fast, lightweight, 100% client-side webapp** featuring an **Inspector + Cleaner** workflow:
1. Inspect and clearly show what AI-origin traces and general metadata are embedded in the file.
2. Strip unwanted metadata at the **binary container level** without touching or re-encoding a single pixel.
3. Automatically re-inspect the cleaned output to prove 0 unwanted metadata remains and pixel data is bit-for-bit identical.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **100% Lossless Pixel Preservation:** Never decode or re-encode image pixel data. Operate strictly on binary container chunks/segments so visual quality is bit-for-bit identical.
- **Fast & Lightweight:** Pure TypeScript + Vite static app with zero runtime dependencies (`dependencies: {}`), targeting < 35 KB gzipped total bundle size and millisecond-range local processing.
- **Format Coverage (v1):** **PNG, JPEG, and WebP**, detected by binary magic bytes (not file extension alone).
- **AI-Aware Inspection:** Detect and prominently separate **AI Traces** from **Other Metadata**, allowing users to inspect raw values (such as prompts, C2PA claim generators, IPTC `DigitalSourceType`, generator software tags) before cleaning.
- **Post-Clean Proof:** Automatically re-inspect the cleaned binary and confirm: 0 AI traces remaining, 0 general metadata remaining (excluding ICC profile if preserved), file size reduction, and verified identical pixel payload.
- **Frictionless Batch Workflow:** Drag-and-drop, file picker, or clipboard paste (`Ctrl+V`) for single or multiple images; single-file direct download and multi-file `.zip` download (store-only, zero-dependency).
- **Color Fidelity by Default:** Preserve ICC color profiles by default (with a user toggle to strip ICC as well) so wide-gamut (e.g., Display P3) images do not shift or wash out.

### Non-Goals (v1)
- No backend server, cloud upload, user accounts, database, or analytics.
- No pixel-level invisible watermark removal (e.g., Google SynthID, Meta Stable Signature). The UI must state this limitation honestly and concisely.
- No image format conversion, resizing, cropping, or lossy re-compression.
- No AVIF, HEIC, TIFF, GIF, or PDF support in v1 (engine architecture should remain modular so formats can be added later).

### Anti-Goals (Failure Modes Even If App Runs)
- Using `<canvas>` `drawImage`/`toBlob` to produce cleaned output (breaks lossless guarantee).
- Shipping heavy frameworks or multi-MB WASM binaries that undermine "fast & lightweight".
- Producing corrupted files (e.g., broken WebP `VP8X` flags, stripped JPEG `APP14` Adobe color transform marker, invalid PNG chunk lengths/CRCs, or corrupted progressive JPEG multi-scan data).
- Misleading the user into believing pixel-embedded watermarks were removed.
- Retaining stale object URLs in memory when files are removed or cleared.

---

## 3. Approaches Considered

Rejected early as incompatible with goals:
- **Backend server (`Pillow`/`ExifTool`/`sharp`):** violates speed, privacy, and zero-server lightweight goal.
- **Browser `<canvas>` re-encoding:** violates lossless quality requirement.
- **ExifTool-WASM:** 15–25 MB download and slow cold start; violates fast & lightweight requirement.

Three viable client-side approaches were evaluated:

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. Pure TypeScript + Vite (Custom Zero-Dep Binary Engine)** *(Chosen)* | Static app with vanilla TS/CSS UI, custom binary parser/stripper on `Uint8Array`/`DataView` for PNG/JPEG/WebP, custom AI/EXIF/XMP/IPTC/C2PA reader, and store-only ZIP writer. Zero runtime deps. | Ultra-lightweight (~20–30 KB gzipped), instant load & ms processing, full control over C2PA/ComfyUI/SD/IPTC detection, easy to deploy anywhere. UI state management is manual DOM TS - ideal for a focused 1-screen utility, slightly more manual if expanded to a multi-page app later. |
| **2. Preact/React + Vite + Custom Stripper + `exifr`** | Framework UI + `exifr` for EXIF/IPTC/XMP decoding, paired with custom binary stripper (since `exifr` is read-only) and additional custom parsers for C2PA & PNG chunks. | Familiar component model and broader obscure-EXIF tag coverage out of the box, at the cost of a larger bundle (~60–150 KB gzipped) and third-party runtime dependencies. |
| **3. Rust + WebAssembly + Minimal UI** | Binary parser/stripper compiled from Rust to `.wasm` running in a Web Worker. | Great memory consistency for hundreds of 50 MB+ files, but heavy build toolchain (Rust + `wasm-pack`), larger initial `.wasm` payload (~150–300 KB), and overkill since chunk stripping slices buffers without decoding pixels. |

**Selected Approach:** **Approach 1 (Pure TypeScript + Vite, Custom Zero-Dependency Binary Engine)** - approved by user for maximum speed, minimal footprint, and direct control over AI-specific metadata formats.

---

## 4. Functional Specification

### 4.1 Supported Formats & Binary Stripping Rules

Format detection MUST inspect leading magic bytes:
- **PNG:** `89 50 4E 47 0D 0A 1A 0A`
- **JPEG:** `FF D8`
- **WebP:** `RIFF` (bytes 0–3) + `WEBP` (bytes 8–11)

Unsupported or truncated/malformed files MUST fail gracefully per-file with a clear error message without disrupting other files in a batch.

#### PNG (`src/core/png.ts`)
- **Structure:** 8-byte signature followed by sequential `[4-byte length][4-byte type][data][4-byte CRC]` chunks ending at `IEND`.
- **Inspect:**
  - `caBX` - C2PA Content Credentials (extract JUMBF/CBOR readable claim generator / tool markers).
  - `tEXt` - Latin-1 `keyword\0text`.
  - `zTXt` - `keyword\0compressionMethod(0) + zlib-compressed text` (decompress asynchronously using browser/Node `DecompressionStream('deflate')`).
  - `iTXt` - `keyword\0compressionFlag\0compressionMethod\0languageTag\0translatedKeyword\0text` (decompress when `compressionFlag === 1`; also detect `XML:com.adobe.xmp` for XMP parsing).
  - `eXIf` - raw TIFF/EXIF header (pass to EXIF parser).
  - `tIME` - modification timestamp metadata.
  - `iCCP` - ICC color profile (record presence/profile name so UI knows ICC exists, separate from stripped metadata).
- **Strip (Lossless):**
  - **Keep verbatim** (preserving original chunk bytes & CRC): `IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`, `cHRM`, `gAMA`, `sBIT`, `sRGB`, `pHYs`, `bKGD`, `hIST`, and APNG animation chunks (`acTL`, `fcTL`, `fdAT`).
  - **Keep conditionally:** `iCCP` kept iff `options.keepIccProfile === true` (default `true`).
  - **Strip:** `tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`, `caBX`, and all other unknown ancillary/private metadata chunks (safe because critical bit 5 of first byte is uppercase for critical chunks; any unknown critical chunk should be kept rather than breaking the image).
- **Lossless Proof Digest:** Hash/compare concatenated `IDAT` (and `fdAT` if APNG) payload bytes before and after; must match 100%.

#### JPEG (`src/core/jpeg.ts`)
- **Structure:** `SOI` (`0xFFD8`), marker segments (`0xFFXX` + 2-byte big-endian length including length bytes), entropy-coded scan data after each `SOS` (`0xFFDA`), ending at `EOI` (`0xFFD9`).
- **Progressive & Multi-Scan Safety:** After each `SOS` header, advance through entropy-coded scan data by skipping stuffed `0xFF 0x00` sequences and restart markers `0xFFD0`–`0xFFD7` until encountering the next real marker (`0xFF` followed by non-`0x00`, non-`0xFF`, non-RST). Copy the `SOS` segment + entropy payload verbatim. Stop at `EOI` (`0xFFD9`) and **discard any trailing bytes appended after `EOI`** (report trailing data if present during inspection).
- **Inspect:**
  - `APP1` (`0xFFE1`):
    - Starts with `Exif\0\0` → parse TIFF/EXIF tags (also check tag `0x0112` Orientation; if present and `!= 1`, set `orientationWarning = true` on the report so the user is warned before stripping).
    - Starts with `http://ns.adobe.com/xap/1.0/\0` → parse XMP XML.
    - Starts with `http://ns.adobe.com/xmp/extension/\0` → flag ExtendedXMP segment.
  - `APP2` (`0xFFE2`):
    - Starts with `ICC_PROFILE\0` → record ICC profile presence (may span multiple `APP2` chunks).
    - Other `APP2` payloads (e.g., MPF, FlashPix) → record as metadata.
  - `APP11` (`0xFFEB`): JUMBF / C2PA box - inspect for C2PA signatures (`c2pa`, `jumb`, `c2ma`, claim generator strings). Note: C2PA in JPEG can span multiple `APP11` segments; detect and report cleanly as a single logical C2PA finding (with segment count/bytes).
  - `APP13` (`0xFFED`): `Photoshop 3.0\0` → parse 8BIM resource blocks, especially `0x0404` (IPTC-IIM records: DigitalSourceType, Credit, Source, Caption/Abstract, By-line, etc.).
  - `COM` (`0xFFFE`): JPEG comment text.
  - `APP12`, `APP3`–`APP10`, `APP15`: record as other metadata if present.
- **Strip (Lossless):**
  - **Keep verbatim:** `SOI`, `APP0` (`0xFFE0`, JFIF/JFXX - keep `JFIF\0` standard header), `APP14` (`0xFFEE`, Adobe color transform - critical for CMYK/YCCK JPEGs), `DQT`, `DHT`, `DRI`, all `SOF*` (`0xFFC0`–`0xFFCF` excluding DHT/DAC/JPG), `DAC`, `SOS` + entropy scan data, `EOI`.
  - **Keep conditionally:** `APP2` segments starting with `ICC_PROFILE\0` iff `options.keepIccProfile === true`.
  - **Strip:** `APP1`, non-ICC `APP2`, `APP3`–`APP13`, `APP15`, `COM`, and any trailing bytes after `EOI`.
- **Lossless Proof Digest:** Hash/compare concatenated `SOS` entropy scan payloads before and after; must match 100%.

#### WebP (`src/core/webp.ts`)
- **Structure:** 12-byte RIFF header (`RIFF` + uint32LE size + `WEBP`), followed by FourCC chunks `[4-byte FourCC][uint32LE chunkSize][payload][optional 1-byte zero pad if chunkSize is odd]`.
- **Inspect:**
  - `EXIF` → parse TIFF/EXIF tags (handle optional `Exif\0\0` prefix as some encoders include it, while spec stores raw TIFF).
  - `XMP ` → UTF-8 XMP XML.
  - `C2PA` → C2PA JUMBF payload.
  - `ICCP` → ICC color profile presence.
  - `VP8 ` / `VP8L` / `VP8X` → read image dimensions for UI display.
- **Strip (Lossless):**
  - **Keep verbatim:** `VP8 `, `VP8L`, `ALPH`, `ANIM`, `ANMF`.
  - **Keep conditionally:** `ICCP` iff `options.keepIccProfile === true`.
  - **Strip:** `EXIF`, `XMP `, `C2PA`, and any unknown metadata FourCC chunks.
  - **Update `VP8X` Extended Header (Critical):**
    - If `VP8X` exists (10-byte payload: 1-byte flags + 3-byte reserved + 3-byte width-1 + 3-byte height-1):
      - Clear bit 3 (`0x08`, EXIF) and bit 2 (`0x04`, XMP).
      - If `ICCP` was stripped, clear bit 5 (`0x20`, ICC).
      - If resulting flags equal `0` AND there is only a single `VP8 ` or `VP8L` bitstream chunk (no `ALPH`, `ANIM`, `ANMF`, `ICCP`), omit `VP8X` to emit a minimal valid simple WebP; otherwise emit the updated `VP8X` chunk.
  - Recompute the outer RIFF chunk size (`totalOutputBytes - 8`, uint32LE) and preserve even-byte padding on all kept chunks.
- **Lossless Proof Digest:** Hash/compare concatenated bitstream chunks (`VP8 `, `VP8L`, `ALPH`, `ANMF`) before and after; must match 100%.

---

### 4.2 Metadata Decoding & AI Trace Classification (`src/core/metadata.ts`)

Every detected metadata item produces a structured `MetadataEntry`:
- `category`: `'ai'` | `'other'`
- `kind`: `'c2pa'` | `'iptc_ai'` | `'png_prompt'` | `'xmp'` | `'exif'` | `'iptc'` | `'comment'` | `'chunk'` | `'trailing'`
- `label`: concise human-readable title (e.g., `"C2PA Content Credentials"`, `"ComfyUI Workflow"`, `"IPTC DigitalSourceType"`, `"EXIF Software"`)
- `summary`: short 1-line preview (truncated safely, e.g., `"trainedAlgorithmicMedia"` or `"OpenAI / ChatGPT"` or first ~120 chars of prompt)
- `rawValue`: full extracted string/JSON/fields for the expandable inspector view (capped safely for huge binary payloads like raw C2PA certificates, showing byte size + extracted readable fields)
- `source`: container location (e.g., `PNG caBX`, `JPEG APP11`, `JPEG APP1 (XMP)`, `WebP EXIF`)
- `byteSize`: size of the chunk/segment in bytes

**AI Classification Rules (`category: 'ai'`):**
1. **Any C2PA / Content Credentials block** (`caBX`, `APP11` JUMBF with C2PA/JUMBF markers, WebP `C2PA`).
2. **IPTC `DigitalSourceType`** (in XMP `iptcExt:DigitalSourceType` / `DigitalSourceType` or IPTC-IIM) containing AI/synthetic CV values (`trainedAlgorithmicMedia`, `compositeWithTrainedAlgorithmicMedia`, `algorithmicMedia`, `compositeSynthetic`, `trainedAlgorithmicData`).
3. **Known AI Generator PNG Text Chunks:** keywords `parameters`, `prompt`, `workflow`, `sd-metadata`, `invokeai_metadata`, `Dream`, `Generation_data`, `Comment`/`Software`/`Source` with NovelAI/ComfyUI/Midjourney/A1111/Forge/SwarmUI/Fooocus patterns, or Midjourney's `Description` + `Author`/`Job ID`.
4. **Known AI Generator Signatures in EXIF/XMP/IPTC/Comments:** case-insensitive match against known AI tools/markers in `Software`, `CreatorTool`, `Credit`, `UserComment`, `ImageDescription`, `Description`, `Artist`, `Comment` (e.g., `openai`, `dall-e`, `chatgpt`, `midjourney`, `stable diffusion`, `automatic1111`, `comfyui`, `adobe firefly`, `firefly`, `imagen`, `google ai`, `made with google ai`, `gemini`, `flux`, `ideogram`, `leonardo`, `runway`, `invokeai`, `novelai`, `recraft`, `bing image creator`, `c2pa`, `trainedAlgorithmicMedia`, `ai generated`, `ai-generated`).

All other metadata (camera Make/Model, DateTime, GPS, generic XMP, PNG `tIME`, non-AI comments, trailing bytes) is classified as `category: 'other'` - and is **also stripped** during cleaning so the output file is completely clean.

---

### 4.3 Store-Only ZIP Writer (`src/core/zip.ts`)

- Implements standard ZIP format (Local File Header `0x04034750`, Central Directory Header `0x02014750`, End of Central Directory `0x06054750`) with **compression method `0` (STORE)** and standard IEEE 802.3 **CRC-32**.
- Rationale: PNG, JPEG, and WebP are already compressed; STORE avoids wasting CPU and avoids shipping a compression library while producing 100% standard `.zip` archives openable on Windows, macOS, Linux, iOS, and Android.
- Automatically deduplicates colliding filenames inside the archive (e.g., `image-clean.png`, `image-clean (2).png`).

---

### 4.4 User Interface & Interaction Flow (`src/ui/`)

- **Single-screen, fast utility layout:**
  - **Header:** App name + concise tagline (100% local in-browser, lossless binary stripping, no upload).
  - **Dropzone:** Supports drag-and-drop (also full-window drag overlay), click-to-browse (`accept="image/png,image/jpeg,image/webp"`), and clipboard paste (`Ctrl+V` / `Cmd+V`).
  - **Toolbar (visible once >=1 file is loaded):**
    - Toggle: **Keep ICC color profile** (default: **ON**). Changing this toggle marks already-cleaned items as needing re-clean (or automatically re-cleans them if Auto-clean is ON) so downloaded files always match current settings.
    - Toggle: **Auto-clean on drop** (default: **OFF**). When ON, files are still inspected first (so the user sees *what was removed*) and immediately cleaned in the same step, ready for 1-click download.
    - Batch actions: **Clean All**, **Download All (.zip)** (enabled when >=2 cleaned files exist, or triggers direct download if 1), **Clear All**.
  - **File List (Inspector + Cleaner Cards):**
    - Thumbnail preview (revoked via `URL.revokeObjectURL` on item removal / clear), filename, format badge, dimensions (`W×H`), original file size.
    - **Before clean:**
      - Prominent **AI Traces (N)** badges (distinct warning/amber-red accent) + **Other Metadata (M)** badges (neutral accent), or **"Already clean"** badge if 0 strippable metadata found.
      - Optional subtle badge if ICC color profile is present ("ICC profile preserved").
      - Optional warning banner if JPEG EXIF Orientation != 1 ("EXIF orientation terdeteksi - rotasi tampilan dapat berubah setelah strip").
      - Collapsible **"Inspect metadata"** drawer showing grouped `AI Traces` and `Other Metadata` with source location, byte size, and readable raw content (with copy button for long text like prompts).
      - Action button: **Clean & Download** (cleans, verifies, and downloads in 1 click) + secondary **Clean** or direct re-download once cleaned.
    - **After clean:**
      - Verified **Clean · 0 metadata remaining** badge (produced by re-running the real inspector on the cleaned bytes!).
      - Byte delta & lossless proof indicator (e.g., `2.42 MB → 2.38 MB (-41 KB) · Pixel data 100% identical`).
      - Collapsible **"What was removed"** summary still accessible so user can verify what got stripped.
      - **Download** button (uses `<stem>-clean.<ext>`).
  - **Footer Note:** Short, transparent 1-line note explaining that cleaning runs 100% locally in the browser and removes container metadata (C2PA, IPTC, EXIF, XMP, PNG prompts) losslessly, while invisible pixel-embedded watermarks (e.g., SynthID) are not affected.

**UI Language (Builder Call):** Default UI copy in **English** (short, clean technical labels like *Drop images*, *AI Traces*, *Clean & Download*, *Keep ICC color profile*) since standard metadata/utility terminology is universally clearer in English - or Indonesian if preferred by the user (flagged in handoff for user confirmation).

---

## 5. Architecture & File Structure

Strict separation between pure binary/metadata core and DOM UI:

```text
ai-metadata-cleaner/
├── index.html
├── package.json              # Zero runtime deps; devDeps: vite, typescript, vitest
├── tsconfig.json
├── vite.config.ts
├── docs/superpowers/specs/
│   └── 2026-12-02-ai-metadata-cleaner-design.md
├── src/
│   ├── main.ts               # Entry point bootstrapping UI
│   ├── core/
│   │   ├── types.ts          # Shared interfaces (ImageFormat, MetadataEntry, InspectionReport, CleanOptions, CleanResult)
│   │   ├── detect.ts         # Magic-byte format detection & image dimension reader
│   │   ├── hash.ts           # Fast FNV-1a / CRC32 / SHA-256 helper for lossless payload verification
│   │   ├── exif.ts           # Lightweight TIFF/EXIF IFD reader (Software, Make, Model, UserComment, Orientation, GPS, etc.)
│   │   ├── xmp.ts            # XMP XML & IPTC-IIM (APP13 8BIM 0x0404) lightweight extractor
│   │   ├── c2pa.ts           # JUMBF / C2PA box detector & readable claim-generator extractor
│   │   ├── classifier.ts     # AI trace classification rules & summary formatting
│   │   ├── png.ts            # PNG chunk inspector & lossless binary stripper (with zTXt/iTXt deflate support)
│   │   ├── jpeg.ts           # JPEG marker/scan walker & lossless binary stripper (baseline + progressive safe)
│   │   ├── webp.ts           # WebP RIFF walker, VP8X flag updater & lossless binary stripper
│   │   ├── engine.ts         # Unified inspectImage() and cleanImage() facade + post-clean verification
│   │   └── zip.ts            # Zero-dependency STORE-only ZIP archive builder
│   └── ui/
│       ├── styles.css        # Lightweight, responsive, accessible styling
│       ├── state.ts          # Batch queue state, settings, object URL lifecycle cleanup
│       └── app.ts            # DOM rendering, drag/drop/paste handlers, download triggers
└── tests/
    ├── fixtures.ts           # Programmatic valid PNG, JPEG (baseline+progressive), WebP (simple+VP8X) binary builders
    ├── png.test.ts
    ├── jpeg.test.ts
    ├── webp.test.ts
    ├── engine.test.ts        # End-to-end inspect -> clean -> re-inspect -> pixel-hash equality tests
    └── zip.test.ts           # ZIP structure & CRC-32 validation tests
```

---

## 6. Verification & Testing Strategy

- **Unit & Integration Tests (`vitest`):**
  - Programmatically build valid minimal PNG, JPEG (both baseline and progressive multi-scan, plus trailing bytes after `EOI`), and WebP (simple + extended `VP8X`) binaries containing realistic AI traces (`caBX`/`APP11`/`C2PA`, ComfyUI `prompt`/`workflow`, SD `parameters`, compressed `zTXt`/`iTXt`, XMP `iptcExt:DigitalSourceType="trainedAlgorithmicMedia"`, JPEG `APP13` IPTC, EXIF `Software` & `Orientation`, `COM`, and ICC profiles).
  - Verify `inspectImage()` accurately detects and classifies AI traces vs other metadata.
  - Verify `cleanImage()` removes all targeted metadata, re-inspects to 0 entries, preserves pixel payload hashes 100% identically, keeps/strips ICC according to `options.keepIccProfile`, updates WebP `VP8X` flags accurately, preserves JPEG `APP14`, and drops post-`EOI` trailing bytes.
  - Verify corrupted/truncated/unsupported files return clean structured errors without throwing uncaught exceptions.
  - Verify `buildZip()` outputs valid ZIP structure with accurate CRC-32 and deduplicated names.
- **Build & Browser Verification:**
  - `npm run build` succeeds with zero TypeScript errors and verifies gzipped bundle size is under target (< 35 KB).
  - Manual/browser smoke test with real PNG/JPEG/WebP files verifying drop, paste, inspect drawer, ICC toggle, auto-clean toggle, single download, and ZIP download.

---

## 7. What's Left to the Builder

- Visual design specifics (exact palette, typography, spacing, dark/light theme choice) - keep it crisp, modern, restrained, and responsive across desktop & mobile.
- Exact internal helper decomposition and TypeScript utility ergonomics within `src/core/` and `src/ui/`.
- Exact test fixture contents and additional edge-case tests (e.g., malformed chunks, very large batch responsiveness, duplicate filenames).
- Handling large batches smoothly in the UI (e.g., yielding to the event loop between files via `setTimeout(0)` / `requestAnimationFrame` if needed so the browser stays responsive).
