/*
 * LyricsFlow TTML Composer — Interactive Composer Suite UI
 * Ported UX from temp/composer (Sync Teleprompter, DAW Timeline with Drag/Resize/Rolling/Snap,
 * Interactive Grapheme SplitPicker with Arabic + Paired Transliteration) & temp/ttml-tool
 * (Contextual Ribbon Bar + Bottom Collapsible Resizable STFT Spectrogram & Waveform Dock).
 * Strict Zero-innerHTML DOM construction.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import { PrecisionAudioEngine, type SpectrogramData, type WaveformPeaks } from '../engine/audio-engine.ts';

type UIDensity = 'compact' | 'comfortable' | 'spacious';
type RendererThemeId = 'apple-dark' | 'light' | 'neon' | 'minimal' | 'retro';

function setDensity(density: UIDensity): void {
  document.documentElement.dataset.density = density;
}

function setAccentColor(hex: string): void {
  if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
    document.documentElement.style.setProperty('--accent-primary', hex);
  }
}

function applyRendererTheme(container: HTMLElement, theme: RendererThemeId): void {
  container.dataset.rendererTheme = theme;
}

async function loadCustomFont(file: File): Promise<string> {
  const familyName = `NutqCustom_${file.name.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const face = new FontFace(familyName, await file.arrayBuffer());
  await face.load();
  document.fonts.add(face);
  return familyName;
}
import { extractAudioTags, isSupportedAudioFile } from '../engine/audio-metadata.ts';
import {
  exportToASS,
  exportToJSON,
  exportToLRC,
  exportToSRT,
  exportToVTT,
  lrcToTTML,
} from '../engine/formats.ts';
import {
  fetchAppleMusicAudio,
  fetchGeniusSong,
  fetchSpotifyOembedMetadata,
  lookupAppleMusicMetadata,
  parseTrackUrl,
  plainTextToTTML,
  searchLrcLib,
} from '../engine/import-sources.ts';
import {
  createLinkedGroup,
  detectRepeatedSections,
  propagateGroupTimings,
} from '../engine/linked-groups.ts';
import {
  combineWordsAcrossLines,
  graphemeUnits,
  inferPairedSplitPoints,
  splitTextAtPoints,
  splitWordWithTimings,
  syllabifyWord,
} from '../engine/syllabifier.ts';
import {
  autoDistributeWordTimings,
  autoFillLineBounds,
  cleanGapsAndOverlaps,
  quantizeToBeatGrid,
  shiftTimestamps,
  stretchTimestamps,
} from '../engine/timing-ops.ts';
import { formatTTMLTimestamp, serializeComposerTTML } from '../engine/ttml-composer.ts';
import { parseTTMLTimestamp } from '../engine/ttml.ts';
import { hasArabic } from '../engine/utils.ts';
import {
  createDefaultMetadata,
  getGeniusConfig,
  loadCustomRegexRules,
  loadLearnedSplits,
  saveAutosaveDraft,
  saveCustomRegexRules,
  saveGeniusConfig,
  saveLearnedSplits,
} from '../state/persistence.ts';
import { saveTextFile, sha256Hex } from '../state/platform.ts';
import type {
  ComposerNote,
  ExportProfile,
  LinkedGroup,
  MusicalGrid,
  ProcessedLine,
  ProcessedWord,
  SongPartType,
  TimelineCue,
  TrackMetadata,
  TranslationTrack,
  TTMLAgent,
} from '../types.ts';
import { type ComposerSettings, loadComposerSettings, saveComposerSettings } from './command-palette.ts';

export interface ComposerHostBridge {
  getLines: () => ProcessedLine[];
  getAgents: () => TTMLAgent[];
  getOutputXml: () => string;
  getFileName: () => string;
  getXmlLang: () => string;
  getTranslitLang: () => string;
  getPlaybackTime: () => number;
  getPlaybackDuration: () => number;
  isPlaybackActive: () => boolean;
  togglePlayback: () => void;
  loadAudioFile?: (file: File) => void;
  loadRawLyrics: (raw: string, fileName: string) => void;
  notifyLinesMutated: () => void;
  openPronunciationEditor?: (line: ProcessedLine, word: ProcessedWord) => void;
  reprocessTransliteration?: () => void;
  seekPreview: (sec: number) => void;
  setPreviewCover: (dataUrl: string) => void;
  showToast: (msg: string) => void;
}

const SONG_PARTS: SongPartType[] = [
  'Verse',
  'Chorus',
  'PreChorus',
  'Bridge',
  'Intro',
  'Outro',
  'Instrumental',
  'Refrain',
  'Hook',
  'Interlude',
  'Spoken',
  'Custom',
];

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

function alignLatinParts(sourceText: string, latinText: string, arParts: string[]): string[] {
  if (arParts.length <= 1) return [latinText || sourceText];
  if (!latinText || latinText === sourceText) return [...arParts];
  const pts: number[] = [];
  let acc = 0;
  for (let i = 0; i < arParts.length - 1; i++) {
    acc += arParts[i]!.length;
    if (acc > 0 && acc < sourceText.length) pts.push(acc);
  }
  const latPts = inferPairedSplitPoints(sourceText, pts, latinText);
  const parts = splitTextAtPoints(latinText, latPts);
  return parts.length === arParts.length ? parts : [...arParts];
}

function formatClockMs(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const ms = Math.floor((rem - whole) * 1000);
  return `${mins}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export class ComposerSuiteController {
  public readonly audio = new PrecisionAudioEngine();
  public metadata: TrackMetadata = createDefaultMetadata();
  public translations: TranslationTrack[] = [{ lang: 'en-US', type: 'subtitle', lines: {} }];
  public cues: TimelineCue[] = [];
  public notes: ComposerNote[] = [];
  public musicalGrid: MusicalGrid = { bpm: null, offsetSec: 0, timeSignature: '4/4' };
  public linkedGroups: LinkedGroup[] = [];
  public exportProfile: ExportProfile = 'lyricsflow-rich';

  private settings: ComposerSettings = loadComposerSettings();
  private peaks: WaveformPeaks | null = null;
  private spectrogram: SpectrogramData | null = null;

  // Bottom Spectrogram Dock state
  private spectrogramOpen = false;
  private spectrogramZoomPxPerSec = 95;
  private spectrogramScrollSec = 0;
  private spectrogramFollow = true;
  private spectrogramCanvas: HTMLCanvasElement | null = null;
  private spectrogramRulerCanvas: HTMLCanvasElement | null = null;
  private specDragGuideSec: number | null = null;

  // Sync mode state (temp/composer style)
  private syncLineIdx = 0;
  private syncWordIdx = 0;
  private syncSpanIdx = 0;
  private syncEditMode = false;
  private syncGranularity: 'word' | 'line' = 'word';
  private syncByRomanization = false;
  private isHoldingSync = false;
  private lastSyncedSec: number | null = null;
  private syncCurrentTimeEl: HTMLElement | null = null;
  private syncLastTimeEl: HTMLElement | null = null;
  private syncContainerRef: HTMLElement | null = null;
  private syncRibbonRef: HTMLElement | null = null;
  private syncListScrollEl: HTMLElement | null = null;

  // Timeline mode state (temp/composer style)
  private timelineZoomPxPerSec = 100;
  private timelineRowHeight = 44;
  private timelineFollowPlayhead = true;
  private timelineRollingEdit = true;
  private timelineSnapEnabled = true;
  private timelineSnapDistPx = 12;
  private timelineSelectedKey: string | null = null; // `${lineIdx}:${wordIdx}:${spanIdx}`
  private timelineScrollEl: HTMLElement | null = null;
  private timelineRulerInner: HTMLElement | null = null;
  private timelinePlayheadEl: HTMLElement | null = null;
  private timelineRulerCapEl: HTMLElement | null = null;
  private timelineSnapGuideEl: HTMLElement | null = null;
  private timelineContainerRef: HTMLElement | null = null;
  private timelineRibbonRef: HTMLElement | null = null;

  // Edit mode state (inspector ribbon + compact grid)
  private editSelectedLineIdx = 0;
  private editSelectedWordIdx = 0;
  private editSelectedLineIndices = new Set<number>();
  private editSelectedWordKeys = new Set<string>();
  private lineClipboard: ReturnType<ComposerHostBridge['getLines']>[number][] | null = null;
  private deletedLinesTrash: Array<{
    line: ReturnType<ComposerHostBridge['getLines']>[number];
    originalIndex: number;
    deletedAt: number;
  }> = [];
  private glossaryMode = false;
  private editFilterMode: 'all' | 'untimed' | 'errors' | 'bg' = 'all';
  private sessionStartMs = Date.now();
  private sessionWordsTimed = 0;
  private uiLocale: 'en' | 'ar' | 'ja' | 'ko' | 'es' = (() => {
    try {
      const v = localStorage.getItem('lyricsflow.uiLocale.v1');
      return v === 'ar' || v === 'ja' || v === 'ko' || v === 'es' ? v : 'en';
    } catch {
      return 'en';
    }
  })();
  private snapshots: Array<{
    id: string;
    label: string;
    createdAt: number;
    lines: ReturnType<ComposerHostBridge['getLines']>;
  }> = [];
  private batchQueue: Array<{
    id: string;
    title: string;
    artist: string;
    trackNumber: string;
    status: 'Pending' | 'In Progress' | 'Timed' | 'Romanized' | 'Done';
  }> = (() => {
    try {
      const raw = localStorage.getItem('lyricsflow.batchQueue.v1');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  })();
  private editShowRomanization = true;
  private editShowTranslations = false;
  private editCollapsedSections = new Set<string>();
  private editContainerRef: HTMLElement | null = null;
  private editRibbonRef: HTMLElement | null = null;
  private activeTranslationLang = 'en-US';
  private currentPlayingLineIdx = -1;

  // Time mode display toggles (Grid-first by default; Teleprompter & Touch Sync Panel opt-in)
  private timeUseTeleprompter = false;
  private timeShowTouchPanel = false;
  private timeHighlightLine = true;
  private timeShowTimestamps = true;
  private timeHighlightActiveWord = true;
  private timeHighlightErrors = true;
  private timeShowPerWordRoman = false;
  private timeAutoScroll = true;
  private timeCollapsedSections = new Set<string>();
  private editContextMenuEl: HTMLElement | null = null;

  private rafId = 0;
  private autosaveTimer = 0;
  private splitModalOverlay: HTMLElement | null = null;

  constructor(private readonly host: ComposerHostBridge) {
    this.applySettings(this.settings);
    this.audio.onStateChange = () => {
      this.drawBottomWaveform();
      this.drawBottomSpectrogram();
    };
  }

  public applySettings(next: ComposerSettings): void {
    this.settings = { ...next };
    this.audio.setLatencyOffsetMs(next.latencyOffsetMs);
    this.audio.setVocalEq(next.vocalEqDefault);
    this.syncByRomanization = next.syncByRomanization;
    this.syncGranularity = next.syncGranularity;
    this.timelineZoomPxPerSec = next.timelineDefaultZoom;
    this.timelineRowHeight = next.timelineRowHeight;
    this.timelineFollowPlayhead = next.timelineFollowPlayhead;
    this.timelineRollingEdit = next.timelineRollingEdit;
    this.timelineSnapEnabled = next.snapEnabled;
    this.timelineSnapDistPx = next.snapDistancePx;

    const drawer = document.getElementById('spectrogramDrawer');
    if (drawer) drawer.style.height = `${next.spectrumHeightPx}px`;

    this.drawBottomSpectrogram();
    this.drawBottomWaveform();
    if (this.syncContainerRef && !this.syncContainerRef.classList.contains('hidden')) {
      this.renderSyncMode(this.syncContainerRef, this.syncRibbonRef);
    }
    if (this.timelineContainerRef && !this.timelineContainerRef.classList.contains('hidden')) {
      this.renderTimelineDock(this.timelineContainerRef, this.timelineRibbonRef);
    }
  }

  public getCurrentClockTime(): number {
    return this.host.getPlaybackTime();
  }

  public getCompensatedClockTime(): number {
    return Math.max(0, this.getCurrentClockTime() - this.settings.latencyOffsetMs / 1000);
  }

  public getTrackDuration(): number {
    const hostDur = this.host.getPlaybackDuration();
    if (hostDur > 0) return hostDur;
    if (this.audio.duration > 0) return this.audio.duration;
    let maxEnd = 30;
    for (const l of this.host.getLines()) {
      if (l.endSec != null && l.endSec + 5 > maxEnd) maxEnd = l.endSec + 5;
    }
    return maxEnd;
  }

  public getRichTTML(): string {
    const lines = this.host.getLines();
    if (lines.length === 0) return this.host.getOutputXml();
    return serializeComposerTTML({
      lines,
      agents: this.host.getAgents(),
      metadata: this.metadata,
      translations: this.translations,
      cues: this.cues,
      notes: this.notes,
      musicalGrid: this.musicalGrid,
      profile: this.exportProfile,
      xmlLang: this.host.getXmlLang(),
      translitLang: this.host.getTranslitLang(),
      pretty: true,
    });
  }

  public scheduleAutosave(): void {
    window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      const xml = this.getRichTTML();
      if (xml) void saveAutosaveDraft(xml, this.host.getFileName() || 'draft.ttml');
    }, 600);
  }

  public async handleAudioFile(file: File): Promise<void> {
    if (!isSupportedAudioFile(file.name)) {
      this.host.showToast('Unsupported audio format. Use .mp3, .m4a, .flac, .wav, or .ogg.');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const [decoded, tags, hash] = await Promise.all([
        this.audio.loadArrayBuffer(buf),
        extractAudioTags(file),
        sha256Hex(buf),
      ]);
      this.metadata.audioDurationSec = decoded.duration;
      this.metadata.audioSha256 = hash;
      if (tags.title && !this.metadata.title) this.metadata.title = tags.title;
      if (tags.artist && this.metadata.artists.length === 0) this.metadata.artists = [tags.artist];
      if (tags.album && !this.metadata.album) this.metadata.album = tags.album;
      if (tags.year && !this.metadata.year) this.metadata.year = tags.year;
      if (tags.coverDataUrl) {
        this.metadata.coverDataUrl = tags.coverDataUrl;
        this.host.setPreviewCover(tags.coverDataUrl);
      }

      this.peaks = this.audio.computeWaveformPeaks(2400);
      this.spectrogram = null; // Rendered on-demand at full pixel resolution via 1024-pt Radix-2 FFT
      this.drawBottomWaveform();
      this.drawBottomSpectrogram();
      this.host.showToast(
        `Audio analyzed: ${file.name} (${Math.floor(decoded.duration / 60)}:${String(Math.floor(decoded.duration % 60)).padStart(2, '0')})`,
      );
    } catch (err) {
      this.host.showToast(`Audio decode failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  }

  public async pullAppleMusicAudioById(songId: string, storefront = 'us'): Promise<void> {
    const cleanId = songId.replace(/\D/g, '');
    if (!cleanId) {
      this.host.showToast('Enter a valid Apple Music Song ID or link.');
      return;
    }
    this.host.showToast(`Pulling Apple Music audio (#${cleanId})…`);
    try {
      const [file, meta] = await Promise.all([
        fetchAppleMusicAudio(cleanId),
        lookupAppleMusicMetadata(cleanId, storefront).catch(() => null),
      ]);
      this.metadata.appleMusicId = cleanId;
      if (meta) {
        if (meta.title && !this.metadata.title) this.metadata.title = meta.title;
        if (meta.artist && this.metadata.artists.length === 0) this.metadata.artists = [meta.artist];
        if (meta.album && !this.metadata.album) this.metadata.album = meta.album;
        if (meta.year && !this.metadata.year) this.metadata.year = meta.year;
        if (meta.coverUrl && !this.metadata.coverDataUrl) {
          this.metadata.coverDataUrl = meta.coverUrl;
          this.host.setPreviewCover(meta.coverUrl);
        }
      }
      this.host.loadAudioFile?.(file);
      await this.handleAudioFile(file);
    } catch (err) {
      this.host.showToast(
        `Apple Music audio pull failed: ${err instanceof Error ? err.message : 'Network/CORS error'}`,
      );
    }
  }

  public clearAudioData(): void {
    this.audio.stop();
    this.peaks = null;
    this.spectrogram = null;
    this.drawBottomWaveform();
    this.drawBottomSpectrogram();
  }

  public onPlaybackFrame(posSec: number, durSec: number, playing: boolean): void {
    this.drawBottomWaveform(posSec, durSec);
    if (this.syncCurrentTimeEl) {
      this.syncCurrentTimeEl.textContent = formatClockMs(posSec);
    }

    // Track active playing line for Edit/Time highlight & floating Locate Active button
    const lines = this.host.getLines();
    let playingIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.beginSec != null && posSec >= l.beginSec && (l.endSec == null || posSec <= l.endSec + 0.15)) {
        playingIdx = i;
      }
    }
    if (playingIdx !== this.currentPlayingLineIdx) {
      this.currentPlayingLineIdx = playingIdx;
      for (const root of [this.editContainerRef, this.syncContainerRef]) {
        if (!root || root.classList.contains('hidden')) continue;
        root.querySelectorAll<HTMLElement>('[data-playing="true"]').forEach((n) => {
          n.dataset.playing = 'false';
        });
        if (playingIdx >= 0) {
          const hit = root.querySelector<HTMLElement>(`[data-line-idx="${playingIdx}"]`);
          if (hit) {
            hit.dataset.playing = 'true';
            if (root === this.syncContainerRef && this.timeAutoScroll && playing) {
              hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }
        }
      }
    }

    if (this.spectrogramOpen) {
      if (playing && this.spectrogramFollow && this.spectrogramCanvas) {
        const viewDur = this.spectrogramCanvas.width / this.spectrogramZoomPxPerSec;
        if (posSec > this.spectrogramScrollSec + viewDur * 0.78 || posSec < this.spectrogramScrollSec) {
          this.spectrogramScrollSec = Math.max(0, posSec - viewDur * 0.25);
        }
      }
      this.drawBottomSpectrogram(posSec);
    }
    this.updateTimelinePlayhead(posSec, playing);
  }

  public locateActiveLine(activeTab: string): void {
    const targetRoot =
      activeTab === 'sync' ? this.syncContainerRef : activeTab === 'edit' ? this.editContainerRef : null;
    if (!targetRoot) return;
    const targetIdx =
      this.currentPlayingLineIdx >= 0
        ? this.currentPlayingLineIdx
        : activeTab === 'sync'
          ? this.syncLineIdx
          : this.editSelectedLineIdx;
    const row = targetRoot.querySelector<HTMLElement>(`[data-line-idx="${targetIdx}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('ring-2', 'ring-emerald-500/70');
      window.setTimeout(() => row.classList.remove('ring-2', 'ring-emerald-500/70'), 900);
    } else {
      this.host.showToast('Active line is inside a collapsed section');
    }
  }

  public async saveTTMLWithProfile(promptPicker = false): Promise<void> {
    const xml = this.getRichTTML();
    const base =
      (this.metadata.title || this.host.getFileName() || 'lyricsflow-track')
        .replace(/\.[^.]+$/, '')
        .replace(/[^\w\-\s]/g, '')
        .trim() || 'lyricsflow-track';
    const res = await saveTextFile(xml, `${base}.ttml`, 'application/xml;charset=utf-8', promptPicker);
    if (res.saved) {
      this.host.showToast(`Saved ${res.fileName} (${this.exportProfile})`);
    }
  }

  public exportFormat(fmt: 'ttml' | 'lrc' | 'srt' | 'vtt' | 'ass' | 'json'): void {
    const lines = this.host.getLines();
    if (lines.length === 0) {
      this.host.showToast('Load or create lyrics first.');
      return;
    }
    const base = (this.metadata.title || 'lyricsflow-track').replace(/[^\w\-\s]/g, '').trim() || 'track';
    const meta = { title: this.metadata.title, artist: this.metadata.artists.join(', ') };
    let content = '';
    const ext = fmt;
    let mime = 'text/plain;charset=utf-8';
    if (fmt === 'ttml') {
      content = this.getRichTTML();
      mime = 'application/xml;charset=utf-8';
    } else if (fmt === 'lrc') {
      content = exportToLRC(lines, meta);
    } else if (fmt === 'srt') {
      content = exportToSRT(lines);
    } else if (fmt === 'vtt') {
      content = exportToVTT(lines);
    } else if (fmt === 'ass') {
      content = exportToASS(lines, meta);
    } else {
      content = exportToJSON(lines, this.metadata as unknown as Record<string, unknown>);
      mime = 'application/json;charset=utf-8';
    }
    void saveTextFile(content, `${base}.${ext}`, mime, false);
    this.host.showToast(`Exported ${base}.${ext}`);
  }

  /* -------------------------------------------------------------------
   * 0. INTERACTIVE SYLLABLE SPLITTER MODAL (temp/composer SplitPicker + Arabic RTL)
   * ------------------------------------------------------------------- */
  public openSyllableSplitModal(
    line: ProcessedLine,
    word: ProcessedWord,
    onApplied: () => void,
  ): void {
    this.closeSyllableSplitModal();

    const text = word.arabic;
    const isArabicWord = hasArabic(text);
    const latinText = (word.latin || word.spanLatin.join('') || '').trim();
    const hasPairedTranslit = Boolean(latinText) && latinText !== text;

    // Seed initial split points from existing spans if already split
    let arPoints: number[] = [];
    if (word.spans.length > 1) {
      let acc = 0;
      for (let i = 0; i < word.spans.length - 1; i++) {
        acc += word.spans[i]!.arabic.length;
        if (acc > 0 && acc < text.length) arPoints.push(acc);
      }
    }
    let latPoints: number[] = hasPairedTranslit
      ? inferPairedSplitPoints(text, arPoints, latinText)
      : [];
    let applyToAll = true;
    let saveLearned = true;

    const overlay = el(
      'div',
      'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 dark:bg-black/75 backdrop-blur-sm',
    );
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeSyllableSplitModal();
    });

    const panel = el(
      'div',
      'studio-dialog-panel w-full max-w-lg rounded-2xl p-5 space-y-4 text-xs',
    );

    const head = el('div', 'flex items-center justify-between gap-2');
    const titleWrap = el('div', 'min-w-0');
    titleWrap.appendChild(el('div', 'text-[11px] font-medium text-zinc-500', 'Syllable Splitter'));
    const wordHeading = el('h3', 'text-base font-semibold text-zinc-900 dark:text-zinc-100 font-arabic', `Split "${text}"`);
    wordHeading.dir = isArabicWord ? 'rtl' : 'ltr';
    titleWrap.appendChild(wordHeading);
    head.appendChild(titleWrap);
    head.appendChild(
      btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg flex items-center justify-center', () =>
        this.closeSyllableSplitModal(),
      ),
    );
    panel.appendChild(head);

    const hintRow = el('div', 'flex items-center justify-between gap-2');
    hintRow.appendChild(el('p', 'text-xs text-zinc-500 dark:text-zinc-400', 'Click between letters to place or remove syllable breaks.'));
    hintRow.appendChild(
      btn(
        isArabicWord ? 'Auto-Split Arabic' : 'Auto-Split',
        'studio-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0',
        () => {
          const autoParts = syllabifyWord(text, isArabicWord ? 'ar' : line.languageOverride);
          arPoints = [];
          let acc = 0;
          for (let i = 0; i < autoParts.length - 1; i++) {
            acc += autoParts[i]!.length;
            if (acc > 0 && acc < text.length) arPoints.push(acc);
          }
          if (hasPairedTranslit) {
            latPoints = inferPairedSplitPoints(text, arPoints, latinText);
          }
          renderPickers();
        },
      ),
    );
    panel.appendChild(hintRow);

    const pickersHost = el('div', 'space-y-4');
    panel.appendChild(pickersHost);

    const previewBox = el('div', 'text-center text-sm text-zinc-600 dark:text-zinc-300');
    panel.appendChild(previewBox);

    // Count identical matches across all lines
    const allLines = this.host.getLines();
    let identicalCount = 0;
    for (const l of allLines) {
      for (const w of l.words) {
        if (w !== word && w.arabic.trim() === text.trim()) identicalCount++;
      }
    }

    const optsBox = el('div', 'space-y-2 pt-1 border-t studio-divider');
    const lblAll = el('label', 'flex items-center gap-2 cursor-pointer text-xs text-zinc-800 dark:text-zinc-200');
    const chkAll = el('input', 'w-3.5 h-3.5 rounded');
    chkAll.type = 'checkbox';
    chkAll.checked = applyToAll;
    chkAll.addEventListener('change', () => {
      applyToAll = chkAll.checked;
      updateConfirmBtn();
    });
    lblAll.append(
      chkAll,
      el('span', '', identicalCount > 0 ? `Apply to all identical words (+${identicalCount} more)` : 'Apply to all identical words'),
    );
    optsBox.appendChild(lblAll);

    const lblLearn = el('label', 'flex items-center gap-2 cursor-pointer text-xs text-zinc-800 dark:text-zinc-200');
    const chkLearn = el('input', 'w-3.5 h-3.5 rounded');
    chkLearn.type = 'checkbox';
    chkLearn.checked = saveLearned;
    chkLearn.addEventListener('change', () => {
      saveLearned = chkLearn.checked;
    });
    lblLearn.append(chkLearn, el('span', '', 'Remember this split for Auto-Syllabify'));
    optsBox.appendChild(lblLearn);
    panel.appendChild(optsBox);

    if (isArabicWord) {
      const warn = el(
        'div',
        'rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300',
      );
      warn.appendChild(el('strong', 'font-semibold', 'Arabic syllable compatibility: '));
      warn.appendChild(
        document.createTextNode(
          'External TTML renderers (other than LyricsFlow & YourLyrics) break Arabic cursive joining at syllable boundaries (e.g. "ق ل بي" instead of "قلبي"). LyricsFlow & YourLyrics join split letters seamlessly while animating each syllable.',
        ),
      );
      panel.appendChild(warn);
    }

    const actions = el('div', 'flex items-center justify-between gap-2 pt-2');
    const clearBtn = btn('Unsplit (1 word)', 'studio-btn-ghost px-2.5 py-1.5 rounded-lg text-xs text-red-600 dark:text-red-400', () => {
      arPoints = [];
      latPoints = [];
      applySplit();
    });
    const rightActs = el('div', 'flex items-center gap-2');
    const cancelBtn = btn('Cancel', 'studio-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium', () =>
      this.closeSyllableSplitModal(),
    );
    const confirmBtn = btn('Split Word', 'studio-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold', () =>
      applySplit(),
    );
    rightActs.append(cancelBtn, confirmBtn);
    actions.append(clearBtn, rightActs);
    panel.appendChild(actions);

    const buildPickerRow = (
      rowLabel: string,
      value: string,
      points: number[],
      rtl: boolean,
      onToggle: (pt: number) => void,
    ): HTMLElement => {
      const wrap = el('div', 'rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 p-3');
      wrap.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-zinc-500 text-center mb-2', rowLabel));
      const row = el('div', `flex flex-wrap items-center justify-center gap-0.5 py-2 text-2xl select-none ${rtl ? 'font-arabic' : ''}`);
      row.dir = rtl ? 'rtl' : 'ltr';

      const units = graphemeUnits(value);
      const selected = new Set(points);

      units.forEach((unit, idx) => {
        const pair = el('span', 'inline-flex items-center');
        pair.appendChild(el('span', 'text-zinc-900 dark:text-zinc-100 px-0.5', unit.text));
        if (idx < units.length - 1) {
          const active = selected.has(unit.end);
          const b = el(
            'button',
            `w-4 h-8 mx-0.5 flex items-center justify-center rounded transition-colors cursor-pointer text-sm font-bold ${
              active
                ? 'studio-btn-primary'
                : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`,
            '⋮',
          );
          b.type = 'button';
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
          b.addEventListener('click', () => onToggle(unit.end));
          pair.appendChild(b);
        }
        row.appendChild(pair);
      });
      wrap.appendChild(row);
      return wrap;
    };

    const updateConfirmBtn = (): void => {
      const pairedValid = !hasPairedTranslit || arPoints.length === latPoints.length;
      confirmBtn.disabled = arPoints.length === 0 || !pairedValid;
      confirmBtn.classList.toggle('opacity-40', confirmBtn.disabled);
      confirmBtn.textContent = applyToAll && identicalCount > 0 ? `Split all (${identicalCount + 1})` : 'Split Word';
    };

    const renderPickers = (): void => {
      pickersHost.replaceChildren();
      pickersHost.appendChild(
        buildPickerRow(hasPairedTranslit ? 'Original' : 'Word', text, arPoints, isArabicWord, (pt) => {
          if (arPoints.includes(pt)) {
            arPoints = arPoints.filter((p) => p !== pt);
          } else {
            arPoints = [...arPoints, pt].sort((a, b) => a - b);
          }
          if (hasPairedTranslit) {
            latPoints = inferPairedSplitPoints(text, arPoints, latinText);
          }
          renderPickers();
        }),
      );

      if (hasPairedTranslit) {
        pickersHost.appendChild(
          buildPickerRow('Transliteration', latinText, latPoints, false, (pt) => {
            if (latPoints.includes(pt)) {
              latPoints = latPoints.filter((p) => p !== pt);
            } else {
              latPoints = [...latPoints, pt].sort((a, b) => a - b);
            }
            renderPickers();
          }),
        );
        if (arPoints.length !== latPoints.length) {
          pickersHost.appendChild(
            el('p', 'text-center text-xs text-red-600 dark:text-red-400', 'Both rows need the same number of syllable breaks.'),
          );
        }
      }

      const arParts = splitTextAtPoints(text, arPoints);
      previewBox.replaceChildren();
      if (arParts.length > 1) {
        previewBox.appendChild(el('span', 'text-zinc-500 mr-2', 'Preview:'));
        const pv = el('span', 'font-semibold text-zinc-900 dark:text-zinc-100 font-arabic', arParts.join(' · '));
        pv.dir = isArabicWord ? 'rtl' : 'ltr';
        previewBox.appendChild(pv);
        if (hasPairedTranslit && arPoints.length === latPoints.length) {
          const latParts = splitTextAtPoints(latinText, latPoints);
          previewBox.appendChild(el('span', 'text-zinc-400 mx-2', '/'));
          previewBox.appendChild(el('span', 'font-mono text-xs text-zinc-700 dark:text-zinc-300', latParts.join(' · ')));
        }
      }

      updateConfirmBtn();
    };

    const applySplit = (): void => {
      const arParts = splitTextAtPoints(text, arPoints);
      const latParts =
        hasPairedTranslit && arPoints.length === latPoints.length
          ? splitTextAtPoints(latinText, latPoints)
          : alignLatinParts(text, latinText || text, arParts);

      const targets: ProcessedWord[] = [word];
      if (applyToAll) {
        for (const l of allLines) {
          for (const w of l.words) {
            if (w !== word && w.arabic.trim() === text.trim()) targets.push(w);
          }
        }
      }

      for (const t of targets) {
        t.spans = splitWordWithTimings(t, arParts);
        t.spanLatin = latParts.length === arParts.length ? [...latParts] : alignLatinParts(t.arabic, t.latin || t.arabic, arParts);
      }
      for (const l of allLines) {
        if (l.words.some((w) => targets.includes(w))) {
          l.hasSpans = true;
        }
      }

      if (saveLearned && arParts.length > 1) {
        const learned = loadLearnedSplits();
        learned[text.toLowerCase()] = arParts;
        saveLearnedSplits(learned);
      }

      this.host.notifyLinesMutated();
      this.closeSyllableSplitModal();
      onApplied();
      this.host.showToast(
        arParts.length > 1
          ? `Split "${text}" into ${arParts.length} syllables (${targets.length} word${targets.length === 1 ? '' : 's'})`
          : `Merged "${text}" back into 1 word`,
      );
    };

    renderPickers();
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.splitModalOverlay = overlay;
  }

  public closeSyllableSplitModal(): void {
    if (this.splitModalOverlay) {
      this.splitModalOverlay.remove();
      this.splitModalOverlay = null;
    }
  }

  /* -------------------------------------------------------------------
   * 1. UNIFIED IMPORT HUB (Plain Text, Genius URL/ID/Token, LRCLIB, Blank)
   * ------------------------------------------------------------------- */
  public mountImportHub(root: HTMLElement | null): void {
    if (!root) return;
    const headerHost = document.getElementById('importHubHeader');
    const fileTabPanel = document.getElementById('importTabFile');
    if (!headerHost || !fileTabPanel) return;

    type ImportTabId = 'file' | 'plain' | 'genius' | 'lrclib' | 'link';
    let activeTab: ImportTabId = 'file';
    let showGeniusConfig = !getGeniusConfig().token;

    const renderTabs = (): void => {
      headerHost.replaceChildren();
      const rail = el('div', 'studio-tab-rail inline-flex items-center gap-0.5');
      const tabs: Array<{ id: ImportTabId; label: string }> = [
        { id: 'file', label: 'File / Paste' },
        { id: 'plain', label: 'Plain Text' },
        { id: 'genius', label: 'Genius' },
        { id: 'lrclib', label: 'LRCLIB' },
        { id: 'link', label: 'Music Link' },
      ];
      for (const t of tabs) {
        const b = btn(
          t.label,
          `studio-tab px-3 py-1 text-xs font-medium ${activeTab === t.id ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-sm' : ''}`,
          () => {
            activeTab = t.id;
            renderTabs();
            renderBody();
          },
        );
        b.setAttribute('aria-selected', String(activeTab === t.id));
        rail.appendChild(b);
      }

      const blankBtn = btn(
        '+ Blank TTML',
        'studio-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium',
        () => {
          const blank = plainTextToTTML('[Verse 1]\nWrite your first lyric line here', 'Untitled Track');
          this.host.loadRawLyrics(blank, 'untitled.ttml');
          this.host.showToast('Created new blank TTML project');
        },
      );

      headerHost.append(rail, blankBtn);
    };

    const renderBody = (): void => {
      if (activeTab === 'file') {
        fileTabPanel.classList.remove('hidden');
        root.classList.add('hidden');
        return;
      }

      fileTabPanel.classList.add('hidden');
      root.classList.remove('hidden');
      root.replaceChildren();

      if (activeTab === 'plain') {
        const wrap = el('div', 'space-y-3');
        wrap.appendChild(
          el('p', 'text-xs text-zinc-500 dark:text-zinc-400', 'Paste plain lyrics with optional [Chorus] / [Verse] headers — Genius artifacts are cleaned automatically.'),
        );
        const plainArea = el('textarea', 'studio-input w-full h-44 rounded-xl p-3 text-xs font-mono resize-y');
        plainArea.placeholder = '[Verse 1]\nPaste lyrics here, one line per row…';
        let autoSylPlain = false;
        const autoSylLbl = el('label', 'inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer');
        const autoSylChk = el('input', 'w-3.5 h-3.5 rounded');
        autoSylChk.type = 'checkbox';
        autoSylChk.addEventListener('change', () => { autoSylPlain = autoSylChk.checked; });
        autoSylLbl.append(autoSylChk, el('span', '', 'Auto-syllabify entire TTML after import'));

        const foot = el('div', 'flex flex-wrap items-center justify-between gap-2');
        foot.append(
          autoSylLbl,
          btn('Sanitize & Open in Composer', 'studio-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold', () => {
            if (!plainArea.value.trim()) {
              this.host.showToast('Paste some lyrics first.');
              return;
            }
            const ttml = plainTextToTTML(plainArea.value, this.metadata.title || 'Pasted Track');
            this.host.loadRawLyrics(ttml, 'pasted-lyrics.ttml');
            if (autoSylPlain) {
              this.autoSyllabifyTrack();
            } else {
              this.host.showToast('Imported sanitized lyrics into TTML');
            }
          }),
        );
        wrap.append(plainArea, foot);
        root.appendChild(wrap);
      } else if (activeTab === 'genius') {
        const wrap = el('div', 'space-y-3');
        const cfg = getGeniusConfig();

        const topBar = el('div', 'flex items-center justify-between gap-2');
        topBar.appendChild(
          el('span', 'text-xs text-zinc-500 dark:text-zinc-400', 'Search by title or artist, or paste a Genius URL or Song ID.'),
        );
        const cfgBtn = el(
          'button',
          'studio-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-600 dark:text-zinc-300 shrink-0',
        );
        cfgBtn.type = 'button';
        if (cfg.token && !showGeniusConfig) {
          cfgBtn.appendChild(el('span', 'w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0'));
          cfgBtn.appendChild(el('span', '', 'API Configured'));
          cfgBtn.appendChild(el('span', 'opacity-60 text-[10px]', '⚙'));
        } else {
          cfgBtn.appendChild(el('span', 'opacity-70 text-[10px]', '⚙'));
          cfgBtn.appendChild(el('span', '', showGeniusConfig ? 'Hide API Config' : 'Configure API'));
        }
        cfgBtn.addEventListener('click', () => {
          showGeniusConfig = !showGeniusConfig;
          renderBody();
        });
        topBar.appendChild(cfgBtn);
        wrap.appendChild(topBar);

        const tokenInput = el('input', 'studio-input w-full rounded-lg px-3 py-1.5 text-xs');
        tokenInput.type = 'password';
        tokenInput.placeholder = 'Paste your Genius Client Access Token…';
        tokenInput.value = cfg.token;

        const proxyInput = el('input', 'studio-input w-full rounded-lg px-3 py-1.5 text-xs');
        proxyInput.type = 'url';
        proxyInput.placeholder = 'Optional CORS proxy URL (not needed in Tauri desktop)';
        proxyInput.value = cfg.proxyUrl;

        if (showGeniusConfig) {
          const cfgCard = el('div', 'rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/50 p-3 space-y-2');
          cfgCard.appendChild(el('div', 'text-[11px] font-semibold text-zinc-700 dark:text-zinc-200', 'Genius API Configuration (stored locally only)'));
          const cfgRow = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-2');
          cfgRow.append(tokenInput, proxyInput);
          cfgCard.appendChild(cfgRow);
          wrap.appendChild(cfgCard);
        }

        const searchRow = el('div', 'flex gap-2');
        const queryInput = el('input', 'studio-input flex-1 min-w-0 rounded-lg px-3.5 py-2 text-xs');
        queryInput.type = 'text';
        queryInput.placeholder = 'Search title or artist, or paste a Genius URL or Song ID…';
        const searchBtn = btn('Search', 'studio-btn-primary px-4 py-2 rounded-lg text-xs font-semibold shrink-0', () =>
          void runGenius(queryInput.value),
        );
        const setSearchPrimary = (isPrimary: boolean): void => {
          searchBtn.className = `${
            isPrimary ? 'studio-btn-primary font-semibold' : 'studio-btn-secondary font-medium'
          } px-4 py-2 rounded-lg text-xs shrink-0 transition-colors`;
        };
        const geniusStage = el('div', 'space-y-3');

        let lastResults: Array<{ id: number; title: string; artist: string; coverUrl: string }> = [];

        const renderSearchResultsList = (
          items: Array<{ id: number; title: string; artist: string; coverUrl: string }>,
        ): void => {
          setSearchPrimary(true);
          geniusStage.replaceChildren();
          if (items.length === 0) {
            geniusStage.appendChild(el('div', 'px-3 py-3 text-zinc-500 text-xs', 'No Genius matches found.'));
            return;
          }
          const list = el(
            'div',
            'rounded-xl border border-zinc-200/80 dark:border-zinc-800/90 divide-y divide-zinc-200/60 dark:divide-zinc-800/70 max-h-[300px] overflow-y-auto',
          );
          for (const item of items) {
            const row = btn(
              '',
              'w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800/70 focus-visible:outline-none focus-visible:bg-zinc-100 dark:focus-visible:bg-zinc-800/70 transition-colors',
              () => {
                // Keep user's natural search text in the input instead of overwriting with raw numeric ID
                void runGenius(String(item.id));
              },
            );

            const thumb = el(
              'div',
              'w-9 h-9 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-800 shrink-0 flex items-center justify-center',
            );
            if (item.coverUrl) {
              const img = el('img', 'w-full h-full object-cover');
              img.src = item.coverUrl;
              img.alt = '';
              img.loading = 'lazy';
              thumb.appendChild(img);
            } else {
              thumb.appendChild(el('span', 'text-xs text-zinc-400', '♪'));
            }

            const left = el('div', 'min-w-0 flex-1');
            const titleEl = el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate', item.title);
            titleEl.dir = 'auto';
            const artistEl = el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5', item.artist);
            artistEl.dir = 'auto';
            left.append(titleEl, artistEl);

            const idBadge = el(
              'span',
              'font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400 bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-200/80 dark:border-zinc-700/80 px-1.5 py-0.5 rounded shrink-0',
              `#${item.id}`,
            );
            idBadge.dir = 'ltr';

            row.append(thumb, left, idBadge);
            list.appendChild(row);
          }
          geniusStage.appendChild(list);
        };

        const renderGeniusReview = (song: {
          id: number;
          title: string;
          artist: string;
          album: string;
          coverUrl: string;
          songwriters: string[];
          lyricsText?: string;
        }): void => {
          setSearchPrimary(false);
          geniusStage.replaceChildren();
          const revWrap = el('div', 'space-y-3');

          const revHead = el('div', 'flex flex-wrap items-center justify-between gap-2');
          if (lastResults.length > 0) {
            revHead.appendChild(
              btn('← Show search results', 'studio-btn-ghost px-2 py-1 rounded-md text-xs font-medium', () =>
                renderSearchResultsList(lastResults),
              ),
            );
          }
          const attr = el(
            'div',
            'text-[11px] text-zinc-500 dark:text-zinc-400 truncate',
            `${song.title} — ${song.artist}`,
          );
          attr.dir = 'auto';
          revHead.appendChild(attr);
          revWrap.appendChild(revHead);

          // Balanced two-pane review & clean-up layout
          const split = el('div', 'grid grid-cols-1 lg:grid-cols-[1fr_230px] gap-3 items-stretch');
          const lyricsArea = el(
            'textarea',
            'studio-input w-full h-64 rounded-xl p-3.5 font-arabic text-xs leading-relaxed resize-none',
          );
          lyricsArea.dir = 'auto';
          lyricsArea.value = song.lyricsText || '';
          lyricsArea.placeholder = song.lyricsText
            ? ''
            : 'Genius did not return lyrics for this song — paste lyrics here to import with the fetched metadata.';

          let detectSections = true;
          let includeWriters = true;
          let autoSylGenius = false;
          const rightPane = el(
            'div',
            'rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/50 p-3.5 flex flex-col justify-between gap-3 text-xs',
          );

          const topControls = el('div', 'space-y-3');
          topControls.appendChild(el('div', 'font-semibold text-zinc-900 dark:text-zinc-100', 'Clean up'));

          const secLabel = el('label', 'flex items-start gap-2 cursor-pointer');
          const secChk = el('input', 'mt-0.5 rounded');
          secChk.type = 'checkbox';
          secChk.checked = detectSections;
          secChk.addEventListener('change', () => {
            detectSections = secChk.checked;
          });
          secLabel.append(secChk, el('span', 'text-[11px] text-zinc-600 dark:text-zinc-300', 'Convert [Chorus] / [Verse] headers into sections'));
          topControls.appendChild(secLabel);

          if (song.songwriters.length > 0) {
            const wrLabel = el('label', 'flex items-start gap-2 cursor-pointer');
            const wrChk = el('input', 'mt-0.5 rounded');
            wrChk.type = 'checkbox';
            wrChk.checked = includeWriters;
            wrChk.addEventListener('change', () => {
              includeWriters = wrChk.checked;
            });
            const writerNoun = song.songwriters.length === 1 ? 'songwriter' : 'songwriters';
            wrLabel.append(
              wrChk,
              el('span', 'text-[11px] text-zinc-600 dark:text-zinc-300', `Add ${song.songwriters.length} ${writerNoun} from Genius`),
            );
            topControls.appendChild(wrLabel);
          }

          const sylLabel = el('label', 'flex items-start gap-2 cursor-pointer');
          const sylChk = el('input', 'mt-0.5 rounded');
          sylChk.type = 'checkbox';
          sylChk.checked = autoSylGenius;
          sylChk.addEventListener('change', () => {
            autoSylGenius = sylChk.checked;
          });
          sylLabel.append(sylChk, el('span', 'text-[11px] text-zinc-600 dark:text-zinc-300', 'Auto-syllabify entire TTML after import'));
          topControls.appendChild(sylLabel);

          const bottomControls = el('div', 'space-y-2.5 pt-3 border-t border-zinc-200/70 dark:border-zinc-800');
          const lineCountEl = el('div', 'text-[11px] font-mono text-zinc-500 dark:text-zinc-400', '');
          const updateCount = (): void => {
            const count = lyricsArea.value.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
            lineCountEl.textContent = `${count} ${count === 1 ? 'line' : 'lines'}`;
          };
          lyricsArea.addEventListener('input', updateCount);
          updateCount();

          bottomControls.append(
            lineCountEl,
            btn('Import lyrics', 'studio-btn-primary w-full px-4 py-2 rounded-lg text-xs font-semibold', () => {
              if (!lyricsArea.value.trim()) {
                this.host.showToast('Lyrics box is empty.');
                return;
              }
              this.metadata.title = song.title || this.metadata.title;
              if (song.artist) this.metadata.artists = [song.artist];
              if (song.album) this.metadata.album = song.album;
              if (includeWriters && song.songwriters.length > 0) {
                this.metadata.songwriters = song.songwriters;
              }
              const ttml = plainTextToTTML(lyricsArea.value, song.title, {
                detectSections,
                stripGeniusArtifacts: true,
              });
              this.host.loadRawLyrics(ttml, `${song.artist} - ${song.title}.ttml`);
              if (autoSylGenius) {
                this.autoSyllabifyTrack();
              } else {
                this.host.showToast(`Imported Genius #${song.id}: ${song.title}`);
              }
            }),
          );

          rightPane.append(topControls, bottomControls);
          split.append(lyricsArea, rightPane);
          revWrap.appendChild(split);
          geniusStage.appendChild(revWrap);
        };

        const runGenius = async (targetInput: string): Promise<void> => {
          saveGeniusConfig(tokenInput.value, proxyInput.value);
          geniusStage.replaceChildren(
            el('div', 'rounded-xl border border-zinc-200/80 dark:border-zinc-800 px-3 py-3 text-zinc-500 text-xs', 'Fetching from Genius…'),
          );
          try {
            const res = await fetchGeniusSong(targetInput, tokenInput.value, proxyInput.value);
            if (res.directSong) {
              renderGeniusReview(res.directSong);
              return;
            }
            lastResults = res.results;
            renderSearchResultsList(res.results);
          } catch (err) {
            geniusStage.replaceChildren(
              el('div', 'rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-red-600 dark:text-red-400 text-xs', err instanceof Error ? err.message : 'Genius request failed.'),
            );
          }
        };

        queryInput.addEventListener('input', () => setSearchPrimary(true));
        queryInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') void runGenius(queryInput.value);
        });
        searchRow.append(queryInput, searchBtn);
        wrap.append(searchRow, geniusStage);
        root.appendChild(wrap);
      } else if (activeTab === 'lrclib') {
        const wrap = el('div', 'space-y-3');
        wrap.appendChild(
          el('p', 'text-xs text-zinc-500 dark:text-zinc-400', 'Search LRCLIB for synced or plain lyrics to bootstrap a TTML project.'),
        );
        const searchRow = el('div', 'flex gap-2');
        const lrcQuery = el('input', 'studio-input flex-1 min-w-0 rounded-lg px-3.5 py-2 text-xs');
        lrcQuery.placeholder = 'Search artist and song title on LRCLIB…';
        const lrcResults = el('div', 'hidden rounded-xl border border-zinc-200/80 dark:border-zinc-800/90 divide-y divide-zinc-200/60 dark:divide-zinc-800/70 max-h-[244px] overflow-y-auto');

        const runLrcLib = async (): Promise<void> => {
          lrcResults.classList.remove('hidden');
          lrcResults.replaceChildren(el('div', 'px-3 py-3 text-zinc-500 text-xs', 'Searching LRCLIB…'));
          try {
            const items = await searchLrcLib(lrcQuery.value);
            lrcResults.replaceChildren();
            for (const item of items) {
              const row = btn(
                '',
                'w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors',
                () => {
                  this.metadata.title = item.trackName;
                  this.metadata.artists = [item.artistName];
                  this.metadata.album = item.albumName || '';
                  const ttml = item.syncedLyrics
                    ? lrcToTTML(item.syncedLyrics)
                    : plainTextToTTML(item.plainLyrics || '', item.trackName);
                  this.host.loadRawLyrics(ttml, `${item.artistName} - ${item.trackName}.ttml`);
                  this.host.showToast(`Imported from LRCLIB: ${item.trackName}`);
                },
              );
              const left = el('div', 'min-w-0 flex-1');
              const titleEl = el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate', item.trackName);
              titleEl.dir = 'auto';
              const artistEl = el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5', item.artistName);
              artistEl.dir = 'auto';
              left.append(titleEl, artistEl);

              const badge = el(
                'span',
                `font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                  item.syncedLyrics
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 border border-zinc-200/80 dark:border-zinc-700/80'
                }`,
                item.syncedLyrics ? 'Synced' : 'Plain',
              );
              badge.dir = 'ltr';

              row.append(left, badge);
              lrcResults.appendChild(row);
            }
            if (items.length === 0) lrcResults.appendChild(el('div', 'px-3 py-3 text-zinc-500 text-xs', 'No LRCLIB results.'));
          } catch (err) {
            lrcResults.replaceChildren(
              el('div', 'px-3 py-3 text-red-600 dark:text-red-400 text-xs', err instanceof Error ? err.message : 'Search failed.'),
            );
          }
        };

        lrcQuery.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') void runLrcLib();
        });
        searchRow.append(
          lrcQuery,
          btn('Search', 'studio-btn-primary px-4 py-2 rounded-lg text-xs font-semibold shrink-0', () => void runLrcLib()),
        );
        wrap.append(searchRow, lrcResults);
        root.appendChild(wrap);
      } else if (activeTab === 'link') {
        const wrap = el('div', 'space-y-3');
        wrap.appendChild(
          el(
            'p',
            'text-xs text-zinc-500 dark:text-zinc-400',
            'Paste an Apple Music or Spotify track link (or Apple Music Song ID) to autofill metadata, cover art, and pull AAC audio.',
          ),
        );
        const linkRow = el('div', 'flex flex-wrap gap-2');
        const linkInp = el('input', 'studio-input flex-1 min-w-[220px] rounded-lg px-3.5 py-2 text-xs');
        linkInp.type = 'text';
        linkInp.placeholder = 'https://music.apple.com/us/album/...?i=... or https://open.spotify.com/track/...';
        const statusBox = el('div', 'hidden rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/50 p-3 flex items-center gap-3');

        const fetchMeta = async (): Promise<void> => {
          const parsed = parseTrackUrl(linkInp.value);
          if (!parsed) {
            this.host.showToast('Unrecognized link. Paste an Apple Music / Spotify track URL or numeric Apple ID.');
            return;
          }
          statusBox.classList.remove('hidden');
          statusBox.replaceChildren(el('span', 'text-xs text-zinc-500', `Looking up ${parsed.platform} #${parsed.id}…`));
          try {
            const meta =
              parsed.platform === 'apple-music'
                ? await lookupAppleMusicMetadata(parsed.id, parsed.storefront || 'us')
                : await fetchSpotifyOembedMetadata(parsed.originalUrl);
            if (!meta) {
              statusBox.replaceChildren(el('span', 'text-xs text-amber-500', 'No track metadata found for that ID.'));
              return;
            }
            this.metadata.title = meta.title || this.metadata.title;
            if (meta.artist) this.metadata.artists = [meta.artist];
            if (meta.album) this.metadata.album = meta.album;
            if (meta.year) this.metadata.year = meta.year;
            if (meta.appleMusicId) this.metadata.appleMusicId = meta.appleMusicId;
            if (meta.spotifyId) this.metadata.spotifyId = meta.spotifyId;
            if (meta.coverUrl) {
              this.metadata.coverDataUrl = meta.coverUrl;
              this.host.setPreviewCover(meta.coverUrl);
            }

            statusBox.replaceChildren();
            if (meta.coverUrl) {
              const img = el('img', 'w-12 h-12 rounded-lg object-cover shrink-0');
              img.src = meta.coverUrl;
              img.alt = '';
              statusBox.appendChild(img);
            }
            const info = el('div', 'min-w-0 flex-1 space-y-0.5');
            info.appendChild(el('div', 'text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate', meta.title || 'Unknown Title'));
            info.appendChild(el('div', 'text-[11px] text-zinc-500 truncate', `${meta.artist}${meta.album ? ` · ${meta.album}` : ''}`));
            statusBox.appendChild(info);

            if (parsed.platform === 'apple-music') {
              statusBox.appendChild(
                btn('Pull AAC Audio', 'studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0', () =>
                  void this.pullAppleMusicAudioById(parsed.id, parsed.storefront || 'us'),
                ),
              );
            }
            statusBox.appendChild(
              btn('Search LRCLIB →', 'studio-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium shrink-0', () => {
                const blank = plainTextToTTML('[Verse 1]\nPaste or import lyrics to sync', meta.title || 'Track');
                this.host.loadRawLyrics(blank, `${meta.artist || 'Track'} - ${meta.title || 'Lyrics'}.ttml`);
              }),
            );
          } catch (err) {
            statusBox.replaceChildren(
              el('span', 'text-xs text-red-500', err instanceof Error ? err.message : 'Lookup failed.'),
            );
          }
        };

        linkRow.append(
          linkInp,
          btn('Parse & Fetch', 'studio-btn-secondary px-3.5 py-2 rounded-lg text-xs font-medium shrink-0', () => void fetchMeta()),
          btn('Pull Apple Audio', 'studio-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold shrink-0', () => {
            const parsed = parseTrackUrl(linkInp.value);
            if (!parsed || parsed.platform !== 'apple-music') {
              this.host.showToast('Audio pull requires an Apple Music link or numeric Song ID.');
              return;
            }
            void this.pullAppleMusicAudioById(parsed.id, parsed.storefront || 'us');
          }),
        );
        wrap.append(linkRow, statusBox);
        root.appendChild(wrap);
      }
    };

    renderTabs();
    renderBody();
  }

  /* -------------------------------------------------------------------
   * 2. EDIT MODE WORKSPACE (Ribbon + Lines, Sections, Arabic Syllables, Translations)
   * ------------------------------------------------------------------- */
  public autoSyllabifyTrack(): number {
    const lines = this.host.getLines();
    const learned = loadLearnedSplits();
    let splitWords = 0;
    let hasAr = false;
    for (const line of lines) {
      if (hasArabic(line.plainText)) hasAr = true;
      for (const w of line.words) {
        const parts = syllabifyWord(w.arabic, line.languageOverride, learned);
        if (parts.length > 1) {
          w.spans = splitWordWithTimings(w, parts);
          w.spanLatin = alignLatinParts(w.arabic, w.latin || w.arabic, parts);
          splitWords++;
        }
      }
      line.hasSpans = true;
    }
    this.host.notifyLinesMutated();
    this.host.showToast(
      hasAr && splitWords > 0
        ? `Auto-syllabified ${splitWords} words (Note: non-LyricsFlow/YourLyrics renderers may break Arabic letter joining on split syllables)`
        : `Auto-syllabified ${splitWords} words across entire TTML`,
    );
    return splitWords;
  }

  private getDuetOverlapIndices(lines: ProcessedLine[]): Set<number> {
    const overlapped = new Set<number>();
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i]!;
      if (a.beginSec == null || a.endSec == null) continue;
      for (let j = i + 1; j < lines.length; j++) {
        const b = lines[j]!;
        if (b.beginSec == null || b.endSec == null) continue;
        if (a.agent === b.agent) continue;
        if (Math.max(a.beginSec, b.beginSec) < Math.min(a.endSec, b.endSec) - 0.05) {
          overlapped.add(i);
          overlapped.add(j);
        }
      }
    }
    return overlapped;
  }

  public openRegexRulesModal(): void {
    const overlay = el(
      'div',
      'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 dark:bg-black/70 backdrop-blur-sm',
    );
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });

    const panel = el('div', 'studio-dialog-panel w-full max-w-lg max-h-[82vh] rounded-2xl flex flex-col overflow-hidden');
    const head = el('div', 'studio-divider flex items-center justify-between px-5 py-3.5 border-b');
    head.appendChild(el('h2', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Custom Regex Pronunciation Rules'));
    head.appendChild(
      btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg flex items-center justify-center text-xs', () => overlay.remove()),
    );

    const body = el('div', 'p-5 overflow-y-auto space-y-3 text-xs');
    body.appendChild(
      el(
        'p',
        'text-zinc-500 dark:text-zinc-400',
        'Apply custom regex post-processing replacements on romanized output (e.g. "q" → "g" or "aa$" → "a").',
      ),
    );

    const rules = loadCustomRegexRules();
    const listWrap = el('div', 'space-y-1.5');
    const addRow = el('div', 'flex flex-wrap gap-1.5');
    const patInp = el('input', 'studio-input flex-1 min-w-[120px] rounded-lg px-2.5 py-1.5 font-mono text-xs');
    patInp.placeholder = 'Regex pattern (e.g. \\bq)';
    const repInp = el('input', 'studio-input w-28 rounded-lg px-2.5 py-1.5 font-mono text-xs');
    repInp.placeholder = 'Replace with';

    const renderList = (): void => {
      listWrap.replaceChildren();
      if (rules.length === 0) {
        listWrap.appendChild(el('div', 'text-zinc-500 py-2', 'No custom regex rules added yet.'));
        return;
      }
      rules.forEach((r, idx) => {
        const row = el('div', 'flex items-center gap-2 p-2 rounded-lg border border-zinc-200/80 dark:border-zinc-800');
        const chk = el('input', 'w-3.5 h-3.5 rounded');
        chk.type = 'checkbox';
        chk.checked = r.enabled;
        chk.addEventListener('change', () => {
          r.enabled = chk.checked;
          saveCustomRegexRules(rules);
          this.host.reprocessTransliteration?.();
        });
        row.append(
          chk,
          el('code', 'font-mono text-zinc-900 dark:text-zinc-100 flex-1 truncate', `/${r.pattern}/${r.flags || 'g'} → "${r.replacement}"`),
          btn('Delete', 'studio-btn-ghost px-2 py-0.5 rounded text-[11px] text-red-500', () => {
            rules.splice(idx, 1);
            saveCustomRegexRules(rules);
            renderList();
            this.host.reprocessTransliteration?.();
          }),
        );
        listWrap.appendChild(row);
      });
    };

    addRow.append(
      patInp,
      repInp,
      btn('Add Rule', 'studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold', () => {
        const p = patInp.value;
        if (!p) return;
        try {
          // Validate syntax cleanly before saving
          new RegExp(p, 'g');
        } catch {
          this.host.showToast('Invalid regular expression pattern');
          return;
        }
        rules.push({
          id: `rx_${Date.now().toString(36)}`,
          pattern: p,
          replacement: repInp.value,
          flags: 'g',
          enabled: true,
        });
        patInp.value = '';
        repInp.value = '';
        saveCustomRegexRules(rules);
        renderList();
        this.host.reprocessTransliteration?.();
      }),
    );

    renderList();
    body.append(addRow, listWrap);
    panel.append(head, body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  }

  public linkRepeatedChoruses(): number {
    const lines = this.host.getLines();
    const blocksList = detectRepeatedSections(lines, 2);
    if (blocksList.length === 0) {
      this.host.showToast('No repeated 2+ line sections detected.');
      return 0;
    }
    this.linkedGroups = blocksList.map((blocks, idx) =>
      createLinkedGroup(`Chorus Group ${idx + 1}`, 'Chorus', blocks, lines),
    );
    this.host.notifyLinesMutated();
    this.host.showToast(`Linked ${this.linkedGroups.length} repeated section group(s)`);
    return this.linkedGroups.length;
  }

  public promptFindAndReplace(): void {
    const lines = this.host.getLines();
    const find = window.prompt('Find text across lyrics:');
    if (!find) return;
    const rep = window.prompt(`Replace "${find}" with:`, '');
    if (rep === null) return;
    let hits = 0;
    for (const line of lines) {
      for (const w of line.words) {
        if (w.arabic.includes(find)) {
          w.arabic = w.arabic.split(find).join(rep);
          for (const sp of w.spans) sp.arabic = sp.arabic.split(find).join(rep);
          hits++;
        }
      }
      line.plainText = line.words.map((w) => w.arabic).join(' ');
    }
    this.host.notifyLinesMutated();
    this.host.showToast(`Replaced in ${hits} word(s)`);
  }

  public closeEditContextMenu(): void {
    if (this.editContextMenuEl) {
      this.editContextMenuEl.remove();
      this.editContextMenuEl = null;
    }
  }

  private openEditLineContextMenu(
    e: MouseEvent,
    line: ProcessedLine,
    idx: number,
    container: HTMLElement,
    ribbon: HTMLElement | null,
  ): void {
    e.preventDefault();
    this.closeEditContextMenu();
    const lines = this.host.getLines();
    this.editSelectedLineIdx = idx;

    const menu = el('div', 'edit-context-menu space-y-0.5 text-xs select-none');
    menu.setAttribute('role', 'menu');

    const closeAnd = (fn: () => void): void => {
      this.closeEditContextMenu();
      fn();
    };

    const addItem = (
      label: string,
      fn: () => void,
      opts: { shortcut?: string; danger?: boolean; disabled?: boolean } = {},
    ): void => {
      const b = el(
        'button',
        `studio-menu-item ${opts.danger ? 'text-red-600 dark:text-red-400' : ''} ${opts.disabled ? 'opacity-40 pointer-events-none' : ''}`,
      );
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.disabled = Boolean(opts.disabled);
      b.appendChild(el('span', '', label));
      if (opts.shortcut) {
        b.appendChild(el('kbd', 'studio-menu-kbd', opts.shortcut));
      }
      b.addEventListener('click', () => closeAnd(fn));
      menu.appendChild(b);
    };

    const createBlankLine = (part: SongPartType): ProcessedLine => ({
      index: idx,
      key: `L${idx + 1}`,
      begin: '',
      end: '',
      beginSec: null,
      endSec: null,
      agent: this.host.getAgents()[0]?.id || 'v1',
      hasSpans: true,
      plainText: 'New line',
      songPart: part,
      words: [
        {
          id: `l${Date.now()}_w0`,
          arabic: 'New',
          latin: 'New',
          isBg: false,
          trailingSpace: ' ',
          spans: [{ arabic: 'New', begin: '', end: '' }],
          spanLatin: ['New'],
          tags: new Set(),
          edited: false,
        },
        {
          id: `l${Date.now()}_w1`,
          arabic: 'line',
          latin: 'line',
          isBg: false,
          trailingSpace: '',
          spans: [{ arabic: 'line', begin: '', end: '' }],
          spanLatin: ['line'],
          tags: new Set(),
          edited: false,
        },
      ],
    });

    const reindex = (): void => {
      lines.forEach((l, k) => {
        l.index = k;
        l.key = `L${k + 1}`;
      });
    };

    addItem('Snap line to playhead', () => {
      const now = this.getCurrentClockTime();
      const delta = line.beginSec != null ? now - line.beginSec : 0;
      if (line.beginSec != null) {
        shiftTimestamps([line], delta);
      } else {
        line.beginSec = now;
        line.begin = formatTTMLTimestamp(now);
      }
      this.host.notifyLinesMutated();
      this.renderEditMode(container, ribbon);
      this.host.showToast(`Snapped line ${idx + 1} to ${formatClockMs(now)}`);
    });

    addItem(
      'Duplicate at playhead',
      () => {
        const now = this.getCurrentClockTime();
        const clone = structuredClone(line);
        if (clone.beginSec != null) {
          shiftTimestamps([clone], now - clone.beginSec);
        } else {
          clone.beginSec = now;
          clone.begin = formatTTMLTimestamp(now);
        }
        lines.splice(idx + 1, 0, clone);
        reindex();
        this.editSelectedLineIdx = idx + 1;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
        this.host.showToast(`Duplicated line at ${formatClockMs(now)}`);
      },
      { shortcut: 'Ctrl+L' },
    );

    menu.appendChild(el('div', 'studio-menu-sep'));

    // Start section here (quick inline section selector)
    const secRow = el('div', 'flex items-center justify-between gap-2 px-2.5 py-1.5');
    secRow.appendChild(el('span', 'text-zinc-500 dark:text-zinc-400', 'Start section here'));
    const secSel = el('select', 'studio-input rounded px-1.5 py-0.5 text-[11px] font-medium');
    for (const sp of SONG_PARTS) {
      const o = el('option', '', sp);
      o.value = sp;
      if ((line.songPart || 'Verse') === sp) o.selected = true;
      secSel.appendChild(o);
    }
    secSel.addEventListener('change', () => {
      line.songPart = secSel.value as SongPartType;
      this.host.notifyLinesMutated();
      this.closeEditContextMenu();
      this.renderEditMode(container, ribbon);
    });
    secRow.appendChild(secSel);
    menu.appendChild(secRow);

    // Line role row (Main / Duet / BG vocal toggle pills)
    const roleRow = el('div', 'flex items-center justify-between gap-2 px-2.5 py-1.5');
    roleRow.appendChild(el('span', 'text-zinc-700 dark:text-zinc-200', 'Line role'));
    const roleBtns = el('div', 'inline-flex items-center gap-1');
    const isLineBg = line.words.length > 0 && line.words.every((w) => w.isBg);
    const isDuet = line.agent === 'v2';

    const bgRoleBtn = btn(
      'BG',
      `${isLineBg ? 'studio-btn-primary' : 'studio-btn-secondary'} px-2 py-0.5 rounded text-[10px] font-semibold`,
      () =>
        closeAnd(() => {
          const next = !isLineBg;
          for (const w of line.words) {
            w.isBg = next;
            for (const sp of w.spans) sp.isBg = next;
          }
          this.host.notifyLinesMutated();
          this.renderEditMode(container, ribbon);
        }),
    );
    bgRoleBtn.title = 'Toggle Background vocal (x-bg)';

    const duetRoleBtn = btn(
      'Duet',
      `${isDuet ? 'studio-btn-primary' : 'studio-btn-secondary'} px-2 py-0.5 rounded text-[10px] font-semibold`,
      () =>
        closeAnd(() => {
          line.agent = isDuet ? 'v1' : 'v2';
          this.host.notifyLinesMutated();
          this.renderEditMode(container, ribbon);
        }),
    );
    duetRoleBtn.title = 'Toggle Duet line (v2)';

    roleBtns.append(bgRoleBtn, duetRoleBtn);
    roleRow.appendChild(roleBtns);
    menu.appendChild(roleRow);

    menu.appendChild(el('div', 'studio-menu-sep'));

    addItem('Insert new line before', () => {
      lines.splice(idx, 0, createBlankLine(line.songPart || 'Verse'));
      reindex();
      this.editSelectedLineIdx = idx;
      this.editSelectedWordIdx = 0;
      this.host.notifyLinesMutated();
      this.renderEditMode(container, ribbon);
    });

    addItem('Insert new line after', () => {
      lines.splice(idx + 1, 0, createBlankLine(line.songPart || 'Verse'));
      reindex();
      this.editSelectedLineIdx = idx + 1;
      this.editSelectedWordIdx = 0;
      this.host.notifyLinesMutated();
      this.renderEditMode(container, ribbon);
    });

    addItem('Duplicate 1 line', () => {
      lines.splice(idx + 1, 0, structuredClone(line));
      reindex();
      this.editSelectedLineIdx = idx + 1;
      this.host.notifyLinesMutated();
      this.renderEditMode(container, ribbon);
    });

    addItem(
      'Combine with next line',
      () => {
        if (idx >= lines.length - 1) return;
        const next = lines[idx + 1]!;
        line.words.push(...next.words);
        line.plainText = line.words.map((w) => w.arabic).join(' ');
        if (next.end) {
          line.end = next.end;
          line.endSec = next.endSec;
        }
        lines.splice(idx + 1, 1);
        reindex();
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      },
      { disabled: idx >= lines.length - 1 },
    );

    menu.appendChild(el('div', 'studio-menu-sep'));

    addItem(
      'Delete 1 line',
      () => {
        lines.splice(idx, 1);
        reindex();
        this.editSelectedLineIdx = Math.max(0, Math.min(lines.length - 1, idx));
        this.editSelectedWordIdx = 0;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      },
      { danger: true },
    );

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const x = Math.min(e.clientX, window.innerWidth - rect.width - 10);
    const y = Math.min(e.clientY, window.innerHeight - rect.height - 10);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;

    this.editContextMenuEl = menu;
    const dismiss = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) {
        this.closeEditContextMenu();
        document.removeEventListener('mousedown', dismiss);
      }
    };
    window.setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
  }

  private makeChevronIcon(collapsed: boolean): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute(
      'class',
      `w-3.5 h-3.5 text-zinc-400 transition-transform shrink-0 ${collapsed ? '-rotate-90' : ''}`,
    );
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    poly.setAttribute('points', '6 9 12 15 18 9');
    svg.appendChild(poly);
    return svg;
  }

  private makeRibbonGroup(label: string, controls: HTMLElement[]): HTMLElement {
    const grp = el('div', 'ribbon-group');
    const row = el('div', 'ribbon-group-controls');
    for (const c of controls) row.appendChild(c);
    grp.append(row, el('span', 'ribbon-group-label', label));
    return grp;
  }

  private getSectionPillClass(part: SongPartType): string {
    switch (part) {
      case 'Chorus':
      case 'Refrain':
      case 'Hook':
        return 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30';
      case 'PreChorus':
        return 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30';
      case 'Bridge':
        return 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30';
      case 'Intro':
      case 'Outro':
      case 'Instrumental':
      case 'Interlude':
        return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      default:
        return 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border-zinc-300/80 dark:border-zinc-700';
    }
  }

  private groupLinesBySection(
    lines: ProcessedLine[],
  ): Array<{ key: string; part: SongPartType; startIdx: number; items: Array<{ line: ProcessedLine; idx: number }> }> {
    const groups: Array<{
      key: string;
      part: SongPartType;
      startIdx: number;
      items: Array<{ line: ProcessedLine; idx: number }>;
    }> = [];
    lines.forEach((line, idx) => {
      const part: SongPartType = line.songPart || 'Verse';
      const last = groups[groups.length - 1];
      if (last && last.part === part) {
        last.items.push({ line, idx });
      } else {
        groups.push({ key: `${idx}:${part}`, part, startIdx: idx, items: [{ line, idx }] });
      }
    });
    return groups;
  }

  public renderEditMode(container: HTMLElement | null, ribbon: HTMLElement | null = null): void {
    if (!container) return;
    const prevScrollTop = container.scrollTop;
    this.editContainerRef = container;
    this.editRibbonRef = ribbon;
    container.replaceChildren();
    const lines = this.host.getLines();

    // Clamp selected line & word indices
    if (lines.length > 0) {
      this.editSelectedLineIdx = Math.max(0, Math.min(lines.length - 1, this.editSelectedLineIdx));
      const selLine = lines[this.editSelectedLineIdx]!;
      this.editSelectedWordIdx = Math.max(0, Math.min(Math.max(0, selLine.words.length - 1), this.editSelectedWordIdx));
    } else {
      this.editSelectedLineIdx = 0;
      this.editSelectedWordIdx = 0;
    }

    const selectedLine = lines[this.editSelectedLineIdx] ?? null;
    const selectedWord = selectedLine?.words[this.editSelectedWordIdx] ?? null;

    // 1. Contextual Edit Inspector Ribbon (no horizontal scrollbar — secondary options tucked into Display ▾ popover)
    if (ribbon) {
      ribbon.replaceChildren();

      // Group A: Line timing
      const lineBeginInp = el('input', 'studio-input w-[72px] rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums');
      lineBeginInp.value = selectedLine?.begin || '';
      lineBeginInp.placeholder = '0:00.000';
      lineBeginInp.title = 'Selected line start time';
      lineBeginInp.disabled = !selectedLine;
      lineBeginInp.addEventListener('change', () => {
        if (!selectedLine) return;
        const sec = parseTTMLTimestamp(lineBeginInp.value.trim());
        selectedLine.beginSec = sec;
        selectedLine.begin = sec != null ? formatTTMLTimestamp(sec) : '';
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const lineEndInp = el('input', 'studio-input w-[72px] rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums');
      lineEndInp.value = selectedLine?.end || '';
      lineEndInp.placeholder = '0:00.000';
      lineEndInp.title = 'Selected line end time';
      lineEndInp.disabled = !selectedLine;
      lineEndInp.addEventListener('change', () => {
        if (!selectedLine) return;
        const sec = parseTTMLTimestamp(lineEndInp.value.trim());
        selectedLine.endSec = sec;
        selectedLine.end = sec != null ? formatTTMLTimestamp(sec) : '';
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const seekLineBtn = btn('▶', 'studio-btn-ghost w-6 h-6 rounded flex items-center justify-center text-[10px]', () => {
        if (selectedLine?.beginSec != null) this.host.seekPreview(selectedLine.beginSec);
      });
      seekLineBtn.title = 'Seek audio to selected line';
      seekLineBtn.disabled = !selectedLine || selectedLine.beginSec == null;

      ribbon.appendChild(
        this.makeRibbonGroup('Line timing', [lineBeginInp, el('span', 'text-[10px] text-zinc-400', '→'), lineEndInp, seekLineBtn]),
      );

      const toolsWrap = el('div', 'relative shrink-0');
      const toolsMenuBtn = btn(
        this.editFilterMode !== 'all' ? `Tools (${this.editFilterMode}) ▾` : 'Tools ▾',
        'studio-btn-secondary px-2 py-0.5 rounded text-[11px] font-medium shrink-0',
        () => {},
      );
      toolsMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toolsMenu.classList.toggle('hidden');
      });
      toolsMenuBtn.title = 'Trash, Glossary, Filter, Snapshots, and Batch Queue';
      const toolsMenu = el('div', 'studio-menu left-0 hidden w-52 p-1.5 space-y-1 z-40');

      const addMenuBtn = (label: string, onClick: () => void, disabled = false) => {
        const b = btn(label, 'w-full text-left px-2.5 py-1.5 rounded-md text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800/80 disabled:opacity-40', () => {
          toolsMenu.classList.add('hidden');
          onClick();
        });
        b.disabled = disabled;
        toolsMenu.appendChild(b);
      };

      addMenuBtn(`Trash (${this.deletedLinesTrash.length})`, () => this.openTrashModal(container, ribbon), this.deletedLinesTrash.length === 0);
      addMenuBtn(this.glossaryMode ? '✓ Glossary Mode' : '? Glossary Mode', () => {
        this.glossaryMode = !this.glossaryMode;
        this.renderEditMode(container, ribbon);
      });
      addMenuBtn(`Snapshots (${this.snapshots.length})`, () => this.openSnapshotsModal(container, ribbon));
      addMenuBtn(`Batch Queue (${this.batchQueue.length})`, () => this.openBatchQueueModal());
      addMenuBtn('Preferences', () => this.openPreferencesModal(container, ribbon));
      addMenuBtn('Interactive Tour', () => this.openOnboardingTour());
      addMenuBtn(`Language: ${this.uiLocale.toUpperCase()}`, () => {
        const order: Array<'en' | 'ar' | 'ja' | 'ko' | 'es'> = ['en', 'ar', 'ja', 'ko', 'es'];
        const next = order[(order.indexOf(this.uiLocale) + 1) % order.length]!;
        this.setUiLocale(next);
        this.renderEditMode(container, ribbon);
      });

      const filterRow = el('div', 'pt-1 mt-1 border-t border-zinc-200 dark:border-zinc-800 px-1');
      const filterSel = el('select', 'studio-input w-full rounded px-1.5 py-1 text-[11px] font-medium');
      (
        [
          ['all', 'Filter: All Lines'],
          ['untimed', 'Filter: Untimed'],
          ['errors', 'Filter: Errors'],
          ['bg', 'Filter: Backing (x-bg)'],
        ] as const
      ).forEach(([val, lbl]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = lbl;
        if (this.editFilterMode === val) opt.selected = true;
        filterSel.appendChild(opt);
      });
      filterSel.addEventListener('change', () => {
        this.editFilterMode = filterSel.value as typeof this.editFilterMode;
        toolsMenu.classList.add('hidden');
        this.renderEditMode(container, ribbon);
      });
      filterRow.appendChild(filterSel);
      toolsMenu.appendChild(filterRow);
      toolsWrap.append(toolsMenuBtn, toolsMenu);
      document.addEventListener('click', () => toolsMenu.classList.add('hidden'), { once: true });

      ribbon.appendChild(this.makeRibbonGroup('Tools', [toolsWrap]));

      // Group B: Line properties (Section, Agent, + Line, Move/Dup/Del)
      const partSel = el('select', 'studio-input rounded px-1.5 py-0.5 text-[11px] font-medium max-w-[82px]');
      partSel.disabled = !selectedLine;
      partSel.title = 'Section type for selected line';
      for (const sp of SONG_PARTS) {
        const opt = el('option', '', sp);
        opt.value = sp;
        if ((selectedLine?.songPart || 'Verse') === sp) opt.selected = true;
        partSel.appendChild(opt);
      }
      partSel.addEventListener('change', () => {
        if (!selectedLine) return;
        selectedLine.songPart = partSel.value as SongPartType;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const agentSel = el('select', 'studio-input rounded px-1.5 py-0.5 text-[11px] font-mono max-w-[68px]');
      agentSel.disabled = !selectedLine;
      agentSel.title = 'Vocalist agent (ttm:agent)';
      const agents = this.host.getAgents();
      const emptyOpt = el('option', '', '—');
      emptyOpt.value = '';
      agentSel.appendChild(emptyOpt);
      for (const ag of agents) {
        const opt = el('option', '', ag.name || ag.id);
        opt.value = ag.id;
        if (selectedLine?.agent === ag.id) opt.selected = true;
        agentSel.appendChild(opt);
      }
      agentSel.addEventListener('change', () => {
        if (!selectedLine) return;
        selectedLine.agent = agentSel.value;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const addLineBtn = btn('+ Line', 'studio-btn-secondary px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', () => {
        const insertAt = lines.length > 0 ? this.editSelectedLineIdx + 1 : 0;
        lines.splice(insertAt, 0, {
          index: insertAt,
          key: `L${insertAt + 1}`,
          begin: '',
          end: '',
          beginSec: null,
          endSec: null,
          agent: this.host.getAgents()[0]?.id || 'v1',
          hasSpans: true,
          plainText: 'New line',
          songPart: selectedLine?.songPart || 'Verse',
          words: [
            {
              id: `l${insertAt}_w0`,
              arabic: 'New',
              latin: 'New',
              isBg: false,
              trailingSpace: ' ',
              spans: [{ arabic: 'New', begin: '', end: '' }],
              spanLatin: ['New'],
              tags: new Set(),
              edited: false,
            },
            {
              id: `l${insertAt}_w1`,
              arabic: 'line',
              latin: 'line',
              isBg: false,
              trailingSpace: '',
              spans: [{ arabic: 'line', begin: '', end: '' }],
              spanLatin: ['line'],
              tags: new Set(),
              edited: false,
            },
          ],
        });
        lines.forEach((l, i) => {
          l.index = i;
          l.key = `L${i + 1}`;
        });
        this.editSelectedLineIdx = insertAt;
        this.editSelectedWordIdx = 0;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      addLineBtn.title = 'Insert a new lyric line below the selected line';

      const delLineBtn = btn('×', 'studio-btn-ghost w-6 h-6 rounded flex items-center justify-center text-xs text-red-600 dark:text-red-400', () => {
        if (!selectedLine) return;
        lines.splice(this.editSelectedLineIdx, 1);
        lines.forEach((l, i) => {
          l.index = i;
          l.key = `L${i + 1}`;
        });
        this.editSelectedLineIdx = Math.max(0, Math.min(lines.length - 1, this.editSelectedLineIdx));
        this.editSelectedWordIdx = 0;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      delLineBtn.title = 'Delete selected line';
      delLineBtn.disabled = !selectedLine;

      ribbon.appendChild(this.makeRibbonGroup('Line properties', [partSel, agentSel, addLineBtn, delLineBtn]));

      // Group C: Word timing
      const firstSpan = selectedWord?.spans[0];
      const lastSpan = selectedWord?.spans[selectedWord.spans.length - 1];
      const wBeginInp = el('input', 'studio-input w-[72px] rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums');
      wBeginInp.value = firstSpan?.begin || '';
      wBeginInp.placeholder = '0:00.000';
      wBeginInp.title = 'Selected word start time';
      wBeginInp.disabled = !selectedWord;
      wBeginInp.addEventListener('change', () => {
        if (!selectedWord || !firstSpan) return;
        const sec = parseTTMLTimestamp(wBeginInp.value.trim());
        firstSpan.begin = sec != null ? formatTTMLTimestamp(sec) : '';
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const wEndInp = el('input', 'studio-input w-[72px] rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums');
      wEndInp.value = lastSpan?.end || '';
      wEndInp.placeholder = '0:00.000';
      wEndInp.title = 'Selected word end time';
      wEndInp.disabled = !selectedWord;
      wEndInp.addEventListener('change', () => {
        if (!selectedWord || !lastSpan) return;
        const sec = parseTTMLTimestamp(wEndInp.value.trim());
        lastSpan.end = sec != null ? formatTTMLTimestamp(sec) : '';
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      ribbon.appendChild(this.makeRibbonGroup('Word timing', [wBeginInp, wEndInp]));

      // Group D: Word properties (text, romanization, Syllable Splitter, BG toggle)
      const wTextInp = el('input', 'studio-input w-[82px] rounded px-2 py-0.5 text-xs font-arabic');
      wTextInp.dir = 'auto';
      wTextInp.value = selectedWord?.arabic || '';
      wTextInp.placeholder = 'Word';
      wTextInp.title = 'Edit selected word text';
      wTextInp.disabled = !selectedWord;
      wTextInp.addEventListener('change', () => {
        if (!selectedWord || !selectedLine) return;
        const nextVal = wTextInp.value.trim();
        if (!nextVal) {
          selectedLine.words.splice(this.editSelectedWordIdx, 1);
          this.editSelectedWordIdx = Math.max(0, this.editSelectedWordIdx - 1);
        } else {
          selectedWord.arabic = nextVal;
          if (selectedWord.spans.length <= 1) {
            selectedWord.spans = [{ arabic: nextVal, begin: firstSpan?.begin || '', end: lastSpan?.end || '' }];
          }
        }
        selectedLine.plainText = selectedLine.words.map((w) => w.arabic).join(' ');
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const wRomanInp = el('input', 'studio-input w-[96px] rounded px-2 py-0.5 text-xs');
      wRomanInp.value = selectedWord?.latin || '';
      wRomanInp.placeholder = 'Romanization';
      wRomanInp.title = 'Edit selected word romanization';
      wRomanInp.disabled = !selectedWord;
      wRomanInp.addEventListener('change', () => {
        if (!selectedWord) return;
        const nextLat = wRomanInp.value.trim();
        selectedWord.latin = nextLat;
        selectedWord.spanLatin = alignLatinParts(
          selectedWord.arabic,
          nextLat,
          selectedWord.spans.map((s) => s.arabic),
        );
        selectedWord.edited = true;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const wRubyInp = el('input', 'studio-input w-[72px] rounded px-2 py-0.5 text-xs font-arabic');
      wRubyInp.value = selectedWord?.ruby || '';
      wRubyInp.placeholder = 'Ruby / ひら';
      wRubyInp.title = 'Furigana / Ruby reading (exports as ttm:role="x-ruby")';
      wRubyInp.disabled = !selectedWord;
      wRubyInp.addEventListener('change', () => {
        if (!selectedWord) return;
        selectedWord.ruby = wRubyInp.value.trim() || undefined;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });

      const splitBtn = btn('✂', 'studio-btn-secondary w-6 h-6 rounded flex items-center justify-center text-xs', () => {
        if (!selectedLine || !selectedWord) return;
        this.openSyllableSplitModal(selectedLine, selectedWord, () => this.renderEditMode(container, ribbon));
      });
      splitBtn.title = 'Open Syllable Splitter for selected word';
      splitBtn.disabled = !selectedWord;

      const sylAllBtn = btn('Auto-Syl', 'studio-btn-secondary px-2 h-6 rounded text-[11px] font-medium whitespace-nowrap', () => {
        this.autoSyllabifyTrack();
        this.renderEditMode(container, ribbon);
      });
      sylAllBtn.title = 'Auto-syllabify entire TTML track';

      const bgBtn = btn(
        'BG',
        `${selectedWord?.isBg ? 'studio-btn-primary' : 'studio-btn-secondary'} px-1.5 h-6 rounded text-[10px] font-semibold`,
        () => {
          if (!selectedWord) return;
          selectedWord.isBg = !selectedWord.isBg;
          for (const sp of selectedWord.spans) sp.isBg = selectedWord.isBg;
          this.host.notifyLinesMutated();
          this.renderEditMode(container, ribbon);
        },
      );
      bgBtn.title = 'Toggle Background Vocal (x-bg)';
      bgBtn.disabled = !selectedWord;

      const hasCjk = lines.some((l) => /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(l.plainText));
      const wordPropItems: HTMLElement[] = [wTextInp, wRomanInp];
      if (hasCjk) wordPropItems.push(wRubyInp);
      wordPropItems.push(splitBtn, sylAllBtn, bgBtn);
      ribbon.appendChild(
        this.makeRibbonGroup('Word properties', wordPropItems),
      );

      // Group E: Display & Tools popover (eliminates horizontal scrollbar in Edit ribbon)
      const dispWrap = el('div', 'relative');
      const dispPop = el('div', 'studio-menu studio-menu-right hidden w-64 p-3 space-y-2.5 z-40');

      const mkChk = (label: string, checked: boolean, onToggle: (val: boolean) => void): HTMLElement => {
        const lbl = el('label', 'flex items-center justify-between gap-2 text-xs cursor-pointer');
        lbl.appendChild(el('span', 'text-zinc-800 dark:text-zinc-200', label));
        const inp = el('input', 'w-3.5 h-3.5 rounded');
        inp.type = 'checkbox';
        inp.checked = checked;
        inp.addEventListener('change', () => onToggle(inp.checked));
        lbl.appendChild(inp);
        return lbl;
      };

      dispPop.appendChild(el('div', 'text-[10px] font-semibold text-zinc-500 uppercase tracking-wider', 'Row Display'));
      dispPop.appendChild(
        mkChk('Per-word romanization', this.editShowRomanization, (v) => {
          this.editShowRomanization = v;
          this.renderEditMode(container, ribbon);
        }),
      );
      dispPop.appendChild(
        mkChk('Show all translation inputs', this.editShowTranslations, (v) => {
          this.editShowTranslations = v;
          this.renderEditMode(container, ribbon);
        }),
      );

      const trLangRow = el('div', 'flex items-center justify-between gap-2 text-xs');
      trLangRow.appendChild(el('span', 'text-zinc-500 dark:text-zinc-400', 'Translation lang'));
      const trLangInp = el('input', 'studio-input w-20 rounded px-1.5 py-0.5 text-xs font-mono');
      trLangInp.value = this.activeTranslationLang;
      trLangInp.addEventListener('change', () => {
        const lang = trLangInp.value.trim() || 'en-US';
        this.activeTranslationLang = lang;
        if (!this.translations.some((t) => t.lang === lang)) {
          this.translations.push({ lang, type: 'subtitle', lines: {} });
        }
        this.renderEditMode(container, ribbon);
      });
      trLangRow.appendChild(trLangInp);
      dispPop.appendChild(trLangRow);

      dispPop.appendChild(el('div', 'studio-menu-sep'));
      dispPop.appendChild(el('div', 'text-[10px] font-semibold text-zinc-500 uppercase tracking-wider', 'Line & Track Tools'));

      const addMenuAction = (label: string, fn: () => void): void => {
        const b = btn(label, 'studio-menu-item', () => {
          dispPop.classList.add('hidden');
          fn();
        });
        dispPop.appendChild(b);
      };
      addMenuAction('Move line up', () => {
        if (!selectedLine || this.editSelectedLineIdx <= 0) return;
        const i = this.editSelectedLineIdx;
        [lines[i - 1], lines[i]] = [lines[i]!, lines[i - 1]!];
        lines.forEach((l, k) => {
          l.index = k;
          l.key = `L${k + 1}`;
        });
        this.editSelectedLineIdx = i - 1;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      addMenuAction('Move line down', () => {
        if (!selectedLine || this.editSelectedLineIdx >= lines.length - 1) return;
        const i = this.editSelectedLineIdx;
        [lines[i + 1], lines[i]] = [lines[i]!, lines[i + 1]!];
        lines.forEach((l, k) => {
          l.index = k;
          l.key = `L${k + 1}`;
        });
        this.editSelectedLineIdx = i + 1;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      addMenuAction('Duplicate selected line', () => {
        if (!selectedLine) return;
        lines.splice(this.editSelectedLineIdx + 1, 0, structuredClone(selectedLine));
        lines.forEach((l, k) => {
          l.index = k;
          l.key = `L${k + 1}`;
        });
        this.editSelectedLineIdx += 1;
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      addMenuAction('Merge with next line', () => {
        if (!selectedLine || this.editSelectedLineIdx >= lines.length - 1) return;
        const next = lines[this.editSelectedLineIdx + 1]!;
        selectedLine.words.push(...next.words);
        selectedLine.plainText = selectedLine.words.map((w) => w.arabic).join(' ');
        if (next.end) {
          selectedLine.end = next.end;
          selectedLine.endSec = next.endSec;
        }
        lines.splice(this.editSelectedLineIdx + 1, 1);
        lines.forEach((l, k) => {
          l.index = k;
          l.key = `L${k + 1}`;
        });
        this.host.notifyLinesMutated();
        this.renderEditMode(container, ribbon);
      });
      if (selectedLine && selectedWord && this.host.openPronunciationEditor) {
        addMenuAction('Pronunciation & Dictionary modal…', () => {
          this.host.openPronunciationEditor?.(selectedLine, selectedWord);
        });
      }
      addMenuAction('Auto-Syllabify Entire TTML', () => {
        this.autoSyllabifyTrack();
        this.renderEditMode(container, ribbon);
      });
      addMenuAction('Link Repeated Choruses', () => {
        this.linkRepeatedChoruses();
        this.renderEditMode(container, ribbon);
      });
      addMenuAction('Custom Regex Rules…', () => {
        this.openRegexRulesModal();
      });

      const activeTrMeterTrack =
        this.translations.find((t) => t.lang === this.activeTranslationLang) ?? this.translations[0];
      const translatedCount = activeTrMeterTrack
        ? lines.filter((l) => Boolean((activeTrMeterTrack.lines[l.key] || l.translation || '').trim())).length
        : 0;
      const trMeterBadge = el(
        'span',
        'studio-badge px-2 py-0.5 rounded text-[10px] font-mono tabular-nums whitespace-nowrap',
        `${translatedCount}/${lines.length} tr`,
      );
      trMeterBadge.title = `Translation completeness (${this.activeTranslationLang})`;

      const dispBtn = btn('Display ▾', 'studio-btn-secondary px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap', () => {
        dispPop.classList.toggle('hidden');
      });
      dispBtn.addEventListener('click', (e) => e.stopPropagation());
      dispPop.addEventListener('click', (e) => e.stopPropagation());
      document.addEventListener(
        'click',
        () => {
          dispPop.classList.add('hidden');
        },
        { once: false },
      );

      dispWrap.append(dispBtn, dispPop);
      const dispGroup = this.makeRibbonGroup('Secondary', [trMeterBadge, dispWrap]);
      dispGroup.classList.add('ml-auto');
      ribbon.appendChild(dispGroup);
    }

    if (lines.length === 0) {
      container.appendChild(
        el('div', 'p-8 text-center text-xs text-zinc-500', 'No lyrics loaded. Click "+ Line" or use File → New / Import.'),
      );
      return;
    }

    const activeTr =
      this.translations.find((t) => t.lang === this.activeTranslationLang) ?? this.translations[0]!;

    // 2. Collapsible Section Headers + Compact High-Density Edit Rows
    const list = el('div', 'max-w-5xl mx-auto space-y-1 pb-12');
    const sections = this.groupLinesBySection(lines);
    const duetOverlaps = this.getDuetOverlapIndices(lines);

    for (const sec of sections) {
      const collapsed = this.editCollapsedSections.has(sec.key);
      const secHeader = el(
        'button',
        'w-full flex items-center gap-2 px-2 py-1.5 mt-1.5 rounded-lg hover:bg-zinc-200/50 dark:hover:bg-zinc-800/50 transition-colors text-left',
      );
      secHeader.type = 'button';
      secHeader.appendChild(this.makeChevronIcon(collapsed));
      secHeader.appendChild(
        el(
          'span',
          `px-2 py-0.5 rounded-full border text-[11px] font-semibold ${this.getSectionPillClass(sec.part)}`,
          sec.part,
        ),
      );
      const countLabel = `${sec.items.length} ${sec.items.length === 1 ? 'lyric line' : 'lyric lines'}`;
      secHeader.appendChild(el('span', 'text-[11px] text-zinc-500 dark:text-zinc-400', countLabel));
      secHeader.appendChild(el('span', 'flex-1 h-px bg-zinc-200/70 dark:bg-zinc-800/80 ml-1'));
      secHeader.addEventListener('click', () => {
        if (this.editCollapsedSections.has(sec.key)) this.editCollapsedSections.delete(sec.key);
        else this.editCollapsedSections.add(sec.key);
        this.renderEditMode(container, ribbon);
      });
      list.appendChild(secHeader);

      if (collapsed) continue;

      const filteredItems = sec.items.filter(({ line }) => {
        if (this.editFilterMode === 'untimed') return line.beginSec == null;
        if (this.editFilterMode === 'errors') {
          return line.beginSec != null && line.endSec != null && line.endSec < line.beginSec;
        }
        if (this.editFilterMode === 'bg') {
          return line.words.some((w) => w.isBg);
        }
        return true;
      });
      for (const { line, idx } of filteredItems) {
        const isSelected = idx === this.editSelectedLineIdx || this.editSelectedLineIndices.has(idx);
        const isPlaying = idx === this.currentPlayingLineIdx;
        const isRtlLine = hasArabic(line.plainText);

        const row = el('div', 'edit-line-row');
        row.dataset.lineIdx = String(idx);
        row.dataset.selected = isSelected ? 'true' : 'false';
        row.dataset.playing = isPlaying ? 'true' : 'false';
        row.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, select')) return;
          if (e.shiftKey) {
            const start = Math.min(this.editSelectedLineIdx, idx);
            const end = Math.max(this.editSelectedLineIdx, idx);
            this.editSelectedLineIndices = new Set();
            for (let k = start; k <= end; k++) this.editSelectedLineIndices.add(k);
            this.editSelectedLineIdx = idx;
            this.editSelectedWordIdx = 0;
            this.renderEditMode(container, ribbon);
            return;
          }
          const anchor = idx;
          this.editSelectedLineIdx = idx;
          this.editSelectedLineIndices = new Set([idx]);
          this.editSelectedWordIdx = 0;
          const updateRowHighlights = () => {
            container.querySelectorAll<HTMLElement>('.edit-line-row').forEach((r) => {
              const rIdx = Number(r.dataset.lineIdx);
              r.dataset.selected = this.editSelectedLineIndices.has(rIdx) ? 'true' : 'false';
            });
          };
          updateRowHighlights();
          const onMove = (mv: PointerEvent) => {
            const elUnder = document.elementFromPoint(mv.clientX, mv.clientY)?.closest<HTMLElement>('.edit-line-row');
            if (!elUnder || elUnder.dataset.lineIdx == null) return;
            const hoverIdx = Number(elUnder.dataset.lineIdx);
            if (!Number.isFinite(hoverIdx)) return;
            const s = Math.min(anchor, hoverIdx);
            const eIdx = Math.max(anchor, hoverIdx);
            this.editSelectedLineIndices = new Set();
            for (let k = s; k <= eIdx; k++) this.editSelectedLineIndices.add(k);
            this.editSelectedLineIdx = hoverIdx;
            updateRowHighlights();
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            this.renderEditMode(container, ribbon);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
        row.addEventListener('contextmenu', (e) => {
          this.openEditLineContextMenu(e, line, idx, container, ribbon);
        });

        // Fixed left gutter: plain line number + optional duet overlap pill
        const gutterCol = el('div', 'flex flex-col items-center gap-0.5');
        const numBtn = btn(
          String(idx + 1),
          `w-7 h-7 rounded-md font-mono text-[11px] tabular-nums flex items-center justify-center transition-colors ${
            isSelected
              ? 'font-semibold text-zinc-900 dark:text-zinc-100 bg-zinc-200/80 dark:bg-zinc-800'
              : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
          }`,
          () => {
            this.editSelectedLineIdx = idx;
            this.editSelectedWordIdx = 0;
            if (line.beginSec != null) this.host.seekPreview(line.beginSec);
            this.renderEditMode(container, ribbon);
          },
        );
        numBtn.title = line.begin ? `Line ${idx + 1} (${line.begin} → ${line.end || '—'}) — click to select & seek` : `Line ${idx + 1}`;
        gutterCol.appendChild(numBtn);
        if (duetOverlaps.has(idx)) {
          const duetPill = el(
            'span',
            'px-1 py-0.5 rounded bg-blue-500/15 text-blue-600 dark:text-blue-400 text-[8.5px] font-semibold leading-none',
            '⇄',
          );
          duetPill.title = `Overlapping duet line (${line.agent || 'v1'})`;
          gutterCol.appendChild(duetPill);
        }

        // Center column: Word tiles + space-pills + optional active-line secondary preview
        const centerCol = el('div', 'min-w-0 space-y-1.5');
        const tilesRow = el('div', 'flex flex-wrap items-center gap-y-1.5 gap-x-0.5');
        tilesRow.dir = isRtlLine ? 'rtl' : 'ltr';

        const openInsertWordAt = (insertIdx: number, anchorEl: HTMLElement): void => {
          const inp = el('input', 'studio-input w-24 px-2 py-0.5 rounded-md text-xs font-arabic');
          inp.type = 'text';
          inp.dir = isRtlLine ? 'rtl' : 'ltr';
          inp.placeholder = 'Word…';
          let done = false;
          const commit = (keepAdding: boolean): void => {
            if (done) return;
            done = true;
            const val = inp.value.trim();
            if (!val) {
              this.renderEditMode(container, ribbon);
              return;
            }
            line.words.splice(insertIdx, 0, {
              id: `l${idx}_w${Date.now()}_${insertIdx}`,
              arabic: val,
              latin: val,
              isBg: false,
              trailingSpace: insertIdx < line.words.length ? ' ' : '',
              spans: [{ arabic: val, begin: '', end: '' }],
              spanLatin: [val],
              tags: new Set(),
              edited: false,
            });
            line.plainText = line.words.map((x) => x.arabic).join(' ');
            this.editSelectedLineIdx = idx;
            this.editSelectedWordIdx = insertIdx;
            this.host.notifyLinesMutated();
            this.renderEditMode(container, ribbon);
            if (keepAdding) {
              const plusBtn = container.querySelector<HTMLButtonElement>(`[data-append-line="${idx}"]`);
              plusBtn?.click();
            }
          };
          inp.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commit(insertIdx === line.words.length);
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              done = true;
              this.renderEditMode(container, ribbon);
            }
          });
          inp.addEventListener('blur', () => commit(false));
          anchorEl.replaceWith(inp);
          inp.focus();
        };

        line.words.forEach((w, wIdx) => {
          if (wIdx > 0) {
            const spacePill = el('button', 'edit-space-pill');
            spacePill.type = 'button';
            spacePill.title = 'Click to insert a word here';
            spacePill.setAttribute('aria-label', 'Insert word');
            spacePill.addEventListener('click', () => openInsertWordAt(wIdx, spacePill));
            tilesRow.appendChild(spacePill);
          }

          const isWordSel = isSelected && wIdx === this.editSelectedWordIdx;
          const tile = el('button', 'edit-word-tile');
          tile.type = 'button';
          tile.dataset.selected = isWordSel ? 'true' : 'false';
          tile.dataset.bg = w.isBg ? 'true' : 'false';
          tile.title = 'Click to inspect in ribbon · Double-click to split syllables · Right-click for BG vocal';

          const topLine = el('span', 'inline-flex items-center gap-1 leading-tight');
          if (w.ruby?.trim()) {
            tile.appendChild(el('span', 'text-[9px] text-amber-600 dark:text-amber-400 leading-none', w.ruby.trim()));
          }
          const wordText = w.spans.length > 1 ? w.spans.map((s) => s.arabic).join('·') : w.arabic;
          topLine.appendChild(el('span', 'text-[13px] font-medium font-arabic', wordText));
          if (w.spans.length > 1) {
            const sylBadge = el(
              'span',
              'px-1 py-0.5 rounded bg-zinc-200/80 dark:bg-zinc-800 text-[8.5px] leading-none font-mono text-zinc-500 dark:text-zinc-400 tabular-nums',
              String(w.spans.length),
            );
            sylBadge.dir = 'ltr';
            topLine.appendChild(sylBadge);
          }
          tile.appendChild(topLine);

          if (this.editShowRomanization) {
            const rom = el(
              'span',
              `text-[10px] leading-tight mt-0.5 max-w-[140px] truncate ${
                w.edited ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-zinc-500 dark:text-zinc-400'
              }`,
              w.latin || '·',
            );
            rom.dir = 'ltr';
            tile.appendChild(rom);
          }

          tile.addEventListener('click', () => {
            this.editSelectedLineIdx = idx;
            this.editSelectedWordIdx = wIdx;
            this.renderEditMode(container, ribbon);
          });
          tile.addEventListener('dblclick', () => {
            this.openSyllableSplitModal(line, w, () => this.renderEditMode(container, ribbon));
          });
          tile.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            w.isBg = !w.isBg;
            for (const sp of w.spans) sp.isBg = w.isBg;
            this.host.notifyLinesMutated();
            this.renderEditMode(container, ribbon);
          });
          tilesRow.appendChild(tile);
        });

        centerCol.appendChild(tilesRow);

        // Expanded secondary preview ONLY on active line (or when Show All Translations is enabled)
        if (isSelected || this.editShowTranslations) {
          const secRow = el('div', 'flex flex-col sm:flex-row sm:items-center gap-1.5 pt-1 border-t border-zinc-200/60 dark:border-zinc-800/70');
          if (isSelected) {
            const fullRom = line.words.map((w) => w.latin).filter(Boolean).join(' ');
            if (fullRom) {
              const romLine = el('div', 'text-[11px] italic text-zinc-500 dark:text-zinc-400 truncate flex-1 min-w-0', fullRom);
              romLine.dir = 'ltr';
              secRow.appendChild(romLine);
            }
          }
          const trInp = el('input', 'studio-input flex-1 min-w-[180px] rounded-md px-2 py-1 text-[11px]');
          trInp.placeholder = `Translation (${this.activeTranslationLang})…`;
          trInp.value = activeTr.lines[line.key] || line.translation || '';
          trInp.addEventListener('input', () => {
            activeTr.lines[line.key] = trInp.value;
            line.translation = trInp.value;
            this.scheduleAutosave();
          });
          secRow.appendChild(trInp);
          centerCol.appendChild(secRow);
        }

        // Far-right column: single + button pinned to far right
        const plusBtn = btn(
          '+',
          'studio-btn-ghost w-6 h-7 rounded-md flex items-center justify-center text-sm font-medium text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100',
          () => {
            const holder = el('span', 'inline-flex');
            tilesRow.appendChild(holder);
            openInsertWordAt(line.words.length, holder);
          },
        );
        plusBtn.title = 'Append word to this line';
        plusBtn.dataset.appendLine = String(idx);

        row.append(gutterCol, centerCol, plusBtn);
        list.appendChild(row);
      }
    }

    container.appendChild(list);
    container.scrollTop = prevScrollTop;
  }

  /* -------------------------------------------------------------------
   * 3. COMPOSER-STYLE PRECISION SYNC MODE (Teleprompter Lane + Edit List + Tactile Footer)
   * ------------------------------------------------------------------- */
  private getSyncStats(): { done: number; total: number } {
    const lines = this.host.getLines();
    if (this.syncGranularity === 'line') {
      const done = lines.filter((l) => Boolean(l.begin)).length;
      return { done, total: lines.length };
    }
    let total = 0;
    let done = 0;
    for (const l of lines) {
      for (const w of l.words) {
        const spans = w.spans.length > 0 ? w.spans : [{ arabic: w.arabic, begin: '', end: '' }];
        total += spans.length;
        for (const sp of spans) {
          if (sp.begin) done++;
        }
      }
    }
    return { done, total };
  }

  public renderSyncMode(container: HTMLElement | null, ribbon: HTMLElement | null = null): void {
    if (!container) return;
    const prevScrollTop = container.scrollTop;
    const prevListScrollTop = this.syncListScrollEl?.scrollTop ?? 0;
    const prevWinX = window.scrollX;
    const prevWinY = window.scrollY;
    const prevAncestors: Array<[HTMLElement, number]> = [];
    for (let p = container.parentElement; p; p = p.parentElement) {
      if (p.scrollTop > 0) prevAncestors.push([p, p.scrollTop]);
    }
    this.syncContainerRef = container;
    this.syncRibbonRef = ribbon;
    container.replaceChildren();

    const lines = this.host.getLines();
    const { done, total } = this.getSyncStats();
    const playing = this.host.isPlaybackActive();
    const showsLane = this.timeUseTeleprompter && playing && !this.syncEditMode && lines.length > 0;
    const showFooter = this.timeShowTouchPanel || showsLane;

    // Keep floating Locate Active button cleanly above whatever bottom dock is visible
    const locateBtn = document.getElementById('btnLocateActive');
    if (locateBtn && !locateBtn.classList.contains('hidden')) {
      locateBtn.classList.toggle('bottom-36', showFooter);
      locateBtn.classList.toggle('bottom-16', !showFooter);
    }

    // Populate Contextual Time Ribbon (Offsets · Tracking · Sync aids · Display options · Sync)
    if (ribbon) {
      ribbon.replaceChildren();
      const selSyncLine = lines[this.syncLineIdx] ?? null;

      // Group 1: Offsets (numeric Sync offset ms + nudge + rewind)
      const offsetWrap = el('div', 'flex items-center gap-1.5');
      offsetWrap.appendChild(el('span', 'text-[11px] text-zinc-500 dark:text-zinc-400', 'Offset'));
      const offsetInp = el('input', 'studio-input w-14 rounded px-1.5 py-0.5 text-[11px] font-mono tabular-nums');
      offsetInp.type = 'number';
      offsetInp.step = '5';
      offsetInp.value = String(this.settings.latencyOffsetMs);
      offsetInp.title = 'Sync latency offset in milliseconds';
      offsetInp.addEventListener('change', () => {
        this.settings.latencyOffsetMs = Number(offsetInp.value) || 0;
        this.audio.setLatencyOffsetMs(this.settings.latencyOffsetMs);
        saveComposerSettings(this.settings);
      });
      offsetWrap.appendChild(offsetInp);

      const nudgeMinus = btn(`-${this.settings.syncNudgeMs}ms`, 'studio-btn-secondary px-1.5 py-0.5 rounded text-[10px] font-mono', () => {
        if (!selSyncLine) return;
        shiftTimestamps([selSyncLine], -this.settings.syncNudgeMs / 1000);
        this.host.notifyLinesMutated();
        this.renderSyncMode(container, ribbon);
      });
      nudgeMinus.title = 'Nudge selected line earlier';
      nudgeMinus.disabled = !selSyncLine;

      const nudgePlus = btn(`+${this.settings.syncNudgeMs}ms`, 'studio-btn-secondary px-1.5 py-0.5 rounded text-[10px] font-mono', () => {
        if (!selSyncLine) return;
        shiftTimestamps([selSyncLine], this.settings.syncNudgeMs / 1000);
        this.host.notifyLinesMutated();
        this.renderSyncMode(container, ribbon);
      });
      nudgePlus.title = 'Nudge selected line later';
      nudgePlus.disabled = !selSyncLine;

      const rewindBtn = btn('Rewind', 'studio-btn-secondary px-2 py-0.5 rounded text-[11px] font-medium', () =>
        this.rewindCurrentSyncLine(container),
      );
      rewindBtn.title = 'Rewind current line (R)';
      ribbon.appendChild(this.makeRibbonGroup('Offsets', [offsetWrap, nudgeMinus, nudgePlus, rewindBtn]));

      // Group 2: Tracking (Auto-scroll, Highlight line, Teleprompter mode toggle)
      const mkRibbonChk = (label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement => {
        const l = el('label', 'inline-flex items-center gap-1.5 text-[11px] text-zinc-700 dark:text-zinc-200 cursor-pointer whitespace-nowrap');
        const c = el('input', 'w-3.5 h-3.5 rounded');
        c.type = 'checkbox';
        c.checked = checked;
        c.addEventListener('change', () => onChange(c.checked));
        l.append(c, el('span', '', label));
        return l;
      };

      const trackCol = el('div', 'flex flex-col gap-1');
      trackCol.appendChild(
        mkRibbonChk('Auto-scroll', this.timeAutoScroll, (v) => {
          this.timeAutoScroll = v;
        }),
      );
      trackCol.appendChild(
        mkRibbonChk('Highlight line', this.timeHighlightLine, (v) => {
          this.timeHighlightLine = v;
          this.renderSyncMode(container, ribbon);
        }),
      );

      const teleCol = el('div', 'flex flex-col gap-1 pl-1');
      teleCol.appendChild(
        mkRibbonChk('Teleprompter', this.timeUseTeleprompter, (v) => {
          this.timeUseTeleprompter = v;
          this.renderSyncMode(container, ribbon);
        }),
      );
      teleCol.appendChild(
        mkRibbonChk('Touch sync panel', this.timeShowTouchPanel, (v) => {
          this.timeShowTouchPanel = v;
          this.renderSyncMode(container, ribbon);
        }),
      );
      ribbon.appendChild(this.makeRibbonGroup('Tracking & Sync aids', [trackCol, teleCol]));

      // Group 3: Granularity & Script
      const granRail = el('div', 'studio-tab-rail inline-flex items-center gap-0.5');
      for (const mode of ['line', 'word'] as const) {
        const b = btn(mode === 'line' ? 'Line' : 'Word', 'studio-tab px-2 py-0.5 text-[11px] font-medium', () => {
          this.syncGranularity = mode;
          this.settings.syncGranularity = mode;
          saveComposerSettings(this.settings);
          this.renderSyncMode(container, ribbon);
        });
        b.setAttribute('aria-selected', this.syncGranularity === mode ? 'true' : 'false');
        granRail.appendChild(b);
      }
      ribbon.appendChild(this.makeRibbonGroup('Mode', [granRail]));

      // Group 4: Display options (2x2 compact checkboxes right in the tall ribbon!)
      const dispCol1 = el('div', 'flex flex-col gap-1');
      dispCol1.appendChild(
        mkRibbonChk('Show timestamps', this.timeShowTimestamps, (v) => {
          this.timeShowTimestamps = v;
          this.renderSyncMode(container, ribbon);
        }),
      );
      dispCol1.appendChild(
        mkRibbonChk('Highlight active word', this.timeHighlightActiveWord, (v) => {
          this.timeHighlightActiveWord = v;
          this.renderSyncMode(container, ribbon);
        }),
      );

      const dispCol2 = el('div', 'flex flex-col gap-1 pl-1');
      dispCol2.appendChild(
        mkRibbonChk('Highlight errors', this.timeHighlightErrors, (v) => {
          this.timeHighlightErrors = v;
          this.renderSyncMode(container, ribbon);
        }),
      );
      dispCol2.appendChild(
        mkRibbonChk('Per-word romanization', this.timeShowPerWordRoman, (v) => {
          this.timeShowPerWordRoman = v;
          this.renderSyncMode(container, ribbon);
        }),
      );
      ribbon.appendChild(this.makeRibbonGroup('Display options', [dispCol1, dispCol2]));

      // Group 5 (Right): Progress + Auto-fill + Play/Sync
      const counter = el('span', 'font-mono text-[11px] tabular-nums text-zinc-500 px-1');
      counter.appendChild(el('strong', 'text-zinc-900 dark:text-zinc-100', String(done)));
      counter.appendChild(document.createTextNode(`/${total}`));

      const distBtn = btn('Auto-Fill', 'studio-btn-secondary px-2 py-0.5 rounded text-[11px] font-medium', () => {
        const count = autoDistributeWordTimings(lines);
        autoFillLineBounds(lines);
        this.host.notifyLinesMutated();
        this.renderSyncMode(container, ribbon);
        this.host.showToast(`Auto-filled timings across ${count} line(s)`);
      });
      distBtn.title = 'Auto-distribute untimed words & fill line bounds';

      const playSyncBtn = btn(
        playing ? 'Pause' : 'Play & Sync',
        'studio-btn-primary px-3 py-1 rounded text-[11px] font-semibold',
        () => {
          this.host.togglePlayback();
          this.renderSyncMode(container, ribbon);
        },
      );
      playSyncBtn.title = 'Play audio — F starts word, G ends & starts next word, H ends word with gap';

      const syncGroup = this.makeRibbonGroup('F Start · G Next · H End', [counter, distBtn, playSyncBtn]);
      syncGroup.classList.add('ml-auto');
      ribbon.appendChild(syncGroup);
    }

    if (lines.length === 0) {
      container.appendChild(
        el('div', 'flex-1 flex items-center justify-center p-8 text-xs text-zinc-500', 'Load lyrics and audio (.mp3/.m4a/.flac/.wav/.ogg) to start syncing.'),
      );
      return;
    }

    // Clamp cursor indices
    this.syncLineIdx = Math.max(0, Math.min(lines.length - 1, this.syncLineIdx));
    const curLine = lines[this.syncLineIdx]!;
    this.syncWordIdx = Math.max(0, Math.min(Math.max(0, curLine.words.length - 1), this.syncWordIdx));
    const curWord = curLine.words[this.syncWordIdx];
    const maxSpan = Math.max(0, (curWord?.spans.length ?? 1) - 1);
    this.syncSpanIdx = Math.max(0, Math.min(maxSpan, this.syncSpanIdx));

    // Main Body: Teleprompter SyncLane (when playing) OR Scrollable SyncLineList (paused / edit)
    if (showsLane) {
      const lane = el('div', 'flex-1 min-h-0 flex flex-col items-center justify-center px-6 overflow-hidden gap-6');
      const windowIndices = [this.syncLineIdx - 1, this.syncLineIdx, this.syncLineIdx + 1].filter(
        (i) => i >= 0 && i < lines.length,
      );

      for (const lIdx of windowIndices) {
        const line = lines[lIdx]!;
        const dist = lIdx - this.syncLineIdx;
        const isCurrent = dist === 0;
        const isRtl = !this.syncByRomanization && hasArabic(line.plainText);

        const row = el(
          'div',
          `sync-lane-row max-w-4xl w-full flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center ${
            isCurrent ? 'opacity-100 scale-100' : 'opacity-35 scale-[0.82]'
          }`,
        );
        row.dir = isRtl ? 'rtl' : 'ltr';

        line.words.forEach((w, wIdx) => {
          const spans = w.spans.length > 0 ? w.spans : [{ arabic: w.arabic, begin: '', end: '' }];
          const wordGroup = el('span', 'inline-flex items-baseline gap-0.5');

          spans.forEach((sp, sIdx) => {
            const isNext =
              isCurrent &&
              ((this.syncGranularity === 'line' && wIdx === 0 && sIdx === 0) ||
                (this.syncGranularity === 'word' && wIdx === this.syncWordIdx && sIdx === this.syncSpanIdx));
            const isDone = Boolean(sp.begin);
            const txt = this.syncByRomanization ? w.spanLatin[sIdx] || w.latin || sp.arabic : sp.arabic;

            const spanWrap = el('span', 'inline-flex flex-col items-center');
            const tok = el(
              'span',
              `${isCurrent ? 'text-3xl sm:text-4xl font-semibold' : 'text-xl sm:text-2xl font-medium'} font-arabic px-1 py-0.5 rounded-lg transition-all ${
                isNext
                  ? this.isHoldingSync
                    ? 'bg-emerald-500 text-white scale-95 shadow-lg'
                    : 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 shadow-md'
                  : isDone
                    ? 'text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-400 dark:text-zinc-500'
              }`,
              txt,
            );
            spanWrap.appendChild(tok);
            if (spans.length > 1 && this.settings.showSyllableIndicators) {
              spanWrap.appendChild(
                el('span', `w-1.5 h-1.5 rounded-full mt-1 ${isNext ? 'bg-emerald-500' : isDone ? 'bg-zinc-400' : 'bg-zinc-300 dark:bg-zinc-700'}`),
              );
            }
            wordGroup.appendChild(spanWrap);
          });

          row.appendChild(wordGroup);
        });

        lane.appendChild(row);
      }
      container.appendChild(lane);
    } else {
      // Collapsible Sections + Grid-First Bordered Line Cards ([--:--.---] / Word / [--:--.---] + right-pinned line bounds)
      const listWrap = el('div', 'flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3');
    this.syncListScrollEl = listWrap;
      const list = el('div', 'w-full space-y-1.5 pb-14');
      const sections = this.groupLinesBySection(lines);

      for (const sec of sections) {
        const collapsed = this.timeCollapsedSections.has(sec.key);
        const secHeader = el(
          'button',
          'w-full flex items-center gap-2 px-1 py-1.5 mt-1 rounded-lg hover:bg-zinc-200/50 dark:hover:bg-zinc-800/50 transition-colors text-left',
        );
        secHeader.type = 'button';
        secHeader.appendChild(this.makeChevronIcon(collapsed));
        secHeader.appendChild(
          el(
            'span',
            `px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${this.getSectionPillClass(sec.part)}`,
            sec.part,
          ),
        );
        const countLabel = `${sec.items.length} ${sec.items.length === 1 ? 'lyric line' : 'lyric lines'}`;
        secHeader.appendChild(el('span', 'text-[11px] text-zinc-500 dark:text-zinc-400', countLabel));
        secHeader.addEventListener('click', () => {
          if (this.timeCollapsedSections.has(sec.key)) this.timeCollapsedSections.delete(sec.key);
          else this.timeCollapsedSections.add(sec.key);
          this.renderSyncMode(container, ribbon);
        });
        list.appendChild(secHeader);

        if (collapsed) continue;

        for (const { line, idx: lIdx } of sec.items) {
          const isCurrentLine = lIdx === this.syncLineIdx;
          const isPlayingLine = lIdx === this.currentPlayingLineIdx;

          const row = el('div', 'time-line-row');
          row.dataset.lineIdx = String(lIdx);
          row.dataset.selected = this.timeHighlightLine && isCurrentLine ? 'true' : 'false';
          row.dataset.playing = this.timeHighlightLine && isPlayingLine ? 'true' : 'false';

          // Left gutter: centered line number
          const numBtn = btn(
            String(lIdx + 1),
            `flex items-center justify-center font-mono text-xs tabular-nums border-r border-zinc-200/60 dark:border-zinc-800/80 ${
              isCurrentLine
                ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
            }`,
            () => {
              this.syncLineIdx = lIdx;
              this.syncWordIdx = 0;
              this.syncSpanIdx = 0;
              if (line.beginSec != null) this.host.seekPreview(line.beginSec);
              this.renderSyncMode(container, ribbon);
            },
          );

          // Center: Flush horizontal word cells (dashed [--:--.---] start -> Word -> dashed [--:--.---] end)
          const tilesWrap = el('div', 'flex flex-wrap items-stretch min-w-0');
          let prevEndSec = -1;

          line.words.forEach((w, wIdx) => {
            const spans = w.spans.length > 0 ? w.spans : [{ arabic: w.arabic, begin: '', end: '' }];
            spans.forEach((sp, sIdx) => {
              const isActive =
                this.timeHighlightActiveWord &&
                isCurrentLine &&
                wIdx === this.syncWordIdx &&
                sIdx === this.syncSpanIdx;
              const sb = parseTTMLTimestamp(sp.begin);
              const se = parseTTMLTimestamp(sp.end);
              const hasTimingError =
                this.timeHighlightErrors &&
                ((sb != null && se != null && se < sb) || (sb != null && prevEndSec >= 0 && sb < prevEndSec - 0.02));
              if (se != null) prevEndSec = se;
              const display = this.syncByRomanization ? w.spanLatin[sIdx] || w.latin || sp.arabic : sp.arabic;

              const tile = el('button', 'time-word-tile');
              tile.type = 'button';
              tile.dataset.active = isActive ? 'true' : 'false';
              tile.dataset.timed = sb != null ? 'true' : 'false';
              tile.dataset.error = hasTimingError ? 'true' : 'false';
              tile.title =
                sb != null
                  ? `${formatTTMLTimestamp(sb)} → ${formatTTMLTimestamp(se)} (Click to select & seek, dbl-click to audition)`
                  : 'Untimed — click to set sync cursor, then press F (tap) or G (hold)';

              if (this.timeShowTimestamps) {
                const startPill = el('span', 'time-pill', sp.begin || '--:--.---');
                startPill.dir = 'ltr';
                startPill.dataset.timed = sb != null ? 'true' : 'false';
                tile.appendChild(startPill);
              }

              const wordSpan = el('span', 'text-[15px] font-medium font-arabic text-zinc-900 dark:text-zinc-100 leading-snug', display);
              wordSpan.dir = 'auto';
              tile.appendChild(wordSpan);

              if (this.timeShowPerWordRoman) {
                const rom = el('span', 'text-[10px] text-zinc-500 dark:text-zinc-400 leading-none', w.spanLatin[sIdx] || w.latin || '');
                rom.dir = 'ltr';
                tile.appendChild(rom);
              }

              if (this.timeShowTimestamps) {
                const endPill = el('span', 'time-pill', sp.end || '--:--.---');
                endPill.dir = 'ltr';
                endPill.dataset.timed = se != null ? 'true' : 'false';
                tile.appendChild(endPill);
              }

              tile.dataset.syncTile = '1';
              tile.addEventListener('click', (e) => {
                this.syncLineIdx = lIdx;
                this.syncWordIdx = wIdx;
                this.syncSpanIdx = sIdx;
                if (e.altKey && sb != null) {
                  const target = this.syncEditMode ? sb : Math.max(0, sb - this.settings.syncRedoPrerollSec);
                  this.host.seekPreview(target);
                }
                listWrap.querySelectorAll<HTMLElement>('[data-sync-tile]').forEach((t) => {
                  t.dataset.active = t === tile ? 'true' : 'false';
                });
                listWrap.querySelectorAll<HTMLElement>('[data-line-idx]').forEach((r) => {
                  r.dataset.selected = r.dataset.lineIdx === String(lIdx) ? 'true' : 'false';
                });
              });
              tile.addEventListener('dblclick', () => {
                if (sb != null && se != null && this.audio.hasBuffer) {
                  this.audio.auditionSlice(sb, se);
                }
              });
              tilesWrap.appendChild(tile);
            });
          });

          // Far-right column: vertical divider + stacked line start/end dashed pills
          const boundsCol = el(
            'button',
            'flex flex-col items-center justify-center gap-1.5 px-2.5 py-2 border-l border-zinc-200/60 dark:border-zinc-800/80 hover:bg-zinc-200/40 dark:hover:bg-zinc-800/50 transition-colors shrink-0',
          );
          boundsCol.type = 'button';
          boundsCol.dir = 'ltr';
          boundsCol.title = 'Click to seek to line start';
          const lineStartPill = el('span', 'time-pill', line.begin || '--:--.---');
          lineStartPill.dataset.timed = line.begin ? 'true' : 'false';
          const lineEndPill = el('span', 'time-pill', line.end || '--:--.---');
          lineEndPill.dataset.timed = line.end ? 'true' : 'false';
          boundsCol.append(lineStartPill, lineEndPill);
          boundsCol.addEventListener('click', () => {
            this.syncLineIdx = lIdx;
            if (line.beginSec != null) this.host.seekPreview(line.beginSec);
            this.renderSyncMode(container, ribbon);
          });

          row.append(numBtn, tilesWrap, boundsCol);
          list.appendChild(row);
        }
      }

      listWrap.appendChild(list);
      container.appendChild(listWrap);
    }

    if (!showFooter) {
      this.syncCurrentTimeEl = null;
      this.syncLastTimeEl = null;
      return;
    }

    // Bottom 3-column Sync Footer (temp/composer SyncFooter)
    const footer = el('div', 'studio-sidebar shrink-0 h-[72px] border-t studio-divider px-5 grid grid-cols-[1fr_auto_1fr] items-center gap-4');

    // Left: TimingDisplay (Current + Last synced)
    const timingBox = el('div', 'flex items-center gap-5 min-w-0');
    const curCol = el('div', 'leading-tight');
    curCol.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-zinc-500', 'Current'));
    const curVal = el('div', 'font-mono text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100', formatClockMs(this.getCurrentClockTime()));
    this.syncCurrentTimeEl = curVal;
    curCol.appendChild(curVal);

    const lastCol = el('div', 'leading-tight hidden sm:block');
    lastCol.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-zinc-500', 'Last synced'));
    const lastVal = el(
      'div',
      'font-mono text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400',
      this.lastSyncedSec != null ? formatClockMs(this.lastSyncedSec) : '--:--.---',
    );
    this.syncLastTimeEl = lastVal;
    lastCol.appendChild(lastVal);
    timingBox.append(curCol, lastCol);

    // Center: Contextual Hint
    const centerHint = el(
      'div',
      'text-center text-[11px] text-zinc-500 dark:text-zinc-400 hidden md:block',
      this.syncEditMode
        ? 'Edit mode — click words to seek, ✂ to split syllables, or nudge line timings'
        : playing
          ? 'Tap F / Button for each syllable · Hold G to sustain · R to rewind line'
          : 'Press Start Sync or Space to enter live teleprompter sync',
    );

    // Right: Next Word + Tactile Hold / Tap Buttons
    const gestureBox = el('div', 'flex items-center justify-end gap-3 min-w-0');
    const nextSpan = curWord?.spans[this.syncSpanIdx];
    const nextLabel = this.syncByRomanization
      ? curWord?.spanLatin[this.syncSpanIdx] || curWord?.latin || curWord?.arabic || ''
      : nextSpan?.arabic || curWord?.arabic || '';
    if (nextLabel) {
      const nextPreview = el('div', 'text-right min-w-0 hidden sm:block');
      nextPreview.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-zinc-500', 'Next'));
      const nl = el('div', 'text-base font-semibold font-arabic text-zinc-900 dark:text-zinc-100 truncate max-w-[140px]', nextLabel);
      nl.dir = !this.syncByRomanization && hasArabic(nextLabel) ? 'rtl' : 'ltr';
      nextPreview.appendChild(nl);
      gestureBox.appendChild(nextPreview);
    }

    const holdBtn = el('button', 'sync-key-btn');
    holdBtn.type = 'button';
    holdBtn.dataset.active = this.isHoldingSync ? 'true' : 'false';
    holdBtn.title = 'Hold for sustained syllable (G)';
    holdBtn.append(el('span', 'text-[11px] font-semibold leading-none', 'Hold'), el('span', 'text-[9px] font-mono opacity-65 mt-0.5', 'G'));
    holdBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.startHoldSync(container);
    });
    holdBtn.addEventListener('pointerup', () => this.endHoldSync(container));
    holdBtn.addEventListener('pointercancel', () => this.endHoldSync(container));

    const tapBtn = el('button', 'sync-key-btn');
    tapBtn.type = 'button';
    tapBtn.title = 'Tap next syllable (F)';
    tapBtn.append(el('span', 'text-[11px] font-semibold leading-none', 'Tap'), el('span', 'text-[9px] font-mono opacity-65 mt-0.5', 'F'));
    tapBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.tapSyncNextWord(container);
    });

    gestureBox.append(holdBtn, tapBtn);
    footer.append(timingBox, centerHint, gestureBox);
    container.appendChild(footer);
    if (this.syncListScrollEl) {
      this.syncListScrollEl.scrollTop = prevListScrollTop;
    }
    container.scrollTop = prevScrollTop;
    for (const [p, top] of prevAncestors) {
      p.scrollTop = top;
    }
    if (window.scrollX !== prevWinX || window.scrollY !== prevWinY) {
      window.scrollTo(prevWinX, prevWinY);
    }
  }

  private advanceSyncCursor(): void {
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    if (!line) return;

    if (this.syncGranularity === 'line') {
      if (this.syncLineIdx + 1 < lines.length) {
        this.syncLineIdx++;
        this.syncWordIdx = 0;
        this.syncSpanIdx = 0;
      }
      return;
    }

    const word = line.words[this.syncWordIdx];
    const spanCount = word?.spans.length ?? 1;
    if (this.syncSpanIdx + 1 < spanCount) {
      this.syncSpanIdx++;
    } else if (this.syncWordIdx + 1 < line.words.length) {
      this.syncWordIdx++;
      this.syncSpanIdx = 0;
    } else if (this.syncLineIdx + 1 < lines.length) {
      this.syncLineIdx++;
      this.syncWordIdx = 0;
      this.syncSpanIdx = 0;
    }
  }

  public startHoldSync(container?: HTMLElement | null): void {
    if (this.isHoldingSync) return;
    this.isHoldingSync = true;
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    if (!line) return;
    const now = this.getCompensatedClockTime();
    const word = line.words[this.syncWordIdx];
    if (!word) return;
    if (word.spans.length === 0) {
      word.spans = [{ arabic: word.arabic, begin: '', end: '', isBg: word.isBg }];
    }
    const sp = word.spans[this.syncSpanIdx] ?? word.spans[0]!;
    sp.begin = formatTTMLTimestamp(now);
    sp.end = '';
    line.hasSpans = true;
    this.lastSyncedSec = now;
    if (this.syncLastTimeEl) this.syncLastTimeEl.textContent = formatClockMs(now);
    if (container) this.renderSyncMode(container, this.syncRibbonRef);
  }

  public endHoldSync(container?: HTMLElement | null): void {
    if (!this.isHoldingSync) return;
    this.isHoldingSync = false;
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    const word = line?.words[this.syncWordIdx];
    const sp = word?.spans[this.syncSpanIdx] ?? word?.spans[0];
    const now = this.getCompensatedClockTime();
    if (sp && line) {
      const beginSec = parseTTMLTimestamp(sp.begin) ?? now;
      const minDur = this.settings.syncMinWordDurMs / 1000;
      sp.end = formatTTMLTimestamp(Math.max(beginSec + minDur, now));
      autoFillLineBounds([line]);
      this.advanceSyncCursor();
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      this.drawBottomSpectrogram();
    }
    if (container) this.renderSyncMode(container, this.syncRibbonRef);
  }

  public tapSyncNextWord(container?: HTMLElement | null): void {
    const lines = this.host.getLines();
    if (lines.length === 0) return;
    const now = this.getCompensatedClockTime();
    const line = lines[this.syncLineIdx];
    if (!line) return;

    if (this.syncGranularity === 'line') {
      const prevLine = lines[this.syncLineIdx - 1];
      if (prevLine && prevLine.beginSec != null && (prevLine.endSec == null || prevLine.endSec <= prevLine.beginSec)) {
        prevLine.end = formatTTMLTimestamp(now);
        prevLine.endSec = now;
      }
      line.begin = formatTTMLTimestamp(now);
      line.beginSec = now;
      line.end = formatTTMLTimestamp(now + 2.5);
      line.endSec = now + 2.5;
      this.lastSyncedSec = now;
      this.advanceSyncCursor();
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      if (container) this.renderSyncMode(container, this.syncRibbonRef);
      return;
    }

    const word = line.words[this.syncWordIdx];
    if (!word) return;
    if (word.spans.length === 0) {
      word.spans = [{ arabic: word.arabic, begin: '', end: '', isBg: word.isBg }];
    }

    // Close immediately previous span if open or overlapping
    const prevSpan = this.findPreviousSpan(lines, this.syncLineIdx, this.syncWordIdx, this.syncSpanIdx);
    if (prevSpan && prevSpan.begin) {
      const pb = parseTTMLTimestamp(prevSpan.begin);
      const pe = parseTTMLTimestamp(prevSpan.end);
      if (pb != null && (pe == null || pe > now)) {
        prevSpan.end = formatTTMLTimestamp(Math.max(pb + this.settings.syncMinWordDurMs / 1000, now));
      }
    }

    const sp = word.spans[this.syncSpanIdx] ?? word.spans[0]!;
    sp.begin = formatTTMLTimestamp(now);
    sp.end = formatTTMLTimestamp(now + this.settings.syncDefaultWordDurMs / 1000);
    line.hasSpans = true;
    autoFillLineBounds([line]);

    this.lastSyncedSec = now;
    this.advanceSyncCursor();
    this.host.notifyLinesMutated();
    this.scheduleAutosave();
    this.drawBottomSpectrogram();
    if (container) this.renderSyncMode(container, this.syncRibbonRef);
  }

  private findPreviousSpan(lines: ProcessedLine[], lIdx: number, wIdx: number, sIdx: number) {
    const line = lines[lIdx];
    const word = line?.words[wIdx];
    if (word && sIdx > 0) return word.spans[sIdx - 1];
    if (line && wIdx > 0) return line.words[wIdx - 1]?.spans.at(-1);
    if (lIdx > 0) return lines[lIdx - 1]?.words.at(-1)?.spans.at(-1);
    return undefined;
  }

  /** F: Mark start of current word/line at current timestamp (stays on word until G or H closes it). */
  public syncStartWord(container?: HTMLElement | null): void {
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    if (!line) return;
    const now = this.getCompensatedClockTime();

    if (this.syncGranularity === 'line') {
      line.begin = formatTTMLTimestamp(now);
      line.beginSec = now;
      if (line.endSec != null && line.endSec <= now) {
        line.end = '';
        line.endSec = null;
      }
      this.lastSyncedSec = now;
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      this.drawBottomSpectrogram();
      if (container) this.renderSyncMode(container, this.syncRibbonRef);
      return;
    }

    const word = line.words[this.syncWordIdx];
    if (!word) return;
    if (word.spans.length === 0) {
      word.spans = [{ arabic: word.arabic, begin: '', end: '', isBg: word.isBg }];
    }
    const sp = word.spans[this.syncSpanIdx] ?? word.spans[0]!;
    sp.begin = formatTTMLTimestamp(now);
    const curEnd = parseTTMLTimestamp(sp.end);
    if (curEnd != null && curEnd <= now) sp.end = '';
    line.hasSpans = true;
    autoFillLineBounds([line]);

    this.lastSyncedSec = now;
    this.host.notifyLinesMutated();
    this.scheduleAutosave();
    this.drawBottomSpectrogram();
    if (container) this.renderSyncMode(container, this.syncRibbonRef);
  }

  /** G: End current word/line at now, advance to next word, AND immediately start the next word at now. */
  public syncChainNextWord(container?: HTMLElement | null): void {
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    if (!line) return;
    const now = this.getCompensatedClockTime();
    const minDur = this.settings.syncMinWordDurMs / 1000;

    if (this.syncGranularity === 'line') {
      const lb = line.beginSec ?? now;
      if (line.beginSec == null) {
        line.begin = formatTTMLTimestamp(lb);
        line.beginSec = lb;
      }
      const le = Math.max(lb + minDur, now);
      line.end = formatTTMLTimestamp(le);
      line.endSec = le;
      this.advanceSyncCursor();
      const nextLine = lines[this.syncLineIdx];
      if (nextLine && nextLine !== line) {
        nextLine.begin = formatTTMLTimestamp(le);
        nextLine.beginSec = le;
      }
      this.lastSyncedSec = le;
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      this.drawBottomSpectrogram();
      if (container) this.renderSyncMode(container, this.syncRibbonRef);
      return;
    }

    const word = line.words[this.syncWordIdx];
    if (!word) return;
    if (word.spans.length === 0) {
      word.spans = [{ arabic: word.arabic, begin: '', end: '', isBg: word.isBg }];
    }
    const sp = word.spans[this.syncSpanIdx] ?? word.spans[0]!;
    const sb = parseTTMLTimestamp(sp.begin) ?? now;
    if (!sp.begin) sp.begin = formatTTMLTimestamp(sb);
    const endSec = Math.max(sb + minDur, now);
    sp.end = formatTTMLTimestamp(endSec);
    line.hasSpans = true;
    autoFillLineBounds([line]);

    const prevLineIdx = this.syncLineIdx;
    const prevWordIdx = this.syncWordIdx;
    const prevSpanIdx = this.syncSpanIdx;
    this.advanceSyncCursor();

    // Start the next word immediately at endSec (if we actually moved to a new word)
    if (
      this.syncLineIdx !== prevLineIdx ||
      this.syncWordIdx !== prevWordIdx ||
      this.syncSpanIdx !== prevSpanIdx
    ) {
      const nextLine = lines[this.syncLineIdx];
      const nextWord = nextLine?.words[this.syncWordIdx];
      if (nextLine && nextWord) {
        if (nextWord.spans.length === 0) {
          nextWord.spans = [{ arabic: nextWord.arabic, begin: '', end: '', isBg: nextWord.isBg }];
        }
        const nextSp = nextWord.spans[this.syncSpanIdx] ?? nextWord.spans[0]!;
        nextSp.begin = formatTTMLTimestamp(endSec);
        nextLine.hasSpans = true;
        autoFillLineBounds([nextLine]);
      }
    }

    this.lastSyncedSec = endSec;
    this.sessionWordsTimed++;
    this.host.notifyLinesMutated();
    this.scheduleAutosave();
    this.drawBottomSpectrogram();
    if (container) {
      this.renderSyncMode(container, this.syncRibbonRef);
      if (this.timeAutoScroll) {
        const activeRow = container.querySelector<HTMLElement>(`[data-line-idx="${this.syncLineIdx}"]`);
        activeRow?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  /** H: End current word/line at now and advance cursor, WITHOUT starting the next word (press F to start it). */
  public syncEndWordAndStop(container?: HTMLElement | null): void {
    const lines = this.host.getLines();
    const line = lines[this.syncLineIdx];
    if (!line) return;
    const now = this.getCompensatedClockTime();
    const minDur = this.settings.syncMinWordDurMs / 1000;

    if (this.syncGranularity === 'line') {
      const lb = line.beginSec ?? now;
      if (line.beginSec == null) {
        line.begin = formatTTMLTimestamp(lb);
        line.beginSec = lb;
      }
      const le = Math.max(lb + minDur, now);
      line.end = formatTTMLTimestamp(le);
      line.endSec = le;
      this.advanceSyncCursor();
      this.lastSyncedSec = le;
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      this.drawBottomSpectrogram();
      if (container) this.renderSyncMode(container, this.syncRibbonRef);
      return;
    }

    const word = line.words[this.syncWordIdx];
    if (!word) return;
    if (word.spans.length === 0) {
      word.spans = [{ arabic: word.arabic, begin: '', end: '', isBg: word.isBg }];
    }
    const sp = word.spans[this.syncSpanIdx] ?? word.spans[0]!;
    const sb = parseTTMLTimestamp(sp.begin) ?? now;
    if (!sp.begin) sp.begin = formatTTMLTimestamp(sb);
    const endSec = Math.max(sb + minDur, now);
    sp.end = formatTTMLTimestamp(endSec);
    line.hasSpans = true;
    autoFillLineBounds([line]);

    this.advanceSyncCursor();
    this.lastSyncedSec = endSec;
    this.sessionWordsTimed++;
    this.host.notifyLinesMutated();
    this.scheduleAutosave();
    this.drawBottomSpectrogram();
    if (container) {
      this.renderSyncMode(container, this.syncRibbonRef);
      if (this.timeAutoScroll) {
        const activeRow = container.querySelector<HTMLElement>(`[data-line-idx="${this.syncLineIdx}"]`);
        activeRow?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  public tapSyncEndWord(container?: HTMLElement | null): void {
    const lines = this.host.getLines();
    const now = this.getCompensatedClockTime();
    const prev = this.findPreviousSpan(lines, this.syncLineIdx, this.syncWordIdx, this.syncSpanIdx);
    const line = lines[this.syncLineIdx];
    if (prev) {
      const pb = parseTTMLTimestamp(prev.begin) ?? now;
      prev.end = formatTTMLTimestamp(Math.max(pb + this.settings.syncMinWordDurMs / 1000, now));
      if (line) autoFillLineBounds([line]);
      this.host.notifyLinesMutated();
      this.scheduleAutosave();
      this.drawBottomSpectrogram();
      if (container) this.renderSyncMode(container, this.syncRibbonRef);
    }
  }

  public rewindCurrentSyncLine(container?: HTMLElement | null): void {
    const line = this.host.getLines()[this.syncLineIdx];
    if (!line) return;
    const target = Math.max(0, (line.beginSec ?? this.getCurrentClockTime()) - this.settings.syncRedoPrerollSec);
    this.syncWordIdx = 0;
    this.syncSpanIdx = 0;
    this.host.seekPreview(target);
    if (container) this.renderSyncMode(container, this.syncRibbonRef);
  }

  /* -------------------------------------------------------------------
   * 4. COMPOSER-STYLE INTERACTIVE DAW TIMELINE (Ruler, Tracks, Drag/Resize/Rolling/Snap)
   * ------------------------------------------------------------------- */
  public splitSelectedTimelineWord(): void {
    if (!this.timelineSelectedKey) {
      this.host.showToast('Select a word block on the timeline first.');
      return;
    }
    const [lStr, wStr] = this.timelineSelectedKey.split(':');
    const line = this.host.getLines()[Number(lStr)];
    const word = line?.words[Number(wStr)];
    if (!line || !word) return;
    this.openSyllableSplitModal(line, word, () =>
      this.renderTimelineDock(this.timelineContainerRef, this.timelineRibbonRef),
    );
  }

  public renderTimelineDock(container: HTMLElement | null, ribbon: HTMLElement | null = null): void {
    if (!container) return;
    const prevScrollLeft = this.timelineScrollEl?.scrollLeft ?? 0;
    const prevScrollTop = this.timelineScrollEl?.scrollTop ?? 0;
    this.timelineContainerRef = container;
    this.timelineRibbonRef = ribbon;
    container.replaceChildren();

    const lines = this.host.getLines();
    const duration = this.getTrackDuration();
    const zoom = this.timelineZoomPxPerSec;
    const totalW = Math.max(960, Math.ceil(duration * zoom) + 240);

    // Populate Timeline Ribbon (temp/composer TimelineHeader)
    if (ribbon) {
      ribbon.replaceChildren();
      const pill = (active: boolean) =>
        active
          ? 'px-2.5 py-1 rounded-md text-xs font-semibold shrink-0 bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40'
          : 'studio-btn-secondary px-2.5 py-1 rounded-md text-xs font-medium shrink-0';

      ribbon.appendChild(
        btn(this.syncByRomanization ? 'Roman (L)' : 'Original (L)', pill(this.syncByRomanization), () => {
          this.syncByRomanization = !this.syncByRomanization;
          this.renderTimelineDock(container, ribbon);
        }),
      );
      ribbon.appendChild(
        btn('Follow (F)', pill(this.timelineFollowPlayhead), () => {
          this.timelineFollowPlayhead = !this.timelineFollowPlayhead;
          this.renderTimelineDock(container, ribbon);
        }),
      );
      ribbon.appendChild(
        btn('Rolling (R)', pill(this.timelineRollingEdit), () => {
          this.timelineRollingEdit = !this.timelineRollingEdit;
          this.renderTimelineDock(container, ribbon);
        }),
      );
      ribbon.appendChild(
        btn('Snap (T)', pill(this.timelineSnapEnabled), () => {
          this.timelineSnapEnabled = !this.timelineSnapEnabled;
          this.renderTimelineDock(container, ribbon);
        }),
      );

      ribbon.appendChild(el('span', 'ribbon-sep'));

      ribbon.appendChild(
        btn('✂ Split Syllable (S)', 'studio-btn-secondary px-2.5 py-1 rounded-md text-xs font-medium shrink-0', () =>
          this.splitSelectedTimelineWord(),
        ),
      );
      ribbon.appendChild(
        btn('Shift ±ms', 'studio-btn-secondary px-2 py-1 rounded-md text-xs font-medium shrink-0', () => {
          const raw = window.prompt('Shift all timestamps by milliseconds (e.g. +250 or -150):', '0');
          if (!raw) return;
          const ms = Number(raw);
          if (!Number.isFinite(ms)) return;
          shiftTimestamps(lines, ms / 1000);
          this.host.notifyLinesMutated();
          this.renderTimelineDock(container, ribbon);
          this.host.showToast(`Shifted timestamps by ${ms}ms`);
        }),
      );
      ribbon.appendChild(
        btn('Auto-Distribute', 'studio-btn-secondary px-2 py-1 rounded-md text-xs font-medium shrink-0', () => {
          const n = autoDistributeWordTimings(lines);
          this.host.notifyLinesMutated();
          this.renderTimelineDock(container, ribbon);
          this.host.showToast(`Distributed word spans across ${n} line(s)`);
        }),
      );
      ribbon.appendChild(
        btn('Clean Gaps', 'studio-btn-secondary px-2 py-1 rounded-md text-xs font-medium shrink-0', () => {
          const fixes = cleanGapsAndOverlaps(lines);
          this.host.notifyLinesMutated();
          this.renderTimelineDock(container, ribbon);
          this.host.showToast(`Applied ${fixes} timing cleanup fix(es)`);
        }),
      );
      ribbon.appendChild(
        btn('BPM Quantize', 'studio-btn-secondary px-2 py-1 rounded-md text-xs font-medium shrink-0', () => {
          const bpm = Number(window.prompt('Enter song BPM:', String(this.musicalGrid.bpm || 120)));
          if (bpm > 0) {
            this.musicalGrid.bpm = bpm;
            const n = quantizeToBeatGrid(lines, bpm, this.musicalGrid.offsetSec);
            this.host.notifyLinesMutated();
            this.renderTimelineDock(container, ribbon);
            this.host.showToast(`Quantized ${n} spans to ${bpm} BPM`);
          }
        }),
      );

      // Zoom Controls on Right
      const zoomBox = el('div', 'flex items-center gap-1 ml-auto shrink-0');
      zoomBox.appendChild(
        btn('−', 'studio-btn-secondary w-6 h-6 rounded flex items-center justify-center text-xs', () => {
          this.timelineZoomPxPerSec = Math.max(30, this.timelineZoomPxPerSec - 20);
          this.renderTimelineDock(container, ribbon);
        }),
      );
      zoomBox.appendChild(
        el('span', 'font-mono text-[11px] tabular-nums text-zinc-500 w-12 text-center', `${Math.round((zoom / 100) * 100)}%`),
      );
      zoomBox.appendChild(
        btn('+', 'studio-btn-secondary w-6 h-6 rounded flex items-center justify-center text-xs', () => {
          this.timelineZoomPxPerSec = Math.min(480, this.timelineZoomPxPerSec + 20);
          this.renderTimelineDock(container, ribbon);
        }),
      );
      ribbon.appendChild(zoomBox);
    }

    // Collect snap anchors (in seconds)
    const getSnapAnchors = (excludeKey?: string): number[] => {
      const anchors: number[] = [this.getCurrentClockTime()];
      lines.forEach((l, li) => {
        l.words.forEach((w, wi) => {
          w.spans.forEach((sp, si) => {
            if (`${li}:${wi}:${si}` === excludeKey) return;
            const sb = parseTTMLTimestamp(sp.begin);
            const se = parseTTMLTimestamp(sp.end);
            if (sb != null) anchors.push(sb);
            if (se != null) anchors.push(se);
          });
        });
      });
      if (this.settings.snapBeatGrid && this.musicalGrid.bpm && this.musicalGrid.bpm > 0) {
        const step = 60 / this.musicalGrid.bpm;
        for (let t = this.musicalGrid.offsetSec; t <= duration; t += step) {
          anchors.push(t);
        }
      }
      return anchors;
    };

    const snapTime = (t: number, anchors: number[]): { time: number; snappedAt: number | null } => {
      if (!this.timelineSnapEnabled) return { time: Math.max(0, t), snappedAt: null };
      const thresholdSec = this.timelineSnapDistPx / zoom;
      let best = t;
      let bestDist = thresholdSec;
      let snappedAt: number | null = null;
      for (const a of anchors) {
        const d = Math.abs(a - t);
        if (d < bestDist) {
          bestDist = d;
          best = a;
          snappedAt = a;
        }
      }
      return { time: Math.max(0, best), snappedAt };
    };

    // Sticky Ruler (h-7, 48px gutter + scrollable ruler strip)
    const rulerBar = el('div', 'h-7 shrink-0 border-b studio-divider bg-zinc-100 dark:bg-[#121215] flex items-stretch overflow-hidden relative');
    const rulerGutter = el('div', 'w-12 shrink-0 border-r border-zinc-200 dark:border-zinc-800 flex items-center justify-center font-mono text-[10px] text-zinc-500', 'TIME');
    const rulerViewport = el('div', 'flex-1 relative overflow-hidden cursor-ew-resize');
    const rulerInner = el('div', 'relative h-full');
    rulerInner.style.width = `${totalW}px`;
    this.timelineRulerInner = rulerInner;

    const tickStep = zoom >= 160 ? 1 : zoom >= 70 ? 2 : 5;
    for (let s = 0; s <= Math.ceil(duration); s += tickStep) {
      const tick = el('div', 'absolute top-0 bottom-0 border-l border-zinc-300 dark:border-zinc-700/70 pl-1 pt-1 font-mono text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums pointer-events-none');
      tick.style.left = `${s * zoom}px`;
      tick.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      rulerInner.appendChild(tick);
    }

    const rulerCap = el('div', 'absolute top-1 w-3.5 h-5 -ml-[7px] rounded-full bg-zinc-900 dark:bg-white shadow pointer-events-none');
    this.timelineRulerCapEl = rulerCap;
    rulerInner.appendChild(rulerCap);

    const seekFromRulerEvent = (clientX: number): void => {
      const rect = rulerViewport.getBoundingClientRect();
      const scrollLeft = this.timelineScrollEl?.scrollLeft ?? 0;
      const x = clientX - rect.left + scrollLeft;
      this.host.seekPreview(Math.max(0, x / zoom));
    };
    rulerViewport.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      seekFromRulerEvent(e.clientX);
      const onMove = (mv: PointerEvent) => seekFromRulerEvent(mv.clientX);
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    rulerViewport.appendChild(rulerInner);
    rulerBar.append(rulerGutter, rulerViewport);
    container.appendChild(rulerBar);

    // Inline empty-timing guidance banner when imported lyrics have 0 timed word spans
    const hasAnyTimedSpan = lines.some((l) =>
      l.words.some((w) => w.spans.some((sp) => parseTTMLTimestamp(sp.begin) != null && parseTTMLTimestamp(sp.end) != null)),
    );
    if (lines.length > 0 && !hasAnyTimedSpan) {
      const banner = el(
        'div',
        'shrink-0 px-4 py-2 border-b studio-divider bg-amber-500/10 text-xs flex flex-wrap items-center justify-between gap-2',
      );
      banner.appendChild(
        el(
          'span',
          'text-zinc-800 dark:text-zinc-200',
          'No word timestamps yet — sync lines in the Time tab, or place evenly spaced draft timings to start dragging blocks.',
        ),
      );
      banner.appendChild(
        btn('Place Draft Timings', 'studio-btn-primary px-3 py-1 rounded-md text-xs font-semibold shrink-0', () => {
          const totalDur = Math.max(duration, lines.length * 3);
          const perLine = totalDur / Math.max(1, lines.length);
          lines.forEach((l, i) => {
            const lb = i * perLine;
            const le = Math.max(lb + 0.5, (i + 1) * perLine - 0.15);
            l.beginSec = lb;
            l.endSec = le;
            l.begin = formatTTMLTimestamp(lb);
            l.end = formatTTMLTimestamp(le);
          });
          autoDistributeWordTimings(lines);
          this.host.notifyLinesMutated();
          this.renderTimelineDock(container, ribbon);
          this.host.showToast(`Placed draft timings across ${lines.length} line(s)`);
        }),
      );
      container.appendChild(banner);
    }

    // Main Scrollable Tracks Area
    const scrollArea = el('div', 'flex-1 min-h-0 overflow-auto relative bg-zinc-50 dark:bg-[#0e0e10]');
    this.timelineScrollEl = scrollArea;

    const contentWrap = el('div', 'relative');
    contentWrap.style.width = `${totalW + 48}px`;
    contentWrap.style.minHeight = '100%';

    // Snap Guideline Overlay
    const snapGuide = el('div', 'hidden absolute top-0 bottom-0 w-px bg-amber-500 dark:bg-amber-400 pointer-events-none z-20');
    this.timelineSnapGuideEl = snapGuide;
    contentWrap.appendChild(snapGuide);

    // Playhead Overlay
    const playhead = el('div', 'absolute top-0 bottom-0 w-[2px] bg-zinc-900/80 dark:bg-white/90 pointer-events-none z-20');
    this.timelinePlayheadEl = playhead;
    contentWrap.appendChild(playhead);

    lines.forEach((line, lIdx) => {
      const row = el('div', 'flex border-b border-zinc-200/80 dark:border-zinc-800/80 relative');
      row.style.height = `${this.timelineRowHeight}px`;

      const gutter = el('div', 'sticky left-0 z-10 w-12 shrink-0 bg-zinc-100 dark:bg-[#141418] border-r border-zinc-200 dark:border-zinc-800 flex flex-col items-center justify-center text-[10px] font-mono text-zinc-500 dark:text-zinc-400');
      gutter.appendChild(el('span', 'font-semibold text-zinc-700 dark:text-zinc-300', line.key));
      if (line.agent) gutter.appendChild(el('span', 'text-[9px] text-zinc-500', line.agent));

      const track = el('div', 'relative flex-1 h-full');
      track.style.width = `${totalW}px`;

      // Flatten spans to allow Rolling Edit with adjacent span
      const flatSpans: Array<{ word: ProcessedWord; wIdx: number; sIdx: number }> = [];
      line.words.forEach((w, wIdx) => {
        w.spans.forEach((_, sIdx) => flatSpans.push({ word: w, wIdx, sIdx }));
      });

      flatSpans.forEach((entry, flatIdx) => {
        const { word, wIdx, sIdx } = entry;
        const sp = word.spans[sIdx]!;
        const sb = parseTTMLTimestamp(sp.begin);
        const se = parseTTMLTimestamp(sp.end);
        if (sb == null || se == null) return;

        const key = `${lIdx}:${wIdx}:${sIdx}`;
        const isFirst = sIdx === 0;
        const isLast = sIdx === word.spans.length - 1;
        const radiusCls =
          word.spans.length === 1
            ? 'rounded-md'
            : isFirst
              ? 'rounded-l-md rounded-r-none'
              : isLast
                ? 'rounded-r-md rounded-l-none'
                : 'rounded-none';

        const block = el('div', `timeline-block ${radiusCls}`);
        block.dataset.bg = sp.isBg || word.isBg ? 'true' : 'false';
        block.dataset.selected = this.timelineSelectedKey === key ? 'true' : 'false';
        block.style.left = `${sb * zoom}px`;
        block.style.width = `${Math.max(10, (se - sb) * zoom)}px`;

        const labelText = this.syncByRomanization ? word.spanLatin[sIdx] || word.latin || sp.arabic : sp.arabic;
        const lbl = el('span', 'truncate font-arabic pointer-events-none', labelText);
        lbl.dir = !this.syncByRomanization && hasArabic(labelText) ? 'rtl' : 'ltr';
        block.appendChild(lbl);

        // Edge handles (left / right resize with Rolling Edit)
        const leftHandle = el('div', 'timeline-edge-handle');
        leftHandle.dataset.edge = 'left';
        const rightHandle = el('div', 'timeline-edge-handle');
        rightHandle.dataset.edge = 'right';
        block.append(leftHandle, rightHandle);

        const showSnapLine = (sec: number | null) => {
          if (!this.timelineSnapGuideEl) return;
          if (sec == null) {
            this.timelineSnapGuideEl.classList.add('hidden');
          } else {
            this.timelineSnapGuideEl.classList.remove('hidden');
            this.timelineSnapGuideEl.style.left = `${48 + sec * zoom}px`;
          }
        };

        const startResize = (edge: 'left' | 'right', downEv: PointerEvent) => {
          downEv.stopPropagation();
          downEv.preventDefault();
          this.timelineSelectedKey = key;
          const origBegin = sb;
          const origEnd = se;
          const startX = downEv.clientX;
          const minDur = this.settings.syncMinWordDurMs / 1000;
          const anchors = getSnapAnchors(key);

          // Rolling edit neighbor check (within 25ms shared boundary)
          const prevEntry = flatIdx > 0 ? flatSpans[flatIdx - 1] : null;
          const nextEntry = flatIdx < flatSpans.length - 1 ? flatSpans[flatIdx + 1] : null;
          const prevSp = prevEntry ? prevEntry.word.spans[prevEntry.sIdx] : null;
          const nextSp = nextEntry ? nextEntry.word.spans[nextEntry.sIdx] : null;
          const rollPrev =
            edge === 'left' &&
            this.timelineRollingEdit &&
            !downEv.altKey &&
            prevSp &&
            Math.abs((parseTTMLTimestamp(prevSp.end) ?? -1) - origBegin) <= 0.03;
          const rollNext =
            edge === 'right' &&
            this.timelineRollingEdit &&
            !downEv.altKey &&
            nextSp &&
            Math.abs((parseTTMLTimestamp(nextSp.begin) ?? -1) - origEnd) <= 0.03;

          const onMove = (mv: PointerEvent) => {
            const dxSec = (mv.clientX - startX) / zoom;
            if (edge === 'left') {
              const raw = Math.min(origEnd - minDur, Math.max(0, origBegin + dxSec));
              const { time, snappedAt } = snapTime(raw, anchors);
              const clamped = Math.min(origEnd - minDur, time);
              sp.begin = formatTTMLTimestamp(clamped);
              if (rollPrev && prevSp) prevSp.end = formatTTMLTimestamp(clamped);
              block.style.left = `${clamped * zoom}px`;
              block.style.width = `${Math.max(10, (origEnd - clamped) * zoom)}px`;
              showSnapLine(snappedAt);
            } else {
              const raw = Math.max(origBegin + minDur, origEnd + dxSec);
              const { time, snappedAt } = snapTime(raw, anchors);
              const clamped = Math.max(origBegin + minDur, time);
              sp.end = formatTTMLTimestamp(clamped);
              if (rollNext && nextSp) nextSp.begin = formatTTMLTimestamp(clamped);
              block.style.width = `${Math.max(10, (clamped - origBegin) * zoom)}px`;
              showSnapLine(snappedAt);
            }
          };

          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            showSnapLine(null);
            autoFillLineBounds([line]);
            this.host.notifyLinesMutated();
            this.scheduleAutosave();
            this.renderTimelineDock(container, ribbon);
          };

          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        };

        leftHandle.addEventListener('pointerdown', (e) => startResize('left', e));
        rightHandle.addEventListener('pointerdown', (e) => startResize('right', e));

        // Body drag to move block horizontally
        block.addEventListener('pointerdown', (e) => {
          if ((e.target as HTMLElement).classList.contains('timeline-edge-handle')) return;
          e.preventDefault();
          this.timelineSelectedKey = key;
          const origBegin = sb;
          const dur = se - sb;
          const startX = e.clientX;
          let moved = false;
          const anchors = getSnapAnchors(key);

          const onMove = (mv: PointerEvent) => {
            if (!moved && Math.abs(mv.clientX - startX) < 4) return;
            moved = true;
            const raw = Math.max(0, origBegin + (mv.clientX - startX) / zoom);
            const { time, snappedAt } = snapTime(raw, anchors);
            sp.begin = formatTTMLTimestamp(time);
            sp.end = formatTTMLTimestamp(time + dur);
            block.style.left = `${time * zoom}px`;
            showSnapLine(snappedAt);
          };

          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            showSnapLine(null);
            if (moved) {
              autoFillLineBounds([line]);
              this.host.notifyLinesMutated();
              this.scheduleAutosave();
            }
            this.renderTimelineDock(container, ribbon);
          };

          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        // Double-click opens visual Syllable Splitter
        block.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          this.openSyllableSplitModal(line, word, () => this.renderTimelineDock(container, ribbon));
        });

        track.appendChild(block);
      });

      row.append(gutter, track);
      contentWrap.appendChild(row);
    });

    scrollArea.appendChild(contentWrap);
    scrollArea.addEventListener('scroll', () => {
      if (this.timelineRulerInner) {
        this.timelineRulerInner.style.transform = `translate3d(${-scrollArea.scrollLeft}px, 0, 0)`;
      }
    });

    // Ctrl+Wheel cursor-anchored zoom
    scrollArea.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const rect = scrollArea.getBoundingClientRect();
          const cursorX = e.clientX - rect.left - 48;
          const anchorTime = (scrollArea.scrollLeft + cursorX) / this.timelineZoomPxPerSec;
          const factor = e.deltaY < 0 ? 1.15 : 0.87;
          this.timelineZoomPxPerSec = Math.max(30, Math.min(480, Math.round(this.timelineZoomPxPerSec * factor)));
          this.renderTimelineDock(container, ribbon);
          if (this.timelineScrollEl) {
            this.timelineScrollEl.scrollLeft = Math.max(0, anchorTime * this.timelineZoomPxPerSec - cursorX);
          }
        }
      },
      { passive: false },
    );

    container.appendChild(scrollArea);
    scrollArea.scrollLeft = prevScrollLeft;
    scrollArea.scrollTop = prevScrollTop;
    this.updateTimelinePlayhead(this.getCurrentClockTime(), false);
  }

  private updateTimelinePlayhead(posSec: number, playing: boolean): void {
    const x = posSec * this.timelineZoomPxPerSec;
    if (this.timelinePlayheadEl) {
      this.timelinePlayheadEl.style.transform = `translate3d(${48 + x}px, 0, 0)`;
    }
    if (this.timelineRulerCapEl) {
      this.timelineRulerCapEl.style.transform = `translate3d(${x}px, 0, 0)`;
    }
    // Auto-scroll disabled
    // if (playing && this.timelineFollowPlayhead && this.timelineScrollEl) {
    //   const vw = this.timelineScrollEl.clientWidth - 48;
    //   if (x > this.timelineScrollEl.scrollLeft + vw * 0.82 || x < this.timelineScrollEl.scrollLeft) {
    //     this.timelineScrollEl.scrollLeft = Math.max(0, x - vw * 0.25);
    //   }
    // }
  }

  /* -------------------------------------------------------------------
   * 5. BOTTOM AUDIO WAVEFORM + COLLAPSIBLE RESIZABLE SPECTROGRAM DOCK (ttml-tool style)
   * ------------------------------------------------------------------- */
  public initBottomDock(): void {
    const toggleBtn = document.getElementById('btnToggleSpectrogram');
    const drawer = document.getElementById('spectrogramDrawer');
    const chevron = document.getElementById('iconSpectrogramChevron');
    const handle = document.getElementById('spectrogramResizeHandle');

    if (drawer) {
      drawer.style.height = `${this.settings.spectrumHeightPx}px`;
    }

    toggleBtn?.addEventListener('click', () => {
      this.spectrogramOpen = !this.spectrogramOpen;
      drawer?.classList.toggle('hidden', !this.spectrogramOpen);
      toggleBtn.setAttribute('aria-expanded', this.spectrogramOpen ? 'true' : 'false');
      if (chevron) {
        chevron.style.transform = this.spectrogramOpen ? 'rotate(180deg)' : '';
      }
      if (this.spectrogramOpen) {
        this.mountSpectrogramBody();
        this.drawBottomSpectrogram();
      }
    });

    // Vertical ns-resize handle at top of spectrogram drawer
    handle?.addEventListener('pointerdown', (e) => {
      if (!drawer) return;
      e.preventDefault();
      handle.dataset.dragging = 'true';
      const startY = e.clientY;
      const startH = drawer.getBoundingClientRect().height;
      const onMove = (mv: PointerEvent) => {
        const maxH = Math.max(160, window.innerHeight - 220);
        const nextH = Math.max(110, Math.min(maxH, startH + (startY - mv.clientY)));
        drawer.style.height = `${nextH}px`;
        this.settings.spectrumHeightPx = Math.round(nextH);
        this.resizeSpectrogramCanvas();
        this.drawBottomSpectrogram();
      };
      const onUp = () => {
        handle.dataset.dragging = 'false';
        saveComposerSettings(this.settings);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    window.addEventListener('resize', () => {
      this.drawBottomWaveform();
      if (this.spectrogramOpen) {
        this.resizeSpectrogramCanvas();
        this.drawBottomSpectrogram();
      }
    });
  }

  private mountSpectrogramBody(): void {
    const body = document.getElementById('spectrogramBody');
    if (!body) return;
    body.replaceChildren();

    // Left 44px Frequency / Gain Rail (ttml-tool style)
    const leftRail = el('div', 'w-11 shrink-0 border-r border-zinc-800 bg-[#121215] flex flex-col items-center justify-between py-2 text-[9px] font-mono text-zinc-500');
    leftRail.appendChild(el('span', '', '5kHz'));
    leftRail.appendChild(el('span', '', '1kHz'));
    leftRail.appendChild(el('span', '', '80Hz'));

    // Center Ruler + Spectrogram Canvas
    const center = el('div', 'flex-1 min-w-0 flex flex-col relative overflow-hidden bg-[#0e0e10]');
    const rulerCanvas = el('canvas', 'block w-full h-5 shrink-0 border-b border-zinc-800/80 cursor-ew-resize');
    const specCanvas = el('canvas', 'block w-full flex-1 min-h-0 cursor-crosshair');
    this.spectrogramRulerCanvas = rulerCanvas;
    this.spectrogramCanvas = specCanvas;

    const seekAtClientX = (clientX: number) => {
      const rect = specCanvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const t = Math.max(0, this.spectrogramScrollSec + x / this.spectrogramZoomPxPerSec);
      this.host.seekPreview(t);
      this.drawBottomSpectrogram(t);
    };

    const bindScrub = (target: HTMLElement) => {
      target.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        seekAtClientX(e.clientX);
        const onMove = (mv: PointerEvent) => seekAtClientX(mv.clientX);
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    };
    bindScrub(rulerCanvas);

    // Interactive Spectrogram Hit-Testing & Drag/Resize (TTML Tool style)
    type SpecHit =
      | {
          kind: 'span';
          edge: 'left' | 'right' | 'move';
          lineIdx: number;
          wordIdx: number;
          spanIdx: number;
          origBegin: number;
          origEnd: number;
        }
      | {
          kind: 'line';
          edge: 'left' | 'right' | 'move';
          lineIdx: number;
          origBegin: number;
          origEnd: number;
        };

    const hitTestSpectrogram = (clientX: number, clientY: number): SpecHit | null => {
      const rect = specCanvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const H = rect.height;
      const zoom = this.spectrogramZoomPxPerSec;
      const startSec = this.spectrogramScrollSec;
      const lines = this.host.getLines();

      // Word / Syllable lane (bottom 28px)
      if (y >= H - 28 && y <= H - 2) {
        for (let li = 0; li < lines.length; li++) {
          const line = lines[li]!;
          for (let wi = 0; wi < line.words.length; wi++) {
            const w = line.words[wi]!;
            for (let si = 0; si < w.spans.length; si++) {
              const sp = w.spans[si]!;
              const sb = parseTTMLTimestamp(sp.begin);
              const se = parseTTMLTimestamp(sp.end);
              if (sb == null || se == null) continue;
              const x1 = (sb - startSec) * zoom;
              const x2 = Math.max(x1 + 6, (se - startSec) * zoom);
              if (x >= x1 - 4 && x <= x2 + 4) {
                const handle = Math.min(7, (x2 - x1) * 0.3);
                const edge: 'left' | 'right' | 'move' =
                  x <= x1 + handle ? 'left' : x >= x2 - handle ? 'right' : 'move';
                return { kind: 'span', edge, lineIdx: li, wordIdx: wi, spanIdx: si, origBegin: sb, origEnd: se };
              }
            }
          }
        }
      }

      // Line lane (H - 50 .. H - 30)
      if (y >= H - 50 && y < H - 28) {
        for (let li = 0; li < lines.length; li++) {
          const line = lines[li]!;
          if (line.beginSec == null || line.endSec == null) continue;
          const x1 = (line.beginSec - startSec) * zoom;
          const x2 = Math.max(x1 + 8, (line.endSec - startSec) * zoom);
          if (x >= x1 - 4 && x <= x2 + 4) {
            const handle = Math.min(8, (x2 - x1) * 0.25);
            const edge: 'left' | 'right' | 'move' =
              x <= x1 + handle ? 'left' : x >= x2 - handle ? 'right' : 'move';
            return { kind: 'line', edge, lineIdx: li, origBegin: line.beginSec, origEnd: line.endSec };
          }
        }
      }
      return null;
    };

    specCanvas.addEventListener('pointermove', (e) => {
      if (e.buttons !== 0) return;
      const hit = hitTestSpectrogram(e.clientX, e.clientY);
      if (!hit) {
        specCanvas.style.cursor = 'crosshair';
      } else if (hit.edge === 'left' || hit.edge === 'right') {
        specCanvas.style.cursor = 'ew-resize';
      } else {
        specCanvas.style.cursor = 'grab';
      }
    });

    specCanvas.addEventListener('dblclick', (e) => {
      const hit = hitTestSpectrogram(e.clientX, e.clientY);
      if (hit && this.audio.hasBuffer) {
        this.audio.auditionSlice(hit.origBegin, hit.origEnd);
      }
    });

    specCanvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const hit = hitTestSpectrogram(e.clientX, e.clientY);
      if (!hit) {
        seekAtClientX(e.clientX);
        const onMove = (mv: PointerEvent) => seekAtClientX(mv.clientX);
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        return;
      }

      const startClientX = e.clientX;
      const zoom = this.spectrogramZoomPxPerSec;
      const lines = this.host.getLines();
      const line = lines[hit.lineIdx];
      if (!line) return;

      // Snapshot original span timestamps when moving a whole line
      const origLineSpans =
        hit.kind === 'line'
          ? line.words.map((w) =>
              w.spans.map((sp) => ({
                b: parseTTMLTimestamp(sp.begin),
                e: parseTTMLTimestamp(sp.end),
              })),
            )
          : null;

      specCanvas.style.cursor = hit.edge === 'move' ? 'grabbing' : 'ew-resize';
      const minDur = Math.max(0.03, (this.settings.syncMinWordDurMs || 50) / 1000);

      const onMove = (mv: PointerEvent) => {
        const dt = (mv.clientX - startClientX) / zoom;
        if (hit.kind === 'span') {
          const sp = line.words[hit.wordIdx]?.spans[hit.spanIdx];
          if (!sp) return;
          if (hit.edge === 'left') {
            const nb = Math.max(0, Math.min(hit.origEnd - minDur, hit.origBegin + dt));
            sp.begin = formatTTMLTimestamp(nb);
            this.specDragGuideSec = nb;
          } else if (hit.edge === 'right') {
            const ne = Math.max(hit.origBegin + minDur, hit.origEnd + dt);
            sp.end = formatTTMLTimestamp(ne);
            this.specDragGuideSec = ne;
          } else {
            const dur = hit.origEnd - hit.origBegin;
            const nb = Math.max(0, hit.origBegin + dt);
            sp.begin = formatTTMLTimestamp(nb);
            sp.end = formatTTMLTimestamp(nb + dur);
            this.specDragGuideSec = nb;
          }
          autoFillLineBounds([line]);
        } else if (hit.kind === 'line') {
          if (hit.edge === 'left') {
            const nb = Math.max(0, Math.min(hit.origEnd - minDur, hit.origBegin + dt));
            line.beginSec = nb;
            line.begin = formatTTMLTimestamp(nb);
            this.specDragGuideSec = nb;
          } else if (hit.edge === 'right') {
            const ne = Math.max(hit.origBegin + minDur, hit.origEnd + dt);
            line.endSec = ne;
            line.end = formatTTMLTimestamp(ne);
            this.specDragGuideSec = ne;
          } else if (origLineSpans) {
            const clampedDt = Math.max(-hit.origBegin, dt);
            line.beginSec = hit.origBegin + clampedDt;
            line.endSec = hit.origEnd + clampedDt;
            line.begin = formatTTMLTimestamp(line.beginSec);
            line.end = formatTTMLTimestamp(line.endSec);
            line.words.forEach((w, wi) => {
              w.spans.forEach((sp, si) => {
                const orig = origLineSpans[wi]?.[si];
                if (orig?.b != null) sp.begin = formatTTMLTimestamp(Math.max(0, orig.b + clampedDt));
                if (orig?.e != null) sp.end = formatTTMLTimestamp(Math.max(0, orig.e + clampedDt));
              });
            });
            this.specDragGuideSec = line.beginSec;
          }
        }
        this.drawBottomSpectrogram();
      };

      const onUp = () => {
        this.specDragGuideSec = null;
        specCanvas.style.cursor = 'crosshair';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        this.host.notifyLinesMutated();
        this.drawBottomSpectrogram();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    center.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          const rect = specCanvas.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const anchor = this.spectrogramScrollSec + cx / this.spectrogramZoomPxPerSec;
          const factor = e.deltaY < 0 ? 1.15 : 0.87;
          this.spectrogramZoomPxPerSec = Math.max(25, Math.min(420, this.spectrogramZoomPxPerSec * factor));
          this.spectrogramScrollSec = Math.max(0, anchor - cx / this.spectrogramZoomPxPerSec);
        } else {
          this.spectrogramScrollSec = Math.max(
            0,
            this.spectrogramScrollSec + (e.deltaX + e.deltaY) / this.spectrogramZoomPxPerSec,
          );
        }
        this.drawBottomSpectrogram();
      },
      { passive: false },
    );

    center.append(rulerCanvas, specCanvas);

    // Right 44px Controls Rail (Palette, Follow, Gain)
    const rightRail = el('div', 'w-11 shrink-0 border-l border-zinc-800 bg-[#121215] flex flex-col items-center justify-center gap-1.5 py-2');
    const palBtn = btn(this.settings.spectrumPalette.slice(0, 3).toUpperCase(), 'w-8 h-7 rounded bg-zinc-800 hover:bg-zinc-700 text-[9px] font-mono text-zinc-200', () => {
      const order: Array<'magma' | 'silver' | 'viridis'> = ['magma', 'silver', 'viridis'];
      this.settings.spectrumPalette = order[(order.indexOf(this.settings.spectrumPalette) + 1) % order.length]!;
      saveComposerSettings(this.settings);
      palBtn.textContent = this.settings.spectrumPalette.slice(0, 3).toUpperCase();
      this.drawBottomSpectrogram();
    });
    palBtn.title = 'Cycle spectrogram color palette';

    const folBtn = btn('F', `w-8 h-7 rounded text-[10px] font-mono ${this.spectrogramFollow ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'bg-zinc-800 text-zinc-400'}`, () => {
      this.spectrogramFollow = !this.spectrogramFollow;
      folBtn.className = `w-8 h-7 rounded text-[10px] font-mono ${this.spectrogramFollow ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'bg-zinc-800 text-zinc-400'}`;
    });
    folBtn.title = 'Follow playhead';

    const gainLabel = el('span', 'text-[9px] font-mono text-zinc-400 tabular-nums leading-none');
    gainLabel.textContent = `${this.settings.spectrumGain.toFixed(1)}x`;
    const gainSlider = document.createElement('input');
    gainSlider.type = 'range';
    gainSlider.min = '0.25';
    gainSlider.max = '4.0';
    gainSlider.step = '0.05';
    gainSlider.value = String(this.settings.spectrumGain);
    gainSlider.title = 'Spectrogram Gain';
    gainSlider.setAttribute('aria-label', 'Spectrogram Gain');
    gainSlider.className = 'w-14 h-3 accent-amber-500 cursor-pointer -rotate-90 my-5';
    gainSlider.addEventListener('input', () => {
      const val = Number.parseFloat(gainSlider.value);
      if (!Number.isFinite(val)) return;
      this.settings.spectrumGain = val;
      gainLabel.textContent = `${val.toFixed(1)}x`;
      saveComposerSettings(this.settings);
      this.drawBottomSpectrogram();
    });

    rightRail.append(palBtn, folBtn, gainSlider, gainLabel);
    body.append(leftRail, center, rightRail);
    this.resizeSpectrogramCanvas();
  }

  private resizeSpectrogramCanvas(): void {
    if (this.spectrogramCanvas) {
      const r = this.spectrogramCanvas.getBoundingClientRect();
      this.spectrogramCanvas.width = Math.max(320, Math.floor(r.width));
      this.spectrogramCanvas.height = Math.max(80, Math.floor(r.height));
    }
    if (this.spectrogramRulerCanvas) {
      const r = this.spectrogramRulerCanvas.getBoundingClientRect();
      this.spectrogramRulerCanvas.width = Math.max(320, Math.floor(r.width));
      this.spectrogramRulerCanvas.height = 20;
    }
  }

  public drawBottomWaveform(posSec = this.getCurrentClockTime(), durSec = this.getTrackDuration()): void {
    const canvas = document.getElementById('bottomWaveformCanvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10) return;
    if (canvas.width !== Math.floor(rect.width) || canvas.height !== Math.floor(rect.height)) {
      canvas.width = Math.floor(rect.width);
      canvas.height = Math.floor(rect.height);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const progress = durSec > 0 ? Math.max(0, Math.min(1, posSec / durSec)) : 0;
    const progX = progress * W;
    const isDark = document.documentElement.classList.contains('dark');

    if (this.peaks && this.peaks.peaks.length > 0) {
      const bars = Math.max(24, Math.floor(W / 3));
      const step = this.peaks.peaks.length / bars;
      const mid = H / 2;
      for (let i = 0; i < bars; i++) {
        const amp = this.peaks.peaks[Math.floor(i * step)] ?? 0;
        const barH = Math.max(2, amp * (H - 6));
        const x = i * 3;
        ctx.fillStyle =
          x <= progX
            ? isDark
              ? '#fafafa'
              : '#18181b'
            : isDark
              ? 'rgba(161,161,170,0.35)'
              : 'rgba(82,82,91,0.3)';
        ctx.fillRect(x, mid - barH / 2, 2, barH);
      }
    } else {
      // Clean flat track progress bar when no audio file is decoded yet
      ctx.fillStyle = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(24,24,27,0.12)';
      ctx.fillRect(0, H / 2 - 2, W, 4);
      ctx.fillStyle = isDark ? '#fafafa' : '#18181b';
      ctx.fillRect(0, H / 2 - 2, progX, 4);
    }
  }

  public drawBottomSpectrogram(posSec = this.getCurrentClockTime()): void {
    if (!this.spectrogramOpen || !this.spectrogramCanvas) return;
    const canvas = this.spectrogramCanvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const zoom = this.spectrogramZoomPxPerSec;
    const startSec = this.spectrogramScrollSec;
    const endSec = startSec + W / zoom;

    // Draw Ruler
    if (this.spectrogramRulerCanvas) {
      const rCtx = this.spectrogramRulerCanvas.getContext('2d');
      if (rCtx) {
        rCtx.fillStyle = '#141418';
        rCtx.fillRect(0, 0, W, 20);
        rCtx.font = '10px monospace';
        const step = zoom >= 120 ? 1 : 2;
        for (let s = Math.floor(startSec / step) * step; s <= Math.ceil(endSec); s += step) {
          const x = (s - startSec) * zoom;
          rCtx.fillStyle = 'rgba(255,255,255,0.12)';
          rCtx.fillRect(x, 0, 1, 20);
          rCtx.fillStyle = '#a1a1aa';
          rCtx.fillText(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, x + 3, 13);
        }
      }
    }

    ctx.fillStyle = '#0e0e10';
    ctx.fillRect(0, 0, W, H);

    // 1. High-Resolution 1024-point Radix-2 FFT STFT Spectrogram (TTML Tool / Inferno style)
    const specImg = this.audio.hasBuffer
      ? this.audio.renderSpectrogramViewport(
          startSec,
          endSec,
          W,
          H,
          this.settings.spectrumPalette,
          this.settings.spectrumGain,
        )
      : null;

    if (specImg) {
      ctx.putImageData(specImg, 0, 0);
    } else {
      ctx.fillStyle = '#0e0e10';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#71717a';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Load an audio file (.mp3, .m4a, .flac, .wav, .ogg) from the bottom bar to view STFT spectrogram', W / 2, H / 2);
      ctx.textAlign = 'start';
    }

    // 2. High-Contrast Interactive Line + Word Lanes & Onset Guides (TTML Tool style)
    const lines = this.host.getLines();

    // Subtle full-height vertical onset guides for words in view
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    for (const line of lines) {
      for (const w of line.words) {
        for (const sp of w.spans) {
          const sb = parseTTMLTimestamp(sp.begin);
          if (sb == null || sb < startSec || sb > endSec) continue;
          const gx = Math.round((sb - startSec) * zoom) + 0.5;
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, H - 52);
          ctx.stroke();
        }
      }
    }

    // Dark opaque scrim behind the bottom 52px lyric lanes for 14:1 text contrast over bright bass
    const laneTop = H - 52;
    ctx.fillStyle = 'rgba(9, 9, 13, 0.90)';
    ctx.fillRect(0, laneTop, W, 52);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(0, laneTop, W, 1);

    // 2a. Line Lane (H - 50 .. H - 31)
    for (const line of lines) {
      if (line.beginSec == null || line.endSec == null || line.endSec < startSec || line.beginSec > endSec) {
        continue;
      }
      const lx = (line.beginSec - startSec) * zoom;
      const lw = Math.max(8, (line.endSec - line.beginSec) * zoom);
      ctx.fillStyle = 'rgba(28, 28, 34, 0.96)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1;
      ctx.fillRect(lx, H - 49, lw, 18);
      ctx.strokeRect(lx + 0.5, H - 48.5, Math.max(1, lw - 1), 17);
      // Amber left/right drag handles
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(lx, H - 49, 2.5, 18);
      ctx.fillRect(lx + lw - 2.5, H - 49, 2.5, 18);

      if (lw > 28) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(lx + 4, H - 49, lw - 8, 18);
        ctx.clip();
        ctx.fillStyle = '#fef3c7';
        ctx.font = '600 10px Inter, "IBM Plex Sans Arabic", sans-serif';
        ctx.fillText(`${line.key}  ${line.plainText}`, lx + 5, H - 36);
        ctx.restore();
      }
    }

    // 2b. Word / Syllable Lane (H - 28 .. H - 3)
    for (const line of lines) {
      for (const w of line.words) {
        for (const sp of w.spans) {
          const sb = parseTTMLTimestamp(sp.begin);
          const se = parseTTMLTimestamp(sp.end);
          if (sb == null || se == null || se < startSec || sb > endSec) continue;
          const wx = (sb - startSec) * zoom;
          const ww = Math.max(6, (se - sb) * zoom);
          const isBg = Boolean(sp.isBg || w.isBg);

          ctx.fillStyle = isBg ? 'rgba(46, 20, 68, 0.96)' : 'rgba(13, 36, 32, 0.96)';
          ctx.strokeStyle = isBg ? '#c084fc' : '#34d399';
          ctx.lineWidth = 1.2;
          ctx.fillRect(wx, H - 27, ww, 23);
          ctx.strokeRect(wx + 0.5, H - 26.5, Math.max(1, ww - 1), 22);

          // Crisp left/right resize handles
          ctx.fillStyle = isBg ? '#d8b4fe' : '#6ee7b7';
          ctx.fillRect(wx, H - 27, 2.5, 23);
          ctx.fillRect(wx + ww - 2.5, H - 27, 2.5, 23);

          if (ww > 18) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(wx + 4, H - 27, ww - 8, 23);
            ctx.clip();
            ctx.fillStyle = '#ffffff';
            ctx.font = '600 11px Inter, "IBM Plex Sans Arabic", sans-serif';
            const txt = this.syncByRomanization ? w.latin || sp.arabic : sp.arabic;
            ctx.fillText(txt, wx + 5, H - 11);
            ctx.restore();
          }
        }
      }
    }

    // 2c. Active Drag Alignment Guide + Live Timestamp Readout
    if (this.specDragGuideSec != null && this.specDragGuideSec >= startSec && this.specDragGuideSec <= endSec) {
      const dx = (this.specDragGuideSec - startSec) * zoom;
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(dx, 0, 2, H);
      const label = formatClockMs(this.specDragGuideSec);
      ctx.fillStyle = 'rgba(24, 24, 27, 0.95)';
      ctx.fillRect(dx + 4, 4, 64, 18);
      ctx.fillStyle = '#fbbf24';
      ctx.font = '600 10px monospace';
      ctx.fillText(label, dx + 8, 16);
    }

    // 3. Playhead
    if (posSec >= startSec && posSec <= endSec) {
      const px = (posSec - startSec) * zoom;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px, 0, 2, H);
    }
  }

  public openTrashModal(container: HTMLElement | null, ribbon: HTMLElement | null): void {
    const overlay = el('div', 'fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4');
    const card = el('div', 'w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden');
    const header = el('div', 'px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    header.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', `Deleted-Line Trash Bin (${this.deletedLinesTrash.length})`));
    const closeBtn = btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg text-xs', () => overlay.remove());
    header.appendChild(closeBtn);

    const body = el('div', 'p-4 max-h-[340px] overflow-y-auto space-y-2');
    if (this.deletedLinesTrash.length === 0) {
      body.appendChild(el('p', 'text-xs text-zinc-500 text-center py-6', 'Trash is empty.'));
    } else {
      this.deletedLinesTrash.forEach((entry, tIdx) => {
        const row = el('div', 'flex items-center justify-between gap-3 p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50');
        const info = el('div', 'min-w-0 flex-1');
        const txt = entry.line.plainText || entry.line.words.map((w) => w.arabic).join(' ') || '(empty line)';
        info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate', txt));
        info.appendChild(
          el(
            'div',
            'text-[10px] font-mono text-zinc-500',
            `Was line #${entry.originalIndex + 1} · ${entry.line.begin || '--:--'} → ${entry.line.end || '--:--'}`,
          ),
        );
        const restoreBtn = btn('Restore', 'studio-btn-primary px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0', () => {
          const lines = this.host.getLines();
          const insertAt = Math.max(0, Math.min(lines.length, entry.originalIndex));
          lines.splice(insertAt, 0, structuredClone(entry.line));
          lines.forEach((l, k) => {
            l.index = k;
            l.key = `L${k + 1}`;
          });
          this.deletedLinesTrash.splice(tIdx, 1);
          this.editSelectedLineIdx = insertAt;
          this.editSelectedLineIndices = new Set([insertAt]);
          this.host.notifyLinesMutated();
          overlay.remove();
          this.renderEditMode(container, ribbon);
          this.host.showToast('Restored deleted line');
        });
        row.append(info, restoreBtn);
        body.appendChild(row);
      });
    }

    const footer = el('div', 'px-4 py-2.5 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    const clearBtn = btn('Empty Trash', 'studio-btn-secondary px-3 py-1 rounded-md text-xs font-medium text-rose-600 dark:text-rose-400', () => {
      this.deletedLinesTrash = [];
      overlay.remove();
      this.renderEditMode(container, ribbon);
    });
    clearBtn.disabled = this.deletedLinesTrash.length === 0;
    footer.append(clearBtn, btn('Close', 'studio-btn-secondary px-3 py-1 rounded-md text-xs font-medium', () => overlay.remove()));

    card.append(header, body, footer);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  public openSnapshotsModal(container: HTMLElement | null, ribbon: HTMLElement | null): void {
    const overlay = el('div', 'fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4');
    const card = el('div', 'w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden');
    const header = el('div', 'px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    header.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', `Local Snapshots (${this.snapshots.length})`));
    header.appendChild(btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg text-xs', () => overlay.remove()));

    const createBar = el('div', 'p-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2');
    const labelInp = el('input', 'studio-input flex-1 rounded-md px-2.5 py-1 text-xs');
    labelInp.placeholder = 'Checkpoint name (e.g. Before Chorus Re-time)';
    const saveBtn = btn('Save Checkpoint', 'studio-btn-primary px-3 py-1 rounded-md text-xs font-semibold shrink-0', () => {
      const lines = this.host.getLines();
      this.snapshots.unshift({
        id: `snap_${Date.now()}`,
        label: labelInp.value.trim() || `Checkpoint #${this.snapshots.length + 1}`,
        createdAt: Date.now(),
        lines: structuredClone(lines),
      });
      if (this.snapshots.length > 25) this.snapshots.length = 25;
      overlay.remove();
      this.renderEditMode(container, ribbon);
      this.openSnapshotsModal(container, ribbon);
    });
    createBar.append(labelInp, saveBtn);

    const body = el('div', 'p-4 max-h-[300px] overflow-y-auto space-y-2');
    if (this.snapshots.length === 0) {
      body.appendChild(el('p', 'text-xs text-zinc-500 text-center py-6', 'No snapshots saved yet.'));
    } else {
      this.snapshots.forEach((snap) => {
        const row = el('div', 'flex items-center justify-between gap-3 p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50');
        const info = el('div', 'min-w-0 flex-1');
        info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate', snap.label));
        info.appendChild(
          el(
            'div',
            'text-[10px] font-mono text-zinc-500',
            `${new Date(snap.createdAt).toLocaleTimeString()} · ${snap.lines.length} lines`,
          ),
        );
        const restoreBtn = btn('Restore', 'studio-btn-secondary px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0', () => {
          const lines = this.host.getLines();
          lines.splice(0, lines.length, ...structuredClone(snap.lines));
          this.host.notifyLinesMutated();
          overlay.remove();
          this.renderEditMode(container, ribbon);
          this.host.showToast(`Restored "${snap.label}"`);
        });
        row.append(info, restoreBtn);
        body.appendChild(row);
      });
    }

    card.append(header, createBar, body);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  public openBatchQueueModal(): void {
    const saveQueue = () => {
      try {
        localStorage.setItem('lyricsflow.batchQueue.v1', JSON.stringify(this.batchQueue));
      } catch {}
    };
    const overlay = el('div', 'fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4');
    const card = el('div', 'w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden');
    const header = el('div', 'px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    const doneCount = this.batchQueue.filter((t) => t.status === 'Done').length;
    header.appendChild(el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', `Batch TTML Queue (${doneCount}/${this.batchQueue.length} Done)`));
    header.appendChild(btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg text-xs', () => overlay.remove()));

    const addBar = el('div', 'p-3 border-b border-zinc-200 dark:border-zinc-800 space-y-2');
    const pasteArea = el('textarea', 'studio-input w-full rounded-md px-2.5 py-1.5 text-xs font-mono h-16 resize-none');
    pasteArea.placeholder = 'Paste track list (one per line: "Artist - Title" or "Title")';
    const addBtn = btn('Add Tracks to Queue', 'studio-btn-primary px-3 py-1 rounded-md text-xs font-semibold', () => {
      const rawLines = pasteArea.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      rawLines.forEach((raw) => {
        const parts = raw.split(/\s+-\s+/);
        const artist = parts.length > 1 ? parts[0]!.trim() : '';
        const title = parts.length > 1 ? parts.slice(1).join(' - ').trim() : raw;
        this.batchQueue.push({
          id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          artist,
          trackNumber: String(this.batchQueue.length + 1).padStart(2, '0'),
          status: 'Pending',
        });
      });
      saveQueue();
      overlay.remove();
      this.openBatchQueueModal();
    });
    addBar.append(pasteArea, addBtn);

    const body = el('div', 'p-4 max-h-[300px] overflow-y-auto space-y-2');
    if (this.batchQueue.length === 0) {
      body.appendChild(el('p', 'text-xs text-zinc-500 text-center py-6', 'No tracks in queue yet.'));
    } else {
      this.batchQueue.forEach((item, idx) => {
        const row = el('div', 'flex items-center justify-between gap-2 p-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50');
        const info = el('div', 'min-w-0 flex-1');
        info.appendChild(el('div', 'text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate', `${item.trackNumber}. ${item.artist ? `${item.artist} — ` : ''}${item.title}`));
        const statusSel = el('select', 'studio-input rounded px-1.5 py-0.5 text-[11px]');
        (['Pending', 'In Progress', 'Timed', 'Romanized', 'Done'] as const).forEach((st) => {
          const opt = document.createElement('option');
          opt.value = st;
          opt.textContent = st;
          if (item.status === st) opt.selected = true;
          statusSel.appendChild(opt);
        });
        statusSel.addEventListener('change', () => {
          item.status = statusSel.value as typeof item.status;
          saveQueue();
        });
        const delBtn = btn('✕', 'studio-btn-ghost w-6 h-6 rounded text-[11px] text-rose-500', () => {
          this.batchQueue.splice(idx, 1);
          saveQueue();
          overlay.remove();
          this.openBatchQueueModal();
        });
        row.append(info, statusSel, delBtn);
        body.appendChild(row);
      });
    }

    card.append(header, addBar, body);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  public getSessionStats(): { elapsedMin: number; wordsTimed: number; wpm: number } {
    const elapsedMin = Math.max(1 / 60, (Date.now() - this.sessionStartMs) / 60000);
    return {
      elapsedMin: Math.floor(elapsedMin),
      wordsTimed: this.sessionWordsTimed,
      wpm: Math.round(this.sessionWordsTimed / elapsedMin),
    };
  }

  public setUiLocale(locale: 'en' | 'ar' | 'ja' | 'ko' | 'es'): void {
    this.uiLocale = locale;
    try {
      localStorage.setItem('lyricsflow.uiLocale.v1', locale);
    } catch {}
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const labels: Record<typeof locale, string> = {
      en: 'Interface language: English',
      ar: 'لغة الواجهة: العربية (RTL)',
      ja: '表示言語: 日本語',
      ko: '인터페이스 언어: 한국어',
      es: 'Idioma de la interfaz: Español',
    };
    this.host.showToast(labels[locale]);
  }

  public openPreferencesModal(container: HTMLElement | null = null, ribbon: HTMLElement | null = null): void {
    const sections = [
      { id: 'general', label: 'General' },
      { id: 'appearance', label: 'Appearance & Fonts' },
      { id: 'syncing', label: 'Syncing' },
      { id: 'audio', label: 'Audio & spectrogram' },
      { id: 'backup', label: 'Backup' },
      { id: 'shortcuts', label: 'Shortcuts' },
      { id: 'changelog', label: 'Changelog' },
      { id: 'about', label: 'About' },
    ] as const;
    let activeTab: (typeof sections)[number]['id'] = 'general';
    let searchQuery = '';

    const overlay = el('div', 'fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4');
    const modal = el('div', 'w-full max-w-4xl h-[560px] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121215] shadow-2xl flex overflow-hidden');

    // Left Sidebar
    const sidebar = el('div', 'w-56 shrink-0 border-r border-zinc-200 dark:border-zinc-800/80 bg-zinc-50 dark:bg-[#0e0e11] p-3 flex flex-col gap-2');
    sidebar.appendChild(el('div', 'px-2 pt-1 pb-1 text-sm font-semibold text-zinc-900 dark:text-zinc-100', 'Preferences'));
    const searchInp = el('input', 'studio-input w-full rounded-lg px-2.5 py-1.5 text-xs mb-1');
    searchInp.placeholder = 'Search settings';
    sidebar.appendChild(searchInp);

    const navList = el('div', 'flex-1 overflow-y-auto space-y-0.5');
    sidebar.appendChild(navList);

    // Right Content
    const main = el('div', 'flex-1 flex flex-col min-w-0');
    const topBar = el('div', 'px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between');
    const heading = el('h2', 'text-lg font-semibold text-zinc-900 dark:text-zinc-100', 'General');
    topBar.append(heading, btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg text-xs', () => overlay.remove()));
    const content = el('div', 'flex-1 overflow-y-auto p-6 space-y-3');
    main.append(topBar, content);

    const makeCard = (title: string, desc: string, control: HTMLElement) => {
      const card = el('div', 'flex items-center justify-between gap-4 p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-zinc-50/50 dark:bg-zinc-900/40');
      const info = el('div', 'min-w-0 flex-1');
      info.appendChild(el('div', 'text-xs font-semibold text-zinc-900 dark:text-zinc-100', title));
      info.appendChild(el('div', 'text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5', desc));
      card.append(info, control);
      return card;
    };

    const renderContent = () => {
      content.replaceChildren();
      const q = searchQuery.trim().toLowerCase();
      const tabObj = sections.find((s) => s.id === activeTab)!;
      heading.textContent = q ? `Search: "${searchQuery}"` : tabObj.label;

      const addIfMatch = (title: string, desc: string, control: HTMLElement, tab: typeof activeTab) => {
        if (q) {
          if (!title.toLowerCase().includes(q) && !desc.toLowerCase().includes(q)) return;
        } else if (activeTab !== tab) {
          return;
        }
        content.appendChild(makeCard(title, desc, control));
      };

      // Appearance & Fonts
      const densitySel = el('select', 'studio-input rounded-md px-2 py-1 text-xs') as HTMLSelectElement;
      (['compact', 'comfortable', 'spacious'] as UIDensity[]).forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d;
        opt.textContent = d;
        if (document.documentElement.dataset.density === d) opt.selected = true;
        densitySel.appendChild(opt);
      });
      densitySel.addEventListener('change', () => setDensity(densitySel.value as UIDensity));
      addIfMatch('UI Density', 'Adjust spacing across the lyrics editor.', densitySel, 'appearance');

      const accentInp = el('input', 'w-9 h-7 rounded cursor-pointer border-0 bg-transparent') as HTMLInputElement;
      accentInp.type = 'color';
      accentInp.value = '#b45309';
      accentInp.addEventListener('input', () => setAccentColor(accentInp.value));
      addIfMatch('Accent Color', 'Customize primary highlight color.', accentInp, 'appearance');

      const themeSel = el('select', 'studio-input rounded-md px-2 py-1 text-xs') as HTMLSelectElement;
      (['apple-dark', 'light', 'neon', 'minimal', 'retro'] as RendererThemeId[]).forEach((t) => {
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = t;
        themeSel.appendChild(opt);
      });
      themeSel.addEventListener('change', () => {
        const host = document.getElementById('yourlyricsHost');
        if (host) applyRendererTheme(host, themeSel.value as RendererThemeId);
      });
      addIfMatch('Renderer Theme', 'Choose live lyrics preview theme.', themeSel, 'appearance');

      const fontInp = el('input', 'text-xs') as HTMLInputElement;
      fontInp.type = 'file';
      fontInp.accept = '.woff2,.ttf,.otf';
      fontInp.addEventListener('change', async () => {
        const file = fontInp.files?.[0];
        if (!file) return;
        const family = await loadCustomFont(file);
        const host = document.getElementById('yourlyricsHost');
        if (host) host.style.fontFamily = `"${family}", sans-serif`;
      });
      addIfMatch('Custom Font Upload', 'Load a local .woff2 / .ttf font for preview.', fontInp, 'appearance');

      // General
      const langSel = el('select', 'studio-input rounded-md px-2 py-1 text-xs');
      (
        [
          ['en', 'English'],
          ['ar', 'العربية (RTL)'],
          ['ja', '日本語'],
          ['ko', '한국어'],
          ['es', 'Español'],
        ] as const
      ).forEach(([val, lbl]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = lbl;
        if (this.uiLocale === val) opt.selected = true;
        langSel.appendChild(opt);
      });
      langSel.addEventListener('change', () => {
        this.setUiLocale(langSel.value as typeof this.uiLocale);
      });
      addIfMatch('Interface language', 'Select the language for the interface (supports RTL for Arabic).', langSel, 'general');

      addIfMatch(
        'Glossary Mode',
        'Show plain-language explanations when hovering TTML badges.',
        btn(this.glossaryMode ? 'Enabled' : 'Disabled', this.glossaryMode ? 'studio-btn-primary px-3 py-1 rounded-md text-xs' : 'studio-btn-secondary px-3 py-1 rounded-md text-xs', () => {
          this.glossaryMode = !this.glossaryMode;
          renderContent();
          if (container) this.renderEditMode(container, ribbon);
        }),
        'general',
      );

      addIfMatch(
        'Interactive Tour',
        'Walk through importing, manual romanization, and Time/Sync shortcuts.',
        btn('Launch Tour', 'studio-btn-secondary px-3 py-1 rounded-md text-xs', () => {
          overlay.remove();
          this.openOnboardingTour();
        }),
        'general',
      );

      // Syncing
      const minDurInp = el('input', 'studio-input w-20 rounded-md px-2 py-1 text-xs font-mono text-right');
      minDurInp.type = 'number';
      minDurInp.value = String(this.settings.syncMinWordDurMs);
      minDurInp.addEventListener('change', () => {
        const v = Number(minDurInp.value);
        if (Number.isFinite(v) && v >= 20) {
          this.settings.syncMinWordDurMs = v;
          saveComposerSettings(this.settings);
        }
      });
      addIfMatch('Minimum word duration (ms)', 'Shortest allowed duration when tapping or holding a word.', minDurInp, 'syncing');

      const prerollInp = el('input', 'studio-input w-20 rounded-md px-2 py-1 text-xs font-mono text-right');
      prerollInp.type = 'number';
      prerollInp.step = '0.1';
      prerollInp.value = String(this.settings.syncRedoPrerollSec);
      prerollInp.addEventListener('change', () => {
        const v = Number(prerollInp.value);
        if (Number.isFinite(v) && v >= 0) {
          this.settings.syncRedoPrerollSec = v;
          saveComposerSettings(this.settings);
        }
      });
      addIfMatch('Redo preroll (sec)', 'Seconds to rewind before the target word when Alt+Clicking.', prerollInp, 'syncing');

      // Audio & spectrogram
      const gainInp = el('input', 'studio-input w-20 rounded-md px-2 py-1 text-xs font-mono text-right');
      gainInp.type = 'number';
      gainInp.step = '0.1';
      gainInp.min = '0.25';
      gainInp.max = '4';
      gainInp.value = String(this.settings.spectrumGain);
      gainInp.addEventListener('change', () => {
        const v = Number(gainInp.value);
        if (Number.isFinite(v) && v >= 0.25 && v <= 4) {
          this.settings.spectrumGain = v;
          saveComposerSettings(this.settings);
          this.drawBottomSpectrogram();
        }
      });
      addIfMatch('Spectrogram gain', 'Brightness multiplier for the bottom spectrogram (0.25x – 4.0x).', gainInp, 'audio');

      // Backup
      addIfMatch(
        'Local Snapshots',
        `${this.snapshots.length} checkpoint(s) saved in this session.`,
        btn('Manage Snapshots', 'studio-btn-secondary px-3 py-1 rounded-md text-xs', () => {
          overlay.remove();
          this.openSnapshotsModal(container, ribbon);
        }),
        'backup',
      );
      addIfMatch(
        'Deleted-Line Trash Bin',
        `${this.deletedLinesTrash.length} deleted line(s) available to restore.`,
        btn('Open Trash', 'studio-btn-secondary px-3 py-1 rounded-md text-xs', () => {
          overlay.remove();
          this.openTrashModal(container, ribbon);
        }),
        'backup',
      );

      // Shortcuts
      if (!q && activeTab === 'shortcuts') {
        const shortcuts = [
          ['F', 'Tap next word / syllable'],
          ['G', 'Hold-to-sing current word'],
          ['H', 'End current word & stop'],
          ['Alt + Click', 'Seek audio to clicked word'],
          ['Ctrl/Cmd + Z / Y', 'Undo / Redo'],
          ['Ctrl/Cmd + C / V / D', 'Copy / Paste / Duplicate selected lines'],
          ['Shift + Click / Drag', 'Select multiple lines'],
        ];
        shortcuts.forEach(([key, desc]) => {
          const kbd = el('kbd', 'px-2 py-1 rounded bg-zinc-200 dark:bg-zinc-800 font-mono text-[11px]', key);
          content.appendChild(makeCard(desc!, 'Keyboard shortcut', kbd));
        });
      }

      // Changelog
      if (!q && activeTab === 'changelog') {
        content.appendChild(
          makeCard(
            'v3.0.0-alpha.1 — Latest',
            'Added Batch TTML Queue, Deleted-Line Trash Bin, Local Snapshots, Filter View, Manual TTML Romanization, and Preferences.',
            el('span', 'px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 text-[11px] font-medium', 'Latest'),
          ),
        );
      }

      // About
      if (!q && activeTab === 'about') {
        content.appendChild(
          makeCard(
            'LyricsFlow TTML Composer',
            '100% client-side TypeScript + Vite + Tailwind CSS studio for word-by-word TTML & Arabic/multilingual romanization.',
            el('span', 'text-xs font-mono text-zinc-500', 'v3.0.0-alpha.1'),
          ),
        );
      }
    };

    const renderNav = () => {
      navList.replaceChildren();
      sections.forEach((sec) => {
        const active = sec.id === activeTab && !searchQuery;
        const item = btn(
          sec.label,
          `w-full text-left px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
            active
              ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/40 dark:hover:bg-zinc-800/40'
          }`,
          () => {
            activeTab = sec.id;
            searchQuery = '';
            searchInp.value = '';
            renderNav();
            renderContent();
          },
        );
        navList.appendChild(item);
      });
    };

    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value;
      renderNav();
      renderContent();
    });

    renderNav();
    renderContent();

    modal.append(sidebar, main);
    overlay.appendChild(modal);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  public openOnboardingTour(): void {
    const steps = [
      {
        title: '1. Import or Paste TTML',
        body: 'Drop a .ttml, .lrc, or .srt file, or paste lyrics directly. Imported TTML keeps its original text without forced romanization.',
      },
      {
        title: '2. Romanize Manually When Ready',
        body: 'Use the Romanize menu to pick your Arabic dialect or script style, and click Reprocess only when you want transliteration applied.',
      },
      {
        title: '3. Precision Time / Sync Mode',
        body: 'Press F to tap each syllable, G to hold-to-sing, and H to end & stop. Click any word to select it without seeking your audio.',
      },
      {
        title: '4. Timeline & Spectrogram',
        body: 'Drag word edges to fine-tune timing, or use Ctrl+Wheel to zoom into the spectrogram.',
      },
      {
        title: '5. Batch Queue & Snapshots',
        body: 'Open Tools ▾ in the Edit ribbon to manage your Batch TTML Queue, save local Snapshots, or recover deleted lines from Trash.',
      },
    ];
    let idx = 0;
    const overlay = el('div', 'fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4');
    const card = el('div', 'w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden');
    const header = el('div', 'px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    const titleEl = el('h3', 'text-sm font-semibold text-zinc-900 dark:text-zinc-100', steps[0]!.title);
    header.append(titleEl, btn('✕', 'studio-btn-ghost w-7 h-7 rounded-lg text-xs', () => overlay.remove()));

    const bodyEl = el('p', 'p-5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300', steps[0]!.body);
    const footer = el('div', 'px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between');
    const stepIndicator = el('span', 'text-[11px] font-mono text-zinc-500', `1 / ${steps.length}`);
    const nextBtn = btn('Next →', 'studio-btn-primary px-3 py-1 rounded-md text-xs font-semibold', () => {
      if (idx + 1 >= steps.length) {
        try {
          localStorage.setItem('lyricsflow.tourDone.v1', '1');
        } catch {}
        overlay.remove();
        return;
      }
      idx++;
      titleEl.textContent = steps[idx]!.title;
      bodyEl.textContent = steps[idx]!.body;
      stepIndicator.textContent = `${idx + 1} / ${steps.length}`;
      if (idx === steps.length - 1) nextBtn.textContent = 'Finish';
    });
    const skipBtn = btn('Skip', 'studio-btn-secondary px-2.5 py-1 rounded-md text-xs font-medium', () => {
      try {
        localStorage.setItem('lyricsflow.tourDone.v1', '1');
      } catch {}
      overlay.remove();
    });
    const actions = el('div', 'flex items-center gap-2');
    actions.append(skipBtn, nextBtn);
    footer.append(stepIndicator, actions);

    card.append(header, bodyEl, footer);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  public copySelectedLine(): boolean {
    const lines = this.host.getLines();
    const indices =
      this.editSelectedLineIndices.size > 0
        ? Array.from(this.editSelectedLineIndices).sort((a, b) => a - b)
        : [this.editSelectedLineIdx];
    const selected = indices.map((i) => lines[i]).filter((l): l is NonNullable<typeof l> => Boolean(l));
    if (selected.length === 0) return false;
    this.lineClipboard = selected.map((l) => structuredClone(l));
    const text = selected.map((l) => l.plainText || l.words.map((w) => w.arabic).join(' ')).join('\n');
    if (text && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    this.host.showToast(selected.length === 1 ? 'Copied line' : `Copied ${selected.length} lines`);
    return true;
  }

  public pasteLine(): boolean {
    if (!this.lineClipboard || this.lineClipboard.length === 0) return false;
    const lines = this.host.getLines();
    const insertAt = Math.min(lines.length, this.editSelectedLineIdx + 1);
    const clones = this.lineClipboard.map((l) => structuredClone(l));
    lines.splice(insertAt, 0, ...clones);
    lines.forEach((l, k) => {
      l.index = k;
      l.key = `L${k + 1}`;
    });
    this.editSelectedLineIdx = insertAt;
    this.editSelectedLineIndices = new Set(clones.map((_, offset) => insertAt + offset));
    this.editSelectedWordIdx = 0;
    this.host.notifyLinesMutated();
    if (this.editContainerRef && this.editRibbonRef) {
      this.renderEditMode(this.editContainerRef, this.editRibbonRef);
    }
    this.host.showToast(clones.length === 1 ? 'Pasted line' : `Pasted ${clones.length} lines`);
    return true;
  }

  public duplicateSelectedLine(): boolean {
    const lines = this.host.getLines();
    const indices =
      this.editSelectedLineIndices.size > 0
        ? Array.from(this.editSelectedLineIndices).sort((a, b) => a - b)
        : [this.editSelectedLineIdx];
    const selected = indices.map((i) => lines[i]).filter((l): l is NonNullable<typeof l> => Boolean(l));
    if (selected.length === 0) return false;
    const insertAt = Math.max(...indices) + 1;
    const clones = selected.map((l) => structuredClone(l));
    lines.splice(insertAt, 0, ...clones);
    lines.forEach((l, k) => {
      l.index = k;
      l.key = `L${k + 1}`;
    });
    this.editSelectedLineIdx = insertAt;
    this.editSelectedLineIndices = new Set(clones.map((_, offset) => insertAt + offset));
    this.editSelectedWordIdx = 0;
    this.host.notifyLinesMutated();
    if (this.editContainerRef && this.editRibbonRef) {
      this.renderEditMode(this.editContainerRef, this.editRibbonRef);
    }
    this.host.showToast(clones.length === 1 ? 'Duplicated line' : `Duplicated ${clones.length} lines`);
    return true;
  }

  public deleteSelectedLine(): boolean {
    const lines = this.host.getLines();
    const indices = (
      this.editSelectedLineIndices.size > 0
        ? Array.from(this.editSelectedLineIndices)
        : [this.editSelectedLineIdx]
    )
      .filter((i) => i >= 0 && i < lines.length)
      .sort((a, b) => b - a);
    if (indices.length === 0) return false;
    for (const i of indices) {
      const removed = lines.splice(i, 1)[0];
      if (removed) {
        this.deletedLinesTrash.unshift({
          line: structuredClone(removed),
          originalIndex: i,
          deletedAt: Date.now(),
        });
        if (this.deletedLinesTrash.length > 50) this.deletedLinesTrash.length = 50;
      }
    }
    lines.forEach((l, k) => {
      l.index = k;
      l.key = `L${k + 1}`;
    });
    this.editSelectedLineIdx = Math.max(0, Math.min(lines.length - 1, indices[indices.length - 1]!));
    this.editSelectedLineIndices = lines.length > 0 ? new Set([this.editSelectedLineIdx]) : new Set();
    this.editSelectedWordIdx = 0;
    this.host.notifyLinesMutated();
    if (this.editContainerRef && this.editRibbonRef) {
      this.renderEditMode(this.editContainerRef, this.editRibbonRef);
    }
    this.host.showToast(indices.length === 1 ? 'Deleted line' : `Deleted ${indices.length} lines`);
    return true;
  }

  public moveLineSelection(delta: number): boolean {
    const lines = this.host.getLines();
    if (lines.length === 0) return false;
    const next = Math.max(0, Math.min(lines.length - 1, this.editSelectedLineIdx + delta));
    if (next === this.editSelectedLineIdx) return false;
    this.editSelectedLineIdx = next;
    this.editSelectedLineIndices = new Set([next]);
    this.editSelectedWordIdx = 0;
    if (this.editContainerRef && this.editRibbonRef) {
      this.renderEditMode(this.editContainerRef, this.editRibbonRef);
    }
    return true;
  }
}
