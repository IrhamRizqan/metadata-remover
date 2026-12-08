import type { MetadataEntry } from '../core/types';
import { buildZipBlob } from '../core/zip';
import { AppStore, type FileItem } from './state';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderEntryList(
  title: string,
  entries: MetadataEntry[],
  selectedSet: Set<string>,
  onToggleUnit: (unitId: string) => void,
): HTMLElement {
  const group = el('div');
  group.appendChild(el('h4', 'drawer-group-title', title));
  const list = el('div', 'entry-list');

  for (const entry of entries) {
    const item = el('div', 'entry-item');
    const head = el('div', 'entry-head');
    if (entry.unitId) {
      const labelWrap = document.createElement('label');
      labelWrap.className = 'entry-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selectedSet.has(entry.unitId);
      const uid = entry.unitId;
      cb.addEventListener('change', () => onToggleUnit(uid));
      labelWrap.appendChild(cb);
      labelWrap.appendChild(el('span', 'entry-label', entry.label));
      head.appendChild(labelWrap);
    } else {
      head.appendChild(el('span', 'entry-label', entry.label));
    }
    head.appendChild(el('span', 'entry-source', `${entry.source} · ${formatBytes(entry.byteSize)}`));
    item.appendChild(head);

    const raw = el('pre', 'entry-raw', entry.rawValue);
    item.appendChild(raw);

    if (entry.rawValue.length > 0 && typeof navigator !== 'undefined' && navigator.clipboard) {
      const foot = el('div', 'entry-foot');
      const copyBtn = el('button', 'btn btn-xs', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(entry.rawValue).then(
          () => {
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1200);
          },
          () => {},
        );
      });
      foot.appendChild(copyBtn);
      item.appendChild(foot);
    }

    list.appendChild(item);
  }

  group.appendChild(list);
  return group;
}

type ThumbCache = Map<string, { url: string; node: HTMLImageElement | HTMLVideoElement }>;

function renderCard(item: FileItem, store: AppStore, thumbCache: ThumbCache): HTMLElement {
  const card = el('article', 'card');
  const main = el('div', 'card-main');

  // Thumbnail (reuses mounted <img>/<video> node per item.id to prevent flicker/re-decode)
  const thumb = el('div', 'thumb');
  if (item.previewUrl && item.report?.mediaKind === 'video') {
    const cached = thumbCache.get(item.id);
    let video: HTMLVideoElement;
    if (cached && cached.url === item.previewUrl && cached.node instanceof HTMLVideoElement) {
      video = cached.node;
    } else {
      video = document.createElement('video');
      video.src = item.previewUrl;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.setAttribute('aria-label', item.fileName);
      thumbCache.set(item.id, { url: item.previewUrl, node: video });
    }
    thumb.appendChild(video);
    thumb.appendChild(el('span', 'thumb-badge', item.report.format.toUpperCase()));
  } else if (item.previewUrl) {
    const cached = thumbCache.get(item.id);
    let img: HTMLImageElement;
    if (cached && cached.url === item.previewUrl && cached.node instanceof HTMLImageElement) {
      img = cached.node;
    } else {
      img = document.createElement('img');
      img.src = item.previewUrl;
      img.alt = item.fileName;
      thumbCache.set(item.id, { url: item.previewUrl, node: img });
    }
    thumb.appendChild(img);
  } else {
    thumb.textContent = item.status === 'error' ? 'ERR' : '...';
  }
  main.appendChild(thumb);

  // Info column
  const info = el('div', 'card-info');
  const titleRow = el('div', 'card-title-row');
  titleRow.appendChild(el('span', 'filename', item.fileName));
  if (item.report) {
    const parts: string[] = [item.report.format.toUpperCase()];
    if (item.report.dimensions) {
      parts.push(`${item.report.dimensions.width}×${item.report.dimensions.height}`);
    }
    if (item.report.durationSeconds !== undefined && item.report.durationSeconds > 0) {
      parts.push(formatDuration(item.report.durationSeconds));
    }
    parts.push(formatBytes(item.report.fileSize));
    titleRow.appendChild(el('span', 'meta-line', parts.join(' · ')));
  } else {
    titleRow.appendChild(el('span', 'meta-line', formatBytes(item.fileSize)));
  }
  info.appendChild(titleRow);

  if (item.status === 'inspecting') {
    info.appendChild(el('span', 'meta-line', 'Inspecting binary container...'));
  } else if (item.status === 'error') {
    info.appendChild(el('div', 'notice-error', item.errorMessage ?? 'Unable to process file.'));
  } else if (item.report) {
    const badges = el('div', 'badges');

    if (item.status === 'cleaned' && item.cleanResult) {
      const remaining = item.cleanResult.after.entries.length;
      badges.appendChild(
        el(
          'span',
          remaining === 0 ? 'badge badge-ok' : 'badge badge-warn',
          remaining === 0 ? 'Clean · 0 metadata remaining' : `${remaining} metadata remaining`,
        ),
      );
      if (item.cleanResult.iccPreserved) {
        badges.appendChild(
          el(
            'span',
            'badge badge-other',
            item.report.iccProfileName
              ? `ICC preserved (${item.report.iccProfileName})`
              : 'ICC profile preserved',
          ),
        );
      }
      info.appendChild(badges);

      const deltaText =
        item.cleanResult.bytesRemoved > 0
          ? `${formatBytes(item.cleanResult.originalBytes)} → ${formatBytes(item.cleanResult.cleanedBytes)} (−${formatBytes(item.cleanResult.bytesRemoved)})`
          : `${formatBytes(item.cleanResult.cleanedBytes)} (already minimal)`;
      const losslessLabel =
        item.cleanResult.mediaKind === 'video'
          ? 'Media streams 100% identical'
          : 'Pixels 100% identical';
      const proofText = item.cleanResult.pixelDigestMatched
        ? `${deltaText} · ${losslessLabel}`
        : `${deltaText} · Stream digest mismatch`;
      info.appendChild(
        el('div', item.cleanResult.pixelDigestMatched ? 'proof-line' : 'notice-error', proofText),
      );
    } else {
      if (item.report.aiCount > 0) {
        badges.appendChild(el('span', 'badge badge-ai', `AI Traces (${item.report.aiCount})`));
        for (const entry of item.report.entries.filter((e) => e.category === 'ai').slice(0, 3)) {
          badges.appendChild(el('span', 'badge badge-ai', entry.label));
        }
      }
      if (item.report.otherCount > 0) {
        badges.appendChild(el('span', 'badge badge-other', `Other Metadata (${item.report.otherCount})`));
      }
      if (item.report.entries.length === 0) {
        badges.appendChild(el('span', 'badge badge-ok', 'Already clean · 0 metadata'));
      }
      if (item.report.hasIccProfile) {
        badges.appendChild(
          el(
            'span',
            'badge badge-other',
            item.report.iccProfileName ? `ICC: ${item.report.iccProfileName}` : 'ICC profile present',
          ),
        );
      }
      info.appendChild(badges);
    }

    if (item.report.orientationWarning) {
      info.appendChild(
        el(
          'div',
          'notice-warn',
          'EXIF orientation tag detected (rotated). Stripping EXIF may change display rotation in some viewers.',
        ),
      );
    }

    if (item.report.entries.length > 0) {
      const toggleLabel = item.detailsOpen
        ? '▾ Hide metadata details'
        : item.status === 'cleaned'
          ? `▸ What was removed (${item.report.entries.length})`
          : `▸ Inspect metadata (${item.report.entries.length})`;
      const drawerBtn = el('button', 'drawer-toggle', toggleLabel);
      drawerBtn.type = 'button';
      drawerBtn.addEventListener('click', () => store.toggleDetails(item.id));
      info.appendChild(drawerBtn);
    }
  }

  main.appendChild(info);

  // Actions column
  const actions = el('div', 'card-actions');
  if (item.status === 'ready') {
    const cleanBtn = el('button', 'btn btn-primary', 'Clean & Download');
    cleanBtn.type = 'button';
    cleanBtn.addEventListener('click', async () => {
      const res = await store.cleanItem(item.id);
      if (res) {
        triggerBlobDownload(res.outputBlob, res.outputFileName);
      }
    });
    actions.appendChild(cleanBtn);
  } else if (item.status === 'cleaning') {
    const busyBtn = el('button', 'btn btn-primary', 'Cleaning...');
    busyBtn.type = 'button';
    busyBtn.disabled = true;
    actions.appendChild(busyBtn);
  } else if (item.status === 'cleaned' && item.cleanResult) {
    const res = item.cleanResult;
    const dlBtn = el('button', 'btn btn-primary', 'Download');
    dlBtn.type = 'button';
    dlBtn.addEventListener('click', () => {
      triggerBlobDownload(res.outputBlob, res.outputFileName);
    });
    actions.appendChild(dlBtn);
  }

  const removeBtn = el('button', 'btn btn-ghost', '✕');
  removeBtn.type = 'button';
  removeBtn.title = 'Remove file';
  removeBtn.setAttribute('aria-label', `Remove ${item.fileName}`);
  removeBtn.addEventListener('click', () => store.removeItem(item.id));
  actions.appendChild(removeBtn);

  main.appendChild(actions);
  card.appendChild(main);

  // Collapsible metadata details drawer
  if (item.detailsOpen && item.report && item.report.entries.length > 0) {
    const drawer = el('div', 'drawer');
    const selectedSet = new Set(item.selectedUnitIds);
    const onToggleUnit = (unitId: string) => store.toggleUnitSelection(item.id, unitId);

    const toolbar = el('div', 'drawer-toolbar');
    toolbar.appendChild(
      el('span', 'drawer-toolbar-label', `Selected for removal (${selectedSet.size} unit${selectedSet.size === 1 ? '' : 's'}):`),
    );
    const presetBtns = el('div', 'drawer-presets');
    for (const [preset, label] of [
      ['all', 'All'],
      ['ai', 'AI only'],
      ['none', 'None'],
    ] as const) {
      const btn = el('button', 'btn btn-xs', label);
      btn.type = 'button';
      btn.addEventListener('click', () => store.setUnitSelectionPreset(item.id, preset));
      presetBtns.appendChild(btn);
    }
    toolbar.appendChild(presetBtns);
    drawer.appendChild(toolbar);

    const aiEntries = item.report.entries.filter((e) => e.category === 'ai');
    const otherEntries = item.report.entries.filter((e) => e.category === 'other');

    if (aiEntries.length > 0) {
      drawer.appendChild(renderEntryList(`AI Traces (${aiEntries.length})`, aiEntries, selectedSet, onToggleUnit));
    }
    if (otherEntries.length > 0) {
      drawer.appendChild(
        renderEntryList(`Other Metadata (${otherEntries.length})`, otherEntries, selectedSet, onToggleUnit),
      );
    }
    card.appendChild(drawer);
  }

  return card;
}

export function mountApp(root: HTMLElement): void {
  const store = new AppStore();
  const thumbCache: ThumbCache = new Map();
  let zipError: string | null = null;
  let zipBusy = false;

  const shell = el('div', 'shell');

  // Header
  const header = el('header', 'header');
  const brand = el('div', 'brand');
  brand.appendChild(el('span', 'brand-mark', 'PP'));
  brand.appendChild(el('h1', undefined, 'PurePixel'));
  header.appendChild(brand);
  header.appendChild(
    el('p', 'tagline', 'Lossless AI image & video metadata inspector & remover · 100% local in browser'),
  );
  shell.appendChild(header);

  // Dropzone + hidden file input
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.accept = 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,.mp4,.mov';
  fileInput.className = 'sr-only';
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      zipError = null;
      void store.addFiles(Array.from(fileInput.files));
      fileInput.value = '';
    }
  });

  const dropzone = el('div', 'dropzone');
  dropzone.tabIndex = 0;
  dropzone.setAttribute('role', 'button');
  dropzone.setAttribute('aria-label', 'Drop or choose PNG, JPEG, WebP, MP4, or MOV files');
  dropzone.appendChild(
    el('p', 'dropzone-title', 'Drop images or videos (PNG, JPEG, WebP, MP4, MOV) - or click to browse'),
  );
  const sub = el('p', 'dropzone-sub');
  sub.append('Or paste images with ');
  sub.appendChild(el('kbd', undefined, 'Ctrl+V'));
  sub.append(' · No uploads · Zero re-encoding');
  dropzone.appendChild(sub);

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  shell.appendChild(fileInput);
  shell.appendChild(dropzone);

  // Dynamic body container (toolbar + zip error + file cards)
  const dynamicHost = el('main');
  dynamicHost.style.display = 'flex';
  dynamicHost.style.flexDirection = 'column';
  dynamicHost.style.gap = '14px';
  shell.appendChild(dynamicHost);

  // Honest footer note
  const footer = el(
    'footer',
    'footer',
    'Runs 100% locally in your browser by stripping binary container metadata (C2PA, IPTC DigitalSourceType, XMP, EXIF, PNG prompts, MP4/MOV udta/meta/uuid) without re-encoding pixels or video/audio streams. Visible corner logos and invisible pixel/audio watermarks (such as Google SynthID) are baked into media streams and are not removed.',
  );
  shell.appendChild(footer);

  // Full-window drag overlay
  const overlay = el('div', 'drag-overlay');
  overlay.appendChild(el('div', 'drag-overlay-box', 'Drop images or videos to inspect & clean locally'));

  root.replaceChildren(shell, overlay);

  // Window-level drag & drop + clipboard paste
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    overlay.classList.add('is-visible');
    dropzone.classList.add('is-dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      overlay.classList.remove('is-visible');
      dropzone.classList.remove('is-dragging');
    }
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.remove('is-visible');
    dropzone.classList.remove('is-dragging');
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      zipError = null;
      void store.addFiles(Array.from(files));
    }
  });

  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      zipError = null;
      void store.addFiles(files);
    }
  });

  const render = (): void => {
    const items = store.getItems();
    const settings = store.getSettings();
    dynamicHost.replaceChildren();

    if (items.length === 0) {
      thumbCache.clear();
      zipError = null;
      return;
    }

    const activeIds = new Set(items.map((it) => it.id));
    for (const key of thumbCache.keys()) {
      if (!activeIds.has(key)) thumbCache.delete(key);
    }

    // Toolbar
    const toolbar = el('section', 'toolbar');
    const toggles = el('div', 'toggles');

    const iccLabel = el('label', 'toggle');
    const iccBox = document.createElement('input');
    iccBox.type = 'checkbox';
    iccBox.checked = settings.keepIccProfile;
    iccBox.addEventListener('change', () => {
      void store.setKeepIccProfile(iccBox.checked);
    });
    iccLabel.append(iccBox, 'Keep ICC color profile (images)');
    toggles.appendChild(iccLabel);

    const autoLabel = el('label', 'toggle');
    const autoBox = document.createElement('input');
    autoBox.type = 'checkbox';
    autoBox.checked = settings.autoClean;
    autoBox.addEventListener('change', () => {
      void store.setAutoClean(autoBox.checked);
    });
    autoLabel.append(autoBox, 'Auto-clean on drop');
    toggles.appendChild(autoLabel);

    toolbar.appendChild(toggles);

    const batchActions = el('div', 'batch-actions');
    const readyCount = items.filter((it) => it.status === 'ready').length;
    const cleanedItems = items.filter((it) => it.status === 'cleaned' && it.cleanResult !== null);

    if (readyCount > 0) {
      const cleanAllBtn = el('button', 'btn btn-primary', `Clean All (${readyCount})`);
      cleanAllBtn.type = 'button';
      cleanAllBtn.addEventListener('click', () => {
        void store.cleanAll();
      });
      batchActions.appendChild(cleanAllBtn);
    }

    if (cleanedItems.length >= 2) {
      const zipBtn = el(
        'button',
        'btn btn-primary',
        zipBusy ? 'Packing ZIP...' : `Download All (.zip · ${cleanedItems.length})`,
      );
      zipBtn.type = 'button';
      zipBtn.disabled = zipBusy;
      zipBtn.addEventListener('click', async () => {
        zipBusy = true;
        zipError = null;
        render();
        try {
          const zipBlob = await buildZipBlob(
            cleanedItems.map((it) => ({
              name: it.cleanResult!.outputFileName,
              data: it.cleanResult!.outputBlob,
            })),
          );
          triggerBlobDownload(zipBlob, 'purepixel-cleaned.zip');
        } catch (err) {
          zipError = err instanceof Error ? err.message : 'Unable to create ZIP archive.';
        } finally {
          zipBusy = false;
          render();
        }
      });
      batchActions.appendChild(zipBtn);
    } else if (cleanedItems.length === 1 && readyCount === 0) {
      const dlSingleBtn = el('button', 'btn', 'Download Cleaned');
      dlSingleBtn.type = 'button';
      dlSingleBtn.addEventListener('click', () => {
        const res = cleanedItems[0].cleanResult!;
        triggerBlobDownload(res.outputBlob, res.outputFileName);
      });
      batchActions.appendChild(dlSingleBtn);
    }

    const clearBtn = el('button', 'btn', 'Clear All');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      zipError = null;
      store.clearAll();
    });
    batchActions.appendChild(clearBtn);

    toolbar.appendChild(batchActions);
    dynamicHost.appendChild(toolbar);

    if (zipError) {
      dynamicHost.appendChild(el('div', 'notice-error', zipError));
    }

    // File cards
    const list = el('section', 'list');
    for (const item of items) {
      list.appendChild(renderCard(item, store, thumbCache));
    }
    dynamicHost.appendChild(list);
  };

  store.subscribe(render);
  render();
}
