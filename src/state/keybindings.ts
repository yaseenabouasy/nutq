/*
 * LyricsFlow TTML Composer — Remappable Keyboard Shortcut Registry
 * Supports presets (LyricsFlow, AMLL/Spicy, Better Lyrics Composer) and conflict detection.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

export type ShortcutPresetId = 'lyricsflow' | 'amll' | 'composer';

export interface ShortcutCommand {
  id: string;
  label: string;
  category: 'Playback' | 'Sync' | 'Edit' | 'Navigation' | 'Tools';
  defaultKey: string;
}

export const SHORTCUT_COMMANDS: ShortcutCommand[] = [
  { id: 'playback.toggle', label: 'Play / Pause', category: 'Playback', defaultKey: 'Space' },
  { id: 'playback.seekBack', label: 'Seek Backward 2s', category: 'Playback', defaultKey: 'ArrowLeft' },
  { id: 'playback.seekForward', label: 'Seek Forward 2s', category: 'Playback', defaultKey: 'ArrowRight' },
  { id: 'playback.speedDown', label: 'Decrease Speed', category: 'Playback', defaultKey: '[' },
  { id: 'playback.speedUp', label: 'Increase Speed', category: 'Playback', defaultKey: ']' },
  { id: 'sync.tapNext', label: 'Sync: Tap Next Word', category: 'Sync', defaultKey: 'KeyF' },
  { id: 'sync.endWord', label: 'Sync: End Current Word', category: 'Sync', defaultKey: 'KeyG' },
  { id: 'sync.rewindLine', label: 'Sync: Rewind & Re-Sync Line', category: 'Sync', defaultKey: 'KeyR' },
  { id: 'sync.snapPlayhead', label: 'Sync: Snap to Playhead', category: 'Sync', defaultKey: 'KeyS' },
  { id: 'sync.nudgeLeft', label: 'Sync: Nudge -25ms', category: 'Sync', defaultKey: 'Comma' },
  { id: 'sync.nudgeRight', label: 'Sync: Nudge +25ms', category: 'Sync', defaultKey: 'Period' },
  { id: 'sync.toggleRoman', label: 'Sync: Toggle Romanization View', category: 'Sync', defaultKey: 'KeyT' },
  { id: 'sync.audition', label: 'Sync: Audition Current Word', category: 'Sync', defaultKey: 'KeyA' },
  { id: 'nav.nextLine', label: 'Next Lyric Line', category: 'Navigation', defaultKey: 'KeyJ' },
  { id: 'nav.prevLine', label: 'Previous Lyric Line', category: 'Navigation', defaultKey: 'KeyK' },
  { id: 'edit.undo', label: 'Undo', category: 'Edit', defaultKey: 'Ctrl+KeyZ' },
  { id: 'edit.redo', label: 'Redo', category: 'Edit', defaultKey: 'Ctrl+KeyY' },
  { id: 'edit.save', label: 'Save TTML (Ctrl+S)', category: 'Edit', defaultKey: 'Ctrl+KeyS' },
  { id: 'tools.palette', label: 'Open Command Palette', category: 'Tools', defaultKey: 'Ctrl+KeyK' },
  { id: 'tools.validate', label: 'Open QA Validator', category: 'Tools', defaultKey: 'Ctrl+Shift+KeyV' },
];

export const SHORTCUT_PRESETS: Record<ShortcutPresetId, Record<string, string>> = {
  lyricsflow: Object.fromEntries(SHORTCUT_COMMANDS.map((c) => [c.id, c.defaultKey])),
  amll: {
    ...Object.fromEntries(SHORTCUT_COMMANDS.map((c) => [c.id, c.defaultKey])),
    'sync.tapNext': 'KeyF',
    'sync.endWord': 'KeyG',
    'sync.snapPlayhead': 'KeyH',
  },
  composer: {
    ...Object.fromEntries(SHORTCUT_COMMANDS.map((c) => [c.id, c.defaultKey])),
    'sync.tapNext': 'KeyN',
    'sync.endWord': 'KeyM',
    'sync.rewindLine': 'KeyB',
    'sync.toggleRoman': 'KeyR',
  },
};

const STORAGE_KEY = 'lyricsflow_keybindings_v1';

export function loadKeybindings(): Record<string, string> {
  const defaults = SHORTCUT_PRESETS.lyricsflow;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaults };
    return { ...defaults, ...(JSON.parse(raw) as Record<string, string>) };
  } catch {
    return { ...defaults };
  }
}

export function saveKeybindings(bindings: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Ignore
  }
}

export function eventToShortcutString(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(e.code || e.key);
  return parts.join('+');
}

export function findShortcutConflicts(bindings: Record<string, string>): Record<string, string[]> {
  const byKey: Record<string, string[]> = {};
  for (const [cmdId, key] of Object.entries(bindings)) {
    if (!key) continue;
    if (!Object.prototype.hasOwnProperty.call(byKey, key)) byKey[key] = [];
    byKey[key].push(cmdId);
  }
  const conflicts: Record<string, string[]> = {};
  for (const [key, cmds] of Object.entries(byKey)) {
    if (cmds.length > 1) conflicts[key] = cmds;
  }
  return conflicts;
}
