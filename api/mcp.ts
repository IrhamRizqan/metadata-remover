import { formatToMime } from '../src/core/detect';
import { cleanMedia, inspectMedia } from '../src/core/engine';

const MAX_REMOTE_FETCH_BYTES = 25 * 1024 * 1024; // 25 MB fetch cap
const MAX_BASE64_RESPONSE_BYTES = 3 * 1024 * 1024; // Stay safely under Vercel 4.5 MB response limit

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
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

function decodeBase64(b64: string): Uint8Array {
  const cleaned = b64.includes(',') ? b64.split(',').pop() ?? '' : b64;
  const bin = atob(cleaned.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function loadInputBytes(args: Record<string, unknown>): Promise<{ bytes: Uint8Array; fileName: string }> {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  const base64 = typeof args.base64 === 'string' ? args.base64.trim() : '';
  const customName = typeof args.fileName === 'string' && args.fileName.trim() ? args.fileName.trim() : '';

  if (base64) {
    return {
      bytes: decodeBase64(base64),
      fileName: customName || 'media',
    };
  }

  if (!url) {
    throw new Error('Provide either "url" (HTTP/HTTPS media URL) or "base64" (base64-encoded media).');
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid media URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('Private or local network URLs are not allowed.');
  }

  const res = await fetch(parsed.toString(), {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch media URL (HTTP ${res.status}).`);
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > MAX_REMOTE_FETCH_BYTES) {
    throw new Error(`Remote file exceeds ${MAX_REMOTE_FETCH_BYTES / (1024 * 1024)} MB serverless limit.`);
  }

  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_REMOTE_FETCH_BYTES) {
    throw new Error(`Remote file exceeds ${MAX_REMOTE_FETCH_BYTES / (1024 * 1024)} MB serverless limit.`);
  }

  const pathName = parsed.pathname.split('/').pop() || 'media';
  return {
    bytes: buf,
    fileName: customName || pathName,
  };
}

const TOOLS = [
  {
    name: 'inspect_media_metadata',
    description:
      'Inspect a PNG, JPEG, WebP, MP4, or MOV file from a URL or base64 payload for AI-generation and container metadata (C2PA, IPTC DigitalSourceType, ComfyUI/SD prompts, XMP, EXIF, QuickTime tags). Returns each entry with its id and unitId for selective removal.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTP/HTTPS URL of the image or video' },
        base64: { type: 'string', description: 'Base64-encoded image or video bytes (or data URI)' },
      },
    },
  },
  {
    name: 'strip_media_metadata',
    description:
      'Losslessly remove AI-generation and container metadata from a PNG, JPEG, WebP, MP4, or MOV file without re-encoding. Supports selective per-metadata removal via selectedIds.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTP/HTTPS URL of the image or video' },
        base64: { type: 'string', description: 'Base64-encoded image or video bytes (or data URI)' },
        fileName: { type: 'string', description: 'Optional original filename for naming the cleaned output' },
        selectedIds: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional list of metadata entry id or unitId values from inspect_media_metadata to remove. When omitted, all metadata is removed.',
        },
        keepIccProfile: {
          type: 'boolean',
          default: true,
          description: 'Whether to preserve ICC color profiles on images (default: true).',
        },
      },
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

async function handleRpc(req: JsonRpcRequest): Promise<unknown | null> {
  const id = req.id ?? null;
  const method = req.method;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'purepixel-metadata-remover', version: '1.0.0' },
      },
    };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }

  if (method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = params.name;
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<
      string,
      unknown
    >;

    try {
      if (toolName === 'inspect_media_metadata') {
        const { bytes } = await loadInputBytes(args);
        const report = await inspectMedia(bytes);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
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
                      byteSize: e.byteSize,
                    })),
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      if (toolName === 'strip_media_metadata') {
        const { bytes, fileName } = await loadInputBytes(args);
        const keepIccProfile = typeof args.keepIccProfile === 'boolean' ? args.keepIccProfile : true;
        const selectedIds = Array.isArray(args.selectedIds)
          ? args.selectedIds.filter((v): v is string => typeof v === 'string')
          : undefined;

        const result = await cleanMedia(bytes, { keepIccProfile, selectedIds }, fileName);
        const outBytes =
          result.output.length > 0 ? result.output : new Uint8Array(await result.outputBlob.arrayBuffer());
        const mime = formatToMime(result.format);
        const canEmbedBase64 = outBytes.length <= MAX_BASE64_RESPONSE_BYTES;
        const cleanedBase64 = canEmbedBase64 ? encodeBase64(outBytes) : undefined;

        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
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
                      source: e.source,
                    })),
                    ...(canEmbedBase64
                      ? {
                          cleanedBase64,
                          dataUri: `data:${mime};base64,${cleanedBase64}`,
                        }
                      : {
                          note: `Cleaned file (${result.cleanedBytes} bytes) exceeds 3 MB inline base64 limit for Vercel serverless responses.`,
                        }),
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${String(toolName)}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : 'Failed to process media.',
            },
          ],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` },
  };
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(): Promise<Response> {
  return jsonResponse({
    name: 'purepixel-metadata-remover',
    version: '1.0.0',
    protocol: 'MCP Streamable HTTP (stateless JSON-RPC 2.0 via POST)',
    endpoint: 'https://metadataremover.my.id/mcp',
    tools: TOOLS.map((t) => t.name),
  });
}

export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } },
      400,
    );
  }

  if (Array.isArray(payload)) {
    const responses = (await Promise.all(payload.map((item) => handleRpc(item as JsonRpcRequest)))).filter(
      (r) => r !== null,
    );
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    return jsonResponse(responses);
  }

  const response = await handleRpc(payload as JsonRpcRequest);
  if (response === null) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }
  return jsonResponse(response);
}
