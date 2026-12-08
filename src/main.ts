/*
 * Nutq — Multi-Language TTML Transliteration Studio
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import './styles/main.css';
import './styles/yourlyrics-embed.css';

import { DIALECTS } from './config/dialects.ts';
import {
  detectLyricsFormat,
  exportToLRC,
  exportToSRT,
  lrcToTTML,
  srtToTTML,
} from './engine/formats.ts';
import {
  detectTrackLanguage,
  getLanguageMeta,
  getXmlLangForLanguage,
  LANGUAGES,
} from './engine/multilang.ts';
import { transliterateLineWords } from './engine/transliterator.ts';
import {
  AGENT_COLORS,
  alignWordToSpans,
  buildOutputTTML,
  parseTTML,
  parseTTMLTimestamp,
  SAMPLE_TTML,
  sanitizeXmlId,
} from './engine/ttml.ts';
import { hasArabic, stripDiacritics } from './engine/utils.ts';
import type {
  AppState,
  LanguageId,
  OutputMode,
  ProcessedLine,
  ProcessedWord,
  ResolvedLanguageId,
  RomanizationStyle,
  TransliterateOptions,
  TTMLAgent,
  TTMLLine,
} from './types.ts';
import { NutqRendererController } from './ui/renderer-bridge.ts';

/* =====================================================================
 * 10. APPLICATION STATE & CONTROLLER
 * ===================================================================== */
const STORAGE_DICT_KEY = 'nutq_custom_dict_v1';
const STORAGE_THEME_KEY = 'nutq_theme_v1';
const MAX_TTML_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DICT_BYTES = 2 * 1024 * 1024;  // 2 MB
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function sanitizeDictRecord(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || FORBIDDEN_KEYS.has(key) || key.length > 200) continue;
    if (typeof v !== 'string') continue;
    const val = v.trim();
    if (!val || val.length > 300) continue;
    out[key] = val;
  }
  return out;
}

function sanitizeFileBase(name: string): string {
  const cleaned = String(name || 'lyrics')
    .replace(/\.(ttml|xml)$/i, '')
    .replace(/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069/\\:*?"<>|]/g, '')
    .trim();
  return cleaned || 'lyrics';
}

function isAudioFile(file: File): boolean {
  return /\.(mp3|m4a|flac|wav|ogg|aac|opus)$/i.test(file.name) || file.type.startsWith('audio/');
}

function setModalOpen(modal: HTMLElement | null, open: boolean): void {
  if (!modal) return;
  modal.dataset.open = open ? 'true' : 'false';
  modal.setAttribute('aria-hidden', open ? 'false' : 'true');
}

interface EditingTarget {
  line: ProcessedLine;
  word: ProcessedWord;
}

const state: Omit<AppState, 'editingWordId'> & { editingTarget: EditingTarget | null } = {
  fileName: 'lyrics.ttml',
  parsed: null,
  agents: [],
  processedLines: [],
  outputXml: '',
  activeTab: 'lyrics',
  dialect: 'khaleeji',
  selectMode: false,
  selectedLines: new Set<number>(),
  resolvedLanguage: 'ar',
  options: {
    language: 'auto',
    nahwVocative: true,
    nahwIdafa: true,
    sunLetters: true,
    gulfJeem: false,
    gulfKaskasa: false,
    style: 'apple',
    mode: 'replace',
    prettyXml: false,
  },
  manualOverrides: {},
  bulkOverrides: {},
  customDict: loadCustomDict(),
  editingTarget: null,
};

function loadCustomDict(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_DICT_KEY);
    return raw ? sanitizeDictRecord(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

function saveCustomDict(): void {
  try {
    localStorage.setItem(STORAGE_DICT_KEY, JSON.stringify(state.customDict));
  } catch {
    // Ignore storage quota errors
  }
  updateDictBadge();
}

/* =====================================================================
 * 11. DOM REFERENCES
 * ===================================================================== */
const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

const els = {
  emptyState: $<HTMLElement>('emptyState'),
  workspace: $<HTMLElement>('workspace'),
  studioSidebar: $<HTMLElement>('studioSidebar'),
  stageTabBar: $<HTMLElement>('stageTabBar'),
  dropZone: $<HTMLElement>('dropZone'),
  fileInput: $<HTMLInputElement>('fileInput'),
  pasteInput: $<HTMLTextAreaElement>('pasteInput'),
  parseErrorEmpty: $<HTMLElement>('parseErrorEmpty'),
  btnLoadSample: $<HTMLButtonElement>('btnLoadSample'),
  btnParsePaste: $<HTMLButtonElement>('btnParsePaste'),
  btnReset: $<HTMLButtonElement>('btnReset'),
  btnOpenAgents: $<HTMLButtonElement>('btnOpenAgents'),
  agentsCountBadge: $<HTMLElement>('agentsCountBadge'),
  metaTitle: $<HTMLElement>('metaTitle'),
  metaArtist: $<HTMLElement>('metaArtist'),
  metaStats: $<HTMLElement>('metaStats'),
  optLanguage: $<HTMLSelectElement>('optLanguage'),
  detectedLangBadge: $<HTMLElement>('detectedLangBadge'),
  arabicControlsSection: $<HTMLElement>('arabicControlsSection'),
  dialectPicker: $<HTMLElement>('dialectPicker'),
  optNahwVocative: $<HTMLInputElement>('optNahwVocative'),
  optNahwIdafa: $<HTMLInputElement>('optNahwIdafa'),
  optSunLetters: $<HTMLInputElement>('optSunLetters'),
  wrapGulfJeem: $<HTMLElement>('wrapGulfJeem'),
  optGulfJeem: $<HTMLInputElement>('optGulfJeem'),
  wrapGulfKaskasa: $<HTMLElement>('wrapGulfKaskasa'),
  optGulfKaskasa: $<HTMLInputElement>('optGulfKaskasa'),
  optStyle: $<HTMLSelectElement>('optStyle'),
  optMode: $<HTMLSelectElement>('optMode'),
  optPrettyXml: $<HTMLInputElement>('optPrettyXml'),
  panelLyrics: $<HTMLElement>('panelLyrics'),
  panelOutput: $<HTMLElement>('panelOutput'),
  panelSource: $<HTMLElement>('panelSource'),
  outputXmlArea: $<HTMLTextAreaElement>('outputXmlArea'),
  sourceXmlArea: $<HTMLTextAreaElement>('sourceXmlArea'),
  parseErrorSource: $<HTMLElement>('parseErrorSource'),
  btnReprocessSource: $<HTMLButtonElement>('btnReprocessSource'),
  btnCopyXml: $<HTMLButtonElement>('btnCopyXml'),
  btnDownloadXml: $<HTMLButtonElement>('btnDownloadXml'),
  btnExportLrc: $<HTMLButtonElement>('btnExportLrc'),
  btnExportSrt: $<HTMLButtonElement>('btnExportSrt'),
  btnUndo: $<HTMLButtonElement>('btnUndo'),
  btnRedo: $<HTMLButtonElement>('btnRedo'),
  editHint: $<HTMLElement>('editHint'),
  btnToggleSelect: $<HTMLButtonElement>('btnToggleSelect'),
  batchBar: $<HTMLElement>('batchBar'),
  batchCount: $<HTMLElement>('batchCount'),
  btnSelectAllLines: $<HTMLButtonElement>('btnSelectAllLines'),
  btnClearSelection: $<HTMLButtonElement>('btnClearSelection'),
  batchAgentSelect: $<HTMLSelectElement>('batchAgentSelect'),
  btnApplyBatchAgent: $<HTMLButtonElement>('btnApplyBatchAgent'),
  // Word modal
  wordModal: $<HTMLElement>('wordModal'),
  wordModalArabic: $<HTMLElement>('wordModalArabic'),
  wordModalSpanInputs: $<HTMLElement>('wordModalSpanInputs'),
  wordModalRuleNote: $<HTMLElement>('wordModalRuleNote'),
  chkApplyAllWord: $<HTMLInputElement>('chkApplyAllWord'),
  chkSaveToDict: $<HTMLInputElement>('chkSaveToDict'),
  btnCloseWordModal: $<HTMLButtonElement>('btnCloseWordModal'),
  btnResetWord: $<HTMLButtonElement>('btnResetWord'),
  btnCancelWord: $<HTMLButtonElement>('btnCancelWord'),
  btnSaveWord: $<HTMLButtonElement>('btnSaveWord'),
  // Dict modal
  btnOpenDict: $<HTMLButtonElement>('btnOpenDict'),
  dictCountBadge: $<HTMLElement>('dictCountBadge'),
  dictModal: $<HTMLElement>('dictModal'),
  btnCloseDict: $<HTMLButtonElement>('btnCloseDict'),
  dictArInput: $<HTMLInputElement>('dictArInput'),
  dictLatInput: $<HTMLInputElement>('dictLatInput'),
  btnAddDictEntry: $<HTMLButtonElement>('btnAddDictEntry'),
  dictList: $<HTMLElement>('dictList'),
  btnExportDict: $<HTMLButtonElement>('btnExportDict'),
  importDictInput: $<HTMLInputElement>('importDictInput'),
  // Agents modal
  agentsModal: $<HTMLElement>('agentsModal'),
  btnCloseAgents: $<HTMLButtonElement>('btnCloseAgents'),
  agentIdInput: $<HTMLInputElement>('agentIdInput'),
  agentNameInput: $<HTMLInputElement>('agentNameInput'),
  agentTypeInput: $<HTMLSelectElement>('agentTypeInput'),
  btnAddAgent: $<HTMLButtonElement>('btnAddAgent'),
  agentsList: $<HTMLElement>('agentsList'),
  // Renderer & Local Audio Sync Preview
  panelRenderer: $<HTMLElement>('panelRenderer'),
  yourlyricsStage: $<HTMLElement>('yourlyricsStage'),
  yourlyricsContainer: $<HTMLElement>('yourlyricsContainer'),
  chkRendererPron: $<HTMLInputElement>('chkRendererPron'),
  chkRendererSwap: $<HTMLInputElement>('chkRendererSwap'),
  audioSyncBar: $<HTMLElement>('audioSyncBar'),
  localAudioEl: $<HTMLAudioElement>('localAudioEl'),
  audioFileInput: $<HTMLInputElement>('audioFileInput'),
  btnAudioPlayPause: $<HTMLButtonElement>('btnAudioPlayPause'),
  iconAudioPlay: $<HTMLElement>('iconAudioPlay'),
  iconAudioPause: $<HTMLElement>('iconAudioPause'),
  audioSeekBar: $<HTMLInputElement>('audioSeekBar'),
  audioTimeCur: $<HTMLElement>('audioTimeCur'),
  audioTimeDur: $<HTMLElement>('audioTimeDur'),
  audioFileNameLabel: $<HTMLElement>('audioFileNameLabel'),
  btnClearAudio: $<HTMLButtonElement>('btnClearAudio'),
  // Theme & toast
  btnTheme: $<HTMLButtonElement>('btnTheme'),
  toast: $<HTMLElement>('toast'),
  toastInner: $<HTMLElement>('toastInner'),
};

let rendererController: NutqRendererController | null = null;
let isSeekingAudio = false;
let lastActiveLineIdx = -1;
let focusedLineIdx = -1;
let lastPlaybackPos = 0;
let lastClockStr = '';
let lastSeekStamp = 0;

interface HistorySnapshot {
  manualOverrides: Record<string, string[]>;
  bulkOverrides: Record<string, string | string[]>;
  agents: TTMLAgent[];
  lineAgents: string[];
}

const MAX_HISTORY = 50;
const undoStack: HistorySnapshot[] = [];
const redoStack: HistorySnapshot[] = [];

function captureSnapshot(): HistorySnapshot {
  const manualOverrides: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(state.manualOverrides)) {
    manualOverrides[k] = [...v];
  }
  const bulkOverrides: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(state.bulkOverrides)) {
    bulkOverrides[k] = Array.isArray(v) ? [...v] : v;
  }
  return {
    manualOverrides,
    bulkOverrides,
    agents: state.agents.map((a) => ({ ...a })),
    lineAgents: state.parsed ? state.parsed.lines.map((l) => l.agent) : [],
  };
}

function updateHistoryButtons(): void {
  if (els.btnUndo) els.btnUndo.disabled = undoStack.length === 0;
  if (els.btnRedo) els.btnRedo.disabled = redoStack.length === 0;
}

function clearHistory(): void {
  undoStack.length = 0;
  redoStack.length = 0;
  updateHistoryButtons();
}

function pushHistory(): void {
  if (!state.parsed) return;
  undoStack.push(captureSnapshot());
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
}

function applySnapshot(snap: HistorySnapshot): void {
  if (!state.parsed) return;
  state.manualOverrides = snap.manualOverrides;
  state.bulkOverrides = snap.bulkOverrides;
  state.agents = snap.agents.map((a) => ({ ...a }));
  state.parsed.lines.forEach((l, i) => {
    if (i < snap.lineAgents.length) l.agent = snap.lineAgents[i];
  });
  updateAgentsBadge();
  reprocess();
  updateHistoryButtons();
}

function undo(): void {
  if (undoStack.length === 0 || !state.parsed) return;
  redoStack.push(captureSnapshot());
  const prev = undoStack.pop()!;
  applySnapshot(prev);
  showToast('Undone');
}

function redo(): void {
  if (redoStack.length === 0 || !state.parsed) return;
  undoStack.push(captureSnapshot());
  const next = redoStack.pop()!;
  applySnapshot(next);
  showToast('Redone');
}

function isAnyModalOpen(): boolean {
  return (
    els.wordModal?.dataset.open === 'true' ||
    els.dictModal?.dataset.open === 'true' ||
    els.agentsModal?.dataset.open === 'true'
  );
}

function focusLineAt(idx: number, seekToLine = true): void {
  if (!els.panelLyrics || state.processedLines.length === 0) return;
  const clamped = Math.max(0, Math.min(state.processedLines.length - 1, idx));
  const rows = els.panelLyrics.children;
  if (focusedLineIdx >= 0 && rows[focusedLineIdx]) {
    rows[focusedLineIdx].classList.remove('ring-1', 'ring-inset', 'ring-amber-700/50', 'dark:ring-amber-500/50');
  }
  focusedLineIdx = clamped;
  const targetRow = rows[focusedLineIdx] as HTMLElement | undefined;
  if (targetRow) {
    targetRow.classList.add('ring-1', 'ring-inset', 'ring-amber-700/50', 'dark:ring-amber-500/50');
    targetRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  if (seekToLine) {
    const line = state.processedLines[focusedLineIdx];
    const startSec = line.beginSec !== null ? line.beginSec : parseTTMLTimestamp(line.begin);
    if (startSec !== null) {
      initRendererBridge();
      rendererController?.seek(startSec);
    }
  }
}

function formatClock(sec: number): string {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(total / 60);
  const r = total % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function highlightActiveLyricsAt(timeSec: number): void {
  if (state.activeTab !== 'lyrics' || !els.panelLyrics || !state.processedLines.length) return;
  let nextIdx = -1;
  for (let i = 0; i < state.processedLines.length; i++) {
    const line = state.processedLines[i];
    const start = line.beginSec !== null ? line.beginSec : parseTTMLTimestamp(line.begin);
    const end = line.endSec !== null ? line.endSec : parseTTMLTimestamp(line.end);
    if (start !== null && timeSec >= start && (end === null || timeSec <= end)) {
      nextIdx = i;
      break;
    }
  }
  if (nextIdx === lastActiveLineIdx) return;
  const rows = els.panelLyrics.children;
  if (lastActiveLineIdx >= 0 && rows[lastActiveLineIdx]) {
    rows[lastActiveLineIdx].classList.remove('bg-amber-500/10', 'dark:bg-amber-400/10');
  }
  if (nextIdx >= 0 && rows[nextIdx]) {
    rows[nextIdx].classList.add('bg-amber-500/10', 'dark:bg-amber-400/10');
  }
  lastActiveLineIdx = nextIdx;
}

function initRendererBridge(): void {
  if (rendererController || !els.yourlyricsContainer) return;
  rendererController = new NutqRendererController({
    stageEl: els.yourlyricsStage,
    lyricsRootEl: els.yourlyricsContainer,
    audioEl: els.localAudioEl,
    onTimeUpdate: (pos, dur) => {
      lastPlaybackPos = pos || 0;
      const now = performance.now();
      if (!isSeekingAudio && els.audioSeekBar && now - lastSeekStamp > 100) {
        lastSeekStamp = now;
        els.audioSeekBar.max = String(Math.max(1, dur || 1));
        els.audioSeekBar.value = String(pos || 0);
      }
      const curStr = formatClock(pos);
      if (curStr !== lastClockStr) {
        lastClockStr = curStr;
        if (els.audioTimeCur) els.audioTimeCur.textContent = curStr;
        if (els.audioTimeDur) els.audioTimeDur.textContent = formatClock(dur);
      }
      highlightActiveLyricsAt(pos);
    },
    onStateChange: (st) => {
      if (els.iconAudioPlay) els.iconAudioPlay.classList.toggle('hidden', st.playing);
      if (els.iconAudioPause) els.iconAudioPause.classList.toggle('hidden', !st.playing);
      if (els.btnAudioPlayPause) {
        els.btnAudioPlayPause.setAttribute('aria-label', st.playing ? 'Pause sync preview' : 'Play sync preview');
      }
      if (els.audioTimeCur) els.audioTimeCur.textContent = formatClock(st.position);
      if (els.audioTimeDur) els.audioTimeDur.textContent = formatClock(st.duration);
      if (els.audioSeekBar && !isSeekingAudio) {
        els.audioSeekBar.max = String(Math.max(1, st.duration || 1));
        els.audioSeekBar.value = String(st.position || 0);
      }
      if (els.audioFileNameLabel) {
        els.audioFileNameLabel.textContent = st.hasAudioFile ? st.audioFileName : 'Simulated clock';
      }
      if (els.btnClearAudio) {
        els.btnClearAudio.classList.toggle('hidden', !st.hasAudioFile);
      }
      if (els.chkRendererPron) els.chkRendererPron.checked = st.showPronunciation;
      if (els.chkRendererSwap) els.chkRendererSwap.checked = st.swapPronunciation;
    },
  });
}

function populateLanguageSelector(): void {
  if (!els.optLanguage) return;
  els.optLanguage.replaceChildren();
  LANGUAGES.forEach((lang) => {
    const opt = document.createElement('option');
    opt.value = lang.id;
    opt.textContent = lang.id === 'auto' ? 'Auto-Detect Script' : `${lang.label} (${lang.nativeLabel})`;
    els.optLanguage?.appendChild(opt);
  });
  els.optLanguage.value = state.options.language;
}

function updateLanguageInspectorUI(): void {
  const lang = state.resolvedLanguage;
  const meta = getLanguageMeta(lang);
  if (els.detectedLangBadge) {
    if (state.parsed) {
      els.detectedLangBadge.textContent =
        state.options.language === 'auto'
          ? `Detected: ${meta.label} (${meta.xmlLang})`
          : `${meta.xmlLang}`;
      els.detectedLangBadge.classList.remove('hidden');
    } else {
      els.detectedLangBadge.classList.add('hidden');
    }
  }
  if (els.arabicControlsSection) {
    els.arabicControlsSection.classList.toggle('hidden', lang !== 'ar');
  }
}

/* =====================================================================
 * 12. CORE PIPELINE: RUN TRANSLITERATION & RENDER
 * ===================================================================== */
function setActiveTab(tab: AppState['activeTab']): void {
  state.activeTab = tab;
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
    const isAct = b.dataset.tab === tab;
    b.setAttribute('aria-selected', isAct ? 'true' : 'false');
    b.className = isAct
      ? 'tab-btn px-3 py-2.5 text-xs font-medium border-b-2 border-amber-700 dark:border-amber-500 text-zinc-900 dark:text-zinc-100 -mb-px transition-colors'
      : 'tab-btn px-3 py-2.5 text-xs font-medium border-b-2 border-transparent text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 -mb-px transition-colors';
  });
  els.panelLyrics?.classList.toggle('hidden', tab !== 'lyrics');
  els.panelRenderer?.classList.toggle('hidden', tab !== 'renderer');
  els.panelOutput?.classList.toggle('hidden', tab !== 'output');
  els.panelSource?.classList.toggle('hidden', tab !== 'source');
  if (tab === 'renderer') {
    initRendererBridge();
    if (rendererController && state.outputXml) {
      rendererController.loadTTML(state.outputXml);
    }
  }
  if (els.editHint) {
    els.editHint.classList.toggle('md:block', tab === 'lyrics');
    if (tab !== 'lyrics') els.editHint.classList.add('hidden');
  }
  updateSelectModeUI();
}

function loadLyricsInput(raw: string, fileName = 'lyrics.ttml'): boolean {
  try {
    const fmt = detectLyricsFormat(raw, fileName);
    if (fmt === 'lrc') {
      const converted = lrcToTTML(raw);
      const ok = loadTTMLString(converted, fileName.replace(/\.lrc$/i, '.ttml'));
      if (ok) showToast('Converted LRC to TTML');
      return ok;
    }
    if (fmt === 'srt') {
      const converted = srtToTTML(raw);
      const ok = loadTTMLString(converted, fileName.replace(/\.srt$/i, '.ttml'));
      if (ok) showToast('Converted SRT to TTML');
      return ok;
    }
    return loadTTMLString(raw, fileName);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function loadTTMLString(xmlStr: string, fileName = 'lyrics.ttml'): boolean {
  try {
    const parsed = parseTTML(xmlStr);
    state.parsed = parsed;
    state.agents = parsed.agents.map((a) => ({ ...a }));
    state.fileName = fileName;
    state.manualOverrides = {};
    state.bulkOverrides = {};
    state.selectMode = false;
    state.selectedLines.clear();
    lastActiveLineIdx = -1;
    focusedLineIdx = -1;
    clearHistory();

    // Detect track language automatically
    const lineTexts = parsed.lines.map((l) => l.plainText || l.words.map((w) => w.arabic).join(' '));
    state.resolvedLanguage =
      state.options.language === 'auto'
        ? detectTrackLanguage(lineTexts)
        : (state.options.language as ResolvedLanguageId);

    // Auto-select Arabic dialect from <tt xml:lang="ar-XX"> when declared (e.g. Apple Music ar-EG)
    if (state.resolvedLanguage === 'ar') {
      const langMatch = parsed.rawXml.match(/<tt\b[^>]*\bxml:lang=["']([^"']+)["']/i);
      const tag = langMatch ? langMatch[1].toLowerCase() : '';
      if (tag === 'ar-eg') state.dialect = 'egyptian';
      else if (/^ar-(lb|sy|jo|ps)$/.test(tag)) state.dialect = 'levantine';
      else if (/^ar-(sa|ae|kw|qa|bh|om)$/.test(tag)) state.dialect = 'khaleeji';
      else if (tag === 'ar-iq') state.dialect = 'iraqi';
      else if (/^ar-(ma|dz|tn|ly)$/.test(tag)) state.dialect = 'maghrebi';
      renderDialectPicker();
    }

    els.parseErrorEmpty?.classList.add('hidden');
    els.parseErrorSource?.classList.add('hidden');
    if (els.sourceXmlArea) els.sourceXmlArea.value = parsed.rawXml;

    els.emptyState?.classList.add('hidden');
    els.studioSidebar?.classList.remove('hidden');
    els.workspace?.classList.add('lg:grid-cols-[276px_1fr]');
    els.stageTabBar?.classList.remove('hidden');
    setActiveTab(state.activeTab);
    els.btnReset?.classList.remove('hidden');
    els.btnOpenAgents?.classList.remove('hidden');

    if (els.metaTitle) {
      els.metaTitle.textContent = parsed.musicName || sanitizeFileBase(fileName);
    }
    if (els.metaArtist) {
      els.metaArtist.textContent =
        parsed.artists.length > 0 ? parsed.artists.join(', ') : 'Apple Music / AMLL TTML';
    }
    if (els.metaStats) {
      els.metaStats.textContent = `${parsed.lines.length} ${parsed.lines.length === 1 ? 'line' : 'lines'}`;
    }

    updateAgentsBadge();
    updateSelectModeUI();
    updateLanguageInspectorUI();
    reprocess();
    return true;
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function showError(msg: string): void {
  if (els.emptyState && !els.emptyState.classList.contains('hidden')) {
    if (els.parseErrorEmpty) {
      els.parseErrorEmpty.textContent = msg;
      els.parseErrorEmpty.classList.remove('hidden');
    }
  } else {
    if (els.parseErrorSource) {
      els.parseErrorSource.textContent = msg;
      els.parseErrorSource.classList.remove('hidden');
    }
    if (state.activeTab !== 'source') {
      showToast(msg);
    }
  }
}

function getRunOptions(): TransliterateOptions {
  if (state.parsed) {
    const lineTexts = state.parsed.lines.map((l) => l.plainText || l.words.map((w) => w.arabic).join(' '));
    state.resolvedLanguage =
      state.options.language === 'auto'
        ? detectTrackLanguage(lineTexts)
        : (state.options.language as ResolvedLanguageId);
  }
  return {
    ...state.options,
    resolvedLanguage: state.resolvedLanguage,
    xmlLang: getXmlLangForLanguage(state.resolvedLanguage),
    customDict: state.customDict,
  };
}

function reprocess(): void {
  if (!state.parsed) return;
  const dialect = DIALECTS[state.dialect] || DIALECTS.khaleeji;
  const runOptions = getRunOptions();
  updateLanguageInspectorUI();

  state.processedLines = state.parsed.lines.map((line: TTMLLine): ProcessedLine => {
    const translatedWords = transliterateLineWords(line.words, dialect, runOptions).map(
      (word): ProcessedWord => {
        const spanParts = word.spans.map((s) => s.arabic);
        let spanLatin: string[];
        let edited = false;

        const manual = hasOwn(state.manualOverrides, word.id) ? state.manualOverrides[word.id] : undefined;
        const bulk = hasOwn(state.bulkOverrides, word.arabic) ? state.bulkOverrides[word.arabic] : undefined;

        if (Array.isArray(manual) && manual.length === word.spans.length) {
          spanLatin = [...manual];
          edited = true;
        } else if (Array.isArray(bulk)) {
          if (bulk.length === word.spans.length) {
            spanLatin = [...bulk];
          } else {
            spanLatin = alignWordToSpans(bulk.join(''), spanParts, dialect, runOptions);
          }
          edited = true;
        } else if (typeof bulk === 'string') {
          spanLatin = alignWordToSpans(bulk, spanParts, dialect, runOptions);
          edited = true;
        } else {
          spanLatin = alignWordToSpans(word.latin, spanParts, dialect, runOptions);
        }

        return {
          ...word,
          spanLatin,
          edited,
        };
      },
    );

    return {
      ...line,
      words: translatedWords,
    };
  });

  state.outputXml = buildOutputTTML(state.parsed, state.processedLines, state.agents, runOptions);
  if (els.outputXmlArea) els.outputXmlArea.value = state.outputXml;
  if (rendererController) {
    rendererController.loadTTML(state.outputXml);
  }

  renderBatchAgentOptions();
  renderLyricsPanel();
}

function getAgentById(id: string): TTMLAgent | null {
  return state.agents.find((a) => a.id === id) || null;
}

function getAgentColor(id: string): string {
  if (!id) return '#8E8E93';
  const idx = state.agents.findIndex((a) => a.id === id);
  return AGENT_COLORS[(idx >= 0 ? idx : 0) % AGENT_COLORS.length];
}

function getAgentDisplayLabel(agent: TTMLAgent | null): string {
  if (!agent) return 'Unassigned';
  return agent.name ? `${agent.name} (${agent.id})` : agent.id;
}

function renderLyricsPanel(): void {
  if (!els.panelLyrics) return;
  lastActiveLineIdx = -1;
  const frag = document.createDocumentFragment();

  if (state.processedLines.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'p-8 text-center text-sm text-zinc-500 dark:text-zinc-400';
    empty.textContent = 'No lyric lines (<p>) found in this TTML file.';
    els.panelLyrics.replaceChildren(empty);
    return;
  }

  state.processedLines.forEach((line) => {
    const isSelected = state.selectedLines.has(line.index);
    const row = document.createElement('div');
    row.className = [
      'px-4 sm:px-6 py-4 transition-colors',
      isSelected
        ? 'bg-amber-500/10 dark:bg-amber-400/10'
        : 'hover:bg-black/[0.015] dark:hover:bg-white/[0.02]',
    ].join(' ');

    const metaRow = document.createElement('div');
    metaRow.className = 'flex flex-wrap items-center justify-between gap-2 mb-2';

    const leftMeta = document.createElement('div');
    leftMeta.className = 'flex flex-wrap items-center gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400';

    if (state.selectMode) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isSelected;
      cb.setAttribute('aria-label', `Select line ${line.key}`);
      cb.className = 'w-3.5 h-3.5 rounded accent-amber-600 dark:accent-amber-500 cursor-pointer';
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedLines.add(line.index);
        else state.selectedLines.delete(line.index);
        updateSelectModeUI();
        renderLyricsPanel();
      });
      leftMeta.appendChild(cb);
    }

    const keySpan = document.createElement('span');
    keySpan.className = 'font-semibold text-zinc-700 dark:text-zinc-300';
    keySpan.textContent = line.key;
    leftMeta.appendChild(keySpan);

    if (line.begin) {
      const startSec = line.beginSec !== null ? line.beginSec : parseTTMLTimestamp(line.begin);
      if (startSec !== null) {
        const timeBtn = document.createElement('button');
        timeBtn.type = 'button';
        timeBtn.className =
          'tabular-nums px-1.5 py-0.5 -mx-1 rounded hover:bg-amber-700/10 dark:hover:bg-amber-500/15 hover:text-amber-800 dark:hover:text-amber-300 transition-colors';
        timeBtn.title = `Seek playback to ${line.begin}`;
        timeBtn.setAttribute('aria-label', `Seek to ${line.begin}`);
        timeBtn.textContent = line.begin;
        timeBtn.addEventListener('click', () => {
          initRendererBridge();
          rendererController?.seek(startSec);
        });
        leftMeta.appendChild(timeBtn);
      } else {
        const timeSpan = document.createElement('span');
        timeSpan.className = 'tabular-nums';
        timeSpan.textContent = line.begin;
        leftMeta.appendChild(timeSpan);
      }
    }

    const agentWrap = document.createElement('div');
    agentWrap.className =
      'inline-flex items-center gap-1.5 pl-2 pr-1.5 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.07] border border-black/[0.05] dark:border-white/[0.06] font-sans';

    const dot = document.createElement('span');
    dot.className = 'w-1.5 h-1.5 rounded-full shrink-0';
    dot.style.backgroundColor = getAgentColor(line.agent);
    agentWrap.appendChild(dot);

    const agentSelect = document.createElement('select');
    agentSelect.setAttribute('aria-label', `Agent for ${line.key}`);
    agentSelect.className =
      'bg-transparent text-[11px] font-medium text-zinc-800 dark:text-zinc-200 focus:outline-none cursor-pointer pr-1';

    const optNone = document.createElement('option');
    optNone.value = '';
    optNone.textContent = 'No agent';
    optNone.className = 'bg-white dark:bg-[#18181B] text-zinc-900 dark:text-zinc-100';
    agentSelect.appendChild(optNone);

    state.agents.forEach((ag) => {
      const opt = document.createElement('option');
      opt.value = ag.id;
      opt.textContent = getAgentDisplayLabel(ag);
      opt.className = 'bg-white dark:bg-[#18181B] text-zinc-900 dark:text-zinc-100';
      agentSelect.appendChild(opt);
    });

    const optManage = document.createElement('option');
    optManage.value = '__manage__';
    optManage.textContent = '+ Manage agents…';
    optManage.className = 'bg-white dark:bg-[#18181B] text-amber-600';
    agentSelect.appendChild(optManage);

    agentSelect.value = line.agent || '';
    agentSelect.addEventListener('change', () => {
      if (agentSelect.value === '__manage__') {
        agentSelect.value = line.agent || '';
        openAgentsModal();
        return;
      }
      pushHistory();
      const srcLine = state.parsed?.lines[line.index];
      if (srcLine) srcLine.agent = agentSelect.value;
      line.agent = agentSelect.value;
      dot.style.backgroundColor = getAgentColor(line.agent);
      if (state.parsed) {
        state.outputXml = buildOutputTTML(state.parsed, state.processedLines, state.agents, getRunOptions());
        if (els.outputXmlArea) els.outputXmlArea.value = state.outputXml;
        rendererController?.loadTTML(state.outputXml);
      }
    });

    agentWrap.appendChild(agentSelect);
    leftMeta.appendChild(agentWrap);

    const lineTags = new Set<string>();
    line.words.forEach((w) => w.tags.forEach((t) => lineTags.add(t)));

    const rightMeta = document.createElement('div');
    rightMeta.className = 'flex items-center gap-1';
    lineTags.forEach((tag) => {
      const badge = document.createElement('span');
      badge.className =
        'font-arabic text-[10px] px-2 py-0.5 rounded bg-amber-600/12 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium';
      badge.textContent = tag;
      rightMeta.appendChild(badge);
    });

    metaRow.appendChild(leftMeta);
    metaRow.appendChild(rightMeta);
    row.appendChild(metaRow);

    // Original source lyric line (RTL for Arabic, LTR for CJK/Cyrillic/Greek/Hindi)
    const rawLineText = line.words.map((w) => w.arabic).join(' ');
    const lineIsRtl = hasArabic(rawLineText);
    const arLine = document.createElement('div');
    arLine.dir = lineIsRtl ? 'rtl' : 'ltr';
    arLine.className =
      (lineIsRtl ? 'font-arabic ' : '') +
      'text-lg sm:text-[19px] font-medium text-zinc-900 dark:text-zinc-100 leading-relaxed mb-2.5';
    arLine.textContent = rawLineText;
    row.appendChild(arLine);

    const latWrap = document.createElement('div');
    latWrap.className = 'flex flex-wrap items-center gap-1.5';

    line.words.forEach((word) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.title = `${word.arabic} — click to edit`;

      const isSplit = word.spans.length > 1;
      const fullText = word.spanLatin.join('');

      btn.className = [
        'group inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[13px] leading-snug transition-colors border',
        word.edited
          ? 'bg-amber-500/15 dark:bg-amber-500/20 border-amber-500/40 text-amber-800 dark:text-amber-300 font-medium'
          : 'bg-stone-100/80 dark:bg-[#1F1F23] border-stone-200/80 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 hover:border-amber-500/50',
        word.isBg ? 'italic opacity-80' : '',
      ].join(' ');

      if (isSplit) {
        word.spanLatin.forEach((part, idx) => {
          const sp = document.createElement('span');
          sp.textContent = part;
          btn.appendChild(sp);
          if (idx < word.spanLatin.length - 1) {
            const sep = document.createElement('span');
            sep.className = 'text-zinc-400 dark:text-zinc-600 text-[10px] select-none';
            sep.textContent = '·';
            btn.appendChild(sep);
          }
        });
      } else {
        btn.textContent = fullText;
      }

      btn.addEventListener('click', () => openWordModal(line, word));
      latWrap.appendChild(btn);
    });

    row.appendChild(latWrap);
    frag.appendChild(row);
  });

  els.panelLyrics.replaceChildren(frag);
}

/* =====================================================================
 * 13. INLINE WORD EDITOR MODAL
 * ===================================================================== */
function openWordModal(line: ProcessedLine, word: ProcessedWord): void {
  state.editingTarget = { line, word };
  if (els.wordModalArabic) {
    els.wordModalArabic.dir = hasArabic(word.arabic) ? 'rtl' : 'ltr';
    els.wordModalArabic.textContent = word.arabic;
  }
  if (els.chkApplyAllWord) els.chkApplyAllWord.checked = true;
  if (els.chkSaveToDict) els.chkSaveToDict.checked = false;

  if (els.wordModalSpanInputs) {
    els.wordModalSpanInputs.replaceChildren();
    word.spans.forEach((sp, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'space-y-1';

      if (word.spans.length > 1) {
        const lbl = document.createElement('div');
        lbl.className = 'flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-400';
        const arPart = document.createElement('span');
        arPart.className = 'font-arabic text-xs text-zinc-900 dark:text-zinc-100';
        arPart.textContent = sp.arabic;
        lbl.appendChild(arPart);
        if (sp.begin) {
          const tsPart = document.createElement('span');
          tsPart.className = 'font-mono text-[10px] tabular-nums';
          tsPart.textContent = `${sp.begin} → ${sp.end}`;
          lbl.appendChild(tsPart);
        }
        wrap.appendChild(lbl);
      }

      const input = document.createElement('input');
      input.type = 'text';
      input.value = word.spanLatin[idx] || '';
      input.dataset.spanIdx = String(idx);
      input.setAttribute('aria-label', word.spans.length > 1 ? `Syllable ${idx + 1} pronunciation` : 'Pronunciation');
      input.className =
        'word-span-input w-full rounded-md bg-[#F8F7F4] dark:bg-[#121214] border border-stone-300 dark:border-zinc-700 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-amber-700 dark:focus:border-amber-500';
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') saveWordEdit();
      });
      wrap.appendChild(input);
      els.wordModalSpanInputs?.appendChild(wrap);
    });
  }

  if (els.wordModalRuleNote) {
    if (word.tags.size > 0) {
      els.wordModalRuleNote.textContent = `Rules applied: ${Array.from(word.tags).join(' · ')}`;
      els.wordModalRuleNote.classList.remove('hidden');
    } else {
      els.wordModalRuleNote.classList.add('hidden');
    }
  }

  if (els.btnResetWord) {
    const hasOverride = hasOwn(state.manualOverrides, word.id) || hasOwn(state.bulkOverrides, word.arabic);
    els.btnResetWord.classList.toggle('hidden', !hasOverride);
  }

  setModalOpen(els.wordModal, true);
  const firstInput = els.wordModalSpanInputs?.querySelector<HTMLInputElement>('input');
  if (firstInput) {
    firstInput.focus();
    firstInput.select();
  }
}

function closeWordModal(): void {
  setModalOpen(els.wordModal, false);
  state.editingTarget = null;
}

function resetWordEdit(): void {
  if (!state.editingTarget) return;
  pushHistory();
  const { word } = state.editingTarget;
  delete state.manualOverrides[word.id];
  delete state.bulkOverrides[word.arabic];
  closeWordModal();
  reprocess();
  showToast('Restored automatic pronunciation');
}

function saveWordEdit(): void {
  if (!state.editingTarget || !els.wordModalSpanInputs) return;
  pushHistory();
  const { word } = state.editingTarget;
  const inputs = Array.from(els.wordModalSpanInputs.querySelectorAll<HTMLInputElement>('.word-span-input'));
  const newParts = inputs.map((inp) => inp.value);
  const fullNew = newParts.join('').trim();

  if (els.chkApplyAllWord?.checked) {
    state.bulkOverrides[word.arabic] = newParts;
    delete state.manualOverrides[word.id];
  } else {
    state.manualOverrides[word.id] = newParts;
  }

  if (els.chkSaveToDict?.checked && fullNew) {
    const key = hasArabic(word.arabic) ? stripDiacritics(word.arabic) : word.arabic.trim();
    state.customDict[key] = fullNew;
    saveCustomDict();
  }

  closeWordModal();
  reprocess();
  showToast('Pronunciation updated');
}

/* =====================================================================
 * 14. CUSTOM DICTIONARY & AGENTS MODALS
 * ===================================================================== */
function updateAgentsBadge(): void {
  if (!els.agentsCountBadge) return;
  const count = state.agents.length;
  if (count > 0) {
    els.agentsCountBadge.textContent = String(count);
    els.agentsCountBadge.classList.remove('hidden');
  } else {
    els.agentsCountBadge.classList.add('hidden');
  }
}

function renderBatchAgentOptions(): void {
  if (!els.batchAgentSelect) return;
  const currentVal = els.batchAgentSelect.value;
  els.batchAgentSelect.replaceChildren();

  state.agents.forEach((ag) => {
    const opt = document.createElement('option');
    opt.value = ag.id;
    opt.textContent = getAgentDisplayLabel(ag);
    els.batchAgentSelect?.appendChild(opt);
  });

  const optNone = document.createElement('option');
  optNone.value = '';
  optNone.textContent = 'No agent (clear)';
  els.batchAgentSelect.appendChild(optNone);

  if (Array.from(els.batchAgentSelect.options).some((o) => o.value === currentVal)) {
    els.batchAgentSelect.value = currentVal;
  }
}

function updateSelectModeUI(): void {
  const isLyricsTab = state.activeTab === 'lyrics';
  if (els.btnToggleSelect) {
    els.btnToggleSelect.classList.toggle('hidden', !isLyricsTab);
    els.btnToggleSelect.textContent = state.selectMode ? 'Done' : 'Select lines';
    els.btnToggleSelect.className = state.selectMode
      ? 'px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-600 dark:bg-amber-500 text-white dark:text-zinc-950 transition-colors'
      : 'px-2.5 py-1 rounded-md border border-stone-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors';
  }
  els.batchBar?.classList.toggle('hidden', !(state.selectMode && isLyricsTab));
  if (els.batchCount) {
    els.batchCount.textContent = `${state.selectedLines.size} selected`;
  }
}

function openAgentsModal(): void {
  renderAgentsList();
  setModalOpen(els.agentsModal, true);
}

function closeAgentsModal(): void {
  setModalOpen(els.agentsModal, false);
}

function addAgentEntry(rawId: string, type: string, name: string): boolean {
  const id = sanitizeXmlId(rawId);
  if (!id) {
    showToast('Enter a valid agent ID (e.g. v2 or composer)');
    return false;
  }
  if (state.agents.some((a) => a.id === id)) {
    showToast(`Agent "${id}" already exists`);
    return false;
  }
  pushHistory();
  state.agents.push({ id, type: type || 'person', name: (name || '').trim() });
  updateAgentsBadge();
  renderAgentsList();
  reprocess();
  showToast(`Added agent "${name ? name.trim() : id}"`);
  return true;
}

function renderAgentsList(): void {
  if (!els.agentsList) return;
  els.agentsList.replaceChildren();

  if (state.agents.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'py-8 text-center text-xs text-zinc-500 dark:text-zinc-400';
    empty.textContent = 'No agents defined. Use quick add or create one above.';
    els.agentsList.appendChild(empty);
    return;
  }

  state.agents.forEach((ag, idx) => {
    const lineCount = state.parsed ? state.parsed.lines.filter((l) => l.agent === ag.id).length : 0;

    const row = document.createElement('div');
    row.className = 'py-2.5 flex items-center justify-between gap-3 text-xs';

    const left = document.createElement('div');
    left.className = 'flex items-center gap-2.5 min-w-0';

    const dot = document.createElement('span');
    dot.className = 'w-2.5 h-2.5 rounded-full shrink-0';
    dot.style.backgroundColor = AGENT_COLORS[idx % AGENT_COLORS.length];

    const info = document.createElement('div');
    info.className = 'min-w-0';
    const title = document.createElement('div');
    title.className = 'flex items-center gap-1.5 flex-wrap';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'font-medium text-zinc-900 dark:text-zinc-100 truncate';
    nameSpan.textContent = ag.name || ag.id;
    const idBadge = document.createElement('span');
    idBadge.className = 'font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08] text-zinc-700 dark:text-zinc-300';
    idBadge.textContent = ag.id;
    const typeSpan = document.createElement('span');
    typeSpan.className = 'text-[10px] text-zinc-600 dark:text-zinc-400';
    typeSpan.textContent = ag.type;
    title.append(nameSpan, idBadge, typeSpan);

    const sub = document.createElement('p');
    sub.className = 'text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5';
    sub.textContent = `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;

    info.appendChild(title);
    info.appendChild(sub);
    left.appendChild(dot);
    left.appendChild(info);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'shrink-0 text-zinc-500 hover:text-red-500 px-1.5 py-0.5 rounded transition-colors';
    del.textContent = 'Remove';
    del.addEventListener('click', () => {
      pushHistory();
      state.agents = state.agents.filter((a) => a.id !== ag.id);
      if (state.parsed) {
        state.parsed.lines.forEach((l) => {
          if (l.agent === ag.id) l.agent = '';
        });
      }
      updateAgentsBadge();
      renderAgentsList();
      reprocess();
      showToast(`Removed agent "${ag.id}"`);
    });

    row.appendChild(left);
    row.appendChild(del);
    els.agentsList?.appendChild(row);
  });
}

function updateDictBadge(): void {
  if (!els.dictCountBadge) return;
  const count = Object.keys(state.customDict).length;
  if (count > 0) {
    els.dictCountBadge.textContent = String(count);
    els.dictCountBadge.classList.remove('hidden');
  } else {
    els.dictCountBadge.classList.add('hidden');
  }
}

function renderDictList(): void {
  if (!els.dictList) return;
  const entries = Object.entries(state.customDict);
  els.dictList.replaceChildren();

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'py-8 text-center text-xs text-zinc-500 dark:text-zinc-400';
    empty.textContent = 'No custom words yet. Add words above or click any lyric word to save one.';
    els.dictList.appendChild(empty);
    return;
  }

  entries.forEach(([ar, lat]) => {
    const row = document.createElement('div');
    row.className = 'py-2.5 flex items-center justify-between gap-3 text-xs';

    const pair = document.createElement('div');
    pair.className = 'flex items-center gap-3 min-w-0';
    const srcSpan = document.createElement('span');
    srcSpan.className = 'font-arabic text-sm font-medium text-zinc-900 dark:text-zinc-100';
    srcSpan.textContent = ar;
    const arrowSpan = document.createElement('span');
    arrowSpan.className = 'text-zinc-400';
    arrowSpan.setAttribute('aria-hidden', 'true');
    arrowSpan.textContent = '→';
    const latSpan = document.createElement('span');
    latSpan.className = 'font-medium text-amber-800 dark:text-amber-300 truncate';
    latSpan.textContent = lat;
    pair.append(srcSpan, arrowSpan, latSpan);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'text-zinc-500 hover:text-red-500 px-1.5 py-0.5 rounded transition-colors';
    del.textContent = 'Remove';
    del.addEventListener('click', () => {
      delete state.customDict[ar];
      saveCustomDict();
      renderDictList();
      reprocess();
    });

    row.appendChild(pair);
    row.appendChild(del);
    els.dictList?.appendChild(row);
  });
}

/* =====================================================================
 * 15. DIALECT PICKER, CLIPBOARD, DOWNLOAD & THEME
 * ===================================================================== */
function renderDialectPicker(): void {
  if (!els.dialectPicker) return;
  els.dialectPicker.replaceChildren();
  Object.values(DIALECTS).forEach((d) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = d.id === state.dialect;
    btn.className = [
      'px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center justify-between gap-1 border',
      active
        ? 'bg-amber-700/12 dark:bg-amber-500/15 border-amber-700/40 dark:border-amber-500/40 text-amber-900 dark:text-amber-300'
        : 'bg-white/60 dark:bg-[#121214]/60 border-stone-200/80 dark:border-zinc-800 text-zinc-700 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:border-stone-300 dark:hover:border-zinc-700',
    ].join(' ');
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const enLabel = document.createElement('span');
    enLabel.className = 'truncate';
    enLabel.textContent = d.label;
    const arLabel = document.createElement('span');
    arLabel.className = 'font-arabic text-[11px] opacity-75';
    arLabel.textContent = d.arLabel;
    btn.append(enLabel, arLabel);
    btn.addEventListener('click', () => {
      state.dialect = d.id;
      els.wrapGulfJeem?.classList.toggle('hidden', d.id !== 'khaleeji');
      els.wrapGulfKaskasa?.classList.toggle('hidden', d.id !== 'khaleeji');
      renderDialectPicker();
      reprocess();
    });
    els.dialectPicker?.appendChild(btn);
  });
  els.wrapGulfJeem?.classList.toggle('hidden', state.dialect !== 'khaleeji');
  els.wrapGulfKaskasa?.classList.toggle('hidden', state.dialect !== 'khaleeji');
}

function copyTextToClipboard(text: string): void {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(
      () => showToast('TTML copied to clipboard'),
      () => fallbackCopy(text),
    );
    return;
  }
  fallbackCopy(text);
}

function fallbackCopy(text: string): void {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(ok ? 'TTML copied to clipboard' : 'Select and copy from Output TTML tab');
  } catch {
    showToast('Could not copy automatically');
  }
}

function downloadFile(content: string, filename: string, mime = 'application/ttml+xml;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(msg: string): void {
  if (!els.toast || !els.toastInner) return;
  els.toastInner.textContent = msg;
  els.toast.classList.remove('opacity-0', 'translate-y-2');
  els.toast.classList.add('opacity-100', 'translate-y-0');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast?.classList.add('opacity-0', 'translate-y-2');
    els.toast?.classList.remove('opacity-100', 'translate-y-0');
  }, 2200);
}

function initPlatform(): void {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = (nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
  if (/mac|iphone|ipad|ipod/.test(platform)) {
    document.documentElement.classList.add('platform-apple');
  } else if (/win/.test(platform)) {
    document.documentElement.classList.add('platform-windows');
  }
}

function initTheme(): void {
  const saved = localStorage.getItem(STORAGE_THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (saved === 'dark' || (!saved && prefersDark)) {
    document.documentElement.classList.add('dark');
  }
}

/* =====================================================================
 * 16. EVENT LISTENERS
 * ===================================================================== */
function bindEvents(): void {
  els.fileInput?.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;
    readUploadedFile(file);
    target.value = '';
  });

  if (els.dropZone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      els.dropZone?.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropZone?.classList.add('ring-2', 'ring-amber-500');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      els.dropZone?.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropZone?.classList.remove('ring-2', 'ring-amber-500');
      });
    });
    els.dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = (e as DragEvent).dataTransfer?.files?.[0];
      if (!file) return;
      if (isAudioFile(file)) {
        initRendererBridge();
        rendererController?.loadAudioFile(file);
        showToast(`Loaded audio: ${file.name}`);
      } else {
        readUploadedFile(file);
      }
    });
  }

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (isAudioFile(file)) {
      initRendererBridge();
      rendererController?.loadAudioFile(file);
      showToast(`Loaded audio: ${file.name}`);
    } else {
      readUploadedFile(file);
    }
  });

  els.btnParsePaste?.addEventListener('click', () => {
    const raw = els.pasteInput?.value.trim() || '';
    if (!raw) {
      showError('Paste TTML, LRC, or SRT lyrics or choose a file first.');
      return;
    }
    loadLyricsInput(raw, 'lyrics.ttml');
  });

  els.btnLoadSample?.addEventListener('click', () => {
    loadTTMLString(SAMPLE_TTML, 'example.ttml');
  });

  els.btnReset?.addEventListener('click', () => {
    rendererController?.reset();
    state.parsed = null;
    state.agents = [];
    state.processedLines = [];
    state.outputXml = '';
    state.selectMode = false;
    state.selectedLines.clear();
    state.activeTab = 'lyrics';
    lastActiveLineIdx = -1;
    focusedLineIdx = -1;
    clearHistory();
    if (els.pasteInput) els.pasteInput.value = '';
    if (els.metaTitle) els.metaTitle.textContent = '';
    if (els.metaArtist) els.metaArtist.textContent = '';
    if (els.metaStats) els.metaStats.textContent = '';
    els.studioSidebar?.classList.add('hidden');
    els.workspace?.classList.remove('lg:grid-cols-[276px_1fr]');
    els.stageTabBar?.classList.add('hidden');
    els.panelLyrics?.classList.add('hidden');
    els.panelRenderer?.classList.add('hidden');
    els.panelOutput?.classList.add('hidden');
    els.panelSource?.classList.add('hidden');
    els.batchBar?.classList.add('hidden');
    els.btnReset?.classList.add('hidden');
    els.btnOpenAgents?.classList.add('hidden');
    els.emptyState?.classList.remove('hidden');
    updateLanguageInspectorUI();
  });

  // Language & Options controls
  els.optLanguage?.addEventListener('change', () => {
    if (!els.optLanguage) return;
    state.options.language = els.optLanguage.value as LanguageId;
    reprocess();
  });
  els.optNahwVocative?.addEventListener('change', () => {
    if (!els.optNahwVocative) return;
    state.options.nahwVocative = els.optNahwVocative.checked;
    reprocess();
  });
  els.optNahwIdafa?.addEventListener('change', () => {
    if (!els.optNahwIdafa) return;
    state.options.nahwIdafa = els.optNahwIdafa.checked;
    reprocess();
  });
  els.optSunLetters?.addEventListener('change', () => {
    if (!els.optSunLetters) return;
    state.options.sunLetters = els.optSunLetters.checked;
    reprocess();
  });
  els.optGulfJeem?.addEventListener('change', () => {
    if (!els.optGulfJeem) return;
    state.options.gulfJeem = els.optGulfJeem.checked;
    reprocess();
  });
  els.optGulfKaskasa?.addEventListener('change', () => {
    if (!els.optGulfKaskasa) return;
    state.options.gulfKaskasa = els.optGulfKaskasa.checked;
    reprocess();
  });
  els.optStyle?.addEventListener('change', () => {
    if (!els.optStyle) return;
    state.options.style = els.optStyle.value as RomanizationStyle;
    reprocess();
  });
  els.optMode?.addEventListener('change', () => {
    if (!els.optMode) return;
    state.options.mode = els.optMode.value as OutputMode;
    reprocess();
  });
  els.optPrettyXml?.addEventListener('change', () => {
    if (!els.optPrettyXml) return;
    state.options.prettyXml = els.optPrettyXml.checked;
    reprocess();
  });

  // Local Audio Sync Preview & Renderer controls
  initRendererBridge();
  els.btnAudioPlayPause?.addEventListener('click', () => {
    initRendererBridge();
    rendererController?.togglePlay();
  });
  els.audioSeekBar?.addEventListener('input', () => {
    if (!els.audioSeekBar) return;
    isSeekingAudio = true;
    rendererController?.seek(parseFloat(els.audioSeekBar.value));
  });
  els.audioSeekBar?.addEventListener('change', () => {
    if (!els.audioSeekBar) return;
    isSeekingAudio = false;
    rendererController?.seek(parseFloat(els.audioSeekBar.value));
  });
  els.audioFileInput?.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    const f = target.files?.[0];
    if (f) {
      initRendererBridge();
      rendererController?.loadAudioFile(f);
      showToast(`Loaded audio: ${f.name}`);
    }
    target.value = '';
  });
  els.btnClearAudio?.addEventListener('click', () => {
    rendererController?.clearAudioFile();
    showToast('Removed local audio');
  });
  if (els.audioSyncBar) {
    ['dragenter', 'dragover'].forEach((ev) => {
      els.audioSyncBar?.addEventListener(ev, (e) => {
        e.preventDefault();
        els.audioSyncBar?.classList.add('ring-2', 'ring-amber-500/40');
      });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      els.audioSyncBar?.addEventListener(ev, (e) => {
        e.preventDefault();
        els.audioSyncBar?.classList.remove('ring-2', 'ring-amber-500/40');
      });
    });
    els.audioSyncBar.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = (e as DragEvent).dataTransfer?.files?.[0];
      if (!f) return;
      if (!isAudioFile(f)) {
        showToast('Drop an audio file (.mp3, .m4a, .flac, .wav, .ogg)');
        return;
      }
      initRendererBridge();
      rendererController?.loadAudioFile(f);
      showToast(`Loaded audio: ${f.name}`);
    });
  }
  els.chkRendererPron?.addEventListener('change', () => {
    if (els.chkRendererPron) rendererController?.setShowPronunciation(els.chkRendererPron.checked);
  });
  els.chkRendererSwap?.addEventListener('change', () => {
    if (els.chkRendererSwap) rendererController?.setSwapPronunciation(els.chkRendererSwap.checked);
  });

  // Tabs
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as AppState['activeTab'] | undefined;
      if (!tab) return;
      setActiveTab(tab);
    });
  });

  // Multi-line selection & batch agent assignment
  els.btnToggleSelect?.addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedLines.clear();
    updateSelectModeUI();
    renderLyricsPanel();
  });

  els.btnSelectAllLines?.addEventListener('click', () => {
    if (!state.parsed) return;
    state.parsed.lines.forEach((l) => state.selectedLines.add(l.index));
    updateSelectModeUI();
    renderLyricsPanel();
  });

  els.btnClearSelection?.addEventListener('click', () => {
    state.selectedLines.clear();
    updateSelectModeUI();
    renderLyricsPanel();
  });

  els.btnApplyBatchAgent?.addEventListener('click', () => {
    if (!state.parsed || state.selectedLines.size === 0) {
      showToast('Select at least one line first');
      return;
    }
    const targetAgent = els.batchAgentSelect?.value || '';
    const count = state.selectedLines.size;
    pushHistory();
    state.selectedLines.forEach((idx) => {
      if (state.parsed?.lines[idx]) {
        state.parsed.lines[idx].agent = targetAgent;
      }
    });
    reprocess();
    const label = targetAgent ? getAgentDisplayLabel(getAgentById(targetAgent)) : 'No agent';
    showToast(`Assigned ${count} ${count === 1 ? 'line' : 'lines'} to ${label}`);
  });

  // Agents modal
  els.btnOpenAgents?.addEventListener('click', openAgentsModal);
  els.btnCloseAgents?.addEventListener('click', closeAgentsModal);
  els.agentsModal?.addEventListener('click', (e) => {
    if (e.target === els.agentsModal) closeAgentsModal();
  });

  document.querySelectorAll<HTMLButtonElement>('.agent-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      if (!preset) return;
      const [id, type, name] = preset.split('|');
      addAgentEntry(id, type, name);
    });
  });

  els.btnAddAgent?.addEventListener('click', () => {
    if (!els.agentIdInput || !els.agentTypeInput || !els.agentNameInput) return;
    const ok = addAgentEntry(els.agentIdInput.value, els.agentTypeInput.value, els.agentNameInput.value);
    if (ok) {
      els.agentIdInput.value = '';
      els.agentNameInput.value = '';
    }
  });

  [els.agentIdInput, els.agentNameInput].forEach((inp) => {
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') els.btnAddAgent?.click();
    });
  });

  // Reprocess source XML
  els.btnReprocessSource?.addEventListener('click', () => {
    if (!els.sourceXmlArea) return;
    if (loadTTMLString(els.sourceXmlArea.value, state.fileName)) {
      showToast('Source XML updated');
    }
  });

  // Copy & Download
  els.btnCopyXml?.addEventListener('click', () => {
    if (state.outputXml) copyTextToClipboard(state.outputXml);
  });

  els.btnDownloadXml?.addEventListener('click', () => {
    if (!state.outputXml) return;
    const base = sanitizeFileBase(state.fileName);
    const suffix = state.resolvedLanguage === 'ar' ? state.dialect : state.resolvedLanguage;
    downloadFile(state.outputXml, `${base}.${suffix}.ttml`);
    showToast('Downloaded .ttml file');
  });

  els.btnExportLrc?.addEventListener('click', () => {
    if (!state.processedLines.length) return;
    const base = sanitizeFileBase(state.fileName);
    const suffix = state.resolvedLanguage === 'ar' ? state.dialect : state.resolvedLanguage;
    const content = exportToLRC(state.processedLines, {
      title: state.parsed?.musicName || base,
      artist: state.parsed?.artists.join(', ') || '',
    });
    downloadFile(content, `${base}.${suffix}.lrc`, 'text/plain;charset=utf-8');
    showToast('Exported .lrc file');
  });

  els.btnExportSrt?.addEventListener('click', () => {
    if (!state.processedLines.length) return;
    const base = sanitizeFileBase(state.fileName);
    const suffix = state.resolvedLanguage === 'ar' ? state.dialect : state.resolvedLanguage;
    const content = exportToSRT(state.processedLines);
    downloadFile(content, `${base}.${suffix}.srt`, 'application/x-subrip;charset=utf-8');
    showToast('Exported .srt file');
  });

  els.btnUndo?.addEventListener('click', undo);
  els.btnRedo?.addEventListener('click', redo);

  // Word modal
  els.btnCloseWordModal?.addEventListener('click', closeWordModal);
  els.btnResetWord?.addEventListener('click', resetWordEdit);
  els.btnCancelWord?.addEventListener('click', closeWordModal);
  els.btnSaveWord?.addEventListener('click', saveWordEdit);
  els.wordModal?.addEventListener('click', (e) => {
    if (e.target === els.wordModal) closeWordModal();
  });

  // Dictionary modal
  els.btnOpenDict?.addEventListener('click', () => {
    renderDictList();
    setModalOpen(els.dictModal, true);
    els.dictArInput?.focus();
  });
  els.btnCloseDict?.addEventListener('click', () => setModalOpen(els.dictModal, false));
  els.dictModal?.addEventListener('click', (e) => {
    if (e.target === els.dictModal) setModalOpen(els.dictModal, false);
  });

  const submitDictEntry = () => {
    if (!els.dictArInput || !els.dictLatInput) return;
    const raw = els.dictArInput.value.trim();
    const ar = hasArabic(raw) ? stripDiacritics(raw) : raw;
    const lat = els.dictLatInput.value.trim();
    if (!ar || !lat || FORBIDDEN_KEYS.has(ar)) return;
    state.customDict[ar] = lat;
    els.dictArInput.value = '';
    els.dictLatInput.value = '';
    saveCustomDict();
    renderDictList();
    reprocess();
    showToast(`Saved "${ar}" → "${lat}"`);
  };

  els.btnAddDictEntry?.addEventListener('click', submitDictEntry);
  [els.dictArInput, els.dictLatInput].forEach((inp) => {
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitDictEntry();
    });
  });

  els.btnExportDict?.addEventListener('click', () => {
    const json = JSON.stringify(state.customDict, null, 2);
    downloadFile(json, 'nutq-dictionary.json', 'application/json');
  });

  els.importDictInput?.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;
    if (file.size > MAX_DICT_BYTES) {
      showToast('Dictionary file exceeds 2 MB limit');
      target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as unknown;
        const cleaned = sanitizeDictRecord(parsed);
        const count = Object.keys(cleaned).length;
        if (count === 0) {
          showToast('No valid word entries found in JSON');
          return;
        }
        state.customDict = { ...state.customDict, ...cleaned };
        saveCustomDict();
        renderDictList();
        reprocess();
        showToast(`Imported ${count} dictionary ${count === 1 ? 'entry' : 'entries'}`);
      } catch {
        showToast('Invalid JSON dictionary file');
      }
    };
    reader.readAsText(file);
    target.value = '';
  });

  // Theme toggle
  els.btnTheme?.addEventListener('click', () => {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(STORAGE_THEME_KEY, isDark ? 'dark' : 'light');
  });

  // Global keyboard shortcuts: Escape, Undo/Redo, and Keyboard-Driven Review
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeWordModal();
      closeAgentsModal();
      setModalOpen(els.dictModal, false);
      return;
    }

    const target = e.target as HTMLElement | null;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean(target?.isContentEditable);

    // Undo / Redo (Ctrl+Z / Cmd+Z, Ctrl+Y / Cmd+Shift+Z)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !isTyping && !isAnyModalOpen()) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
        return;
      }
    }

    if (isTyping || isAnyModalOpen() || !state.parsed) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.code === 'Space') {
      e.preventDefault();
      initRendererBridge();
      rendererController?.togglePlay();
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      initRendererBridge();
      rendererController?.seek(Math.max(0, lastPlaybackPos - 2));
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      initRendererBridge();
      rendererController?.seek(lastPlaybackPos + 2);
      return;
    }

    if (state.activeTab === 'lyrics' && state.processedLines.length > 0) {
      const k = e.key.toLowerCase();
      if (k === 'j') {
        e.preventDefault();
        focusLineAt(focusedLineIdx < 0 ? 0 : focusedLineIdx + 1);
      } else if (k === 'k') {
        e.preventDefault();
        focusLineAt(focusedLineIdx <= 0 ? 0 : focusedLineIdx - 1);
      } else if (e.key === 'Enter' && focusedLineIdx >= 0) {
        const line = state.processedLines[focusedLineIdx];
        if (line && line.words.length > 0) {
          e.preventDefault();
          openWordModal(line, line.words[0]);
        }
      }
    }
  });
}

function readUploadedFile(file: File): void {
  if (file.size > MAX_TTML_BYTES) {
    showError('Lyrics file exceeds the 10 MB size limit.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    loadLyricsInput(String(reader.result || ''), file.name);
  };
  reader.readAsText(file, 'UTF-8');
}

// Initialize
initPlatform();
initTheme();
populateLanguageSelector();
renderDialectPicker();
updateDictBadge();
updateLanguageInspectorUI();
bindEvents();
