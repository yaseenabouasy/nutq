/*
 * Nutq — LRC / Enhanced LRC / SRT ↔ TTML Converters
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import type { ProcessedLine } from '../types.ts';
import { parseTTMLTimestamp } from './ttml.ts';

export type LyricsFormat = 'ttml' | 'lrc' | 'srt';

function escapeXmlText(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(str: string): string {
  return escapeXmlText(str).replace(/"/g, '&quot;');
}

function formatTtmlClock(sec: number): string {
  const safe = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const ms = Math.round((rem - wholeSec) * 1000);
  if (ms === 1000) {
    return formatTtmlClock(mins * 60 + wholeSec + 1);
  }
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function formatLrcClock(sec: number): string {
  const safe = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - wholeSec) * 100));
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function formatSrtClock(sec: number): string {
  const safe = Math.max(0, Number(sec) || 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const rem = safe % 60;
  const wholeSec = Math.floor(rem);
  const ms = Math.min(999, Math.round((rem - wholeSec) * 1000));
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function parseLrcStamp(minStr: string, secStr: string, fracStr?: string): number {
  const m = parseInt(minStr, 10) || 0;
  const s = parseInt(secStr, 10) || 0;
  if (!fracStr) return m * 60 + s;
  const frac = parseInt(fracStr.slice(0, 3).padEnd(3, '0'), 10) / 1000;
  return m * 60 + s + (Number.isFinite(frac) ? frac : 0);
}

export function detectLyricsFormat(raw: string, fileName = ''): LyricsFormat {
  const trimmed = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (/^<\?xml\b/i.test(trimmed) || /<tt\b/i.test(trimmed)) return 'ttml';
  if (/\.srt$/i.test(fileName) || /\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/.test(trimmed)) {
    return 'srt';
  }
  if (/\.lrc$/i.test(fileName) || /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(trimmed)) {
    return 'lrc';
  }
  return 'ttml';
}

interface IntermediateSpan {
  text: string;
  begin: number;
  end: number;
}

interface IntermediateLine {
  begin: number;
  end: number;
  text: string;
  spans: IntermediateSpan[];
}

function buildTTMLFromLines(
  lines: IntermediateLine[],
  meta: { title?: string; artist?: string; hasWordTiming?: boolean },
): string {
  if (lines.length === 0) {
    throw new Error('No timed lyric lines found in the input.');
  }

  const totalDur = lines[lines.length - 1].end;
  const timingAttr = meta.hasWordTiming ? 'Word' : 'Line';
  const metaParts: string[] = ['<ttm:agent type="person" xml:id="v1"/>'];
  if (meta.title) {
    metaParts.push(`<amll:meta key="musicName" value="${escapeXmlAttr(meta.title)}"/>`);
  }
  if (meta.artist) {
    metaParts.push(`<amll:meta key="artists" value="${escapeXmlAttr(meta.artist)}"/>`);
  }

  const pTags = lines.map((line, idx) => {
    const key = `L${idx + 1}`;
    const b = formatTtmlClock(line.begin);
    const e = formatTtmlClock(line.end);
    if (line.spans.length > 0) {
      const spansXml = line.spans
        .map((sp) => `<span begin="${formatTtmlClock(sp.begin)}" end="${formatTtmlClock(sp.end)}">${escapeXmlText(sp.text)}</span>`)
        .join(' ');
      return `<p begin="${b}" end="${e}" ttm:agent="v1" itunes:key="${key}">${spansXml}</p>`;
    }
    return `<p begin="${b}" end="${e}" ttm:agent="v1" itunes:key="${key}">${escapeXmlText(line.text)}</p>`;
  });

  const divBegin = formatTtmlClock(lines[0].begin);
  const divEnd = formatTtmlClock(totalDur);

  return (
    `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="${timingAttr}">` +
    `<head><metadata>${metaParts.join('')}</metadata></head>` +
    `<body dur="${divEnd}"><div begin="${divBegin}" end="${divEnd}">${pTags.join('')}</div></body></tt>`
  );
}

/**
 * Converts standard LRC ([mm:ss.xx]) and Enhanced LRC (<mm:ss.xx> word) into TTML.
 */
export function lrcToTTML(raw: string): string {
  const cleaned = String(raw || '').replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r?\n/);

  let title = '';
  let artist = '';
  let offsetSec = 0;
  let hasWordTiming = false;

  const entries: Array<{ begin: number; rawBody: string }> = [];

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaMatch = line.match(/^\[(ti|ar|offset):(.*)\]$/i);
    if (metaMatch) {
      const tag = metaMatch[1].toLowerCase();
      const val = metaMatch[2].trim();
      if (tag === 'ti') title = val;
      else if (tag === 'ar') artist = val;
      else if (tag === 'offset') {
        const ms = parseInt(val, 10);
        if (Number.isFinite(ms)) offsetSec = ms / 1000;
      }
      continue;
    }

    const stampRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const stamps: number[] = [];
    let lastEnd = 0;
    let m: RegExpExecArray | null;
    while ((m = stampRe.exec(line)) !== null) {
      stamps.push(Math.max(0, parseLrcStamp(m[1], m[2], m[3]) + offsetSec));
      lastEnd = stampRe.lastIndex;
    }
    if (stamps.length === 0) continue;

    const body = line.slice(lastEnd).trim();
    if (!body) continue;

    for (const st of stamps) {
      entries.push({ begin: st, rawBody: body });
    }
  }

  entries.sort((a, b) => a.begin - b.begin);

  const lines: IntermediateLine[] = entries.map((entry, idx) => {
    const nextBegin = idx + 1 < entries.length ? entries[idx + 1].begin : entry.begin + 4;
    const lineEnd = Math.max(entry.begin + 0.5, nextBegin);

    // Check for Enhanced LRC inline word timestamps: <mm:ss.xx>
    const elrcRe = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
    const elrcMatches: Array<{ time: number; index: number; len: number }> = [];
    let em: RegExpExecArray | null;
    while ((em = elrcRe.exec(entry.rawBody)) !== null) {
      elrcMatches.push({
        time: Math.max(0, parseLrcStamp(em[1], em[2], em[3]) + offsetSec),
        index: em.index,
        len: em[0].length,
      });
    }

    if (elrcMatches.length > 0) {
      hasWordTiming = true;
      const spans: IntermediateSpan[] = [];

      // Leading text before the first inline tag
      const lead = entry.rawBody.slice(0, elrcMatches[0].index).trim();
      if (lead) {
        spans.push({
          text: lead,
          begin: entry.begin,
          end: Math.max(entry.begin + 0.1, elrcMatches[0].time),
        });
      }

      for (let i = 0; i < elrcMatches.length; i++) {
        const cur = elrcMatches[i];
        const segStart = cur.index + cur.len;
        const segEnd = i + 1 < elrcMatches.length ? elrcMatches[i + 1].index : entry.rawBody.length;
        const text = entry.rawBody.slice(segStart, segEnd).trim();
        if (!text) continue;
        const nextT = i + 1 < elrcMatches.length ? elrcMatches[i + 1].time : lineEnd;
        spans.push({
          text,
          begin: cur.time,
          end: Math.max(cur.time + 0.1, nextT),
        });
      }

      return {
        begin: entry.begin,
        end: spans.length > 0 ? Math.max(lineEnd, spans[spans.length - 1].end) : lineEnd,
        text: spans.map((s) => s.text).join(' '),
        spans,
      };
    }

    return {
      begin: entry.begin,
      end: lineEnd,
      text: entry.rawBody,
      spans: [],
    };
  });

  return buildTTMLFromLines(lines, { title, artist, hasWordTiming });
}

/**
 * Converts SubRip (.srt) subtitles into TTML.
 */
export function srtToTTML(raw: string): string {
  const cleaned = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const blocks = cleaned.split(/\n{2,}/);
  const lines: IntermediateLine[] = [];

  for (const block of blocks) {
    const rawRows = block.split('\n').map((r) => r.trim()).filter(Boolean);
    if (rawRows.length < 2) continue;

    const timingIdx = rawRows.findIndex((r) => r.includes('-->'));
    if (timingIdx < 0) continue;

    const tm = rawRows[timingIdx].match(
      /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/,
    );
    if (!tm) continue;

    const begin =
      parseInt(tm[1], 10) * 3600 +
      parseInt(tm[2], 10) * 60 +
      parseInt(tm[3], 10) +
      parseInt(tm[4], 10) / 1000;
    const end =
      parseInt(tm[5], 10) * 3600 +
      parseInt(tm[6], 10) * 60 +
      parseInt(tm[7], 10) +
      parseInt(tm[8], 10) / 1000;

    const text = rawRows
      .slice(timingIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!text) continue;
    lines.push({
      begin: Math.max(0, begin),
      end: Math.max(begin + 0.5, end),
      text,
      spans: [],
    });
  }

  return buildTTMLFromLines(lines, { hasWordTiming: false });
}

export function exportToLRC(
  lines: ProcessedLine[],
  meta: { title?: string; artist?: string } = {},
): string {
  const out: string[] = [];
  if (meta.title) out.push(`[ti:${meta.title}]`);
  if (meta.artist) out.push(`[ar:${meta.artist}]`);
  if (out.length > 0) out.push('');

  for (const line of lines) {
    const startSec = line.beginSec !== null ? line.beginSec : (parseTTMLTimestamp(line.begin) ?? 0);
    const stamp = `[${formatLrcClock(startSec)}]`;
    const latin = line.words.map((w) => w.spanLatin.join('')).join(' ').trim();

    // If word-level timing exists, emit Enhanced LRC tags for the transliteration line
    const hasTimedSpans = line.hasSpans && line.words.some((w) => w.spans.some((s) => Boolean(s.begin)));
    if (hasTimedSpans) {
      const parts: string[] = [];
      for (const word of line.words) {
        const firstBegin = word.spans.find((s) => s.begin)?.begin;
        const sec = firstBegin ? parseTTMLTimestamp(firstBegin) : null;
        const wordText = word.spanLatin.join('');
        parts.push(sec !== null ? `<${formatLrcClock(sec)}>${wordText}` : wordText);
      }
      out.push(`${stamp}${parts.join(' ')}`);
    } else {
      out.push(`${stamp}${latin}`);
    }
  }

  return out.join('\n') + '\n';
}

export function exportToSRT(lines: ProcessedLine[]): string {
  const blocks: string[] = [];
  lines.forEach((line, idx) => {
    const startSec = line.beginSec !== null ? line.beginSec : (parseTTMLTimestamp(line.begin) ?? idx * 3);
    const parsedEnd = line.endSec !== null ? line.endSec : parseTTMLTimestamp(line.end);
    const endSec = parsedEnd !== null && parsedEnd > startSec ? parsedEnd : startSec + 3;

    const original = line.words.map((w) => w.arabic).join(' ').trim();
    const latin = line.words.map((w) => w.spanLatin.join('')).join(' ').trim();

    blocks.push(
      `${idx + 1}\n${formatSrtClock(startSec)} --> ${formatSrtClock(endSec)}\n${original}\n${latin}`,
    );
  });
  return blocks.join('\n\n') + '\n';
}

function formatVttClock(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const whole = Math.floor(r);
  const ms = Math.round((r - whole) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function exportToVTT(lines: ProcessedLine[]): string {
  const blocks: string[] = ['WEBVTT'];
  lines.forEach((line, idx) => {
    const startSec = line.beginSec !== null ? line.beginSec : (parseTTMLTimestamp(line.begin) ?? idx * 3);
    const parsedEnd = line.endSec !== null ? line.endSec : parseTTMLTimestamp(line.end);
    const endSec = parsedEnd !== null && parsedEnd > startSec ? parsedEnd : startSec + 3;
    const original = line.words.map((w) => w.arabic).join(' ').trim();
    const latin = line.words.map((w) => w.spanLatin.join('')).join(' ').trim();
    blocks.push(`${formatVttClock(startSec)} --> ${formatVttClock(endSec)}\n${original}\n${latin}`);
  });
  return `${blocks.join('\n\n')}\n`;
}

function formatAssClock(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const whole = Math.floor(r);
  const cs = Math.min(99, Math.round((r - whole) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * Export ASS/SSA Karaoke subtitle script with {\kf} smooth fill tags for Aegisub / FFmpeg burn-in.
 */
export function exportToASS(
  lines: ProcessedLine[],
  meta: { title?: string; artist?: string } = {},
): string {
  const header = [
    '[Script Info]',
    `Title: ${meta.title || 'LyricsFlow TTML Composer Export'}`,
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Inter,64,&H00FFFFFF,&H0066AAFF,&H00121214,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,2,40,40,60,1',
    'Style: Roman,Inter,36,&H00E0E0E0,&H0066AAFF,&H00121214,&H80000000,0,0,0,0,100,100,0,0,1,1.5,0,2,40,40,20,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];
  lines.forEach((line, idx) => {
    const startSec = line.beginSec !== null ? line.beginSec : (parseTTMLTimestamp(line.begin) ?? idx * 3);
    const parsedEnd = line.endSec !== null ? line.endSec : parseTTMLTimestamp(line.end);
    const endSec = parsedEnd !== null && parsedEnd > startSec ? parsedEnd : startSec + 3;

    const kParts: string[] = [];
    for (const w of line.words) {
      if (w.spans.length > 0 && w.spans[0]?.begin) {
        for (const sp of w.spans) {
          const b = parseTTMLTimestamp(sp.begin) ?? startSec;
          const e = parseTTMLTimestamp(sp.end) ?? b + 0.2;
          const cs = Math.max(1, Math.round((e - b) * 100));
          kParts.push(`{\\kf${cs}}${sp.arabic}`);
        }
      } else {
        kParts.push(w.arabic);
      }
      if (w.trailingSpace) kParts.push(w.trailingSpace);
    }

    const singer = line.agent || 'v1';
    events.push(
      `Dialogue: 0,${formatAssClock(startSec)},${formatAssClock(endSec)},Default,${singer},0,0,0,,${kParts.join('')}`,
    );
    const latin = line.words.map((w) => w.spanLatin.join('')).join(' ').trim();
    if (latin) {
      events.push(
        `Dialogue: 0,${formatAssClock(startSec)},${formatAssClock(endSec)},Roman,${singer},0,0,0,,${latin}`,
      );
    }
  });

  return `${[...header, ...events].join('\n')}\n`;
}

/**
 * Parse QRC / YRC word-synced Asian karaoke format `[lineMs,durMs]word(startMs,durMs)` into TTML.
 */
export function qrcToTTML(raw: string): string {
  const cleaned = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines: IntermediateLine[] = [];

  for (const row of cleaned.split('\n')) {
    const m = row.trim().match(/^\[(\d+),(\d+)\](.*)$/);
    if (!m) continue;
    const lineBegin = parseInt(m[1]!, 10) / 1000;
    const lineDur = parseInt(m[2]!, 10) / 1000;
    const body = m[3] || '';
    const spans: { text: string; begin: number; end: number }[] = [];
    const wordRe = /([^(]+)\((\d+),(\d+)(?:,\d+)?\)/g;
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(body)) !== null) {
      const text = wm[1] || '';
      const b = parseInt(wm[2]!, 10) / 1000;
      const d = parseInt(wm[3]!, 10) / 1000;
      spans.push({ text, begin: b, end: b + Math.max(0.05, d) });
    }
    const plain = spans.map((s) => s.text).join('').trim() || body.trim();
    if (!plain) continue;
    lines.push({
      begin: lineBegin,
      end: lineBegin + Math.max(0.5, lineDur),
      text: plain,
      spans,
    });
  }

  return buildTTMLFromLines(lines, { hasWordTiming: lines.some((l) => l.spans.length > 0) });
}

export function exportToJSON(lines: ProcessedLine[], meta: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schema: 'lyricsflow-ttml-composer/v3',
      metadata: meta,
      lines: lines.map((l) => ({
        key: l.key,
        begin: l.begin,
        end: l.end,
        agent: l.agent,
        songPart: l.songPart || 'Verse',
        groupId: l.groupId,
        text: l.plainText,
        transliteration: l.words.map((w) => w.latin).join(' '),
        translation: l.translation || '',
        words: l.words.map((w) => ({
          text: w.arabic,
          latin: w.latin,
          isBg: w.isBg,
          spans: w.spans,
        })),
      })),
    },
    null,
    2,
  );
}
