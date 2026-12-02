import { describe, it, expect, vi } from 'vitest';
import { AppStore } from '../src/ui/state';
import { asciiBytes, buildPngFixture } from './fixtures';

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
});
