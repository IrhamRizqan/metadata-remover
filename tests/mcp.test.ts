import { describe, it, expect } from 'vitest';
import { GET, OPTIONS, POST } from '../src/mcp/handler';
import { asciiBytes, buildPngFixture } from './fixtures';

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

describe('remote Vercel MCP endpoint (/api/mcp)', () => {
  it('handles OPTIONS CORS preflight and GET discovery', async () => {
    const optRes = await OPTIONS();
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    const info = await getRes.json();
    expect(info.tools).toEqual(['inspect_media_metadata', 'strip_media_metadata']);
  });

  it('handles initialize, tools/list, inspect_media_metadata, and selective strip_media_metadata', async () => {
    const initRes = await POST(
      new Request('https://metadataremover.my.id/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'muse.ai', version: '1.0' } },
        }),
      }),
    );
    const initJson = await initRes.json();
    expect(initJson.result.serverInfo.name).toBe('purepixel-metadata-remover');

    const png = buildPngFixture({
      extraChunks: [
        { type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') },
        { type: 'tEXt', data: asciiBytes('Author\0Irham') },
      ],
    });
    const b64 = encodeBase64(png);

    const inspectRes = await POST(
      new Request('https://metadataremover.my.id/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'inspect_media_metadata',
            arguments: { base64: b64 },
          },
        }),
      }),
    );
    const inspectJson = await inspectRes.json();
    const report = JSON.parse(inspectJson.result.content[0].text);
    expect(report.aiCount).toBe(1);
    expect(report.otherCount).toBe(1);

    const aiEntryId = report.entries.find((e: { category: string }) => e.category === 'ai').id;
    const stripRes = await POST(
      new Request('https://metadataremover.my.id/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'strip_media_metadata',
            arguments: {
              base64: b64,
              fileName: 'gen.png',
              selectedIds: [aiEntryId],
            },
          },
        }),
      }),
    );
    const stripJson = await stripRes.json();
    const cleaned = JSON.parse(stripJson.result.content[0].text);
    expect(cleaned.outputFileName).toBe('gen-clean.png');
    expect(cleaned.pixelDigestMatched).toBe(true);
    expect(cleaned.remainingCount).toBe(1);
    expect(cleaned.remainingEntries[0].category).toBe('other');
    expect(typeof cleaned.cleanedBase64).toBe('string');
  });
});
