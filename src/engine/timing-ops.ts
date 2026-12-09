/*
 * LyricsFlow TTML Composer — Bulk Timing & Time-Manipulation Operations
 * Shift, Time Stretch, 2-Point Drift Fix, Auto-Fill Line Bounds, Auto-Distribute Words,
 * Micro-Gap Removal, Overlap Resolution, and Beat Grid Quantization.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type { ProcessedLine } from '../types.ts';
import { formatTTMLTimestamp } from './ttml-composer.ts';
import { parseTTMLTimestamp } from './ttml.ts';

function clampTime(sec: number): number {
  return Math.max(0, Math.round(sec * 1000) / 1000);
}

/**
 * Shift all timestamps (or selected line indices) by `deltaSec` seconds.
 */
export function shiftTimestamps(
  lines: ProcessedLine[],
  deltaSec: number,
  selectedIndices?: Set<number>,
): number {
  let touched = 0;
  for (let i = 0; i < lines.length; i++) {
    if (selectedIndices && selectedIndices.size > 0 && !selectedIndices.has(i)) continue;
    const line = lines[i]!;
    if (line.beginSec != null) {
      line.beginSec = clampTime(line.beginSec + deltaSec);
      line.begin = formatTTMLTimestamp(line.beginSec);
    }
    if (line.endSec != null) {
      line.endSec = clampTime(line.endSec + deltaSec);
      line.end = formatTTMLTimestamp(line.endSec);
    }
    for (const w of line.words) {
      for (const sp of w.spans) {
        const b = parseTTMLTimestamp(sp.begin);
        const e = parseTTMLTimestamp(sp.end);
        if (b != null) sp.begin = formatTTMLTimestamp(clampTime(b + deltaSec));
        if (e != null) sp.end = formatTTMLTimestamp(clampTime(e + deltaSec));
      }
    }
    touched++;
  }
  return touched;
}

/**
 * Proportionally stretch all timestamps from `oldDurationSec` to `newDurationSec`.
 */
export function stretchTimestamps(
  lines: ProcessedLine[],
  oldDurationSec: number,
  newDurationSec: number,
): number {
  if (oldDurationSec <= 0 || newDurationSec <= 0) return 0;
  const factor = newDurationSec / oldDurationSec;
  let touched = 0;

  for (const line of lines) {
    if (line.beginSec != null) {
      line.beginSec = clampTime(line.beginSec * factor);
      line.begin = formatTTMLTimestamp(line.beginSec);
    }
    if (line.endSec != null) {
      line.endSec = clampTime(line.endSec * factor);
      line.end = formatTTMLTimestamp(line.endSec);
    }
    for (const w of line.words) {
      for (const sp of w.spans) {
        const b = parseTTMLTimestamp(sp.begin);
        const e = parseTTMLTimestamp(sp.end);
        if (b != null) sp.begin = formatTTMLTimestamp(clampTime(b * factor));
        if (e != null) sp.end = formatTTMLTimestamp(clampTime(e * factor));
      }
    }
    touched++;
  }
  return touched;
}

/**
 * Two-point linear drift correction: maps [oldStart, oldEnd] -> [newStart, newEnd].
 */
export function applyTwoPointDrift(
  lines: ProcessedLine[],
  oldStart: number,
  oldEnd: number,
  newStart: number,
  newEnd: number,
): number {
  if (oldEnd <= oldStart || newEnd <= newStart) return 0;
  const scale = (newEnd - newStart) / (oldEnd - oldStart);
  const remap = (t: number): number => clampTime(newStart + (t - oldStart) * scale);

  let touched = 0;
  for (const line of lines) {
    if (line.beginSec != null) {
      line.beginSec = remap(line.beginSec);
      line.begin = formatTTMLTimestamp(line.beginSec);
    }
    if (line.endSec != null) {
      line.endSec = remap(line.endSec);
      line.end = formatTTMLTimestamp(line.endSec);
    }
    for (const w of line.words) {
      for (const sp of w.spans) {
        const b = parseTTMLTimestamp(sp.begin);
        const e = parseTTMLTimestamp(sp.end);
        if (b != null) sp.begin = formatTTMLTimestamp(remap(b));
        if (e != null) sp.end = formatTTMLTimestamp(remap(e));
      }
    }
    touched++;
  }
  return touched;
}

/**
 * Recalculate every line's outer begin/end from its timed child spans.
 */
export function autoFillLineBounds(lines: ProcessedLine[]): number {
  let fixed = 0;
  for (const line of lines) {
    let minB = Number.POSITIVE_INFINITY;
    let maxE = -1;
    for (const w of line.words) {
      for (const sp of w.spans) {
        const b = parseTTMLTimestamp(sp.begin);
        const e = parseTTMLTimestamp(sp.end);
        if (b != null && b < minB) minB = b;
        if (e != null && e > maxE) maxE = e;
      }
    }
    if (Number.isFinite(minB) && maxE >= minB) {
      line.beginSec = clampTime(minB);
      line.endSec = clampTime(maxE);
      line.begin = formatTTMLTimestamp(line.beginSec);
      line.end = formatTTMLTimestamp(line.endSec);
      fixed++;
    }
  }
  return fixed;
}

/**
 * Bootstrap word-level timings inside line-synced lines proportionally by character count.
 */
export function autoDistributeWordTimings(lines: ProcessedLine[]): number {
  let distributed = 0;
  for (const line of lines) {
    if (line.beginSec == null || line.endSec == null || line.endSec <= line.beginSec) continue;
    if (line.words.length === 0) continue;
    const weights = line.words.map((w) => Math.max(1, w.arabic.length));
    const total = weights.reduce((a, b) => a + b, 0);
    const dur = line.endSec - line.beginSec;
    let cursor = line.beginSec;

    for (let i = 0; i < line.words.length; i++) {
      const w = line.words[i]!;
      const next = i === line.words.length - 1 ? line.endSec : cursor + (weights[i]! / total) * dur;
      w.spans = [
        {
          arabic: w.arabic,
          begin: formatTTMLTimestamp(clampTime(cursor)),
          end: formatTTMLTimestamp(clampTime(next)),
          isBg: w.isBg,
        },
      ];
      w.spanLatin = [w.latin];
      cursor = next;
    }
    line.hasSpans = true;
    distributed++;
  }
  return distributed;
}

/**
 * Remove micro-gaps (< maxGapSec) and resolve overlapping consecutive words inside each line.
 */
export function cleanGapsAndOverlaps(
  lines: ProcessedLine[],
  maxGapSec = 0.08,
  minSpanSec = 0.05,
): number {
  let fixes = 0;
  for (const line of lines) {
    const flatSpans = line.words.flatMap((w) => w.spans);
    for (let i = 0; i < flatSpans.length; i++) {
      const sp = flatSpans[i]!;
      const b = parseTTMLTimestamp(sp.begin);
      let e = parseTTMLTimestamp(sp.end);
      if (b == null) continue;
      if (e == null || e <= b) {
        e = clampTime(b + minSpanSec);
        sp.end = formatTTMLTimestamp(e);
        fixes++;
      }
      if (i + 1 < flatSpans.length) {
        const nextB = parseTTMLTimestamp(flatSpans[i + 1]!.begin);
        if (nextB != null) {
          if (e > nextB) {
            sp.end = formatTTMLTimestamp(Math.max(b + 0.01, nextB));
            fixes++;
          } else if (nextB - e > 0 && nextB - e <= maxGapSec) {
            sp.end = formatTTMLTimestamp(nextB);
            fixes++;
          }
        }
      }
    }
  }
  autoFillLineBounds(lines);
  return fixes;
}

/**
 * Snap word start times to the nearest BPM beat grid subdivision (e.g. 4 = 16th note).
 */
export function quantizeToBeatGrid(
  lines: ProcessedLine[],
  bpm: number,
  offsetSec = 0,
  subdivision = 4,
  strength = 0.75,
): number {
  if (bpm <= 0 || subdivision <= 0) return 0;
  const step = 60 / bpm / subdivision;
  const snap = (t: number): number => {
    const nearest = offsetSec + Math.round((t - offsetSec) / step) * step;
    return clampTime(t + (nearest - t) * strength);
  };

  let snapped = 0;
  for (const line of lines) {
    for (const w of line.words) {
      for (const sp of w.spans) {
        const b = parseTTMLTimestamp(sp.begin);
        const e = parseTTMLTimestamp(sp.end);
        if (b != null) {
          const nb = snap(b);
          sp.begin = formatTTMLTimestamp(nb);
          if (e != null && e <= nb) sp.end = formatTTMLTimestamp(clampTime(nb + 0.05));
          snapped++;
        }
      }
    }
  }
  autoFillLineBounds(lines);
  return snapped;
}
