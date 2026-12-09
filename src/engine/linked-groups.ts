/*
 * LyricsFlow TTML Composer — Linked Section Groups (Repeated Chorus Sync)
 * Link Chorus 1/2/3 so editing or timing one instance propagates cleanly to all linked copies.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type { LinkedGroup, ProcessedLine, SongPartType } from '../types.ts';
import { formatTTMLTimestamp } from './ttml-composer.ts';
import { parseTTMLTimestamp } from './ttml.ts';

/**
 * Create a new LinkedGroup from two or more equal-length line index blocks.
 */
export function createLinkedGroup(
  name: string,
  songPart: SongPartType,
  blocks: number[][],
  lines: ProcessedLine[],
): LinkedGroup {
  const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  for (const block of blocks) {
    for (const idx of block) {
      const line = lines[idx];
      if (line) {
        line.groupId = id;
        line.songPart = songPart;
      }
    }
  }
  return { id, name, songPart, instanceLineIndices: blocks };
}

/**
 * Auto-detect repeated blocks of 2+ consecutive identical lines (e.g. repeated choruses).
 */
export function detectRepeatedSections(lines: ProcessedLine[], minLines = 2): number[][][] {
  const norm = lines.map((l) => l.plainText.trim().toLowerCase());
  const used = new Set<number>();
  const groups: number[][][] = [];

  for (let i = 0; i < norm.length; i++) {
    if (used.has(i) || !norm[i]) continue;
    const matches: number[] = [];
    for (let j = i + minLines; j < norm.length; j++) {
      if (!used.has(j) && norm[j] === norm[i]) {
        matches.push(j);
      }
    }
    if (matches.length === 0) continue;

    // Expand block length while all occurrences still match
    let len = 1;
    while (
      i + len < norm.length &&
      matches.every((m) => m + len < norm.length && norm[m + len] === norm[i + len])
    ) {
      len++;
    }
    if (len >= minLines) {
      const blocks = [i, ...matches].map((start) =>
        Array.from({ length: len }, (_, k) => start + k),
      );
      for (const b of blocks) for (const idx of b) used.add(idx);
      groups.push(blocks);
    }
  }
  return groups;
}

/**
 * Propagate relative word & line timings from a source instance in a LinkedGroup
 * to all other instances, preserving each target instance's anchor start time.
 */
export function propagateGroupTimings(
  group: LinkedGroup,
  sourceBlockIdx: number,
  lines: ProcessedLine[],
): number {
  const srcBlock = group.instanceLineIndices[sourceBlockIdx];
  if (!srcBlock || srcBlock.length === 0) return 0;
  const srcFirstLine = lines[srcBlock[0]!];
  if (!srcFirstLine || srcFirstLine.beginSec == null) return 0;
  const srcAnchor = srcFirstLine.beginSec;
  let updatedCount = 0;

  for (let bIdx = 0; bIdx < group.instanceLineIndices.length; bIdx++) {
    if (bIdx === sourceBlockIdx) continue;
    const dstBlock = group.instanceLineIndices[bIdx]!;
    const dstFirstLine = lines[dstBlock[0]!];
    if (!dstFirstLine) continue;
    const dstAnchor = dstFirstLine.beginSec ?? srcAnchor;
    const delta = dstAnchor - srcAnchor;

    for (let k = 0; k < Math.min(srcBlock.length, dstBlock.length); k++) {
      const srcLine = lines[srcBlock[k]!];
      const dstLine = lines[dstBlock[k]!];
      if (!srcLine || !dstLine) continue;

      if (srcLine.beginSec != null) {
        dstLine.beginSec = Math.max(0, srcLine.beginSec + delta);
        dstLine.begin = formatTTMLTimestamp(dstLine.beginSec);
      }
      if (srcLine.endSec != null) {
        dstLine.endSec = Math.max(0, srcLine.endSec + delta);
        dstLine.end = formatTTMLTimestamp(dstLine.endSec);
      }

      const wordCount = Math.min(srcLine.words.length, dstLine.words.length);
      for (let wi = 0; wi < wordCount; wi++) {
        const sw = srcLine.words[wi]!;
        const dw = dstLine.words[wi]!;
        const spanCount = Math.min(sw.spans.length, dw.spans.length);
        for (let si = 0; si < spanCount; si++) {
          const sb = parseTTMLTimestamp(sw.spans[si]!.begin);
          const se = parseTTMLTimestamp(sw.spans[si]!.end);
          if (sb != null) dw.spans[si]!.begin = formatTTMLTimestamp(Math.max(0, sb + delta));
          if (se != null) dw.spans[si]!.end = formatTTMLTimestamp(Math.max(0, se + delta));
        }
      }
      updatedCount++;
    }
  }
  return updatedCount;
}
