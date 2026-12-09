/*
 * LyricsFlow TTML Composer — Unified Import Sources
 * Plain Text Sanitizer + Section/Singer Auto-Detection, LRCLIB Search,
 * and Genius Access Token + Direct URL / Song ID / Search Resolver.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import type { SongPartType, TrackMetadata } from '../types.ts';
import { escapeXmlAttr, escapeXmlText } from './ttml-composer.ts';

export interface PlainTextImportOptions {
  stripGeniusArtifacts?: boolean;
  detectSections?: boolean;
  detectSingers?: boolean;
  collapseBlankLines?: boolean;
}

const SECTION_MAP: Record<string, SongPartType> = {
  'pre-chorus': 'PreChorus',
  prechorus: 'PreChorus',
  verse: 'Verse',
  chorus: 'Chorus',
  bridge: 'Bridge',
  intro: 'Intro',
  outro: 'Outro',
  instrumental: 'Instrumental',
  refrain: 'Refrain',
  hook: 'Hook',
  interlude: 'Interlude',
  spoken: 'Spoken',
};

/**
 * Sanitize plain-text lyrics (Genius paste, Notes, etc.) and convert into structured TTML
 * preserving [Chorus]/[Verse] sections and optional [Singer] agent tags.
 */
export function plainTextToTTML(
  rawText: string,
  title = '',
  opts: PlainTextImportOptions = {},
): string {
  const {
    stripGeniusArtifacts = true,
    detectSections = true,
    collapseBlankLines = true,
  } = opts;

  let text = String(rawText || '').replace(/\r\n?/g, '\n');
  if (stripGeniusArtifacts) {
    text = text
      .replace(/^\d+\s+Contributors?.*$/gim, '')
      .replace(/^Translations.*$/gim, '')
      .replace(/^.*Lyrics$/gim, '')
      .replace(/You might also like/gi, '')
      .replace(/\d*Embed$/gim, '')
      .replace(/See .* LiveGet tickets.*$/gim, '');
  }

  const rawLines = text.split('\n').map((l) => l.trim());
  const sections: { part: SongPartType; lines: string[] }[] = [];
  let currentPart: SongPartType = 'Verse';
  let currentLines: string[] = [];

  const flush = (): void => {
    if (currentLines.length > 0) {
      sections.push({ part: currentPart, lines: currentLines });
      currentLines = [];
    }
  };

  for (const line of rawLines) {
    if (!line) {
      if (!collapseBlankLines) continue;
      continue;
    }
    const headerMatch = line.match(/^\[([^\]]{1,60})\]$/);
    if (detectSections && headerMatch) {
      flush();
      const rawHeader = headerMatch[1]!.toLowerCase();
      const matchedKey = Object.keys(SECTION_MAP).find((k) => rawHeader.includes(k));
      currentPart = matchedKey ? SECTION_MAP[matchedKey]! : 'Custom';
      continue;
    }
    currentLines.push(line);
  }
  flush();

  if (sections.length === 0) {
    sections.push({ part: 'Verse', lines: [''] });
  }

  let keyIdx = 1;
  const bodyDivs = sections
    .map((sec) => {
      const pTags = sec.lines
        .map((line) => {
          const key = `L${keyIdx++}`;
          const tokens = line.split(/\s+/).filter(Boolean);
          const spans = tokens
            .map((tok) => `<span begin="" end="">${escapeXmlText(tok)}</span>`)
            .join(' ');
          return `      <p begin="" end="" ttm:agent="v1" itunes:key="${key}">${spans}</p>`;
        })
        .join('\n');
      return `    <div itunes:songPart="${escapeXmlAttr(sec.part)}">\n${pTags}\n    </div>`;
    })
    .join('\n');

  const titleNode = title.trim()
    ? `\n      <ttm:title>${escapeXmlText(title.trim())}</ttm:title>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">
  <head>
    <metadata>${titleNode}
      <ttm:agent type="person" xml:id="v1"><ttm:name type="full">Lead</ttm:name></ttm:agent>
    </metadata>
  </head>
  <body>
${bodyDivs}
  </body>
</tt>`;
}

/**
 * Parse a user's Genius input: accepts a raw numeric Song ID, a canonical /songs/:id URL,
 * a standard https://genius.com/...-lyrics page URL, or a free-text search query.
 */
export function parseGeniusInput(input: string):
  | { kind: 'id'; songId: number }
  | { kind: 'url'; url: string; slugQuery: string }
  | { kind: 'search'; query: string } {
  const trimmed = input.trim();
  if (/^\d{1,12}$/.test(trimmed)) {
    return { kind: 'id', songId: Number(trimmed) };
  }
  const songIdUrl = trimmed.match(/genius\.com\/songs\/(\d+)/i);
  if (songIdUrl) {
    return { kind: 'id', songId: Number(songIdUrl[1]) };
  }
  if (/^https?:\/\/(?:www\.)?genius\.com\/.+/i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const slug = u.pathname
        .replace(/^\/+|\/+$/g, '')
        .replace(/-lyrics$/i, '')
        .replace(/-/g, ' ');
      return { kind: 'url', url: u.toString(), slugQuery: slug };
    } catch {
      return { kind: 'search', query: trimmed };
    }
  }
  return { kind: 'search', query: trimmed };
}

export interface GeniusSongSummary {
  id: number;
  title: string;
  artist: string;
  url: string;
  coverUrl: string;
  songwriters: string[];
  album: string;
  releaseDate: string;
  lyricsText?: string;
}

function buildFetchUrl(targetUrl: string, proxyUrl: string): string {
  const proxy = proxyUrl.trim();
  if (!proxy) return targetUrl;
  if (proxy.includes('{url}')) return proxy.replace('{url}', encodeURIComponent(targetUrl));
  return `${proxy}${encodeURIComponent(targetUrl)}`;
}

/**
 * Extract lyrics text from Genius page HTML safely without executing scripts or using innerHTML.
 */
export function extractLyricsFromGeniusHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const containers = Array.from(doc.querySelectorAll('[data-lyrics-container="true"]'));
  if (containers.length === 0) return '';

  const chunks: string[] = [];
  for (const el of containers) {
    const walk = (node: Node): string => {
      if (node.nodeType === 3) return node.textContent || '';
      if (node.nodeType === 1) {
        const tag = (node as Element).tagName.toLowerCase();
        if (tag === 'br') return '\n';
        if (tag === 'script' || tag === 'style') return '';
        const inner = Array.from(node.childNodes).map(walk).join('');
        if (tag === 'p' || tag === 'div') return `${inner}\n`;
        return inner;
      }
      return '';
    };
    chunks.push(walk(el).trim());
  }
  return chunks.filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Safely extract plain lyric text from Genius's public CORS-enabled
 * `https://genius.com/songs/:id/embed.js` payload without evaluating remote JS.
 */
export function extractLyricsFromGeniusEmbed(embedScript: string): string {
  const m = embedScript.match(/document\.write\(JSON\.parse\('((?:\\.|[^'])*)'\)\)/s);
  if (!m || !m[1]) return '';

  // Unescape single-quoted JS string literal back into valid JSON string
  const raw = m[1];
  let unescaped = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i]!;
      if (next === 'n') unescaped += '\n';
      else if (next === 'r') unescaped += '\r';
      else if (next === 't') unescaped += '\t';
      else unescaped += next;
    } else {
      unescaped += ch;
    }
  }

  let html = '';
  try {
    html = JSON.parse(unescaped) as string;
  } catch {
    return '';
  }

  let textOut = '';
  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const body =
        typeof doc.querySelector === 'function'
          ? doc.querySelector('.rg_embed_body') || doc.body
          : doc.documentElement;
      if (body) {
        const walk = (node: Node): string => {
          if (node.nodeType === 3) return node.textContent || '';
          if (node.nodeType === 1) {
            const tag = ((node as Element).tagName || '').toLowerCase();
            if (tag === 'br') return '\n';
            if (tag === 'script' || tag === 'style') return '';
            const inner = Array.from(node.childNodes).map(walk).join('');
            if (tag === 'p' || tag === 'div') return `${inner}\n`;
            return inner;
          }
          return '';
        };
        textOut = walk(body);
      }
    } catch {
      // Fallback below for non-HTML5 XML parsers (e.g. Node xmldom)
    }
  }
  if (!textOut) {
    const bodyMatch = html.match(/<div\b[^>]*rg_embed_body[^>]*>([\s\S]*?)<\/div>/i);
    const fragment = bodyMatch ? bodyMatch[1]! : html;
    textOut = fragment
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
  }

  return textOut
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\[[^\]\n]*(?:Lyrics|歌詞|歌词|가사|Paroles|Letra|Songtext|Testo|Tekst|Текст песни|Şarkı Sözleri|Lirik)\]\s*\n?/iu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchGeniusEmbedLyrics(songId: number, proxyUrl = ''): Promise<string> {
  const target = `https://genius.com/songs/${songId}/embed.js`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(buildFetchUrl(target, proxyUrl));
      if (res.ok) {
        const script = await res.text();
        const extracted = extractLyricsFromGeniusEmbed(script);
        if (extracted) return extracted;
      }
    } catch {
      // Retry once on transient network hiccup
    }
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  return '';
}

/**
 * Fetch Genius song metadata & lyrics directly from the browser (zero proxy required)
 * using api.genius.com (?access_token) + genius.com/songs/:id/embed.js.
 */
export async function fetchGeniusSong(
  input: string,
  accessToken: string,
  proxyUrl = '',
): Promise<{ results: GeniusSongSummary[]; directSong?: GeniusSongSummary }> {
  const token = accessToken.trim();
  if (!token) {
    throw new Error('Please enter your Genius Access Token first.');
  }
  const parsed = parseGeniusInput(input);
  // Pass access_token as a query parameter (no Authorization header) so the browser
  // sends a CORS "simple request" without triggering a rejected OPTIONS preflight.
  const tokenParam = `access_token=${encodeURIComponent(token)}`;

  const fetchSongById = async (id: number): Promise<GeniusSongSummary> => {
    const apiUrl = `https://api.genius.com/songs/${id}?text_format=plain&${tokenParam}`;
    const [res, embedLyrics] = await Promise.all([
      fetch(buildFetchUrl(apiUrl, proxyUrl)),
      fetchGeniusEmbedLyrics(id, proxyUrl),
    ]);
    if (!res.ok) throw new Error(`Genius API returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      response?: {
        song?: {
          id: number;
          title: string;
          primary_artist?: { name?: string };
          url?: string;
          song_art_image_url?: string;
          album?: { name?: string };
          release_date_for_display?: string;
          writer_artists?: { name?: string }[];
        };
      };
    };
    const song = data.response?.song;
    if (!song) throw new Error(`Genius song #${id} not found.`);

    let lyricsText = embedLyrics;
    if (!lyricsText && song.url && proxyUrl) {
      try {
        const pageRes = await fetch(buildFetchUrl(song.url, proxyUrl));
        if (pageRes.ok) {
          lyricsText = extractLyricsFromGeniusHtml(await pageRes.text());
        }
      } catch {
        // Fallback failed
      }
    }

    return {
      id: song.id,
      title: song.title || '',
      artist: song.primary_artist?.name || '',
      url: song.url || '',
      coverUrl: song.song_art_image_url || '',
      songwriters: (song.writer_artists || [])
        .map((w) => w.name || '')
        .filter(Boolean),
      album: song.album?.name || '',
      releaseDate: song.release_date_for_display || '',
      lyricsText,
    };
  };

  if (parsed.kind === 'id') {
    const directSong = await fetchSongById(parsed.songId);
    return { results: [directSong], directSong };
  }

  const query = parsed.kind === 'url' ? parsed.slugQuery : parsed.query;
  const searchUrl = `https://api.genius.com/search?q=${encodeURIComponent(query)}&${tokenParam}`;
  const res = await fetch(buildFetchUrl(searchUrl, proxyUrl));
  if (!res.ok) throw new Error(`Genius search returned HTTP ${res.status}`);
  const data = (await res.json()) as {
    response?: {
      hits?: {
        result?: {
          id: number;
          title: string;
          primary_artist?: { name?: string };
          url?: string;
          song_art_image_thumbnail_url?: string;
        };
      }[];
    };
  };

  const hits = (data.response?.hits || [])
    .map((h) => h.result)
    .filter((r): r is NonNullable<typeof r> => Boolean(r));

  if (parsed.kind === 'url') {
    const exact =
      hits.find(
        (h) => h.url && h.url.replace(/\/+$/, '').toLowerCase() === parsed.url.replace(/\/+$/, '').toLowerCase(),
      ) ?? hits[0];
    if (exact) {
      const directSong = await fetchSongById(exact.id);
      return { results: [directSong], directSong };
    }
  }

  return {
    results: hits.slice(0, 10).map((h) => ({
      id: h.id,
      title: h.title || '',
      artist: h.primary_artist?.name || '',
      url: h.url || '',
      coverUrl: h.song_art_image_thumbnail_url || '',
      songwriters: [],
      album: '',
      releaseDate: '',
    })),
  };
}

export interface LrcLibResult {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

/**
 * Search LRCLIB directly from the browser (CORS-enabled public API).
 */
export async function searchLrcLib(query: string): Promise<LrcLibResult[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error(`LRCLIB returned HTTP ${res.status}`);
  const rows = (await res.json()) as LrcLibResult[];
  return Array.isArray(rows) ? rows.slice(0, 15) : [];
}

/**
 * Look up songwriters from MusicBrainz by ISRC or Title + Artist (CORS-enabled public API).
 */
export async function lookupMusicBrainzWriters(
  meta: Pick<TrackMetadata, 'title' | 'artists' | 'isrc'>,
): Promise<string[]> {
  const query = meta.isrc
    ? `isrc:${encodeURIComponent(meta.isrc.trim())}`
    : `recording:${encodeURIComponent(meta.title)} AND artist:${encodeURIComponent(meta.artists[0] || '')}`;
  const res = await fetch(
    `https://musicbrainz.org/ws/2/recording/?query=${query}&fmt=json&limit=3&inc=work-rels+artist-rels`,
  );
  if (!res.ok) throw new Error(`MusicBrainz returned HTTP ${res.status}`);
  const data = (await res.json()) as {
    recordings?: {
      relations?: { type?: string; artist?: { name?: string } }[];
    }[];
  };
  const writers = new Set<string>();
  for (const rec of data.recordings || []) {
    for (const rel of rec.relations || []) {
      if (
        rel.artist?.name &&
        ['writer', 'composer', 'lyricist', 'author'].includes((rel.type || '').toLowerCase())
      ) {
        writers.add(rel.artist.name);
      }
    }
  }
  return Array.from(writers);
}

export interface ParsedTrackUrl {
  platform: 'apple-music' | 'spotify';
  id: string;
  storefront?: string;
  originalUrl: string;
}

export interface TrackLookupMetadata {
  title: string;
  artist: string;
  album: string;
  year: string;
  coverUrl: string;
  durationSec?: number;
  appleMusicId?: string;
  spotifyId?: string;
}

/**
 * Parse Apple Music or Spotify track links / URIs into platform + track ID.
 * Supports:
 * - https://music.apple.com/us/album/.../123456?i=789012 -> id "789012"
 * - https://music.apple.com/eg/song/.../789012 -> id "789012"
 * - https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC
 * - spotify:track:4uLU6hMCjMI75M1A2tKUQC
 */
export function parseTrackUrl(raw: string): ParsedTrackUrl | null {
  const input = String(raw || '').trim();
  if (!input) return null;

  const spotifyUri = input.match(/^spotify:track:([A-Za-z0-9]{10,40})$/i);
  if (spotifyUri) {
    return {
      platform: 'spotify',
      id: spotifyUri[1]!,
      originalUrl: `https://open.spotify.com/track/${spotifyUri[1]!}`,
    };
  }

  const spotifyUrl = input.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{10,40})/i);
  if (spotifyUrl) {
    return {
      platform: 'spotify',
      id: spotifyUrl[1]!,
      originalUrl: `https://open.spotify.com/track/${spotifyUrl[1]!}`,
    };
  }

  const appleWithTrackParam = input.match(/music\.apple\.com\/([a-z]{2})\/[^?\s]+\?(?:[^#\s]*&)?i=(\d{4,18})/i);
  if (appleWithTrackParam) {
    return {
      platform: 'apple-music',
      storefront: appleWithTrackParam[1]!.toLowerCase(),
      id: appleWithTrackParam[2]!,
      originalUrl: input,
    };
  }

  const appleSongUrl = input.match(/music\.apple\.com\/([a-z]{2})\/song\/(?:[^/]+\/)?(\d{4,18})/i);
  if (appleSongUrl) {
    return {
      platform: 'apple-music',
      storefront: appleSongUrl[1]!.toLowerCase(),
      id: appleSongUrl[2]!,
      originalUrl: input,
    };
  }

  if (/^\d{5,18}$/.test(input)) {
    return {
      platform: 'apple-music',
      storefront: 'us',
      id: input,
      originalUrl: `https://music.apple.com/us/song/${input}`,
    };
  }

  return null;
}

interface ItunesLookupRow {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
}

function mapItunesRow(row: ItunesLookupRow): TrackLookupMetadata {
  const coverUrl = (row.artworkUrl100 || '').replace(/100x100bb\.(jpg|png|webp)$/i, '600x600bb.$1');
  return {
    title: row.trackName || '',
    artist: row.artistName || '',
    album: row.collectionName || '',
    year: row.releaseDate ? row.releaseDate.slice(0, 4) : '',
    coverUrl,
    durationSec: row.trackTimeMillis ? row.trackTimeMillis / 1000 : undefined,
    appleMusicId: row.trackId ? String(row.trackId) : undefined,
  };
}

/**
 * Look up Apple Music track metadata via iTunes Search/Lookup public API.
 */
export async function lookupAppleMusicMetadata(
  songId: string,
  storefront = 'us',
): Promise<TrackLookupMetadata | null> {
  const cleanId = songId.replace(/\D/g, '');
  if (!cleanId) return null;
  const res = await fetch(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(cleanId)}&country=${encodeURIComponent(storefront)}`,
  );
  if (!res.ok) throw new Error(`iTunes lookup returned HTTP ${res.status}`);
  const data = (await res.json()) as { results?: ItunesLookupRow[] };
  const row = data.results?.find((r) => r.trackName || r.trackId);
  return row ? mapItunesRow(row) : null;
}

/**
 * Search iTunes public catalog for 1-click metadata autofill.
 */
export async function searchItunesMetadata(query: string): Promise<TrackLookupMetadata[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(
    `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=6`,
  );
  if (!res.ok) throw new Error(`iTunes search returned HTTP ${res.status}`);
  const data = (await res.json()) as { results?: ItunesLookupRow[] };
  return (data.results || []).map(mapItunesRow);
}

/**
 * Fetch Spotify track title/thumbnail using public oEmbed without OAuth.
 */
export async function fetchSpotifyOembedMetadata(spotifyUrlOrId: string): Promise<TrackLookupMetadata> {
  const canonicalUrl = spotifyUrlOrId.startsWith('http')
    ? spotifyUrlOrId
    : `https://open.spotify.com/track/${encodeURIComponent(spotifyUrlOrId)}`;
  const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`);
  if (!res.ok) throw new Error(`Spotify oEmbed returned HTTP ${res.status}`);
  const data = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
  let title = data.title || '';
  let artist = data.author_name || '';
  if (!artist && title.includes(' - ')) {
    const parts = title.split(' - ');
    title = parts[0]!.trim();
    artist = parts.slice(1).join(' - ').trim();
  }
  const parsed = parseTrackUrl(canonicalUrl);
  return {
    title,
    artist,
    album: '',
    year: '',
    coverUrl: data.thumbnail_url || '',
    spotifyId: parsed?.platform === 'spotify' ? parsed.id : undefined,
  };
}

/**
 * Pull Apple Music AAC audio stream for local playback + STFT spectrogram analysis.
 */
export async function fetchAppleMusicAudio(songId: string): Promise<File> {
  const cleanId = songId.replace(/\D/g, '');
  if (!cleanId) throw new Error('Enter a valid numeric Apple Music Song ID or link.');
  const endpoint = `https://api.trylyricsflow.com/download?song=${encodeURIComponent(cleanId)}&codec=aac`;
  const res = await fetch(endpoint);
  if (!res.ok) {
    throw new Error(`Audio pull failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  if (!blob || blob.size < 256) {
    throw new Error('Downloaded audio response was empty.');
  }
  return new File([blob], `apple-music-${cleanId}.m4a`, {
    type: blob.type && blob.type.startsWith('audio/') ? blob.type : 'audio/mp4',
  });
}
