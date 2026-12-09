/*
 * LyricsFlow TTML Composer — Command Palette (Ctrl+K) & Composer Studio Modals
 * QA Validator Drawer, Metadata & MusicBrainz Songwriter Finder, Projects/Queue/Backup,
 * Shortcuts & Appearance Studio, and Standalone Format Converter.
 * Strict Zero-innerHTML DOM construction.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import {
  applyUiLocaleToDocument,
  loadUiLocale,
  saveUiLocale,
  UI_LOCALES,
  type UiLocaleId,
} from '../i18n/index.ts';
import { lrcToTTML, qrcToTTML, srtToTTML } from '../engine/formats.ts';
import {
  fetchSpotifyOembedMetadata,
  lookupAppleMusicMetadata,
  lookupMusicBrainzWriters,
  parseTrackUrl,
  searchItunesMetadata,
} from '../engine/import-sources.ts';
import { autoFixTTMLIssues, type ValidationProfile, validateTTMLProject } from '../engine/validator.ts';
import {
  findShortcutConflicts,
  loadKeybindings,
  saveKeybindings,
  SHORTCUT_COMMANDS,
  SHORTCUT_PRESETS,
  type ShortcutPresetId,
} from '../state/keybindings.ts';
import {
  deleteProjectRecord,
  deleteSongQueueItem,
  estimateStorageUsage,
  exportWorkspaceBackup,
  importWorkspaceBackup,
  listProjectRecords,
  listSongQueue,
  loadAppearance,
  loadAutosaveDraft,
  saveAppearance,
  saveProjectRecord,
  upsertSongQueueItem,
  type WorkspaceBackupBundle,
} from '../state/persistence.ts';
import { saveTextFile } from '../state/platform.ts';
import type { ExportProfile, SavedProjectRecord, SongQueueItem } from '../types.ts';
import type { ComposerHostBridge, ComposerSuiteController } from './composer-suite.ts';
import { openOnboardingTour } from './onboarding.ts';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

export interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

export interface ComposerSettings {
  scale: number;
  latencyOffsetMs: number;
  splitCharacter: string;
  showSyllableIndicators: boolean;
  arabicSyllableMode: 'smart' | 'vocalized-only' | 'grapheme';
  defaultPlaybackRate: number;
  vocalEqDefault: boolean;
  syncNudgeMs: number;
  syncDefaultWordDurMs: number;
  syncMinWordDurMs: number;
  syncRedoPrerollSec: number;
  syncGranularity: 'word' | 'line';
  syncByRomanization: boolean;
  timelineDefaultZoom: number;
  timelineRowHeight: number;
  timelineFollowPlayhead: boolean;
  timelineRollingEdit: boolean;
  snapEnabled: boolean;
  snapDistancePx: number;
  snapBeatGrid: boolean;
  spectrumPalette: 'silver' | 'magma' | 'viridis';
  spectrumHeightPx: number;
  spectrumGain: number;
}

export const DEFAULT_COMPOSER_SETTINGS: ComposerSettings = {
  scale: 100,
  latencyOffsetMs: 0,
  splitCharacter: '|',
  showSyllableIndicators: true,
  arabicSyllableMode: 'smart',
  defaultPlaybackRate: 1.0,
  vocalEqDefault: false,
  syncNudgeMs: 50,
  syncDefaultWordDurMs: 320,
  syncMinWordDurMs: 60,
  syncRedoPrerollSec: 1.5,
  syncGranularity: 'word',
  syncByRomanization: false,
  timelineDefaultZoom: 100,
  timelineRowHeight: 44,
  timelineFollowPlayhead: true,
  timelineRollingEdit: true,
  snapEnabled: true,
  snapDistancePx: 12,
  snapBeatGrid: false,
  spectrumPalette: 'magma',
  spectrumHeightPx: 220,
  spectrumGain: 1.4,
};

const LS_COMPOSER_SETTINGS = 'lyricsflow_composer_settings_v1';

export function loadComposerSettings(): ComposerSettings {
  const app = loadAppearance();
  try {
    const raw = localStorage.getItem(LS_COMPOSER_SETTINGS);
    const parsed = raw ? (JSON.parse(raw) as Partial<ComposerSettings>) : {};
    return {
      ...DEFAULT_COMPOSER_SETTINGS,
      scale: app.scale,
      latencyOffsetMs: app.latencyOffsetMs,
      syncByRomanization: app.syncByRomanization,
      ...parsed,
    };
  } catch {
    return {
      ...DEFAULT_COMPOSER_SETTINGS,
      scale: app.scale,
      latencyOffsetMs: app.latencyOffsetMs,
      syncByRomanization: app.syncByRomanization,
    };
  }
}

export function saveComposerSettings(next: ComposerSettings): void {
  try {
    localStorage.setItem(LS_COMPOSER_SETTINGS, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  const app = loadAppearance();
  app.scale = next.scale;
  app.latencyOffsetMs = next.latencyOffsetMs;
  app.syncByRomanization = next.syncByRomanization;
  saveAppearance(app);
}

function formatKeyToken(token: string): string {
  const map: Record<string, string> = {
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Space: 'Space',
    Comma: ',',
    Period: '.',
    BracketLeft: '[',
    BracketRight: ']',
    Escape: 'Esc',
    Enter: '↵',
    Backspace: '⌫',
  };
  if (Object.prototype.hasOwnProperty.call(map, token)) return map[token]!;
  if (token.startsWith('Key') && token.length === 4) return token.slice(3);
  if (token.startsWith('Digit') && token.length === 6) return token.slice(5);
  return token;
}

function renderKeycaps(shortcut: string, isConflict = false): HTMLElement {
  const wrap = el('span', 'inline-flex items-center gap-1 shrink-0');
  const tokens = shortcut.split('+').filter(Boolean);
  for (const tok of tokens) {
    wrap.appendChild(
      el(
        'kbd',
        `px-1.5 py-0.5 rounded font-mono text-[10px] leading-none ${
          isConflict
            ? 'bg-red-500/20 text-red-500 border border-red-500/40'
            : 'studio-kbd text-zinc-700 dark:text-zinc-200'
        }`,
        formatKeyToken(tok),
      ),
    );
  }
  return wrap;
}

function detectPastedFormat(raw: string): 'lrc' | 'srt' | 'qrc' {
  const txt = raw.trim();
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/.test(txt)) return 'srt';
  if (/^\[\d+,\d+\]/m.test(txt)) return 'qrc';
  return 'lrc';
}

const CATEGORY_ICONS: Record<string, string> = {
  View: '◫',
  QA: '✓',
  Project: '◰',
  Tools: '⚙',
  Export: '↗',
};

export class ComposerModalsController {
  private activeOverlay: HTMLElement | null = null;

  constructor(
    private readonly suite: ComposerSuiteController,
    private readonly host: ComposerHostBridge,
    private readonly getCustomDict: () => Record<string, string>,
  ) {}

  public closeActive(): void {
    if (this.activeOverlay) {
      this.activeOverlay.remove();
      this.activeOverlay = null;
    }
  }

  private openDialog(title: string, widthClass = 'max-w-2xl'): HTMLElement {
    this.closeActive();
    const overlay = el(
      'div',
      'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 dark:bg-black/70 backdrop-blur-sm',
    );
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeActive();
    });

    const panel = el(
      'div',
      `studio-dialog-panel w-full ${widthClass} max-h-[85vh] flex flex-col rounded-2xl overflow-hidden`,
    );

    const head = el(
      'div',
      'studio-divider flex items-center justify-between px-5 py-3.5 border-b',
    );
    head.appendChild(el('h2', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', title));
    head.appendChild(
      btn(
        '✕',
        'studio-btn-ghost w-7 h-7 rounded-lg flex items-center justify-center text-xs',
        () => this.closeActive(),
      ),
    );
    panel.appendChild(head);

    const body = el('div', 'p-5 overflow-y-auto space-y-4 text-xs text-zinc-800 dark:text-zinc-200');
    panel.appendChild(body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.activeOverlay = overlay;
    return body;
  }

  /* -------------------------------------------------------------------
   * 1. COMMAND PALETTE (Ctrl+K) — Spotlight / Linear Style
   * ------------------------------------------------------------------- */
  public openCommandPalette(actions: PaletteAction[]): void {
    this.closeActive();
    const overlay = el(
      'div',
      'fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/50 dark:bg-black/75 backdrop-blur-sm',
    );
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Command Palette');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeActive();
    });

    const panel = el(
      'div',
      'studio-dialog-panel w-full max-w-lg flex flex-col rounded-2xl overflow-hidden shadow-2xl',
    );

    // Top search header (no redundant title bar)
    const searchWrap = el(
      'div',
      'studio-divider flex items-center gap-2.5 px-4 py-3 border-b',
    );
    searchWrap.appendChild(el('span', 'text-zinc-400 dark:text-zinc-500 text-sm select-none', '⌘'));
    const search = el(
      'input',
      'flex-1 min-w-0 bg-transparent border-0 outline-none text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500',
    );
    search.type = 'text';
    search.placeholder = 'Type a command or search…';
    searchWrap.appendChild(search);
    searchWrap.appendChild(el('kbd', 'studio-kbd px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0', 'Esc'));
    panel.appendChild(searchWrap);

    const list = el('div', 'max-h-[340px] overflow-y-auto px-2 py-2.5 space-y-3');
    panel.appendChild(list);

    // Keyboard navigation hint footer
    const footer = el(
      'div',
      'studio-divider px-4 py-2 border-t flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 bg-zinc-50/60 dark:bg-zinc-900/50',
    );
    footer.appendChild(el('span', '', '↑↓ Navigate · ↵ Select · Esc Close'));
    footer.appendChild(el('span', 'font-mono text-[10px] opacity-80', 'LyricsFlow'));
    panel.appendChild(footer);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.activeOverlay = overlay;

    let flatFiltered: PaletteAction[] = [];
    let activeIdx = 0;

    const runActive = (): void => {
      const act = flatFiltered[activeIdx];
      if (!act) return;
      this.closeActive();
      act.run();
    };

    const renderList = (): void => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren();
      flatFiltered = actions.filter(
        (a) => !q || a.label.toLowerCase().includes(q) || a.category.toLowerCase().includes(q),
      );
      if (activeIdx >= flatFiltered.length) activeIdx = Math.max(0, flatFiltered.length - 1);

      if (flatFiltered.length === 0) {
        list.appendChild(el('div', 'py-8 text-center text-xs text-zinc-500 dark:text-zinc-400', 'No matching commands.'));
        return;
      }

      // Group by category header to eliminate repeated left-column labels
      const grouped = new Map<string, Array<{ act: PaletteAction; flatIndex: number }>>();
      flatFiltered.forEach((act, idx) => {
        const arr = grouped.get(act.category) ?? [];
        arr.push({ act, flatIndex: idx });
        grouped.set(act.category, arr);
      });

      for (const [category, entries] of grouped.entries()) {
        const sec = el('div', 'space-y-0.5');
        sec.appendChild(
          el(
            'div',
            'px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400',
            category,
          ),
        );
        for (const { act, flatIndex } of entries) {
          const isAct = flatIndex === activeIdx;
          const row = btn(
            '',
            `w-full flex items-center justify-between gap-3 px-2.5 py-2 text-left rounded-lg transition-colors ${
              isAct
                ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-950 dark:text-white'
                : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
            }`,
            () => {
              this.closeActive();
              act.run();
            },
          );
          row.addEventListener('mouseenter', () => {
            if (activeIdx !== flatIndex) {
              activeIdx = flatIndex;
              renderList();
            }
          });

          const left = el('div', 'flex items-center gap-2.5 min-w-0');
          left.appendChild(
            el(
              'span',
              'w-4 text-center text-xs text-zinc-500 dark:text-zinc-400 shrink-0',
              CATEGORY_ICONS[act.category] || '•',
            ),
          );
          left.appendChild(el('span', 'text-xs font-medium truncate', act.label));
          row.appendChild(left);

          const right = el('div', 'flex items-center gap-1.5 shrink-0');
          if (act.shortcut) right.appendChild(renderKeycaps(act.shortcut));
          if (isAct) {
            right.appendChild(
              el('span', 'text-[11px] font-mono text-zinc-500 dark:text-zinc-400 pl-0.5', '↵'),
            );
          }
          row.appendChild(right);
          sec.appendChild(row);
        }
        list.appendChild(sec);
      }
    };

    search.addEventListener('input', () => {
      activeIdx = 0;
      renderList();
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (flatFiltered.length > 0) {
          activeIdx = (activeIdx + 1) % flatFiltered.length;
          renderList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (flatFiltered.length > 0) {
          activeIdx = (activeIdx - 1 + flatFiltered.length) % flatFiltered.length;
          renderList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runActive();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeActive();
      }
    });

    renderList();
    search.focus();
  }

  /* -------------------------------------------------------------------
   * 2. PRE-EXPORT QA VALIDATOR & BEST-PRACTICES CHECKLIST
   * ------------------------------------------------------------------- */
  public openValidatorModal(): void {
    const body = this.openDialog('TTML Pre-Export QA Checklist & Validator', 'max-w-2xl');
    let activeProfile: ValidationProfile = 'general';

    const render = (): void => {
      body.replaceChildren();
      const lines = this.host.getLines();
      const report = validateTTMLProject(lines, this.host.getAgents(), this.suite.metadata, activeProfile);

      // Linter Profile Switcher (General | Apple Music | AMLL | Arabic Hygiene)
      const profBar = el('div', 'flex flex-wrap items-center gap-1.5');
      const profileDefs: Array<{ id: ValidationProfile; label: string }> = [
        { id: 'general', label: 'General QA' },
        { id: 'apple-music', label: 'Apple Music Strict' },
        { id: 'amll', label: 'AMLL Repo' },
        { id: 'arabic-hygiene', label: 'Arabic Hygiene' },
      ];
      for (const pf of profileDefs) {
        profBar.appendChild(
          btn(
            pf.label,
            `${activeProfile === pf.id ? 'studio-btn-primary font-semibold' : 'studio-btn-secondary'} px-2.5 py-1 rounded-lg text-[11px]`,
            () => {
              activeProfile = pf.id;
              render();
            },
          ),
        );
      }
      body.appendChild(profBar);

      const summary = el(
        'div',
        'flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-zinc-100/80 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800',
      );
      const badgeColor =
        report.score >= 90
          ? 'text-emerald-600 dark:text-emerald-400'
          : report.score >= 70
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-red-600 dark:text-red-400';

      const scoreBox = el('div', 'flex items-baseline gap-2');
      scoreBox.appendChild(el('span', `text-2xl font-bold font-mono ${badgeColor}`, `${report.score}/100`));
      scoreBox.appendChild(
        el(
          'span',
          'text-xs text-zinc-500',
          `${report.errorCount} errors · ${report.warningCount} warnings · ${report.infoCount} notes`,
        ),
      );
      summary.appendChild(scoreBox);

      const fixBtn = btn(
        '1-Click Auto-Fix Safe Issues',
        'studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold',
        () => {
          const count = autoFixTTMLIssues(lines);
          this.host.notifyLinesMutated();
          this.host.showToast(`Applied ${count} auto-fix(es)`);
          render();
        },
      );
      summary.appendChild(fixBtn);
      body.appendChild(summary);

      if (report.issues.length === 0) {
        body.appendChild(
          el('div', 'p-6 text-center text-emerald-600 dark:text-emerald-400 font-medium', '✓ All TTML QA & best-practice checks passed! Ready for Apple Music / AMLL / Preview.'),
        );
        return;
      }

      const list = el('div', 'space-y-1.5 max-h-96 overflow-y-auto');
      for (const issue of report.issues) {
        const sevCls =
          issue.severity === 'error'
            ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
            : issue.severity === 'warning'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-zinc-600 dark:text-zinc-400';

        const row = el('div', `flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${sevCls}`);
        row.appendChild(el('span', 'text-xs', `[${issue.code}] ${issue.message}`));
        if (issue.timeSec != null) {
          row.appendChild(
            btn(
              'Jump',
              'studio-btn-secondary px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0',
              () => {
                this.host.seekPreview(Math.max(0, issue.timeSec! - 0.5));
                this.closeActive();
              },
            ),
          );
        }
        list.appendChild(row);
      }
      body.appendChild(list);
    };
    render();
  }

  /* -------------------------------------------------------------------
   * 3. METADATA, SONGWRITERS (MusicBrainz) & 3-TIER TTML EXPORT PROFILE
   * ------------------------------------------------------------------- */
  public openMetadataModal(): void {
    const body = this.openDialog('Track Metadata, Songwriters & TTML Export Profile', 'max-w-2xl');
    const meta = this.suite.metadata;

    // Apple Music / Spotify Link Parser + iTunes Search Autofill + Pull Apple Music Audio
    const linkCard = el('div', 'rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3 space-y-2');
    linkCard.appendChild(
      el('div', 'text-[11px] font-semibold text-zinc-700 dark:text-zinc-200', 'Autofill from Apple Music / Spotify Link or iTunes Search'),
    );
    const linkRow = el('div', 'flex flex-wrap gap-1.5');
    const linkInp = el('input', 'studio-input flex-1 min-w-[200px] rounded-lg px-2.5 py-1.5 text-xs');
    linkInp.placeholder = 'Paste Apple Music URL, Spotify URL, or search Title + Artist…';
    if (meta.appleMusicId) linkInp.value = `https://music.apple.com/us/song/${meta.appleMusicId}`;

    linkRow.append(
      linkInp,
      btn('Autofill Metadata', 'studio-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0', () => {
        void (async () => {
          try {
            const parsed = parseTrackUrl(linkInp.value);
            let resMeta = null;
            if (parsed?.platform === 'apple-music') {
              resMeta = await lookupAppleMusicMetadata(parsed.id, parsed.storefront || 'us');
            } else if (parsed?.platform === 'spotify') {
              resMeta = await fetchSpotifyOembedMetadata(parsed.originalUrl);
            } else if (linkInp.value.trim() || meta.title) {
              const list = await searchItunesMetadata(linkInp.value.trim() || `${meta.title} ${meta.artists[0] || ''}`);
              resMeta = list[0] || null;
            }
            if (!resMeta) {
              this.host.showToast('No track metadata match found.');
              return;
            }
            if (resMeta.title) meta.title = resMeta.title;
            if (resMeta.artist) meta.artists = [resMeta.artist];
            if (resMeta.album) meta.album = resMeta.album;
            if (resMeta.year) meta.year = resMeta.year;
            if (resMeta.appleMusicId) meta.appleMusicId = resMeta.appleMusicId;
            if (resMeta.spotifyId) meta.spotifyId = resMeta.spotifyId;
            if (resMeta.coverUrl) {
              meta.coverDataUrl = resMeta.coverUrl;
              this.host.setPreviewCover(resMeta.coverUrl);
            }
            this.host.showToast(`Autofilled metadata: ${meta.title}`);
            this.openMetadataModal();
          } catch (err) {
            this.host.showToast(err instanceof Error ? err.message : 'Metadata autofill failed');
          }
        })();
      }),
      btn('Pull Apple Audio', 'studio-btn-primary px-2.5 py-1.5 rounded-lg text-xs font-semibold shrink-0', () => {
        const parsed = parseTrackUrl(linkInp.value || meta.appleMusicId);
        const songId = parsed?.platform === 'apple-music' ? parsed.id : meta.appleMusicId;
        if (!songId) {
          this.host.showToast('Paste an Apple Music link or enter an Apple Music ID first.');
          return;
        }
        void this.suite.pullAppleMusicAudioById(songId, parsed?.storefront || 'us');
      }),
    );
    linkCard.appendChild(linkRow);
    body.appendChild(linkCard);

    const field = (label: string, val: string, onChange: (v: string) => void, placeholder = ''): HTMLElement => {
      const wrap = el('label', 'block space-y-1');
      wrap.appendChild(el('span', 'text-[11px] font-medium text-zinc-500', label));
      const inp = el(
        'input',
        'studio-input w-full rounded-lg px-2.5 py-1.5 text-xs',
      );
      inp.value = val;
      inp.placeholder = placeholder;
      inp.addEventListener('input', () => onChange(inp.value));
      wrap.appendChild(inp);
      return wrap;
    };

    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    grid.append(
      field('Track Title', meta.title, (v) => { meta.title = v; }),
      field('Artists (comma-separated)', meta.artists.join(', '), (v) => {
        meta.artists = v.split(',').map((s) => s.trim()).filter(Boolean);
      }),
      field('Album', meta.album, (v) => { meta.album = v; }),
      field('ISRC', meta.isrc, (v) => { meta.isrc = v; }, 'US-ABC-26-00001'),
      field('Apple Music ID', meta.appleMusicId, (v) => { meta.appleMusicId = v; }),
      field('Spotify ID', meta.spotifyId, (v) => { meta.spotifyId = v; }),
      field('TTML Author GitHub Login', meta.ttmlAuthorGithubLogin, (v) => { meta.ttmlAuthorGithubLogin = v; }),
      field('Copyright', meta.copyright, (v) => { meta.copyright = v; }),
    );
    body.appendChild(grid);

    // Songwriters + MusicBrainz lookup
    const swWrap = el('div', 'space-y-1.5');
    const swHead = el('div', 'flex items-center justify-between');
    swHead.appendChild(el('span', 'text-[11px] font-medium text-zinc-500', 'Songwriters (comma-separated)'));
    const swInput = el(
      'input',
      'studio-input w-full rounded-lg px-2.5 py-1.5 text-xs',
    );
    swInput.value = meta.songwriters.join(', ');
    swInput.addEventListener('input', () => {
      meta.songwriters = swInput.value.split(',').map((s) => s.trim()).filter(Boolean);
    });
    swHead.appendChild(
      btn(
        'Lookup on MusicBrainz',
        'studio-btn-secondary px-2 py-0.5 rounded-md text-[11px] font-medium',
        () => {
          void (async () => {
            try {
              const writers = await lookupMusicBrainzWriters(meta);
              if (writers.length === 0) {
                this.host.showToast('No writers returned from MusicBrainz.');
              } else {
                meta.songwriters = Array.from(new Set([...meta.songwriters, ...writers]));
                swInput.value = meta.songwriters.join(', ');
                this.host.showToast(`Added ${writers.length} songwriter(s) from MusicBrainz`);
              }
            } catch (err) {
              this.host.showToast(err instanceof Error ? err.message : 'MusicBrainz lookup failed');
            }
          })();
        },
      ),
    );
    swWrap.append(swHead, swInput);
    body.appendChild(swWrap);

    // 3-Tier TTML Export Profile Selector
    const profWrap = el('div', 'space-y-1.5');
    profWrap.appendChild(el('span', 'text-[11px] font-medium text-zinc-500', 'TTML Format Export Profile'));
    const profRow = el('div', 'grid grid-cols-3 gap-2');
    const profiles: { id: ExportProfile; title: string; desc: string }[] = [
      { id: 'strict-apple', title: 'Strict Apple Music', desc: 'Pure tt + ttm + itunes only' },
      { id: 'amll', title: 'AMLL / Spicy Lyrics', desc: '+ <amll:meta> platform IDs' },
      { id: 'lyricsflow-rich', title: 'LyricsFlow Rich', desc: '+ xmlns:lf groups, cues, BPM, notes' },
    ];
    for (const p of profiles) {
      const card = btn(
        `${p.title}\n${p.desc}`,
        `p-2.5 rounded-xl border text-left whitespace-pre-line text-[11px] transition-colors ${
          this.suite.exportProfile === p.id
            ? 'studio-btn-primary font-semibold'
            : 'studio-btn-secondary'
        }`,
        () => {
          this.suite.exportProfile = p.id;
          this.openMetadataModal();
        },
      );
      profRow.appendChild(card);
    }
    profWrap.appendChild(profRow);
    body.appendChild(profWrap);

    // Multi-format Export Row
    const expRow = el('div', 'studio-divider flex flex-wrap gap-1.5 pt-3 border-t');
    for (const fmt of ['ttml', 'lrc', 'srt', 'vtt', 'ass', 'json'] as const) {
      expRow.appendChild(
        btn(
          `Export .${fmt.toUpperCase()}`,
          'studio-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium',
          () => this.suite.exportFormat(fmt),
        ),
      );
    }
    body.appendChild(expRow);
  }

  /* -------------------------------------------------------------------
   * 4. PROJECTS LIBRARY, SNAPSHOTS, CRASH RECOVERY, QUEUE & BACKUP
   * ------------------------------------------------------------------- */
  public openProjectsModal(): void {
    const body = this.openDialog('Projects, Crash Recovery, Songs-to-Sync Queue & Backup', 'max-w-2xl');

    const render = async (): Promise<void> => {
      body.replaceChildren();
      const [projects, queue, draft, usage] = await Promise.all([
        listProjectRecords(),
        listSongQueue(),
        loadAutosaveDraft(),
        estimateStorageUsage(),
      ]);

      // Top actions
      const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
      top.appendChild(
        el('span', 'text-[11px] text-zinc-500 font-mono', `IndexedDB Storage: ${usage.usedMB} MB used`),
      );
      const topBtns = el('div', 'flex flex-wrap gap-1.5');
      topBtns.appendChild(
        btn(
          'Save Current Project',
          'studio-btn-primary px-3 py-1 rounded-lg font-semibold',
          () => {
            void (async () => {
              const xml = this.suite.getRichTTML();
              const rec: SavedProjectRecord = {
                id: `proj_${Date.now().toString(36)}`,
                title: this.suite.metadata.title || this.host.getFileName() || 'Untitled Project',
                artist: this.suite.metadata.artists.join(', ') || 'Unknown Artist',
                fileName: this.host.getFileName() || 'project.ttml',
                updatedAt: Date.now(),
                createdAt: Date.now(),
                timedPercent: 0,
                language: 'auto',
                dialect: 'khaleeji',
                coverDataUrl: this.suite.metadata.coverDataUrl,
                ttmlXml: xml,
                metadata: this.suite.metadata,
                translations: this.suite.translations,
                cues: this.suite.cues,
                notes: this.suite.notes,
                musicalGrid: this.suite.musicalGrid,
                linkedGroups: this.suite.linkedGroups,
                manualOverrides: {},
                bulkOverrides: {},
                snapshots: [],
                elapsedSeconds: 0,
              };
              await saveProjectRecord(rec);
              this.host.showToast(`Saved project "${rec.title}" to local library`);
              void render();
            })();
          },
        ),
      );
      topBtns.appendChild(
        btn(
          'Export Workspace Backup',
          'studio-btn-secondary px-2.5 py-1 rounded-lg',
          () => {
            void (async () => {
              const bundle = await exportWorkspaceBackup(this.getCustomDict());
              await saveTextFile(
                JSON.stringify(bundle, null, 2),
                'lyricsflow-workspace-backup.json',
                'application/json',
              );
              this.host.showToast('Exported full workspace backup');
            })();
          },
        ),
      );
      topBtns.appendChild(
        btn(
          'Restore Backup',
          'studio-btn-secondary px-2.5 py-1 rounded-lg',
          () => {
            const inp = el('input');
            inp.type = 'file';
            inp.accept = '.json';
            inp.addEventListener('change', () => {
              const f = inp.files?.[0];
              if (!f) return;
              void f.text().then(async (txt) => {
                await importWorkspaceBackup(JSON.parse(txt) as WorkspaceBackupBundle);
                this.host.showToast('Restored workspace backup');
                void render();
              });
            });
            inp.click();
          },
        ),
      );
      top.appendChild(topBtns);
      body.appendChild(top);

      // Crash recovery banner
      if (draft?.xml) {
        const banner = el(
          'div',
          'studio-surface flex items-center justify-between p-3 rounded-xl',
        );
        banner.appendChild(
          el(
            'span',
            'text-xs',
            `Autosave Recovery Draft: "${draft.fileName}" (${new Date(draft.savedAt).toLocaleString()})`,
          ),
        );
        banner.appendChild(
          btn('Restore Draft', 'studio-btn-primary px-2.5 py-1 rounded-lg text-[11px] font-semibold', () => {
            this.host.loadRawLyrics(draft.xml, draft.fileName);
            this.closeActive();
            this.host.showToast('Restored autosave draft');
          }),
        );
        body.appendChild(banner);
      }

      // Recent Projects
      body.appendChild(el('h3', 'text-xs font-semibold uppercase tracking-wider text-zinc-500', `Saved Projects (${projects.length})`));
      const pList = el('div', 'space-y-1.5');
      for (const proj of projects) {
        const row = el(
          'div',
          'flex items-center justify-between p-2.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800',
        );
        row.appendChild(
          el('div', '', `${proj.title} — ${proj.artist} (${new Date(proj.updatedAt).toLocaleDateString()})`),
        );
        const rBtns = el('div', 'flex gap-1.5');
        rBtns.appendChild(
          btn('Open', 'studio-btn-primary px-2.5 py-0.5 rounded-md text-[11px] font-medium', () => {
            this.suite.metadata = proj.metadata;
            this.suite.translations = proj.translations || [];
            this.suite.cues = proj.cues || [];
            this.suite.linkedGroups = proj.linkedGroups || [];
            this.host.loadRawLyrics(proj.ttmlXml, proj.fileName);
            this.closeActive();
          }),
        );
        rBtns.appendChild(
          btn('Delete', 'px-2 py-0.5 rounded-md text-red-600 dark:text-red-400 hover:bg-red-500/10 text-[11px]', () => {
            void deleteProjectRecord(proj.id).then(() => void render());
          }),
        );
        row.appendChild(rBtns);
        pList.appendChild(row);
      }
      if (projects.length === 0) {
        pList.appendChild(el('div', 'text-zinc-500 italic', 'No saved projects yet.'));
      }
      body.appendChild(pList);

      // Songs-to-Sync Queue
      const qHead = el('div', 'flex items-center justify-between pt-2');
      qHead.appendChild(el('h3', 'text-xs font-semibold uppercase tracking-wider text-zinc-500', `Songs-to-Sync Queue (${queue.length})`));
      qHead.appendChild(
        btn('+ Add Song to Queue', 'studio-btn-secondary px-2 py-0.5 rounded-md text-[11px]', () => {
          const title = window.prompt('Song title:');
          if (!title?.trim()) return;
          const artist = window.prompt('Artist:', '') || '';
          const item: SongQueueItem = {
            id: `q_${Date.now().toString(36)}`,
            title: title.trim(),
            artist: artist.trim(),
            isrc: '',
            geniusUrl: '',
            status: 'queued',
            notes: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          void upsertSongQueueItem(item).then(() => void render());
        }),
      );
      body.appendChild(qHead);

      const qList = el('div', 'space-y-1.5');
      for (const item of queue) {
        const row = el(
          'div',
          'flex items-center justify-between p-2.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800',
        );
        row.appendChild(el('span', '', `[${item.status}] ${item.title} — ${item.artist}`));
        const qBtns = el('div', 'flex gap-1');
        qBtns.appendChild(
          btn('Cycle Status', 'studio-btn-secondary px-2 py-0.5 rounded-md text-[11px]', () => {
            const order: SongQueueItem['status'][] = ['queued', 'in-progress', 'needs-review', 'done'];
            item.status = order[(order.indexOf(item.status) + 1) % order.length]!;
            item.updatedAt = Date.now();
            void upsertSongQueueItem(item).then(() => void render());
          }),
        );
        qBtns.appendChild(
          btn('Remove', 'px-2 py-0.5 rounded text-red-600 text-[11px]', () => {
            void deleteSongQueueItem(item.id).then(() => void render());
          }),
        );
        row.appendChild(qBtns);
        qList.appendChild(row);
      }
      body.appendChild(qList);
    };

    void render();
  }

  /* -------------------------------------------------------------------
   * 5. COMPOSER-STYLE TWO-PANE SEARCHABLE SETTINGS MODAL
   * ------------------------------------------------------------------- */
  public openSettingsAndConverterModal(initialSection = 'general'): void {
    this.closeActive();
    const overlay = el(
      'div',
      'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 dark:bg-black/75 backdrop-blur-sm',
    );
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Settings');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeActive();
    });

    const panel = el(
      'div',
      'studio-dialog-panel w-full max-w-3xl h-[min(85vh,720px)] flex flex-col rounded-2xl overflow-hidden',
    );

    // Sticky Header
    const head = el(
      'div',
      'studio-divider h-13 shrink-0 flex items-center justify-between px-5 py-3 border-b',
    );
    head.appendChild(el('h2', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Settings'));
    head.appendChild(
      btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg flex items-center justify-center text-xs', () =>
        this.closeActive(),
      ),
    );
    panel.appendChild(head);

    // Two-pane body
    const split = el('div', 'flex-1 min-h-0 flex overflow-hidden');

    // Left Nav Sidebar (196px)
    const navCol = el(
      'aside',
      'studio-sidebar w-[196px] shrink-0 border-r studio-divider flex flex-col p-2.5 gap-2 overflow-y-auto',
    );
    const searchInp = el('input', 'studio-input w-full rounded-lg px-2.5 py-1.5 text-xs');
    searchInp.type = 'search';
    searchInp.placeholder = 'Search settings…';
    navCol.appendChild(searchInp);
    const navList = el('div', 'space-y-3 flex-1 overflow-y-auto');
    navCol.appendChild(navList);

    // Right Content Pane
    const contentCol = el(
      'div',
      'flex-1 min-w-0 overflow-y-auto px-6 py-4 space-y-5 text-xs text-zinc-800 dark:text-zinc-200',
    );

    split.append(navCol, contentCol);
    panel.appendChild(split);

    // Bottom Auto-Save Status Footer
    const footer = el(
      'div',
      'studio-divider h-10 shrink-0 px-5 border-t flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400',
    );
    footer.appendChild(el('span', '', 'Settings are saved automatically'));
    const resetBtn = btn('Reset defaults', 'studio-btn-ghost px-2 py-1 rounded-md text-[11px]', () => {
      saveComposerSettings({ ...DEFAULT_COMPOSER_SETTINGS });
      document.documentElement.style.fontSize = '100%';
      this.suite.applySettings(loadComposerSettings());
      this.host.showToast('Restored default settings');
      renderContent();
    });
    footer.appendChild(resetBtn);
    panel.appendChild(footer);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.activeOverlay = overlay;

    type SectionId =
      | 'general'
      | 'shortcuts'
      | 'lyrics'
      | 'playback'
      | 'sync'
      | 'timeline'
      | 'snap'
      | 'spectrum'
      | 'converter';

    const NAV_GROUPS: Array<{ group: string; items: Array<{ id: SectionId; label: string; keywords: string }> }> = [
      {
        group: 'App',
        items: [
          { id: 'general', label: 'General & Theme', keywords: 'scale theme dark light appearance' },
          { id: 'shortcuts', label: 'Shortcuts', keywords: 'keybindings keys preset hotkeys' },
        ],
      },
      {
        group: 'Editing',
        items: [
          { id: 'lyrics', label: 'Lyrics & Syllables', keywords: 'arabic syllable split character dot' },
          { id: 'playback', label: 'Playback', keywords: 'audio speed rate vocal eq' },
          { id: 'sync', label: 'Sync', keywords: 'tap hold nudge preroll latency granularity romanization' },
          { id: 'timeline', label: 'Timeline', keywords: 'zoom row height follow playhead rolling edit' },
          { id: 'snap', label: 'Snap', keywords: 'snap distance beat grid magnetic' },
          { id: 'spectrum', label: 'Spectrum', keywords: 'spectrogram palette height gain' },
        ],
      },
      {
        group: 'Tools',
        items: [
          { id: 'converter', label: 'Format Converter', keywords: 'lrc srt qrc ttml convert import' },
        ],
      },
    ];

    let activeSection: SectionId = (initialSection as SectionId) || 'general';
    let settings = loadComposerSettings();
    let capturingCmdId: string | null = null;

    const persist = (patch: Partial<ComposerSettings>): void => {
      settings = { ...settings, ...patch };
      saveComposerSettings(settings);
      document.documentElement.style.fontSize = `${settings.scale}%`;
      this.suite.applySettings(settings);
    };

    const makeGroupCard = (title: string, rows: HTMLElement[]): HTMLElement => {
      const wrap = el('div', 'space-y-1.5');
      wrap.appendChild(el('div', 'text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400', title));
      const card = el('div', 'rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/50 divide-y divide-zinc-200/70 dark:divide-zinc-800');
      for (const r of rows) card.appendChild(r);
      wrap.appendChild(card);
      return wrap;
    };

    const toggleRow = (label: string, desc: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement => {
      const row = el('div', 'flex items-center justify-between gap-4 px-3.5 py-2.5');
      const info = el('div', 'min-w-0');
      info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100', label));
      if (desc) info.appendChild(el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5', desc));
      const sw = el('button', 'settings-switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(checked));
      sw.addEventListener('click', () => {
        const next = sw.getAttribute('aria-checked') !== 'true';
        sw.setAttribute('aria-checked', String(next));
        onChange(next);
      });
      row.append(info, sw);
      return row;
    };

    const sliderRow = (
      label: string,
      desc: string,
      value: number,
      min: number,
      max: number,
      step: number,
      format: (v: number) => string,
      onChange: (v: number) => void,
    ): HTMLElement => {
      const row = el('div', 'px-3.5 py-2.5 space-y-2');
      const top = el('div', 'flex items-center justify-between gap-3');
      const info = el('div', 'min-w-0');
      info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100', label));
      if (desc) info.appendChild(el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400', desc));
      const valEl = el('span', 'font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-200 shrink-0', format(value));
      top.append(info, valEl);
      const inp = el('input', 'w-full h-1.5 cursor-pointer');
      inp.type = 'range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(value);
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        valEl.textContent = format(v);
        onChange(v);
      });
      row.append(top, inp);
      return row;
    };

    const selectRow = (
      label: string,
      desc: string,
      value: string,
      options: Array<{ value: string; label: string }>,
      onChange: (v: string) => void,
    ): HTMLElement => {
      const row = el('div', 'flex items-center justify-between gap-4 px-3.5 py-2.5');
      const info = el('div', 'min-w-0');
      info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100', label));
      if (desc) info.appendChild(el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400', desc));
      const sel = el('select', 'studio-input rounded-lg px-2.5 py-1.5 text-xs font-medium shrink-0');
      for (const o of options) {
        const opt = el('option', '', o.label);
        opt.value = o.value;
        if (o.value === value) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => onChange(sel.value));
      row.append(info, sel);
      return row;
    };

    const renderNav = (): void => {
      const q = searchInp.value.trim().toLowerCase();
      navList.replaceChildren();
      for (const grp of NAV_GROUPS) {
        const items = grp.items.filter(
          (i) => !q || i.label.toLowerCase().includes(q) || i.keywords.includes(q),
        );
        if (items.length === 0) continue;
        const sec = el('div', 'space-y-0.5');
        sec.appendChild(el('div', 'px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500', grp.group));
        for (const item of items) {
          const isAct = activeSection === item.id;
          const b = btn(
            item.label,
            `w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              isAct
                ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-950 shadow-sm'
                : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800/70'
            }`,
            () => {
              activeSection = item.id;
              renderNav();
              renderContent();
            },
          );
          sec.appendChild(b);
        }
        navList.appendChild(sec);
      }
    };

    const renderContent = (): void => {
      settings = loadComposerSettings();
      contentCol.replaceChildren();

      if (activeSection === 'general') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'General & Appearance'));
        const isDark = document.documentElement.classList.contains('dark');
        const scaleRow = sliderRow(
          'Interface Scale',
          'Snaps in 5% steps for crisp typography.',
          settings.scale,
          85,
          120,
          5,
          (v) => `${v}%`,
          (v) => persist({ scale: v }),
        );
        if (settings.scale !== 100) {
          const resetScale = btn(
            'Reset to 100%',
            'studio-btn-ghost px-2 py-0.5 rounded text-[11px] font-medium mt-1',
            () => {
              persist({ scale: 100 });
              renderContent();
            },
          );
          scaleRow.appendChild(resetScale);
        }
        const localeRow = selectRow(
          'UI Language',
          'Switch interface menus and tabs (Arabic enables full RTL layout).',
          loadUiLocale(),
          (Object.keys(UI_LOCALES) as UiLocaleId[]).map((id) => ({
            value: id,
            label: `${UI_LOCALES[id].nativeLabel} (${UI_LOCALES[id].label})`,
          })),
          (v) => {
            const loc = v as UiLocaleId;
            saveUiLocale(loc);
            applyUiLocaleToDocument(loc);
          },
        );
        const tourRow = el('div', 'flex items-center justify-between gap-4 px-3.5 py-2.5');
        const tourInfo = el('div', 'min-w-0');
        tourInfo.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100', 'Interactive Walkthrough'));
        tourInfo.appendChild(el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5', '60-second tour of Import, Edit, Time Sync (F/G/H), and Split Preview.'));
        tourRow.append(
          tourInfo,
          btn('Replay Tour', 'studio-btn-secondary px-2.5 py-1 rounded-lg text-xs font-medium shrink-0', () => {
            this.closeActive();
            openOnboardingTour();
          }),
        );
        contentCol.appendChild(
          makeGroupCard('Interface', [
            localeRow,
            toggleRow('Dark Mode', 'Switch between Obsidian dark and Studio Paper light theme.', isDark, (v) => {
              document.documentElement.classList.toggle('dark', v);
              localStorage.setItem('lyricsflow_theme_v1', v ? 'dark' : 'light');
            }),
            scaleRow,
            tourRow,
          ]),
        );
      } else if (activeSection === 'shortcuts') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Keyboard Shortcuts'));
        const bindings = loadKeybindings();
        const conflicts = findShortcutConflicts(bindings);

        const detectActivePreset = (): ShortcutPresetId | null => {
          for (const pid of ['lyricsflow', 'amll', 'composer'] as ShortcutPresetId[]) {
            const p = SHORTCUT_PRESETS[pid];
            if (SHORTCUT_COMMANDS.every((c) => (bindings[c.id] || c.defaultKey) === p[c.id])) {
              return pid;
            }
          }
          return null;
        };
        const activePreset = detectActivePreset();

        const presetRow = el('div', 'flex flex-wrap items-center gap-2');
        presetRow.appendChild(el('span', 'text-xs font-medium text-zinc-600 dark:text-zinc-300 mr-1', 'Preset:'));
        for (const pid of ['lyricsflow', 'amll', 'composer'] as ShortcutPresetId[]) {
          const isSelected = activePreset === pid;
          presetRow.appendChild(
            btn(
              pid.toUpperCase(),
              `${isSelected ? 'studio-btn-primary' : 'studio-btn-secondary'} px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors`,
              () => {
                saveKeybindings(SHORTCUT_PRESETS[pid]);
                this.host.showToast(`Applied ${pid.toUpperCase()} shortcut preset`);
                renderContent();
              },
            ),
          );
        }
        contentCol.appendChild(presetRow);

        const rows: HTMLElement[] = [];
        for (const cmd of SHORTCUT_COMMANDS) {
          const k = bindings[cmd.id] || cmd.defaultKey;
          const isConflict = Boolean(conflicts[k]);
          const row = el('div', 'flex items-center justify-between gap-3 px-3.5 py-2.5');
          const lbl = el('div', 'min-w-0');
          lbl.appendChild(el('span', 'text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mr-2', cmd.category));
          lbl.appendChild(el('span', 'text-xs text-zinc-900 dark:text-zinc-100', cmd.label));

          const keyBtn = el(
            'button',
            'inline-flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors shrink-0',
          );
          keyBtn.type = 'button';
          keyBtn.title = 'Click to rebind shortcut (Esc to cancel)';
          if (capturingCmdId === cmd.id) {
            keyBtn.appendChild(el('span', 'font-mono text-[11px] text-amber-600 dark:text-amber-400', 'Press key…'));
          } else {
            keyBtn.appendChild(renderKeycaps(k, isConflict));
          }
          keyBtn.addEventListener('click', () => {
            capturingCmdId = cmd.id;
            renderContent();
            const onKey = (ev: KeyboardEvent): void => {
              ev.preventDefault();
              ev.stopPropagation();
              if (ev.key !== 'Escape') {
                const parts: string[] = [];
                if (ev.ctrlKey || ev.metaKey) parts.push('Ctrl');
                if (ev.altKey) parts.push('Alt');
                if (ev.shiftKey) parts.push('Shift');
                parts.push(ev.code || ev.key);
                bindings[cmd.id] = parts.join('+');
                saveKeybindings(bindings);
              }
              capturingCmdId = null;
              window.removeEventListener('keydown', onKey, true);
              renderContent();
            };
            window.addEventListener('keydown', onKey, true);
          });
          row.append(lbl, keyBtn);
          rows.push(row);
        }
        contentCol.appendChild(makeGroupCard('Bindings — Click any keycap to rebind', rows));
      } else if (activeSection === 'lyrics') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Lyrics & Arabic Syllables'));
        contentCol.appendChild(
          makeGroupCard('Syllable Splitting', [
            selectRow(
              'Arabic Syllable Engine',
              'How Auto-Syllabify splits Arabic words into timed spans.',
              settings.arabicSyllableMode,
              [
                { value: 'smart', label: 'Smart (Harakat + CVV/CVC Arabic)' },
                { value: 'vocalized-only', label: 'Vocalized Harakat Only' },
                { value: 'grapheme', label: 'Per-Letter Grapheme' },
              ],
              (v) => persist({ arabicSyllableMode: v as ComposerSettings['arabicSyllableMode'] }),
            ),
            selectRow(
              'Manual Split Delimiter',
              'Character used when typing inline syllable splits.',
              settings.splitCharacter,
              [
                { value: '|', label: 'Pipe ( | )' },
                { value: '/', label: 'Slash ( / )' },
                { value: '·', label: 'Middle Dot ( · )' },
              ],
              (v) => persist({ splitCharacter: v }),
            ),
            toggleRow(
              'Show Syllable Indicators',
              'Display subtle join dots beneath split syllables in Sync & Edit views.',
              settings.showSyllableIndicators,
              (v) => persist({ showSyllableIndicators: v }),
            ),
          ]),
        );
      } else if (activeSection === 'playback') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Audio Playback'));
        contentCol.appendChild(
          makeGroupCard('Transport', [
            sliderRow(
              'Default Playback Speed',
              'Playback rate for precision syncing.',
              settings.defaultPlaybackRate,
              0.5,
              1.5,
              0.05,
              (v) => `${v.toFixed(2)}×`,
              (v) => {
                persist({ defaultPlaybackRate: v });
                this.suite.audio.setPlaybackRate(v);
              },
            ),
            toggleRow(
              'Vocal Bandpass EQ (280Hz–3.6kHz)',
              'Isolate vocal frequencies to hear syllable onsets clearly.',
              settings.vocalEqDefault,
              (v) => {
                persist({ vocalEqDefault: v });
                this.suite.audio.setVocalEq(v);
              },
            ),
          ]),
        );
      } else if (activeSection === 'sync') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Sync Mode'));
        contentCol.appendChild(
          makeGroupCard('Timing & Compensation', [
            selectRow(
              'Default Granularity',
              'Sync syllable/word by word or entire lines.',
              settings.syncGranularity,
              [
                { value: 'word', label: 'Word / Syllable' },
                { value: 'line', label: 'Line' },
              ],
              (v) => persist({ syncGranularity: v as 'word' | 'line' }),
            ),
            toggleRow(
              'Sync by Romanization',
              'Show transliteration instead of native script in Sync teleprompter.',
              settings.syncByRomanization,
              (v) => persist({ syncByRomanization: v }),
            ),
            sliderRow('Latency Compensation', 'Subtract reaction/audio output delay when tapping.', settings.latencyOffsetMs, -250, 250, 5, (v) => `${v} ms`, (v) =>
              persist({ latencyOffsetMs: v }),
            ),
            sliderRow('Nudge Step', 'ArrowLeft / ArrowRight nudge amount in Sync edit mode.', settings.syncNudgeMs, 10, 200, 5, (v) => `${v} ms`, (v) =>
              persist({ syncNudgeMs: v }),
            ),
            sliderRow('Default Word Duration', 'Fallback duration when tapping without holding.', settings.syncDefaultWordDurMs, 100, 800, 20, (v) => `${v} ms`, (v) =>
              persist({ syncDefaultWordDurMs: v }),
            ),
            sliderRow('Redo Preroll', 'How far back audio seeks when jumping to re-sync a line.', settings.syncRedoPrerollSec, 0, 4, 0.25, (v) => `${v.toFixed(2)} s`, (v) =>
              persist({ syncRedoPrerollSec: v }),
            ),
          ]),
        );
      } else if (activeSection === 'timeline') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Timeline Editor'));
        contentCol.appendChild(
          makeGroupCard('Canvas & Editing', [
            sliderRow('Default Zoom', 'Pixels per second on the DAW timeline.', settings.timelineDefaultZoom, 40, 400, 10, (v) => `${v} px/s`, (v) =>
              persist({ timelineDefaultZoom: v }),
            ),
            sliderRow('Row Height', 'Height of each lyric line track.', settings.timelineRowHeight, 32, 88, 4, (v) => `${v} px`, (v) =>
              persist({ timelineRowHeight: v }),
            ),
            toggleRow('Follow Playhead', 'Automatically scroll timeline during playback.', settings.timelineFollowPlayhead, (v) =>
              persist({ timelineFollowPlayhead: v }),
            ),
            toggleRow('Rolling Edit', 'Dragging a shared boundary resizes the adjacent word or syllable together.', settings.timelineRollingEdit, (v) =>
              persist({ timelineRollingEdit: v }),
            ),
          ]),
        );
      } else if (activeSection === 'snap') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Timeline Snapping'));
        contentCol.appendChild(
          makeGroupCard('Magnetic Snap', [
            toggleRow('Enable Snapping', 'Snap dragged word edges to adjacent words, playhead, and markers.', settings.snapEnabled, (v) =>
              persist({ snapEnabled: v }),
            ),
            sliderRow('Snap Distance', 'Magnetic pull radius in pixels.', settings.snapDistancePx, 4, 24, 1, (v) => `${v} px`, (v) =>
              persist({ snapDistancePx: v }),
            ),
            toggleRow('Snap to Beat Grid', 'Snap to BPM beat intervals when a BPM is configured.', settings.snapBeatGrid, (v) =>
              persist({ snapBeatGrid: v }),
            ),
          ]),
        );
      } else if (activeSection === 'spectrum') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Bottom Spectrogram'));
        contentCol.appendChild(
          makeGroupCard('Appearance', [
            selectRow(
              'Color Palette',
              'Visual intensity gradient for the bottom STFT spectrogram.',
              settings.spectrumPalette,
              [
                { value: 'magma', label: 'Magma (Warm Vocal)' },
                { value: 'silver', label: 'Studio Silver' },
                { value: 'viridis', label: 'Viridis' },
              ],
              (v) => persist({ spectrumPalette: v as ComposerSettings['spectrumPalette'] }),
            ),
            sliderRow('Default Drawer Height', 'Initial height of the bottom spectrogram panel.', settings.spectrumHeightPx, 120, 380, 10, (v) => `${v} px`, (v) =>
              persist({ spectrumHeightPx: v }),
            ),
            sliderRow('Spectrogram Gain', 'Boost faint vocal harmonics.', settings.spectrumGain, 0.5, 3.0, 0.1, (v) => `${v.toFixed(1)}×`, (v) =>
              persist({ spectrumGain: v }),
            ),
          ]),
        );
      } else if (activeSection === 'converter') {
        contentCol.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Quick Format Converter'));
        const convBox = el('div', 'space-y-3');
        convBox.appendChild(
          el('p', 'text-xs text-zinc-600 dark:text-zinc-300', 'Paste LRC, SRT, or QRC lyrics — the format is detected automatically, or override it below.'),
        );
        const convArea = el(
          'textarea',
          'studio-input w-full h-44 rounded-xl p-3 font-mono text-xs placeholder:text-zinc-400 dark:placeholder:text-zinc-500',
        );
        convArea.placeholder = 'Paste raw LRC ([00:12.34] ...), SRT (00:00:12,340 --> ...), or QRC ([1000,2000]...) here…';

        const actionBar = el('div', 'flex flex-wrap items-center justify-between gap-2.5');
        const fmtWrap = el('div', 'flex items-center gap-2');
        const fmtSel = el('select', 'studio-input rounded-lg px-2.5 py-1.5 text-xs font-medium');
        for (const optDef of [
          { v: 'auto', l: 'Auto-detect' },
          { v: 'lrc', l: 'LRC / Enhanced LRC' },
          { v: 'srt', l: 'SRT Subtitles' },
          { v: 'qrc', l: 'QRC / YRC Karaoke' },
        ]) {
          const o = el('option', '', optDef.l);
          o.value = optDef.v;
          fmtSel.appendChild(o);
        }
        const detectedBadge = el('span', 'text-[11px] font-mono text-zinc-500 dark:text-zinc-400', '');
        const updateDetected = (): void => {
          if (!convArea.value.trim()) {
            detectedBadge.textContent = '';
          } else if (fmtSel.value === 'auto') {
            detectedBadge.textContent = `Detected: ${detectPastedFormat(convArea.value).toUpperCase()}`;
          } else {
            detectedBadge.textContent = `Format: ${fmtSel.value.toUpperCase()}`;
          }
        };
        convArea.addEventListener('input', updateDetected);
        fmtSel.addEventListener('change', updateDetected);
        fmtWrap.append(fmtSel, detectedBadge);

        const convertBtn = btn(
          'Convert & Load TTML',
          'studio-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold',
          () => {
            const raw = convArea.value.trim();
            if (!raw) {
              this.host.showToast('Paste LRC, SRT, or QRC lyrics first.');
              return;
            }
            const fmt = fmtSel.value === 'auto' ? detectPastedFormat(raw) : fmtSel.value;
            const ttml =
              fmt === 'srt' ? srtToTTML(raw) : fmt === 'qrc' ? qrcToTTML(raw) : lrcToTTML(raw);
            this.host.loadRawLyrics(ttml, `converted.${fmt}.ttml`);
            this.closeActive();
          },
        );

        actionBar.append(fmtWrap, convertBtn);
        convBox.append(convArea, actionBar);
        contentCol.appendChild(convBox);
      }
    };

    searchInp.addEventListener('input', renderNav);
    renderNav();
    renderContent();
  }
}
