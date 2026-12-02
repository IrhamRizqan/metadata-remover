# PurePixel — Lossless AI Image & Video Metadata Remover

**Live:** https://metadataremover.my.id

A fast, lightweight, 100% client-side **Inspector & Cleaner** that detects and losslessly removes AI-generation metadata from **PNG, JPEG, WebP, MP4, and MOV** files directly in the browser—without uploading files, without re-encoding pixels or video/audio streams, and with **zero runtime dependencies** (~23.4 KB gzipped total).

---

## Why PurePixel?

- **100% Lossless Binary Stripping:** Never uses `<canvas>` re-encoding or `ffmpeg.wasm`. Strips metadata directly at the container level so pixel and media stream payloads remain bit-for-bit identical.
- **Inspect Before You Strip:** Highlights detected **AI Traces** separately from **Other Metadata** with an expandable raw inspector and copy button.
- **Post-Clean Proof:** Automatically re-inspects every cleaned output to verify `0 metadata remaining` and compares deterministic payload digests to confirm pixels/media streams did not change.
- **100% Local & Private:** Nothing leaves your device. Large MP4/MOV clips use random-access `Blob.slice()` I/O and zero-copy `Blob` assembly so `mdat` streams are never duplicated in JS memory.
- **Batch Friendly:** Drag-and-drop (anywhere on the page), file picker, or `Ctrl+V` paste; download files individually or pack mixed image/video batches into a zero-dependency streaming STORE `.zip`.

---

## Supported Formats & Stripping Rules

| Format | Detected & Stripped Metadata | Lossless Preservation |
| :--- | :--- | :--- |
| **PNG** | `caBX` (C2PA Content Credentials), `tEXt`, `zTXt` (deflate), `iTXt` (ComfyUI `prompt`/`workflow`, SD `parameters`, XMP), `eXIf`, `tIME`, unknown ancillary chunks, post-`IEND` trailing bytes | Preserves all critical chunks (`IHDR`, `PLTE`, `IDAT`, `IEND`), visual chunks (`sRGB`, `gAMA`, `tRNS`, `pHYs`, APNG), and optional `iCCP` color profile (default ON) |
| **JPEG** | `APP1` (EXIF + rotation warning, XMP, ExtendedXMP), multi-segment `APP11` (C2PA JUMBF), `APP13` (Photoshop / IPTC-IIM), `COM`, `APP3`–`APP12`, `APP15`, non-ICC `APP2`, post-`EOI` trailing bytes | Preserves `APP0` (JFIF), `APP14` (Adobe color transform), optional multi-segment `APP2 ICC_PROFILE`, and baseline + progressive multi-scan `SOS` entropy streams verbatim |
| **WebP** | `EXIF`, `XMP `, `C2PA`, unknown metadata chunks, post-RIFF trailing bytes | Updates `VP8X` feature flags (omitting `VP8X` when all flags become `0` on simple frames), preserves optional `ICCP`, keeps `VP8 `/`VP8L`/`ALPH`/`ANIM`/`ANMF` verbatim |
| **MP4 & MOV** | Top-level / `moov` / `trak` `uuid` (C2PA & Adobe XMP), `udta`, `meta` (`keys`/`ilst` `mdta` QuickTime tags, iTunes `©too`/`©cmt`/`©des`, freeform `----`, ComfyUI JSON workflows), post-box trailing bytes | Rebuilds `moov` and relocates 32-bit `stco` & 64-bit `co64` chunk offsets accurately; automatically falls back to memory-safe zero-filled `free` boxes on fragmented MP4 (`moof`/`sidx`/`mfra`); zero-copy `Blob.slice()` assembly for `mdat` |

### Detected AI Traces
- **C2PA / Content Credentials** (OpenAI ChatGPT/DALL-E/Sora, Adobe Firefly, Google Veo/Imagen, etc.)
- **IPTC `DigitalSourceType`** (`trainedAlgorithmicMedia`, `compositeWithTrainedAlgorithmicMedia`, `algorithmicMedia`, `compositeSynthetic` — both attribute and `rdf:resource` XMP syntax)
- **Generator Prompts & Workflows** (ComfyUI `prompt`/`workflow`/VHS JSON, Stable Diffusion A1111/Forge `parameters` and EXIF `UserComment`, Midjourney, NovelAI, InvokeAI, Runway, Kling, Luma, Pika, Hailuo, Flux, Ideogram)

---

## Honest Limitations

Because PurePixel strips **container metadata only** without altering pixels or re-encoding video/audio streams:
- **Visible watermarks** (e.g., corner logos) are **not** removed.
- **Invisible pixel/audio watermarks** embedded inside the media signal itself (such as Google SynthID) are **not** removed.
- **Codec-bitstream SEI NAL metadata** inside MP4 `mdat` streams is not rewritten.
- Non-video ISOBMFF containers (`HEIC`, `AVIF`, `M4A`, `JP2`) are intentionally rejected as unsupported in v1 rather than misparsed.

---

## Architecture

```text
src/
├── core/                  # Pure DOM-free binary engine (zero runtime dependencies)
│   ├── source.ts          # ByteSource abstraction (MemoryByteSource & BlobByteSource)
│   ├── detect.ts          # Magic-byte detection (PNG, JPEG, WebP, strict MP4/MOV brand filtering)
│   ├── hash.ts            # IEEE CRC-32 & streaming dual-lane FNV-1a media digests
│   ├── exif.ts            # Lightweight LE/BE TIFF/EXIF IFD reader
│   ├── xmp.ts             # XMP XML (incl. rdf:resource) & Photoshop APP13 IPTC-IIM parser
│   ├── c2pa.ts            # JUMBF / C2PA detector & readable claim-generator extractor
│   ├── classifier.ts      # AI Trace vs Other Metadata classifier (images & videos)
│   ├── png.ts             # Lossless PNG inspector & chunk stripper
│   ├── jpeg.ts            # Lossless baseline & progressive JPEG inspector & stripper
│   ├── webp.ts            # Lossless WebP RIFF inspector & VP8X-aware stripper
│   ├── mp4.ts             # Lossless ISOBMFF MP4/MOV inspector, stco/co64 relocator & fMP4 fallback
│   ├── engine.ts          # Unified inspectMedia() & cleanMedia() with post-clean verification
│   └── zip.ts             # Zero-dependency STORE ZIP & streaming Blob ZIP builder (4 GiB guard)
└── ui/                    # Modular vanilla TypeScript + CSS UI
    ├── state.ts           # Batch queue, lazy BlobByteSource ingestion, ICC/auto-clean state
    ├── app.ts             # Drag/drop/paste UI, metadata inspector drawer, thumbnail reuse
    └── styles.css         # Light/dark adaptive styling
```

---

## Local Development

**Requirements:** Node.js 20+

```bash
# Install dev dependencies (TypeScript, Vite, Vitest)
npm install

# Start local dev server
npm run dev

# Run unit & integration test suite (47 tests across 9 suites)
npm test

# Type-check and build production bundle to dist/
npm run build
```

---

## Tech Stack

- **TypeScript 5** (strict mode)
- **Vite 6** (static build, ~23.4 KB gzipped)
- **Vitest 3** (programmatic binary fixtures for PNG, baseline/progressive JPEG, simple/VP8X WebP, fast-start/co64/QuickTime/fragmented MP4/MOV, ZIP, and store lifecycle)
- **Zero runtime dependencies** (`"dependencies": {}`)
