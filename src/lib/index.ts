/*
 * LyricsFlow TTML Composer — Standalone Importable Engine Module
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 *
 * Pure TypeScript/ESM entry point for reusing LyricsFlow's multi-language
 * transliteration, TTML parsing/serialization, and LRC/SRT converters
 * programmatically without any browser DOM dependency.
 */

import { DOMParser as XmlDomParser, XMLSerializer as XmlDomSerializer } from '@xmldom/xmldom';
import { DIALECTS } from '../config/dialects.ts';

if (typeof globalThis.DOMParser === 'undefined') {
  (globalThis as unknown as { DOMParser: unknown }).DOMParser = XmlDomParser;
}
if (typeof globalThis.XMLSerializer === 'undefined') {
  (globalThis as unknown as { XMLSerializer: unknown }).XMLSerializer = XmlDomSerializer;
}
import {
  detectLyricsFormat,
  exportToASS,
  exportToJSON,
  exportToLRC,
  exportToSRT,
  exportToVTT,
  type LyricsFormat,
  lrcToTTML,
  qrcToTTML,
  srtToTTML,
} from '../engine/formats.ts';
import { plainTextToTTML, parseGeniusInput } from '../engine/import-sources.ts';
import {
  createLinkedGroup,
  detectRepeatedSections,
  propagateGroupTimings,
} from '../engine/linked-groups.ts';
import {
  combineWordsAcrossLines,
  splitWordWithTimings,
  syllabifyText,
  syllabifyWord,
} from '../engine/syllabifier.ts';
import {
  applyTwoPointDrift,
  autoDistributeWordTimings,
  autoFillLineBounds,
  cleanGapsAndOverlaps,
  quantizeToBeatGrid,
  shiftTimestamps,
  stretchTimestamps,
} from '../engine/timing-ops.ts';
import { formatTTMLTimestamp, serializeComposerTTML } from '../engine/ttml-composer.ts';
import { sanitizeInvisibleUnicode } from '../engine/utils.ts';
import { autoFixTTMLIssues, validateTTMLProject } from '../engine/validator.ts';
import {
  detectTrackLanguage,
  detectWordLanguage,
  getLanguageMeta,
  getXmlLangForLanguage,
  LANGUAGES,
} from '../engine/multilang.ts';
import { transliterateLineWords } from '../engine/transliterator.ts';
import {
  alignWordToSpans,
  buildOutputTTML,
  parseTTML,
  parseTTMLTimestamp,
  sanitizeXmlId,
} from '../engine/ttml.ts';
import type {
  DialectId,
  LanguageId,
  OutputMode,
  ParsedTTML,
  ProcessedLine,
  ProcessedWord,
  ResolvedLanguageId,
  RomanizationStyle,
  TransliterateOptions,
  TTMLAgent,
  TTMLWord,
} from '../types.ts';

export {
  alignWordToSpans,
  applyTwoPointDrift,
  autoDistributeWordTimings,
  autoFillLineBounds,
  autoFixTTMLIssues,
  buildOutputTTML,
  cleanGapsAndOverlaps,
  combineWordsAcrossLines,
  createLinkedGroup,
  detectLyricsFormat,
  detectRepeatedSections,
  detectTrackLanguage,
  detectWordLanguage,
  DIALECTS,
  exportToASS,
  exportToJSON,
  exportToLRC,
  exportToSRT,
  exportToVTT,
  formatTTMLTimestamp,
  getLanguageMeta,
  getXmlLangForLanguage,
  LANGUAGES,
  lrcToTTML,
  parseGeniusInput,
  parseTTML,
  parseTTMLTimestamp,
  plainTextToTTML,
  propagateGroupTimings,
  qrcToTTML,
  quantizeToBeatGrid,
  sanitizeXmlId,
  serializeComposerTTML,
  shiftTimestamps,
  splitWordWithTimings,
  srtToTTML,
  stretchTimestamps,
  syllabifyText,
  syllabifyWord,
  transliterateLineWords,
  validateTTMLProject,
};

export type {
  DialectId,
  LanguageId,
  LyricsFormat,
  OutputMode,
  ParsedTTML,
  ProcessedLine,
  ProcessedWord,
  ResolvedLanguageId,
  RomanizationStyle,
  TransliterateOptions,
  TTMLAgent,
};

export interface SimpleTransliterateConfig {
  language?: LanguageId;
  dialect?: DialectId;
  style?: RomanizationStyle;
  nahwVocative?: boolean;
  nahwIdafa?: boolean;
  sunLetters?: boolean;
  gulfJeem?: boolean;
  gulfKaskasa?: boolean;
  customDict?: Record<string, string>;
}

export interface TTMLTransliterateConfig extends SimpleTransliterateConfig {
  mode?: OutputMode;
  prettyXml?: boolean;
  fileName?: string;
}

function buildOptions(
  cfg: TTMLTransliterateConfig,
  resolvedLanguage: ResolvedLanguageId,
): TransliterateOptions {
  return {
    language: cfg.language ?? 'auto',
    resolvedLanguage,
    xmlLang: getXmlLangForLanguage(resolvedLanguage),
    nahwVocative: cfg.nahwVocative ?? true,
    nahwIdafa: cfg.nahwIdafa ?? true,
    sunLetters: cfg.sunLetters ?? true,
    gulfJeem: cfg.gulfJeem ?? false,
    gulfKaskasa: cfg.gulfKaskasa ?? false,
    style: cfg.style ?? 'apple',
    mode: cfg.mode ?? 'replace',
    prettyXml: cfg.prettyXml ?? true,
    customDict: cfg.customDict,
  };
}

/**
 * Convert LRC, Enhanced LRC, SRT, or TTML input into normalized TTML XML.
 */
export function convertLyricsToTTML(raw: string, fileName = ''): string {
  const format = detectLyricsFormat(raw, fileName);
  if (format === 'lrc') return lrcToTTML(raw);
  if (format === 'srt') return srtToTTML(raw);
  return raw;
}

/**
 * Transliterate plain text (single line or multi-line) using LyricsFlow's engine.
 */
export function transliterateText(
  text: string,
  config: SimpleTransliterateConfig = {},
): string {
  const cleaned = sanitizeInvisibleUnicode(String(text || ''));
  const lines = cleaned.split(/\r?\n/);
  const dialectId = config.dialect ?? 'khaleeji';
  const dialectProfile = DIALECTS[dialectId];
  const resolvedLanguage: ResolvedLanguageId =
    config.language && config.language !== 'auto'
      ? config.language
      : detectTrackLanguage(lines);
  const opts = buildOptions(config, resolvedLanguage);

  return lines
    .map((line, lineIdx) => {
      const tokens = line.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return '';
      const words: TTMLWord[] = tokens.map((tok, wordIdx) => ({
        id: `l${lineIdx}_w${wordIdx}`,
        arabic: tok,
        isBg: false,
        trailingSpace: wordIdx < tokens.length - 1 ? ' ' : '',
        spans: [],
      }));
      const out = transliterateLineWords(words, dialectProfile, opts);
      return out.map((w) => w.latin).join(' ');
    })
    .join('\n');
}

/**
 * Parse and transliterate a full TTML, LRC, Enhanced LRC, or SRT document.
 */
export function transliterateTTML(
  rawInput: string,
  config: TTMLTransliterateConfig = {},
): {
  ttml: string;
  parsed: ParsedTTML;
  processedLines: ProcessedLine[];
  resolvedLanguage: ResolvedLanguageId;
} {
  const xmlInput = convertLyricsToTTML(rawInput, config.fileName ?? '');
  const parsed = parseTTML(xmlInput);
  const dialectId = config.dialect ?? 'khaleeji';
  const dialectProfile = DIALECTS[dialectId];
  const resolvedLanguage: ResolvedLanguageId =
    config.language && config.language !== 'auto'
      ? config.language
      : detectTrackLanguage(parsed.lines.map((l) => l.plainText));
  const opts = buildOptions(config, resolvedLanguage);

  const processedLines: ProcessedLine[] = parsed.lines.map((line) => {
    const results = transliterateLineWords(line.words, dialectProfile, opts);
    const words: ProcessedWord[] = results.map((w) => {
      const spanLatin =
        w.spans.length > 1
          ? alignWordToSpans(
              w.latin,
              w.spans.map((s) => s.arabic),
              dialectProfile,
              opts,
            )
          : [w.latin];
      return {
        ...w,
        spanLatin,
        edited: false,
      };
    });
    return { ...line, words };
  });

  const ttml = buildOutputTTML(parsed, processedLines, parsed.agents, opts);
  return { ttml, parsed, processedLines, resolvedLanguage };
}
