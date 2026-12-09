/*
 * LyricsFlow TTML Composer — 3-Tier TTML Serializer (Strict Apple / AMLL / LyricsFlow Rich xmlns:lf)
 * Emits W3C TTML 1 compatible XML with full Apple Music, AMLL, and optional LyricsFlow extensions.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type {
  ComposerNote,
  ExportProfile,
  MusicalGrid,
  ProcessedLine,
  TimelineCue,
  TrackMetadata,
  TranslationTrack,
  TTMLAgent,
} from '../types.ts';

export const NS_TTML = 'http://www.w3.org/ns/ttml';
export const NS_TTM = 'http://www.w3.org/ns/ttml#metadata';
export const NS_ITUNES = 'http://music.apple.com/lyric-ttml-internal';
export const NS_AMLL = 'http://www.example.com/ns/amll';
export const NS_LF = 'https://lyricsflow.dev/ns/ttml';

export function escapeXmlAttr(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeXmlText(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatTTMLTimestamp(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '';
  const totalMs = Math.round(sec * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}.${mmm}`;
  }
  return `${mm}:${ss}.${mmm}`;
}

export interface ComposerExportInput {
  lines: ProcessedLine[];
  agents: TTMLAgent[];
  metadata: TrackMetadata;
  translations: TranslationTrack[];
  cues: TimelineCue[];
  notes: ComposerNote[];
  musicalGrid: MusicalGrid;
  profile: ExportProfile;
  xmlLang: string;
  translitLang: string;
  includeTransliteration?: boolean;
  pretty?: boolean;
}

/**
 * Serialize the complete Composer state into a valid TTML 1 document
 * honoring the selected ExportProfile (`strict-apple`, `amll`, or `lyricsflow-rich`).
 */
export function serializeComposerTTML(input: ComposerExportInput): string {
  const {
    lines,
    agents,
    metadata,
    translations,
    cues,
    notes,
    musicalGrid,
    profile,
    xmlLang,
    translitLang,
    includeTransliteration = true,
    pretty = true,
  } = input;

  const isAmll = profile === 'amll' || profile === 'lyricsflow-rich';
  const isRich = profile === 'lyricsflow-rich';
  const nl = pretty ? '\n' : '';
  const ind = (n: number): string => (pretty ? '  '.repeat(n) : '');

  const nsAttrs = [
    `xmlns="${NS_TTML}"`,
    `xmlns:ttm="${NS_TTM}"`,
    `xmlns:itunes="${NS_ITUNES}"`,
  ];
  if (isAmll) nsAttrs.push(`xmlns:amll="${NS_AMLL}"`);
  if (isRich) nsAttrs.push(`xmlns:lf="${NS_LF}"`);
  if (xmlLang) nsAttrs.push(`xml:lang="${escapeXmlAttr(xmlLang)}"`);
  nsAttrs.push(`itunes:timing="${escapeXmlAttr(metadata.timingMode || 'Word')}"`);

  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(`<tt ${nsAttrs.join(' ')}>`);
  out.push(`${ind(1)}<head>`);
  out.push(`${ind(2)}<metadata>`);

  if (metadata.title) {
    out.push(`${ind(3)}<ttm:title>${escapeXmlText(metadata.title)}</ttm:title>`);
  }
  if (metadata.copyright) {
    out.push(`${ind(3)}<ttm:copyright>${escapeXmlText(metadata.copyright)}</ttm:copyright>`);
  }

  // Unlimited named singers
  const effectiveAgents: TTMLAgent[] =
    agents.length > 0 ? agents : [{ id: 'v1', type: 'person', name: 'Lead' }];
  for (const ag of effectiveAgents) {
    const typeAttr = escapeXmlAttr(ag.type || 'person');
    const idAttr = escapeXmlAttr(ag.id);
    if (ag.name?.trim()) {
      out.push(`${ind(3)}<ttm:agent type="${typeAttr}" xml:id="${idAttr}">`);
      out.push(`${ind(4)}<ttm:name type="full">${escapeXmlText(ag.name.trim())}</ttm:name>`);
      out.push(`${ind(3)}</ttm:agent>`);
    } else {
      out.push(`${ind(3)}<ttm:agent type="${typeAttr}" xml:id="${idAttr}"/>`);
    }
  }

  // iTunesMetadata (songwriters, translations, transliterations)
  const hasTranslit =
    includeTransliteration &&
    lines.some((l) => l.words.some((w) => w.latin && w.latin.trim().length > 0));
  const activeTranslations = translations.filter((t) =>
    Object.values(t.lines).some((v) => v.trim().length > 0),
  );
  const hasItunesMeta =
    metadata.songwriters.length > 0 || hasTranslit || activeTranslations.length > 0;

  if (hasItunesMeta) {
    out.push(`${ind(3)}<iTunesMetadata xmlns="${NS_ITUNES}">`);
    if (metadata.songwriters.length > 0) {
      out.push(`${ind(4)}<songwriters>`);
      for (const sw of metadata.songwriters) {
        if (sw.trim()) {
          out.push(`${ind(5)}<songwriter>${escapeXmlText(sw.trim())}</songwriter>`);
        }
      }
      out.push(`${ind(4)}</songwriters>`);
    }

    if (activeTranslations.length > 0) {
      out.push(`${ind(4)}<translations>`);
      for (const tr of activeTranslations) {
        out.push(
          `${ind(5)}<translation type="${escapeXmlAttr(tr.type || 'subtitle')}" xml:lang="${escapeXmlAttr(tr.lang)}">`,
        );
        for (const line of lines) {
          const text = tr.lines[line.key];
          if (text && text.trim()) {
            out.push(
              `${ind(6)}<text for="${escapeXmlAttr(line.key)}">${escapeXmlText(text.trim())}</text>`,
            );
          }
        }
        out.push(`${ind(5)}</translation>`);
      }
      out.push(`${ind(4)}</translations>`);
    }

    if (hasTranslit) {
      out.push(`${ind(4)}<transliterations>`);
      out.push(`${ind(5)}<transliteration xml:lang="${escapeXmlAttr(translitLang || 'ar-Latn')}">`);
      for (const line of lines) {
        const keyAttr = escapeXmlAttr(line.key);
        const parts: string[] = [];
        for (const w of line.words) {
          if (w.spans.length > 0 && w.spans[0]?.begin) {
            const spanTexts = w.spanLatin.length === w.spans.length ? w.spanLatin : [w.latin];
            for (let si = 0; si < w.spans.length; si++) {
              const sp = w.spans[si]!;
              const txt = spanTexts[si] ?? '';
              const bgAttr = sp.isBg || w.isBg ? ` ttm:role="x-bg"` : '';
              const extraRich =
                isRich && w.verified
                  ? ` lf:verified="true"${w.source ? ` lf:source="${escapeXmlAttr(w.source)}"` : ''}`
                  : '';
              parts.push(
                `<span begin="${escapeXmlAttr(sp.begin)}" end="${escapeXmlAttr(sp.end)}"${bgAttr}${extraRich}>${escapeXmlText(txt)}</span>`,
              );
            }
          } else {
            parts.push(escapeXmlText(w.latin || w.arabic));
          }
          if (w.trailingSpace) parts.push(w.trailingSpace);
        }
        out.push(`${ind(6)}<text for="${keyAttr}">${parts.join('')}</text>`);
      }
      out.push(`${ind(5)}</transliteration>`);
      out.push(`${ind(4)}</transliterations>`);
    }

    out.push(`${ind(3)}</iTunesMetadata>`);
  }

  // AMLL / Spicy Lyrics metadata tags
  if (isAmll) {
    const addAmll = (key: string, val: string): void => {
      if (val && val.trim()) {
        out.push(
          `${ind(3)}<amll:meta key="${escapeXmlAttr(key)}" value="${escapeXmlAttr(val.trim())}"/>`,
        );
      }
    };
    addAmll('musicName', metadata.title);
    for (const artist of metadata.artists) addAmll('artists', artist);
    addAmll('album', metadata.album);
    addAmll('isrc', metadata.isrc);
    addAmll('appleMusicId', metadata.appleMusicId);
    addAmll('spotifyId', metadata.spotifyId);
    addAmll('ncmMusicId', metadata.ncmMusicId);
    addAmll('qqMusicId', metadata.qqMusicId);
    addAmll('ttmlAuthorGithub', metadata.ttmlAuthorGithub);
    addAmll('ttmlAuthorGithubLogin', metadata.ttmlAuthorGithubLogin);
    for (const [k, v] of Object.entries(metadata.customMeta)) {
      addAmll(k, v);
    }
  }

  // LyricsFlow Rich TTML (xmlns:lf) extensions
  if (isRich) {
    if (musicalGrid.bpm || musicalGrid.key || musicalGrid.timeSignature) {
      const attrs: string[] = [];
      if (musicalGrid.bpm) attrs.push(`bpm="${musicalGrid.bpm}"`);
      if (musicalGrid.key) attrs.push(`key="${escapeXmlAttr(musicalGrid.key)}"`);
      if (musicalGrid.timeSignature) {
        attrs.push(`timeSignature="${escapeXmlAttr(musicalGrid.timeSignature)}"`);
      }
      attrs.push(`offset="${musicalGrid.offsetSec.toFixed(3)}"`);
      out.push(`${ind(3)}<lf:musical ${attrs.join(' ')}/>`);
    }
    if (metadata.audioDurationSec || metadata.audioSha256) {
      const attrs: string[] = [];
      if (metadata.audioDurationSec) attrs.push(`duration="${metadata.audioDurationSec.toFixed(3)}"`);
      if (metadata.audioSha256) attrs.push(`sha256="${escapeXmlAttr(metadata.audioSha256)}"`);
      out.push(`${ind(3)}<lf:audio ${attrs.join(' ')}/>`);
    }
    if (cues.length > 0) {
      out.push(`${ind(3)}<lf:cues>`);
      for (const cue of cues) {
        out.push(
          `${ind(4)}<lf:cue time="${formatTTMLTimestamp(cue.time)}" label="${escapeXmlAttr(cue.label)}"/>`,
        );
      }
      out.push(`${ind(3)}</lf:cues>`);
    }
    if (notes.length > 0) {
      out.push(`${ind(3)}<lf:notes>`);
      for (const note of notes) {
        out.push(
          `${ind(4)}<lf:note for="${escapeXmlAttr(note.lineKey)}" status="${escapeXmlAttr(note.status)}">${escapeXmlText(note.text)}</lf:note>`,
        );
      }
      out.push(`${ind(3)}</lf:notes>`);
    }
  }

  out.push(`${ind(2)}</metadata>`);
  out.push(`${ind(1)}</head>`);

  // Body grouped by songPart sections into <div> elements
  const lastLineEnd = lines.reduce((acc, l) => {
    const e = l.endSec ?? 0;
    return e > acc ? e : acc;
  }, 0);
  const bodyDurAttr = lastLineEnd > 0 ? ` dur="${formatTTMLTimestamp(lastLineEnd)}"` : '';
  out.push(`${ind(1)}<body${bodyDurAttr}>`);

  // Partition lines into sections
  const sections: { part: string; groupId?: string; lines: ProcessedLine[] }[] = [];
  for (const line of lines) {
    const part = line.songPart || 'Verse';
    const current = sections[sections.length - 1];
    if (
      !current ||
      (line.songPart && line.songPart !== current.part) ||
      (line.groupId && line.groupId !== current.groupId)
    ) {
      sections.push({ part, groupId: line.groupId, lines: [line] });
    } else {
      current.lines.push(line);
    }
  }

  for (const sec of sections) {
    const secBegin = sec.lines[0]?.begin || '';
    const secEnd = sec.lines[sec.lines.length - 1]?.end || '';
    const divAttrs: string[] = [];
    if (secBegin) divAttrs.push(`begin="${escapeXmlAttr(secBegin)}"`);
    if (secEnd) divAttrs.push(`end="${escapeXmlAttr(secEnd)}"`);
    divAttrs.push(`itunes:songPart="${escapeXmlAttr(sec.part)}"`);
    if (isRich && sec.groupId) divAttrs.push(`lf:group="${escapeXmlAttr(sec.groupId)}"`);
    out.push(`${ind(2)}<div ${divAttrs.join(' ')}>`);

    for (const line of sec.lines) {
      const pAttrs: string[] = [];
      if (line.begin) pAttrs.push(`begin="${escapeXmlAttr(line.begin)}"`);
      if (line.end) pAttrs.push(`end="${escapeXmlAttr(line.end)}"`);
      if (line.agent) pAttrs.push(`ttm:agent="${escapeXmlAttr(line.agent)}"`);
      pAttrs.push(`itunes:key="${escapeXmlAttr(line.key)}"`);
      if (isRich) {
        if (line.languageOverride) pAttrs.push(`xml:lang="${escapeXmlAttr(line.languageOverride)}"`);
        if (line.dialectOverride) pAttrs.push(`lf:dialect="${escapeXmlAttr(line.dialectOverride)}"`);
        if (line.intensity && line.intensity !== 'normal') {
          pAttrs.push(`lf:intensity="${escapeXmlAttr(line.intensity)}"`);
        }
      }

      const contentParts: string[] = [];
      for (const w of line.words) {
        if (w.spans.length > 0 && w.spans[0]?.begin) {
          for (const sp of w.spans) {
            const spAttrs: string[] = [
              `begin="${escapeXmlAttr(sp.begin)}"`,
              `end="${escapeXmlAttr(sp.end)}"`,
            ];
            if (sp.isBg || w.isBg) spAttrs.push(`ttm:role="x-bg"`);
            if (isRich) {
              if (w.vocalized) spAttrs.push(`lf:vocalized="${escapeXmlAttr(w.vocalized)}"`);
              if (w.ipa) spAttrs.push(`lf:ipa="${escapeXmlAttr(w.ipa)}"`);
              if (sp.melisma) spAttrs.push(`lf:melisma="true"`);
              if (sp.pitch) spAttrs.push(`lf:pitch="${escapeXmlAttr(sp.pitch)}"`);
            }
            contentParts.push(
              `<span ${spAttrs.join(' ')}>${escapeXmlText(sp.arabic)}${isAmll && w.ruby?.trim() ? `<span ttm:role="x-ruby">${escapeXmlText(w.ruby.trim())}</span>` : ''}</span>`,
            );
          }
        } else if (isAmll && w.ruby?.trim()) {
          contentParts.push(
            `<span>${escapeXmlText(w.arabic)}<span ttm:role="x-ruby">${escapeXmlText(w.ruby.trim())}</span></span>`,
          );
        } else {
          contentParts.push(escapeXmlText(w.arabic));
        }
        if (w.trailingSpace) contentParts.push(w.trailingSpace);
      }

      out.push(`${ind(3)}<p ${pAttrs.join(' ')}>${contentParts.join('')}</p>`);
    }

    out.push(`${ind(2)}</div>`);
  }

  out.push(`${ind(1)}</body>`);
  out.push(`</tt>`);
  return out.join(nl);
}
