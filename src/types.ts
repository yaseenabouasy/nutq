/*
 * Nutq — Multi-Language TTML Transliteration Studio
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

export type LanguageId =
  | 'auto'
  | 'ar'
  | 'ko'
  | 'ja'
  | 'zh'
  | 'ru'
  | 'kk'
  | 'uk'
  | 'el'
  | 'hi';

export type ResolvedLanguageId = Exclude<LanguageId, 'auto'>;

export type DialectId =
  | 'khaleeji'
  | 'egyptian'
  | 'levantine'
  | 'iraqi'
  | 'maghrebi'
  | 'fusha';

export type RomanizationStyle = 'apple' | 'academic' | 'clean' | 'arabizi';

export type OutputMode = 'replace' | 'append';

export interface LanguageMeta {
  id: LanguageId;
  label: string;
  nativeLabel: string;
  xmlLang: string;
  rtl?: boolean;
}

export interface DialectProfile {
  id: DialectId;
  label: string;
  arLabel: string;
  qaf: string;
  jeem: string;
  tha: string;
  dhal: string;
  dad: string;
  zaa: string;
  article: string;
  taaMarbuta: string;
  idafaTaa: string;
  wa: string;
  shortDefault: string;
  diphthongAi: string;
  suffixes: {
    ak: string;
    ich?: string;
    hom: string;
    kom: string;
    ha: string;
    na: string;
    i: string;
  };
}

export type LexiconEntry =
  | string
  | ({ default: string } & Partial<Record<DialectId, string>>);

export interface MultiwordExpression {
  words: string[];
  out: { default: string[] } & Partial<Record<DialectId, string[]>>;
  tag: string;
}

export type ExportProfile = 'strict-apple' | 'amll' | 'lyricsflow-rich';

export type SongPartType =
  | 'Verse'
  | 'Chorus'
  | 'PreChorus'
  | 'Bridge'
  | 'Intro'
  | 'Outro'
  | 'Instrumental'
  | 'Refrain'
  | 'Hook'
  | 'Interlude'
  | 'Spoken'
  | 'Custom';

export type VocalIntensity = 'whisper' | 'soft' | 'normal' | 'belt' | 'rap';

export type TimingMode = 'Word' | 'Line' | 'None';

export type WorkspaceTab =
  | 'lyrics'
  | 'edit'
  | 'sync'
  | 'timeline'
  | 'renderer'
  | 'output'
  | 'source';

export interface LinkedGroup {
  id: string;
  name: string;
  songPart: SongPartType;
  instanceLineIndices: number[][];
}

export interface TranslationTrack {
  lang: string;
  type: 'subtitle' | 'literal';
  lines: Record<string, string>; // keyed by line.key (e.g. "L1")
}

export interface TimelineCue {
  id: string;
  time: number;
  label: string;
  color?: string;
}

export interface MusicalGrid {
  bpm: number | null;
  key?: string;
  timeSignature?: string;
  offsetSec: number;
}

export interface ComposerNote {
  id: string;
  lineKey: string;
  text: string;
  status: 'open' | 'needs-review' | 'resolved';
  createdAt: number;
}

export interface TrackMetadata {
  title: string;
  artists: string[];
  album: string;
  year: string;
  isrc: string;
  explicit: boolean;
  timingMode: TimingMode;
  songwriters: string[];
  appleMusicId: string;
  spotifyId: string;
  ncmMusicId: string;
  qqMusicId: string;
  ttmlAuthorGithub: string;
  ttmlAuthorGithubLogin: string;
  copyright: string;
  coverDataUrl: string;
  audioDurationSec: number | null;
  audioSha256: string;
  customMeta: Record<string, string>;
}

export interface ValidationIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  lineIndex?: number;
  wordId?: string;
  timeSec?: number;
  autoFixable?: boolean;
}

export interface ProjectSnapshot {
  id: string;
  label: string;
  createdAt: number;
  ttmlXml: string;
  lineCount: number;
  timedPercent: number;
}

export interface SavedProjectRecord {
  id: string;
  title: string;
  artist: string;
  fileName: string;
  updatedAt: number;
  createdAt: number;
  timedPercent: number;
  language: LanguageId;
  dialect: DialectId;
  coverDataUrl: string;
  ttmlXml: string;
  metadata: TrackMetadata;
  translations: TranslationTrack[];
  cues: TimelineCue[];
  notes: ComposerNote[];
  musicalGrid: MusicalGrid;
  linkedGroups: LinkedGroup[];
  manualOverrides: Record<string, string[]>;
  bulkOverrides: Record<string, string | string[]>;
  snapshots: ProjectSnapshot[];
  elapsedSeconds: number;
}

export interface SongQueueItem {
  id: string;
  title: string;
  artist: string;
  isrc: string;
  geniusUrl: string;
  status: 'queued' | 'in-progress' | 'needs-review' | 'done';
  notes: string;
  createdAt: number;
  updatedAt: number;
}

export interface TTMLSpan {
  arabic: string;
  begin: string;
  end: string;
  isBg?: boolean;
  melisma?: boolean;
  pitch?: string;
}

export interface TTMLWord {
  id: string;
  arabic: string;
  isBg: boolean;
  isRawText?: boolean;
  trailingSpace: string;
  spans: TTMLSpan[];
  vocalized?: string;
  ruby?: string;
  ipa?: string;
  verified?: boolean;
  source?: 'auto' | 'lexicon' | 'dict' | 'manual';
}

export interface TTMLLine {
  index: number;
  key: string;
  begin: string;
  end: string;
  beginSec: number | null;
  endSec: number | null;
  agent: string;
  hasSpans: boolean;
  words: TTMLWord[];
  plainText: string;
  songPart?: SongPartType;
  sectionLabel?: string;
  groupId?: string;
  languageOverride?: ResolvedLanguageId;
  dialectOverride?: DialectId;
  intensity?: VocalIntensity;
  translation?: string;
}

export interface TTMLAgent {
  id: string;
  type: string;
  name: string;
}

export interface ParsedTTML {
  rawXml: string;
  musicName: string;
  artists: string[];
  agents: TTMLAgent[];
  lines: TTMLLine[];
}

export interface CustomRegexRule {
  id: string;
  pattern: string;
  replacement: string;
  flags?: string;
  enabled: boolean;
}

export interface TransliterateOptions {
  language: LanguageId;
  resolvedLanguage?: ResolvedLanguageId;
  xmlLang?: string;
  nahwVocative: boolean;
  nahwIdafa: boolean;
  sunLetters: boolean;
  gulfJeem: boolean;
  gulfKaskasa: boolean;
  style: RomanizationStyle;
  mode: OutputMode;
  prettyXml: boolean;
  exportProfile?: ExportProfile;
  customDict?: Record<string, string>;
  customRegexRules?: CustomRegexRule[];
  qafReflex?: 'g' | 'j' | 'q';
  jeemReflex?: 'g' | 'j' | 'zh';
  vocativeStyle?: 'space' | 'hyphen';
  dualEnding?: 'ayn' | 'een';
  koreanStyle?: 'rr' | 'mr' | 'kpop';
  kazakhPreset?: '2021' | '2023';
}

export interface ProcessedWord extends TTMLWord {
  latin: string;
  tags: Set<string>;
  lockedByPhrase?: boolean;
  spanLatin: string[];
  edited: boolean;
}

export interface ProcessedLine extends TTMLLine {
  words: ProcessedWord[];
}

export interface RendererState {
  playing: boolean;
  position: number;
  duration: number;
  hasAudioFile: boolean;
  audioFileName: string;
  showPronunciation: boolean;
  swapPronunciation: boolean;
}

export interface AppState {
  fileName: string;
  parsed: ParsedTTML | null;
  agents: TTMLAgent[];
  processedLines: ProcessedLine[];
  outputXml: string;
  activeTab: WorkspaceTab;
  dialect: DialectId;
  selectMode: boolean;
  selectedLines: Set<number>;
  options: Omit<TransliterateOptions, 'customDict'>;
  resolvedLanguage: ResolvedLanguageId;
  manualOverrides: Record<string, string[]>;
  bulkOverrides: Record<string, string | string[]>;
  customDict: Record<string, string>;
  editingWordId: string | null;
}
