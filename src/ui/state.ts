import { formatToMime } from '../core/detect';
import { cleanMedia, inspectMedia } from '../core/engine';
import { BlobByteSource, MemoryByteSource, type ByteSource } from '../core/source';
import { ImageParseError, type CleanResult, type InspectionReport } from '../core/types';

export type FileItemStatus = 'inspecting' | 'ready' | 'cleaning' | 'cleaned' | 'error';

export interface FileItem {
  id: string;
  fileName: string;
  fileSize: number;
  source: ByteSource;
  previewUrl: string | null;
  status: FileItemStatus;
  report: InspectionReport | null;
  cleanResult: CleanResult | null;
  errorMessage: string | null;
  detailsOpen: boolean;
  selectedUnitIds: string[];
}

export interface AppSettings {
  keepIccProfile: boolean;
  autoClean: boolean;
}

export interface UrlLifecycle {
  createObjectUrl: (blob: Blob) => string;
  revokeObjectUrl: (url: string) => void;
}

const defaultLifecycle: UrlLifecycle = {
  createObjectUrl: (blob: Blob) => URL.createObjectURL(blob),
  revokeObjectUrl: (url: string) => URL.revokeObjectURL(url),
};

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class AppStore {
  private items: FileItem[] = [];
  private settings: AppSettings = {
    keepIccProfile: true,
    autoClean: false,
  };
  private listeners = new Set<() => void>();
  private nextId = 1;
  private readonly urls: UrlLifecycle;

  constructor(urls: UrlLifecycle = defaultLifecycle) {
    this.urls = urls;
  }

  getItems(): readonly FileItem[] {
    return this.items;
  }

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  async addFiles(files: File[]): Promise<void> {
    const entries: Array<{ name: string; source: ByteSource; previewBlob?: Blob; readError?: string }> = [];

    for (const file of files) {
      const name = file.name || 'pasted-media';
      // Real browser File/Blob supports slice() - wrap lazily without reading whole file into RAM
      if (typeof file.slice === 'function') {
        entries.push({
          name,
          source: new BlobByteSource(file),
          previewBlob: file,
        });
      } else {
        try {
          const buffer = await file.arrayBuffer();
          entries.push({ name, source: new MemoryByteSource(new Uint8Array(buffer)) });
        } catch {
          entries.push({
            name,
            source: new MemoryByteSource(new Uint8Array(0)),
            readError: 'Could not read file (folders and unreadable files cannot be processed).',
          });
        }
      }
    }

    await this.addSourcesInternal(entries);
  }

  async addEntries(entries: Array<{ name: string; bytes: Uint8Array }>): Promise<void> {
    await this.addSourcesInternal(
      entries.map((e) => ({ name: e.name, source: new MemoryByteSource(e.bytes) })),
    );
  }

  private async addSourcesInternal(
    entries: Array<{ name: string; source: ByteSource; previewBlob?: Blob; readError?: string }>,
  ): Promise<void> {
    const queued: Array<{ id: string; previewBlob?: Blob }> = [];

    for (const entry of entries) {
      const id = `item-${this.nextId++}`;
      const item: FileItem = {
        id,
        fileName: entry.name,
        fileSize: entry.source.size,
        source: entry.source,
        previewUrl: null,
        status: entry.readError ? 'error' : 'inspecting',
        report: null,
        cleanResult: null,
        errorMessage: entry.readError ?? null,
        detailsOpen: false,
        selectedUnitIds: [],
      };
      this.items.push(item);
      if (!entry.readError) {
        queued.push({ id, previewBlob: entry.previewBlob });
      }
    }

    this.emit();

    for (let i = 0; i < queued.length; i++) {
      if (i > 0 && i % 4 === 0) {
        await yieldToEventLoop();
      }
      await this.inspectAndMaybeAutoClean(queued[i].id, queued[i].previewBlob);
    }
  }

  private async inspectAndMaybeAutoClean(id: string, previewBlob?: Blob): Promise<void> {
    const item = this.items.find((it) => it.id === id);
    if (!item) return;

    try {
      const report = await inspectMedia(item.source);
      if (!this.items.includes(item)) return;

      item.report = report;
      item.selectedUnitIds = Array.from(
        new Set(report.entries.map((e) => e.unitId).filter((u): u is string => Boolean(u))),
      );
      item.status = 'ready';

      const blobForPreview =
        previewBlob && previewBlob.type === formatToMime(report.format)
          ? previewBlob
          : new Blob([item.source.toBlobPart(0, item.source.size)], {
              type: formatToMime(report.format),
            });
      item.previewUrl = this.urls.createObjectUrl(blobForPreview);
      this.emit();

      if (this.settings.autoClean) {
        await this.cleanItem(item.id);
      }
    } catch (err) {
      if (!this.items.includes(item)) return;
      item.status = 'error';
      if (err instanceof ImageParseError) {
        item.errorMessage = err.message;
      } else if (err instanceof DOMException && err.name === 'NotReadableError') {
        item.errorMessage = 'Could not read file (folders and unreadable files cannot be processed).';
      } else if (err instanceof Error) {
        item.errorMessage = err.message;
      } else {
        item.errorMessage = 'Unable to parse media file.';
      }
      this.emit();
    }
  }

  async cleanItem(id: string): Promise<CleanResult | null> {
    const item = this.items.find((it) => it.id === id);
    if (!item || item.status === 'error' || item.status === 'inspecting' || item.status === 'cleaning') {
      return null;
    }

    const keepIccSnapshot = this.settings.keepIccProfile;
    const selectedSnapshot = item.report ? [...item.selectedUnitIds] : undefined;
    item.status = 'cleaning';
    this.emit();

    try {
      const result = await cleanMedia(
        item.source,
        { keepIccProfile: keepIccSnapshot, selectedIds: selectedSnapshot },
        item.fileName,
      );
      if (!this.items.includes(item)) return null;

      // Discard stale image result if keepIccProfile changed while cleanMedia was in flight
      if (result.mediaKind === 'image' && this.settings.keepIccProfile !== keepIccSnapshot) {
        item.cleanResult = null;
        item.status = 'ready';
        this.emit();
        if (this.settings.autoClean) {
          return this.cleanItem(item.id);
        }
        return null;
      }

      item.cleanResult = result;
      item.status = 'cleaned';
      this.emit();
      return result;
    } catch (err) {
      if (!this.items.includes(item)) return null;
      item.status = 'error';
      item.errorMessage = err instanceof Error ? err.message : 'Failed to clean media file.';
      this.emit();
      return null;
    }
  }

  async cleanAll(): Promise<void> {
    const targets = this.items.filter((it) => it.status === 'ready').map((it) => it.id);
    for (let i = 0; i < targets.length; i++) {
      if (i > 0 && i % 4 === 0) {
        await yieldToEventLoop();
      }
      await this.cleanItem(targets[i]);
    }
  }

  removeItem(id: string): void {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx === -1) return;
    const [removed] = this.items.splice(idx, 1);
    if (removed.previewUrl) {
      this.urls.revokeObjectUrl(removed.previewUrl);
    }
    this.emit();
  }

  clearAll(): void {
    for (const item of this.items) {
      if (item.previewUrl) {
        this.urls.revokeObjectUrl(item.previewUrl);
      }
    }
    this.items = [];
    this.emit();
  }

  toggleDetails(id: string): void {
    const item = this.items.find((it) => it.id === id);
    if (!item) return;
    item.detailsOpen = !item.detailsOpen;
    this.emit();
  }

  toggleUnitSelection(id: string, unitId: string): void {
    const item = this.items.find((it) => it.id === id);
    if (!item || !item.report) return;
    const set = new Set(item.selectedUnitIds);
    if (set.has(unitId)) {
      set.delete(unitId);
    } else {
      set.add(unitId);
    }
    item.selectedUnitIds = Array.from(set);
    if (item.status === 'cleaned') {
      item.cleanResult = null;
      item.status = 'ready';
    }
    this.emit();
  }

  setUnitSelectionPreset(id: string, preset: 'all' | 'ai' | 'none'): void {
    const item = this.items.find((it) => it.id === id);
    if (!item || !item.report) return;
    if (preset === 'none') {
      item.selectedUnitIds = [];
    } else if (preset === 'ai') {
      item.selectedUnitIds = Array.from(
        new Set(
          item.report.entries
            .filter((e) => e.category === 'ai')
            .map((e) => e.unitId)
            .filter((u): u is string => Boolean(u)),
        ),
      );
    } else {
      item.selectedUnitIds = Array.from(
        new Set(item.report.entries.map((e) => e.unitId).filter((u): u is string => Boolean(u))),
      );
    }
    if (item.status === 'cleaned') {
      item.cleanResult = null;
      item.status = 'ready';
    }
    this.emit();
  }

  async setKeepIccProfile(value: boolean): Promise<void> {
    if (this.settings.keepIccProfile === value) return;
    this.settings.keepIccProfile = value;

    for (const item of this.items) {
      // ICC toggle applies only to image items, not videos
      if (item.status === 'cleaned' && item.report?.mediaKind === 'image') {
        item.cleanResult = null;
        item.status = 'ready';
      }
    }
    this.emit();

    if (this.settings.autoClean) {
      await this.cleanAll();
    }
  }

  async setAutoClean(value: boolean): Promise<void> {
    if (this.settings.autoClean === value) return;
    this.settings.autoClean = value;
    this.emit();

    if (value) {
      await this.cleanAll();
    }
  }
}
