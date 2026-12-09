/*
 * LyricsFlow TTML Composer — Multi-Language Smart Syllabifier & Learned Word Splits
 * Supports Arabic (harakat/CV-CVV-aware), English, Romance/Germanic, Japanese mora,
 * Korean Hangul, Chinese Hanzi, Cyrillic, and Greek — plus proportional split timing.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type { ProcessedLine, ProcessedWord, ResolvedLanguageId, TTMLSpan } from '../types.ts';
import {
  CYRILLIC_RE,
  GREEK_RE,
  HANGUL_RE,
  HANZI_RE,
  KANA_RE,
} from './multilang.ts';
import { formatTTMLTimestamp } from './ttml-composer.ts';
import { parseTTMLTimestamp } from './ttml.ts';
import { hasArabic } from './utils.ts';

const SMALL_KANA_RE = /[ゃゅょぁぃぅぇぉっャュョァィゥェォッー]/;
const LATIN_VOWEL_RE = /[aeiouyàáâãäåèéêëìíîïòóôõöùúûüýÿ]/i;
const CYRILLIC_VOWEL_RE = /[аеёиоуыэюяәөұүієії]/i;
const GREEK_VOWEL_RE = /[αεηιουωάέήίόύώ]/i;
const ARABIC_MADD_RE = /[اويىآ]/;
const ARABIC_DIACRITIC_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/;
const ARABIC_SHORT_VOWEL_RE = /[\u064B-\u0650]/;
const ARABIC_SUKUN_RE = /\u0652/;

export interface GraphemeUnit {
  text: string;
  start: number;
  end: number;
}

/**
 * Segment text into grapheme clusters, ensuring Arabic combining harakat/shadda/sukun
 * stay bound to their base letter so syllable splits never orphan diacritics.
 */
export function graphemeUnits(text: string): GraphemeUnit[] {
  if (!text) return [];
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const raw: GraphemeUnit[] = [];
    for (const part of seg.segment(text)) {
      const start = part.index;
      const end = start + part.segment.length;
      if (raw.length > 0 && ARABIC_DIACRITIC_RE.test(part.segment) && !/[^\u064B-\u065F\u0670\u06D6-\u06ED]/.test(part.segment)) {
        raw[raw.length - 1]!.text += part.segment;
        raw[raw.length - 1]!.end = end;
      } else {
        raw.push({ text: part.segment, start, end });
      }
    }
    return raw;
  }

  const out: GraphemeUnit[] = [];
  let idx = 0;
  for (const ch of Array.from(text)) {
    const start = idx;
    const end = idx + ch.length;
    idx = end;
    if (out.length > 0 && ARABIC_DIACRITIC_RE.test(ch)) {
      out[out.length - 1]!.text += ch;
      out[out.length - 1]!.end = end;
    } else {
      out.push({ text: ch, start, end });
    }
  }
  return out;
}

/**
 * Split a string at sorted UTF-16 code-unit boundary points.
 */
export function splitTextAtPoints(text: string, points: readonly number[]): string[] {
  if (!text) return [];
  const valid = Array.from(new Set(points))
    .filter((p) => p > 0 && p < text.length)
    .sort((a, b) => a - b);
  if (valid.length === 0) return [text];
  const parts: string[] = [];
  let cursor = 0;
  for (const pt of valid) {
    parts.push(text.slice(cursor, pt));
    cursor = pt;
  }
  parts.push(text.slice(cursor));
  return parts.filter(Boolean);
}

/**
 * Given split points on source text (e.g. Arabic), infer matching proportional split points
 * on target text (e.g. Romanization), snapped to grapheme boundaries.
 */
export function inferPairedSplitPoints(
  sourceText: string,
  sourcePoints: readonly number[],
  targetText: string,
): number[] {
  if (!sourceText || !targetText || sourcePoints.length === 0) return [];
  const targetUnits = graphemeUnits(targetText);
  if (targetUnits.length <= 1) return [];
  const boundaries = targetUnits.slice(0, -1).map((u) => u.end);
  const used = new Set<number>();
  const out: number[] = [];

  for (const pt of [...sourcePoints].sort((a, b) => a - b)) {
    const ratio = pt / sourceText.length;
    const ideal = Math.round(ratio * targetText.length);
    let best = boundaries[0]!;
    let bestDist = Infinity;
    for (const b of boundaries) {
      if (used.has(b)) continue;
      const dist = Math.abs(b - ideal);
      if (dist < bestDist) {
        bestDist = dist;
        best = b;
      }
    }
    used.add(best);
    out.push(best);
  }
  return out.sort((a, b) => a - b);
}

function splitPunctuationEdges(word: string): { lead: string; core: string; trail: string } {
  const m = word.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
  if (!m) return { lead: '', core: word, trail: '' };
  return { lead: m[1] || '', core: m[2] || '', trail: m[3] || '' };
}

function attachEdges(parts: string[], lead: string, trail: string): string[] {
  if (parts.length === 0) return [lead + trail].filter(Boolean);
  const out = [...parts];
  out[0] = lead + out[0]!;
  out[out.length - 1] = out[out.length - 1]! + trail;
  return out;
}

function syllabifyJapanese(core: string): string[] {
  const chars = Array.from(core);
  const out: string[] = [];
  for (const ch of chars) {
    if (out.length > 0 && SMALL_KANA_RE.test(ch)) {
      out[out.length - 1] += ch;
    } else {
      out.push(ch);
    }
  }
  return out;
}

function isArabicMaddUnit(unit: string | undefined): boolean {
  if (!unit) return false;
  const base = unit[0] || '';
  if (!ARABIC_MADD_RE.test(base)) return false;
  // A و or ي carrying its own explicit short vowel is a consonant onset, not a long vowel
  if ((base === 'و' || base === 'ي') && ARABIC_SHORT_VOWEL_RE.test(unit)) return false;
  return true;
}

function syllabifyVocalizedArabic(units: string[]): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < units.length) {
    let syl = units[i]!;
    i++;

    // Attach long vowel (CVV) if next is a madd letter without its own short vowel
    if (i < units.length && isArabicMaddUnit(units[i]) && !ARABIC_SUKUN_RE.test(syl)) {
      syl += units[i]!;
      i++;
    }

    // Attach closed coda consonant carrying sukun (CVC / CVVC)
    if (i < units.length && ARABIC_SUKUN_RE.test(units[i]!)) {
      syl += units[i]!;
      i++;
    } else if (i === units.length - 1 && !ARABIC_SHORT_VOWEL_RE.test(units[i]!)) {
      // Attach bare final consonant as coda instead of leaving a single-letter orphan
      syl += units[i]!;
      i++;
    }

    parts.push(syl);
  }
  return parts;
}

function syllabifyArabic(core: string): string[] {
  // Group base letters with their trailing harakat/shadda/sukun
  const units = graphemeUnits(core).map((u) => u.text);
  if (units.length <= 2) return [core];

  // Use prosodic CV/CVV/CVC/CVVC syllabifier only when real short-vowel harakat exist
  if (ARABIC_SHORT_VOWEL_RE.test(core)) {
    const vocalized = syllabifyVocalizedArabic(units);
    if (vocalized.length > 0) return vocalized;
  }

  const parts: string[] = [];
  let i = 0;

  // Keep clitic + definite article (والـ / بالـ / فالـ / كالـ) or definite article (الـ) together
  if (
    units.length >= 5 &&
    /^[وبفك]/.test(units[0]!) &&
    units[1]!.startsWith('ا') &&
    units[2]!.startsWith('ل')
  ) {
    parts.push(units[0]! + units[1]! + units[2]!);
    i = 3;
  } else if (units.length >= 4 && units[0]!.startsWith('ا') && units[1]!.startsWith('ل')) {
    parts.push(units[0]! + units[1]!);
    i = 2;
  }

  while (i < units.length) {
    const rem = units.length - i;
    if (rem === 1) {
      if (parts.length > 0) {
        parts[parts.length - 1] += units[i]!;
      } else {
        parts.push(units[i]!);
      }
      break;
    }

    const u0 = units[i]!;
    const u1 = units[i + 1]!;
    const u2 = units[i + 2];
    const u3 = units[i + 3];

    // CVV: consonant followed by long vowel (provided the long vowel isn't itself the onset before another long vowel)
    if (isArabicMaddUnit(u1) && (!u2 || !isArabicMaddUnit(u2))) {
      if (rem === 3 && !isArabicMaddUnit(u2)) {
        // CVVC at word end (e.g. لام in سلام, تاق in مشتاق)
        parts.push(u0 + u1 + u2!);
        i += 3;
      } else {
        parts.push(u0 + u1);
        i += 2;
      }
      continue;
    }

    // CV before an upcoming CVV (e.g. س | لام, ح | بي | بي, ع | يو | ني)
    if (u2 && isArabicMaddUnit(u2) && (!u3 || !isArabicMaddUnit(u3))) {
      parts.push(u0);
      i += 1;
      continue;
    }

    // CVC closed syllable (e.g. قل | بي, مش | تاق, دن | يا)
    if (rem === 3 && !isArabicMaddUnit(u2)) {
      parts.push(u0 + u1 + u2!);
      i += 3;
    } else {
      parts.push(u0 + u1);
      i += 2;
    }
  }

  return parts.length > 0 ? parts : [core];
}

function syllabifyByVowelNucleus(core: string, vowelRe: RegExp): string[] {
  const chars = Array.from(core);
  if (chars.length <= 3) return [core];

  const nuclei: { start: number; end: number }[] = [];
  let i = 0;
  while (i < chars.length) {
    if (vowelRe.test(chars[i]!)) {
      const start = i;
      while (i < chars.length && vowelRe.test(chars[i]!)) i++;
      nuclei.push({ start, end: i });
    } else {
      i++;
    }
  }

  // Trailing silent 'e' in English
  if (
    nuclei.length > 1 &&
    chars[chars.length - 1]?.toLowerCase() === 'e' &&
    nuclei[nuclei.length - 1]!.start === chars.length - 1
  ) {
    nuclei.pop();
  }

  if (nuclei.length <= 1) return [core];

  const parts: string[] = [];
  let cursor = 0;
  for (let n = 0; n < nuclei.length - 1; n++) {
    const curEnd = nuclei[n]!.end;
    const nextStart = nuclei[n + 1]!.start;
    const gap = nextStart - curEnd;
    const cut = gap <= 1 ? curEnd : curEnd + Math.floor(gap / 2);
    parts.push(chars.slice(cursor, cut).join(''));
    cursor = cut;
  }
  parts.push(chars.slice(cursor).join(''));
  return parts.filter(Boolean);
}

/**
 * Syllabify a single word using learned overrides first, then language-specific rules.
 */
export function syllabifyWord(
  word: string,
  lang?: ResolvedLanguageId,
  learnedSplits?: Record<string, string[]>,
): string[] {
  const trimmed = word.trim();
  if (!trimmed) return [];

  const normKey = trimmed.toLowerCase();
  if (
    learnedSplits &&
    Object.prototype.hasOwnProperty.call(learnedSplits, normKey) &&
    learnedSplits[normKey]!.length > 0
  ) {
    return [...learnedSplits[normKey]!];
  }

  const { lead, core, trail } = splitPunctuationEdges(trimmed);
  if (!core) return [trimmed];

  let parts: string[];
  if (KANA_RE.test(core)) {
    parts = syllabifyJapanese(core);
  } else if (HANGUL_RE.test(core) || HANZI_RE.test(core)) {
    parts = Array.from(core);
  } else if (hasArabic(core) || lang === 'ar') {
    parts = syllabifyArabic(core);
  } else if (CYRILLIC_RE.test(core) || lang === 'ru' || lang === 'kk' || lang === 'uk') {
    parts = syllabifyByVowelNucleus(core, CYRILLIC_VOWEL_RE);
  } else if (GREEK_RE.test(core) || lang === 'el') {
    parts = syllabifyByVowelNucleus(core, GREEK_VOWEL_RE);
  } else {
    parts = syllabifyByVowelNucleus(core, LATIN_VOWEL_RE);
  }

  return attachEdges(parts, lead, trail);
}

/**
 * Syllabify a full line of text into an array of per-word syllable arrays.
 */
export function syllabifyText(
  text: string,
  lang?: ResolvedLanguageId,
  learnedSplits?: Record<string, string[]>,
): string[][] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => syllabifyWord(w, lang, learnedSplits));
}

/**
 * Split a timed word into multiple timed spans proportionally by character weight.
 */
export function splitWordWithTimings(word: ProcessedWord, syllables: string[]): TTMLSpan[] {
  if (syllables.length <= 1) {
    return [
      {
        arabic: syllables[0] ?? word.arabic,
        begin: word.spans[0]?.begin || '',
        end: word.spans[word.spans.length - 1]?.end || '',
        isBg: word.isBg,
      },
    ];
  }

  const startSec = parseTTMLTimestamp(word.spans[0]?.begin || '');
  const endSec = parseTTMLTimestamp(word.spans[word.spans.length - 1]?.end || '');
  const weights = syllables.map((s) => Math.max(1, s.length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  if (startSec == null || endSec == null || endSec <= startSec) {
    return syllables.map((s) => ({
      arabic: s,
      begin: '',
      end: '',
      isBg: word.isBg,
    }));
  }

  const dur = endSec - startSec;
  let cursor = startSec;
  return syllables.map((s, idx) => {
    const share = (weights[idx]! / totalWeight) * dur;
    const next = idx === syllables.length - 1 ? endSec : cursor + share;
    const span: TTMLSpan = {
      arabic: s,
      begin: formatTTMLTimestamp(cursor),
      end: formatTTMLTimestamp(next),
      isBg: word.isBg,
    };
    cursor = next;
    return span;
  });
}

/**
 * Combine matching consecutive words (e.g. ["gon", "na"] -> "gonna") across all lines.
 */
export function combineWordsAcrossLines(
  lines: ProcessedLine[],
  sequence: string[],
  joiner = '',
  ignoreCase = true,
): number {
  if (sequence.length < 2) return 0;
  const target = sequence.map((s) => (ignoreCase ? s.trim().toLowerCase() : s.trim()));
  let mergedCount = 0;

  for (const line of lines) {
    let i = 0;
    while (i <= line.words.length - target.length) {
      let match = true;
      for (let k = 0; k < target.length; k++) {
        const wText = line.words[i + k]!.arabic.trim();
        const cmp = ignoreCase ? wText.toLowerCase() : wText;
        if (cmp !== target[k]) {
          match = false;
          break;
        }
      }
      if (!match) {
        i++;
        continue;
      }

      const slice = line.words.slice(i, i + target.length);
      const first = slice[0]!;
      const last = slice[slice.length - 1]!;
      const combinedArabic = slice.map((w) => w.arabic).join(joiner);
      const combinedLatin = slice.map((w) => w.latin).join(joiner);
      const combinedSpans: TTMLSpan[] = slice.flatMap((w) =>
        w.spans.length > 0 ? w.spans : [{ arabic: w.arabic, begin: '', end: '', isBg: w.isBg }],
      );

      const merged: ProcessedWord = {
        ...first,
        arabic: combinedArabic,
        latin: combinedLatin,
        trailingSpace: last.trailingSpace,
        spans: combinedSpans,
        spanLatin: slice.flatMap((w) => w.spanLatin),
      };

      line.words.splice(i, target.length, merged);
      mergedCount++;
      i++;
    }
    line.plainText = line.words.map((w) => w.arabic).join(' ');
  }
  return mergedCount;
}
