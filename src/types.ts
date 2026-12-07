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

export interface TTMLSpan {
  arabic: string;
  begin: string;
  end: string;
  isBg?: boolean;
}

export interface TTMLWord {
  id: string;
  arabic: string;
  isBg: boolean;
  isRawText?: boolean;
  trailingSpace: string;
  spans: TTMLSpan[];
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
  customDict?: Record<string, string>;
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
  activeTab: 'lyrics' | 'renderer' | 'output' | 'source';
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
