/*
 * LyricsFlow TTML Composer — IndexedDB Persistence, Snapshots, Queue & Backup
 * 100% client-side local storage with zero external servers.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type {
  SavedProjectRecord,
  SongQueueItem,
  TrackMetadata,
} from '../types.ts';

const DB_NAME = 'lyricsflow_composer_db_v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_QUEUE = 'song_queue';
const STORE_KV = 'kv';

const LS_QUEUE_FALLBACK = 'lyricsflow_queue_v1';
const LS_LEARNED_SPLITS = 'lyricsflow_learned_splits_v1';
const LS_GENIUS_TOKEN = 'lyricsflow_genius_token_v1';
const LS_GENIUS_PROXY = 'lyricsflow_genius_proxy_v1';
const LS_KEYBINDINGS = 'lyricsflow_keybindings_v1';
const LS_APPEARANCE = 'lyricsflow_appearance_v1';

export function createDefaultMetadata(title = '', artists: string[] = []): TrackMetadata {
  return {
    title,
    artists,
    album: '',
    year: '',
    isrc: '',
    explicit: false,
    timingMode: 'Word',
    songwriters: [],
    appleMusicId: '',
    spotifyId: '',
    ncmMusicId: '',
    qqMusicId: '',
    ttmlAuthorGithub: '',
    ttmlAuthorGithubLogin: '',
    copyright: '',
    coverDataUrl: '',
    audioDurationSec: null,
    audioSha256: '',
    customMeta: {},
  };
}

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function saveProjectRecord(record: SavedProjectRecord): Promise<void> {
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listProjectRecords(): Promise<SavedProjectRecord[]> {
  const db = await openDB();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const list = (req.result as SavedProjectRecord[]) || [];
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(list);
    };
    req.onerror = () => resolve([]);
  });
}

export async function getProjectRecord(id: string): Promise<SavedProjectRecord | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(id);
    req.onsuccess = () => resolve((req.result as SavedProjectRecord) ?? null);
    req.onerror = () => resolve(null);
  });
}

export async function deleteProjectRecord(id: string): Promise<void> {
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function saveAutosaveDraft(xml: string, fileName: string): Promise<void> {
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).put({
      key: 'crash_recovery_draft',
      xml,
      fileName,
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function loadAutosaveDraft(): Promise<{
  xml: string;
  fileName: string;
  savedAt: number;
} | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_KV, 'readonly');
    const req = tx.objectStore(STORE_KV).get('crash_recovery_draft');
    req.onsuccess = () => {
      const res = req.result as { xml: string; fileName: string; savedAt: number } | undefined;
      resolve(res ?? null);
    };
    req.onerror = () => resolve(null);
  });
}

export async function listSongQueue(): Promise<SongQueueItem[]> {
  const db = await openDB();
  if (!db) {
    try {
      return JSON.parse(localStorage.getItem(LS_QUEUE_FALLBACK) || '[]') as SongQueueItem[];
    } catch {
      return [];
    }
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_QUEUE, 'readonly');
    const req = tx.objectStore(STORE_QUEUE).getAll();
    req.onsuccess = () => {
      const list = (req.result as SongQueueItem[]) || [];
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(list);
    };
    req.onerror = () => resolve([]);
  });
}

export async function upsertSongQueueItem(item: SongQueueItem): Promise<void> {
  const db = await openDB();
  if (!db) {
    const items = await listSongQueue();
    const idx = items.findIndex((x) => x.id === item.id);
    if (idx >= 0) items[idx] = item;
    else items.unshift(item);
    localStorage.setItem(LS_QUEUE_FALLBACK, JSON.stringify(items));
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function deleteSongQueueItem(id: string): Promise<void> {
  const db = await openDB();
  if (!db) {
    const items = (await listSongQueue()).filter((x) => x.id !== id);
    localStorage.setItem(LS_QUEUE_FALLBACK, JSON.stringify(items));
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export function loadLearnedSplits(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(LS_LEARNED_SPLITS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const safe: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (Array.isArray(v) && v.every((s) => typeof s === 'string')) {
        safe[k] = v;
      }
    }
    return safe;
  } catch {
    return {};
  }
}

export function saveLearnedSplits(splits: Record<string, string[]>): void {
  try {
    localStorage.setItem(LS_LEARNED_SPLITS, JSON.stringify(splits));
  } catch {
    // Ignore storage quota errors
  }
}

export function getGeniusConfig(): { token: string; proxyUrl: string } {
  try {
    return {
      token: localStorage.getItem(LS_GENIUS_TOKEN) || '',
      proxyUrl: localStorage.getItem(LS_GENIUS_PROXY) || '',
    };
  } catch {
    return { token: '', proxyUrl: '' };
  }
}

export function saveGeniusConfig(token: string, proxyUrl: string): void {
  try {
    localStorage.setItem(LS_GENIUS_TOKEN, token.trim());
    localStorage.setItem(LS_GENIUS_PROXY, proxyUrl.trim());
  } catch {
    // Ignore
  }
}

export interface AppearanceConfig {
  theme: 'light' | 'dark' | 'oled';
  scale: number;
  editorFontSize: number;
  reducedMotion: boolean;
  syncByRomanization: boolean;
  latencyOffsetMs: number;
}

export function loadAppearance(): AppearanceConfig {
  const defaults: AppearanceConfig = {
    theme: 'dark',
    scale: 100,
    editorFontSize: 15,
    reducedMotion: false,
    syncByRomanization: false,
    latencyOffsetMs: 0,
  };
  try {
    const raw = localStorage.getItem(LS_APPEARANCE);
    if (!raw) return defaults;
    return { ...defaults, ...(JSON.parse(raw) as Partial<AppearanceConfig>) };
  } catch {
    return defaults;
  }
}

export function saveAppearance(cfg: AppearanceConfig): void {
  try {
    localStorage.setItem(LS_APPEARANCE, JSON.stringify(cfg));
  } catch {
    // Ignore
  }
}

export interface WorkspaceBackupBundle {
  version: 1;
  exportedAt: string;
  customDict: Record<string, string>;
  learnedSplits: Record<string, string[]>;
  appearance: AppearanceConfig;
  keybindings: Record<string, string>;
  projects: SavedProjectRecord[];
  queue: SongQueueItem[];
}

export async function exportWorkspaceBackup(
  customDict: Record<string, string>,
): Promise<WorkspaceBackupBundle> {
  const [projects, queue] = await Promise.all([listProjectRecords(), listSongQueue()]);
  let keybindings: Record<string, string> = {};
  try {
    keybindings = JSON.parse(localStorage.getItem(LS_KEYBINDINGS) || '{}') as Record<string, string>;
  } catch {
    keybindings = {};
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    customDict,
    learnedSplits: loadLearnedSplits(),
    appearance: loadAppearance(),
    keybindings,
    projects,
    queue,
  };
}

export async function importWorkspaceBackup(bundle: WorkspaceBackupBundle): Promise<void> {
  if (!bundle || bundle.version !== 1) {
    throw new Error('Invalid LyricsFlow backup bundle.');
  }
  if (bundle.learnedSplits) saveLearnedSplits(bundle.learnedSplits);
  if (bundle.appearance) saveAppearance(bundle.appearance);
  if (bundle.keybindings) {
    localStorage.setItem(LS_KEYBINDINGS, JSON.stringify(bundle.keybindings));
  }
  if (Array.isArray(bundle.projects)) {
    for (const proj of bundle.projects) {
      await saveProjectRecord(proj);
    }
  }
  if (Array.isArray(bundle.queue)) {
    for (const item of bundle.queue) {
      await upsertSongQueueItem(item);
    }
  }
}

export async function estimateStorageUsage(): Promise<{ usedMB: number; quotaMB: number }> {
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return {
      usedMB: Math.round(((est.usage || 0) / (1024 * 1024)) * 10) / 10,
      quotaMB: Math.round(((est.quota || 0) / (1024 * 1024)) * 10) / 10,
    };
  }
  return { usedMB: 0, quotaMB: 0 };
}

const LS_REGEX_RULES = 'lyricsflow_regex_rules_v1';

export function loadCustomRegexRules(): import('../types.ts').CustomRegexRule[] {
  try {
    const raw = localStorage.getItem(LS_REGEX_RULES);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomRegexRules(rules: import('../types.ts').CustomRegexRule[]): void {
  try {
    localStorage.setItem(LS_REGEX_RULES, JSON.stringify(rules));
  } catch {
    // Ignore storage quota errors
  }
}
