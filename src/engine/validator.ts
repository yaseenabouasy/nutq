/*
 * LyricsFlow TTML Composer — Pre-Export TTML QA Validator & Lyric Best-Practices Engine
 * Detects timing, bounds, overlap, BG vocal, agent, metadata, Unicode, and span-parity issues
 * with 1-click auto-fixers and a 0-100 Readiness Score.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type {
  ProcessedLine,
  TrackMetadata,
  TTMLAgent,
  ValidationIssue,
} from '../types.ts';
import { autoFillLineBounds, cleanGapsAndOverlaps } from './timing-ops.ts';
import { parseTTMLTimestamp } from './ttml.ts';

const INVISIBLE_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const ISRC_RE = /^[A-Z]{2}-?[A-Z0-9]{3}-?\d{2}-?\d{5}$/i;

export type ValidationProfile = 'general' | 'apple-music' | 'amll' | 'arabic-hygiene';

export interface ValidationReport {
  profile: ValidationProfile;
  score: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  issues: ValidationIssue[];
}

export function validateTTMLProject(
  lines: ProcessedLine[],
  agents: TTMLAgent[],
  metadata?: Partial<TrackMetadata>,
  profile: ValidationProfile = 'general',
): ValidationReport {
  const issues: ValidationIssue[] = [];
  let seq = 1;
  const push = (issue: Omit<ValidationIssue, 'id'>): void => {
    issues.push({ id: `qa_${seq++}`, ...issue });
  };

  const agentIds = new Set(agents.map((a) => a.id));
  const usedAgents = new Set<string>();
  const seenKeys = new Set<string>();

  if (lines.length === 0) {
    push({
      severity: 'error',
      code: 'EMPTY_TRACK',
      message: 'Track has no lyric lines.',
    });
  }

  if (metadata) {
    if (!metadata.title?.trim()) {
      push({ severity: 'warning', code: 'MISSING_TITLE', message: 'Track title metadata is empty.' });
    }
    if (!metadata.artists || metadata.artists.filter(Boolean).length === 0) {
      push({ severity: 'warning', code: 'MISSING_ARTIST', message: 'Artist metadata is empty.' });
    }
    if (!metadata.songwriters || metadata.songwriters.length === 0) {
      push({
        severity: 'info',
        code: 'MISSING_SONGWRITERS',
        message: 'No songwriter credits added (<songwriters>).',
      });
    }
    if (metadata.isrc && !ISRC_RE.test(metadata.isrc.trim())) {
      push({
        severity: 'warning',
        code: 'INVALID_ISRC',
        message: `ISRC "${metadata.isrc}" does not match CC-XXX-YY-NNNNN format.`,
      });
    }
  }

  let prevLineBegin = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNum = i + 1;

    if (seenKeys.has(line.key)) {
      push({
        severity: 'error',
        code: 'DUPLICATE_KEY',
        message: `Line ${lineNum}: duplicate itunes:key "${line.key}".`,
        lineIndex: i,
        autoFixable: true,
      });
    }
    seenKeys.add(line.key);

    if (line.agent) {
      usedAgents.add(line.agent);
      if (agentIds.size > 0 && !agentIds.has(line.agent)) {
        push({
          severity: 'error',
          code: 'UNKNOWN_AGENT',
          message: `Line ${lineNum}: references undeclared agent "${line.agent}".`,
          lineIndex: i,
        });
      }
    }

    if (line.beginSec == null || line.endSec == null) {
      push({
        severity: 'error',
        code: 'UNTIMED_LINE',
        message: `Line ${lineNum}: missing begin or end timestamp.`,
        lineIndex: i,
      });
    } else {
      if (line.endSec <= line.beginSec) {
        push({
          severity: 'error',
          code: 'NON_POSITIVE_LINE',
          message: `Line ${lineNum}: end (${line.end}) must be after begin (${line.begin}).`,
          lineIndex: i,
          timeSec: line.beginSec,
          autoFixable: true,
        });
      }
      if (prevLineBegin >= 0 && line.beginSec < prevLineBegin - 0.001) {
        push({
          severity: 'warning',
          code: 'OUT_OF_ORDER_LINE',
          message: `Line ${lineNum}: starts before the previous line (${line.begin}).`,
          lineIndex: i,
          timeSec: line.beginSec,
        });
      }
      prevLineBegin = line.beginSec;
    }

    if (INVISIBLE_UNICODE_RE.test(line.plainText)) {
      push({
        severity: 'warning',
        code: 'INVISIBLE_UNICODE',
        message: `Line ${lineNum}: contains invisible BiDi/zero-width control characters.`,
        lineIndex: i,
        autoFixable: true,
      });
    }

    if (/\s{2,}/.test(line.plainText)) {
      push({
        severity: 'info',
        code: 'DOUBLE_SPACE',
        message: `Line ${lineNum}: contains consecutive spaces.`,
        lineIndex: i,
        autoFixable: true,
      });
    }

    let prevWordEnd = -1;
    for (const w of line.words) {
      if (w.spans.length > 1 && w.spanLatin.length !== w.spans.length) {
        push({
          severity: 'warning',
          code: 'SPAN_PARITY',
          message: `Line ${lineNum} ("${w.arabic}"): transliteration span count differs from lyric spans.`,
          lineIndex: i,
          wordId: w.id,
        });
      }

      if (!line.hasSpans) continue;
      for (const sp of w.spans) {
        const sb = parseTTMLTimestamp(sp.begin);
        const se = parseTTMLTimestamp(sp.end);
        if (sb == null || se == null) {
          push({
            severity: 'error',
            code: 'UNTIMED_WORD',
            message: `Line ${lineNum} ("${sp.arabic}"): word span is missing timing.`,
            lineIndex: i,
            wordId: w.id,
          });
          continue;
        }
        if (se <= sb) {
          push({
            severity: 'error',
            code: 'NON_POSITIVE_WORD',
            message: `Line ${lineNum} ("${sp.arabic}"): zero or negative duration.`,
            lineIndex: i,
            wordId: w.id,
            timeSec: sb,
            autoFixable: true,
          });
        } else if (se - sb > 12) {
          push({
            severity: 'warning',
            code: 'LONG_HELD_WORD',
            message: `Line ${lineNum} ("${sp.arabic}"): held for ${(se - sb).toFixed(1)}s — verify end tap.`,
            lineIndex: i,
            wordId: w.id,
            timeSec: sb,
          });
        }

        if (prevWordEnd >= 0 && sb < prevWordEnd - 0.005 && !sp.isBg && !w.isBg) {
          push({
            severity: 'warning',
            code: 'WORD_OVERLAP',
            message: `Line ${lineNum} ("${sp.arabic}"): overlaps previous word by ${Math.round((prevWordEnd - sb) * 1000)}ms.`,
            lineIndex: i,
            wordId: w.id,
            timeSec: sb,
            autoFixable: true,
          });
        }
        if (!sp.isBg && !w.isBg) prevWordEnd = se;

        if (line.beginSec != null && line.endSec != null) {
          if (sb < line.beginSec - 0.02 || se > line.endSec + 0.02) {
            push({
              severity: 'warning',
              code: 'WORD_OUT_OF_BOUNDS',
              message: `Line ${lineNum} ("${sp.arabic}"): extends outside parent line bounds.`,
              lineIndex: i,
              wordId: w.id,
              timeSec: sb,
              autoFixable: true,
            });
          }
        }
      }
    }
  }

  for (const ag of agents) {
    if (!usedAgents.has(ag.id)) {
      push({
        severity: 'info',
        code: 'UNUSED_AGENT',
        message: `Declared singer "${ag.name || ag.id}" (${ag.id}) is not assigned to any line.`,
      });
    }
  }

  // Profile-Specific Strict Checks (#74 Apple Music, #75 AMLL, #76 Arabic Hygiene)
  if (profile === 'apple-music') {
    const validAppleAgent = /^(v\d+|v1000|composer|narrator)$/i;
    if (!metadata?.title?.trim()) {
      push({ severity: 'error', code: 'APPLE_TITLE', message: 'Apple Music submission requires <ttm:title>.' });
    }
    if (!metadata?.artists || metadata.artists.filter(Boolean).length === 0) {
      push({ severity: 'error', code: 'APPLE_ARTIST', message: 'Apple Music submission requires at least 1 artist.' });
    }
    const agentLastEnd = new Map<string, number>();
    lines.forEach((line, idx) => {
      const ln = idx + 1;
      if (!/^L\d+$/i.test(line.key)) {
        push({ severity: 'error', code: 'APPLE_KEY_FORMAT', message: `Line ${ln}: Apple Music requires itunes:key "L${ln}", got "${line.key}".`, lineIndex: idx, autoFixable: true });
      }
      if (!line.agent || !validAppleAgent.test(line.agent)) {
        push({ severity: 'warning', code: 'APPLE_AGENT_ID', message: `Line ${ln}: Apple Music prefers agent IDs v1, v2, or v1000 (got "${line.agent || 'none'}").`, lineIndex: idx });
      }
      if (line.words.length === 0) {
        push({ severity: 'error', code: 'APPLE_EMPTY_LINE', message: `Line ${ln}: empty <p> element not allowed.`, lineIndex: idx });
      }
      if (line.agent && line.beginSec != null && line.endSec != null) {
        const prev = agentLastEnd.get(line.agent);
        if (prev != null && line.beginSec < prev - 0.01) {
          push({ severity: 'error', code: 'APPLE_SAME_AGENT_OVERLAP', message: `Line ${ln}: overlaps earlier line for same agent "${line.agent}".`, lineIndex: idx, timeSec: line.beginSec });
        }
        agentLastEnd.set(line.agent, Math.max(prev ?? 0, line.endSec));
      }
    });
  } else if (profile === 'amll') {
    if (!metadata?.appleMusicId && !metadata?.spotifyId) {
      push({ severity: 'warning', code: 'AMLL_PLATFORM_ID', message: 'AMLL database recommends linking an Apple Music or Spotify track ID.' });
    }
    if (!metadata?.ttmlAuthorGithubLogin?.trim()) {
      push({ severity: 'info', code: 'AMLL_AUTHOR', message: 'AMLL metadata convention recommends ttmlAuthorGithub login.' });
    }
    lines.forEach((line, idx) => {
      const ln = idx + 1;
      if (!line.agent) {
        push({ severity: 'warning', code: 'AMLL_MISSING_AGENT', message: `Line ${ln}: AMLL expects ttm:agent on every <p>.`, lineIndex: idx });
      }
      const untimedWords = line.words.filter((w) => w.spans.some((s) => !s.begin || !s.end));
      if (line.hasSpans && untimedWords.length > 0) {
        push({ severity: 'error', code: 'AMLL_UNTIMED_SPAN', message: `Line ${ln}: ${untimedWords.length} word(s) missing syllable/word begin/end timings.`, lineIndex: idx });
      }
    });
  } else if (profile === 'arabic-hygiene') {
    const AR_CHAR = /[\u0600-\u06FF]/;
    const MIXED_LATIN = /[A-Za-z]/;
    const BAD_PUNCT_SPACE = /[،؟؛](?=[^\s"”’)\]])/;
    lines.forEach((line, idx) => {
      const ln = idx + 1;
      const text = line.plainText || line.words.map((w) => w.arabic).join(' ');
      if (BAD_PUNCT_SPACE.test(text)) {
        push({ severity: 'warning', code: 'AR_PUNCT_SPACE', message: `Line ${ln}: missing space after Arabic punctuation (، or ؟).`, lineIndex: idx, timeSec: line.beginSec ?? undefined });
      }
      if (/\s{2,}/.test(text)) {
        push({ severity: 'warning', code: 'AR_DOUBLE_SPACE', message: `Line ${ln}: contains double spaces.`, lineIndex: idx, autoFixable: true });
      }
      for (const w of line.words) {
        if (AR_CHAR.test(w.arabic) && MIXED_LATIN.test(w.arabic)) {
          push({ severity: 'error', code: 'AR_MIXED_LATIN', message: `Line ${ln} ("${w.arabic}"): contains stray Latin letter inside Arabic word.`, lineIndex: idx, wordId: w.id, timeSec: line.beginSec ?? undefined });
        }
        if (INVISIBLE_UNICODE_RE.test(w.arabic)) {
          push({ severity: 'warning', code: 'AR_BIDI_MARK', message: `Line ${ln} ("${w.arabic}"): stray invisible BiDi control character.`, lineIndex: idx, wordId: w.id, autoFixable: true });
        }
      }
    });
  }

  const errorCount = issues.filter((x) => x.severity === 'error').length;
  const warningCount = issues.filter((x) => x.severity === 'warning').length;
  const infoCount = issues.filter((x) => x.severity === 'info').length;
  const score = Math.max(0, Math.min(100, 100 - errorCount * 12 - warningCount * 4 - infoCount));

  return { profile, score, errorCount, warningCount, infoCount, issues };
}

/**
 * Apply safe 1-click auto-fixes: re-index duplicate keys, strip invisible Unicode,
 * resolve overlaps/negative spans, and recalculate parent line bounds.
 */
export function autoFixTTMLIssues(lines: ProcessedLine[]): number {
  let fixes = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const expectedKey = `L${i + 1}`;
    if (line.key !== expectedKey) {
      line.key = expectedKey;
      fixes++;
    }
    for (const w of line.words) {
      const cleaned = w.arabic.replace(INVISIBLE_UNICODE_RE, '');
      if (cleaned !== w.arabic) {
        w.arabic = cleaned;
        fixes++;
      }
      if (!line.hasSpans) continue;
      for (const sp of w.spans) {
        const spClean = sp.arabic.replace(INVISIBLE_UNICODE_RE, '');
        if (spClean !== sp.arabic) {
          sp.arabic = spClean;
          fixes++;
        }
      }
    }
    line.plainText = line.words.map((w) => w.arabic).join(' ').replace(/\s{2,}/g, ' ').trim();
  }
  fixes += cleanGapsAndOverlaps(lines, 0.04, 0.05);
  fixes += autoFillLineBounds(lines);
  return fixes;
}
