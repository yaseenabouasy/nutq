/*
 * LyricsFlow TTML Composer — Client-Side Audio Metadata & Cover Art Extractor
 * Supports .mp3 (ID3v2.3/2.4), .flac (Vorbis comments + PICTURE), .m4a (MP4 atoms), .wav, .ogg.
 * Zero external dependencies, 100% local in-browser.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

export interface ExtractedAudioTags {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  coverDataUrl?: string;
}

export const SUPPORTED_AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.flac', '.wav', '.ogg'] as const;

export function isSupportedAudioFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return SUPPORTED_AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function readSynchsafe(view: DataView, offset: number): number {
  return (
    ((view.getUint8(offset) & 0x7f) << 21) |
    ((view.getUint8(offset + 1) & 0x7f) << 14) |
    ((view.getUint8(offset + 2) & 0x7f) << 7) |
    (view.getUint8(offset + 3) & 0x7f)
  );
}

function decodeId3Text(bytes: Uint8Array, encoding: number): string {
  try {
    if (encoding === 1 || encoding === 2) {
      return new TextDecoder('utf-16').decode(bytes).replace(/\0+$/, '').trim();
    }
    if (encoding === 3) {
      return new TextDecoder('utf-8').decode(bytes).replace(/\0+$/, '').trim();
    }
    return new TextDecoder('iso-8859-1').decode(bytes).replace(/\0+$/, '').trim();
  } catch {
    return '';
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime || 'image/jpeg'};base64,${btoa(binary)}`;
}

function parseId3v2(buffer: ArrayBuffer): ExtractedAudioTags {
  const tags: ExtractedAudioTags = {};
  if (buffer.byteLength < 10) return tags;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return tags; // "ID3"

  const version = bytes[3]!;
  const tagSize = readSynchsafe(view, 6);
  const limit = Math.min(buffer.byteLength, 10 + tagSize);
  let pos = 10;

  while (pos + 10 < limit) {
    const id = String.fromCharCode(bytes[pos]!, bytes[pos + 1]!, bytes[pos + 2]!, bytes[pos + 3]!);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version >= 4 ? readSynchsafe(view, pos + 4) : view.getUint32(pos + 4, false);
    if (size <= 0 || pos + 10 + size > limit) break;

    const frame = bytes.subarray(pos + 10, pos + 10 + size);
    if (id === 'TIT2') tags.title = decodeId3Text(frame.subarray(1), frame[0]!);
    else if (id === 'TPE1') tags.artist = decodeId3Text(frame.subarray(1), frame[0]!);
    else if (id === 'TALB') tags.album = decodeId3Text(frame.subarray(1), frame[0]!);
    else if (id === 'TYER' || id === 'TDRC') tags.year = decodeId3Text(frame.subarray(1), frame[0]!).slice(0, 4);
    else if (id === 'APIC' && !tags.coverDataUrl) {
      const enc = frame[0]!;
      let cursor = 1;
      while (cursor < frame.length && frame[cursor] !== 0) cursor++;
      const mime = new TextDecoder('iso-8859-1').decode(frame.subarray(1, cursor)) || 'image/jpeg';
      cursor += 2; // null + picture type
      // Skip description
      if (enc === 1 || enc === 2) {
        while (cursor + 1 < frame.length && !(frame[cursor] === 0 && frame[cursor + 1] === 0)) cursor += 2;
        cursor += 2;
      } else {
        while (cursor < frame.length && frame[cursor] !== 0) cursor++;
        cursor += 1;
      }
      if (cursor < frame.length && frame.length - cursor < 4 * 1024 * 1024) {
        tags.coverDataUrl = bytesToDataUrl(frame.subarray(cursor), mime);
      }
    }
    pos += 10 + size;
  }
  return tags;
}

function parseFlac(buffer: ArrayBuffer): ExtractedAudioTags {
  const tags: ExtractedAudioTags = {};
  if (buffer.byteLength < 8) return tags;
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // "fLaC"
  if (bytes[0] !== 0x66 || bytes[1] !== 0x4c || bytes[2] !== 0x61 || bytes[3] !== 0x43) return tags;

  let pos = 4;
  while (pos + 4 <= buffer.byteLength) {
    const header = bytes[pos]!;
    const isLast = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const len = (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!;
    pos += 4;
    if (pos + len > buffer.byteLength) break;

    if (type === 4) {
      // VORBIS_COMMENT
      let c = pos;
      const vendorLen = view.getUint32(c, true);
      c += 4 + vendorLen;
      if (c + 4 <= pos + len) {
        const count = view.getUint32(c, true);
        c += 4;
        for (let i = 0; i < count && c + 4 <= pos + len; i++) {
          const flen = view.getUint32(c, true);
          c += 4;
          if (c + flen > pos + len) break;
          const kv = new TextDecoder('utf-8').decode(bytes.subarray(c, c + flen));
          c += flen;
          const eq = kv.indexOf('=');
          if (eq > 0) {
            const k = kv.slice(0, eq).toUpperCase();
            const v = kv.slice(eq + 1).trim();
            if (k === 'TITLE') tags.title = v;
            else if (k === 'ARTIST') tags.artist = v;
            else if (k === 'ALBUM') tags.album = v;
            else if (k === 'DATE') tags.year = v.slice(0, 4);
          }
        }
      }
    } else if (type === 6 && !tags.coverDataUrl) {
      // PICTURE
      let c = pos + 4; // skip picture type
      const mimeLen = view.getUint32(c, false);
      c += 4;
      const mime = new TextDecoder('iso-8859-1').decode(bytes.subarray(c, c + mimeLen));
      c += mimeLen;
      const descLen = view.getUint32(c, false);
      c += 4 + descLen + 16; // skip width/height/depth/colors
      if (c + 4 <= pos + len) {
        const imgLen = view.getUint32(c, false);
        c += 4;
        if (imgLen > 0 && c + imgLen <= pos + len && imgLen < 4 * 1024 * 1024) {
          tags.coverDataUrl = bytesToDataUrl(bytes.subarray(c, c + imgLen), mime);
        }
      }
    }

    pos += len;
    if (isLast) break;
  }
  return tags;
}

function parseMp4(buffer: ArrayBuffer): ExtractedAudioTags {
  const tags: ExtractedAudioTags = {};
  if (buffer.byteLength < 16) return tags;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const dec = new TextDecoder('utf-8');

  const readType = (off: number): string =>
    String.fromCharCode(bytes[off]!, bytes[off + 1]!, bytes[off + 2]!, bytes[off + 3]!);

  const CONTAINER_ATOMS = new Set(['moov', 'udta', 'meta', 'ilst']);

  const walk = (start: number, end: number): void => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      const type = readType(pos + 4);
      let hdr = 8;
      if (size === 1 && pos + 16 <= end) {
        size = Number(view.getBigUint64(pos + 8, false));
        hdr = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < hdr || pos + size > end) break;
      const bodyStart = pos + hdr;
      const bodyEnd = pos + size;

      if (CONTAINER_ATOMS.has(type)) {
        // 'meta' is a FullBox with 4-byte version/flags prefix
        walk(type === 'meta' ? bodyStart + 4 : bodyStart, bodyEnd);
      } else if (type === '\u00a9nam' || type === '\u00a9ART' || type === '\u00a9alb' || type === '\u00a9day' || type === 'covr') {
        // Find nested 'data' atom inside ilst item
        let dpos = bodyStart;
        while (dpos + 16 <= bodyEnd) {
          const dsize = view.getUint32(dpos, false);
          const dtype = readType(dpos + 4);
          if (dsize < 16 || dpos + dsize > bodyEnd) break;
          if (dtype === 'data') {
            const payload = bytes.subarray(dpos + 16, dpos + dsize);
            if (type === 'covr' && !tags.coverDataUrl && payload.length < 4 * 1024 * 1024) {
              const isPng = payload[0] === 0x89 && payload[1] === 0x50;
              tags.coverDataUrl = bytesToDataUrl(payload, isPng ? 'image/png' : 'image/jpeg');
            } else if (type !== 'covr') {
              const txt = dec.decode(payload).replace(/\0+$/, '').trim();
              if (type === '\u00a9nam') tags.title = txt;
              else if (type === '\u00a9ART') tags.artist = txt;
              else if (type === '\u00a9alb') tags.album = txt;
              else if (type === '\u00a9day') tags.year = txt.slice(0, 4);
            }
            break;
          }
          dpos += dsize;
        }
      }
      pos = bodyEnd;
    }
  };

  walk(0, buffer.byteLength);
  return tags;
}

export async function extractAudioTags(file: File): Promise<ExtractedAudioTags> {
  const slice = file.slice(0, Math.min(file.size, 8 * 1024 * 1024));
  const buffer = await slice.arrayBuffer();
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.mp3')) return parseId3v2(buffer);
  if (lower.endsWith('.flac')) return parseFlac(buffer);
  if (lower.endsWith('.m4a')) return parseMp4(buffer);
  return {};
}
