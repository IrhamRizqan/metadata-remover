import { describe, it, expect, vi } from 'vitest';
import { AppStore } from '../src/ui/state';
import {
  asciiBytes,
  buildMp4Fixture,
  buildPngFixture,
  C2PA_UUID_BYTES,
  makeUuidBox,
} from './fixtures';

describe('AppStore batch state & lifecycle', () => {
  it('isolates corrupt files from valid files in the same batch (Review Focus #5)', async () => {
    const revoke = vi.fn();
    const store = new AppStore({
      createObjectUrl: () => 'blob:mock',
      revokeObjectUrl: revoke,
    });

    await store.addEntries([
      { name: 'bad.png', bytes: new Uint8Array([0, 1, 2]) },
      {
        name: 'good.png',
        bytes: buildPngFixture({
          extraChunks: [{ type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') }],
        }),
      },
    ]);

    const items = store.getItems();
    expect(items).toHaveLength(2);
    expect(items[0].status).toBe('error');
    expect(items[0].errorMessage).toBeTruthy();
    expect(items[1].status).toBe('ready');
    expect(items[1].report?.aiCount).toBe(1);
  });

  it('invalidates cleaned results when keepIccProfile toggles and auto-cleans when autoClean=true', async () => {
    const store = new AppStore({
      createObjectUrl: () => 'blob:mock',
      revokeObjectUrl: vi.fn(),
    });
    const png = buildPngFixture({
      extraChunks: [{ type: 'tEXt', data: asciiBytes('prompt\0{"1":{}}') }],
    });

    await store.addEntries([{ name: 'a.png', bytes: png }]);
    const id = store.getItems()[0].id;

    await store.cleanItem(id);
    expect(store.getItems()[0].status).toBe('cleaned');
    expect(store.getItems()[0].cleanResult?.after.entries).toHaveLength(0);

    await store.setKeepIccProfile(false);
    expect(store.getItems()[0].status).toBe('ready');
    expect(store.getItems()[0].cleanResult).toBeNull();

    await store.setAutoClean(true);
    expect(store.getItems()[0].status).toBe('cleaned');
    expect(store.getItems()[0].cleanResult?.pixelDigestMatched).toBe(true);
  });

  it('revokes object URLs on removeItem and clearAll', async () => {
    const revoke = vi.fn();
    let idx = 0;
    const store = new AppStore({
      createObjectUrl: () => `blob:mock-${++idx}`,
      revokeObjectUrl: revoke,
    });

    await store.addEntries([
      { name: '1.png', bytes: buildPngFixture() },
      { name: '2.png', bytes: buildPngFixture() },
    ]);

    store.removeItem(store.getItems()[0].id);
    expect(revoke).toHaveBeenCalledWith('blob:mock-1');

    store.clearAll();
    expect(revoke).toHaveBeenCalledWith('blob:mock-2');
    expect(store.getItems()).toHaveLength(0);
  });

  it('isolates unreadable File.arrayBuffer() rejections from valid sibling files in addFiles', async () => {
    const store = new AppStore({
      createObjectUrl: () => 'blob:mock',
      revokeObjectUrl: vi.fn(),
    });

    const folderLikeFile = {
      name: 'DroppedFolder',
      arrayBuffer: () => Promise.reject(new DOMException('A requested file could not be read', 'NotReadableError')),
    } as unknown as File;

    const validBytes = buildPngFixture({
      extraChunks: [{ type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') }],
    });
    const validFile = {
      name: 'ok.png',
      arrayBuffer: () => Promise.resolve(validBytes.buffer.slice(validBytes.byteOffset, validBytes.byteOffset + validBytes.byteLength)),
    } as unknown as File;

    await store.addFiles([folderLikeFile, validFile]);

    const items = store.getItems();
    expect(items).toHaveLength(2);
    expect(items[0].status).toBe('error');
    expect(items[0].fileName).toBe('DroppedFolder');
    expect(items[1].status).toBe('ready');
    expect(items[1].report?.aiCount).toBe(1);
  });

  it('prevents stale keepIccProfile output when toggled mid-flight during cleanItem', async () => {
    const store = new AppStore({
      createObjectUrl: () => 'blob:mock',
      revokeObjectUrl: vi.fn(),
    });
    const iccpData = new Uint8Array([
      ...asciiBytes('Display P3\0'),
      0,
      0x78,
      0x9c,
      0x03,
      0x00,
      0x00,
      0x00,
      0x00,
      0x01,
    ]);
    const png = buildPngFixture({
      extraChunks: [
        { type: 'iCCP', data: iccpData },
        { type: 'tEXt', data: asciiBytes('prompt\0{"1":{}}') },
      ],
    });

    await store.addEntries([{ name: 'race.png', bytes: png }]);
    const id = store.getItems()[0].id;

    // Start cleaning while keepIccProfile=true, then immediately flip to false before await finishes
    const cleanPromise = store.cleanItem(id);
    const togglePromise = store.setKeepIccProfile(false);
    await Promise.all([cleanPromise, togglePromise]);

    const item = store.getItems()[0];
    // Must never end up cleaned with iccPreserved=true while keepIccProfile is false
    expect(item.status).toBe('ready');
    expect(item.cleanResult).toBeNull();
  });

  it('handles mixed PNG + MP4 batches without reading whole video via arrayBuffer() and keeps cleaned video intact when ICC toggles (Review Focus #5)', async () => {
    const store = new AppStore({
      createObjectUrl: () => 'blob:mock',
      revokeObjectUrl: vi.fn(),
    });

    const pngBytes = buildPngFixture({
      extraChunks: [{ type: 'caBX', data: asciiBytes('jumb c2pa OpenAI') }],
    });
    const { bytes: mp4Bytes } = buildMp4Fixture({
      topLevelBeforeMoov: [makeUuidBox(C2PA_UUID_BYTES, asciiBytes('jumb c2pa OpenAI Sora'))],
    });

    const pngFile = new File([new Uint8Array(pngBytes)], 'pic.png', { type: 'image/png' });
    const mp4File = new File([new Uint8Array(mp4Bytes)], 'clip.mp4', { type: 'video/mp4' });
    // Ensure whole-file arrayBuffer() is never called on video ingestion
    const wholeArrayBufferSpy = vi.spyOn(mp4File, 'arrayBuffer');

    await store.addFiles([pngFile, mp4File]);
    expect(wholeArrayBufferSpy).not.toHaveBeenCalled();

    const items = store.getItems();
    expect(items).toHaveLength(2);
    expect(items[0].report?.mediaKind).toBe('image');
    expect(items[1].report?.mediaKind).toBe('video');
    expect(items[1].report?.aiCount).toBe(1);

    await store.cleanAll();
    expect(items[0].status).toBe('cleaned');
    expect(items[1].status).toBe('cleaned');

    // Toggling Keep ICC color profile resets image item only, NOT cleaned video item!
    await store.setKeepIccProfile(false);
    expect(store.getItems()[0].status).toBe('ready');
    expect(store.getItems()[1].status).toBe('cleaned');
    expect(store.getItems()[1].cleanResult?.outputBlob.size).toBeGreaterThan(0);
  });
});
