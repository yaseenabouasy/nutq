/*
 * Nutq — Portable Security-Hardened /v1/ HTTP API Router
 * Works on Netlify Functions v2, Cloudflare Workers, Vercel, and Node 24+.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

import { DOMParser as XmlDomParser, XMLSerializer as XmlDomSerializer } from '@xmldom/xmldom';
import { DIALECTS } from '../config/dialects.ts';
import { detectLyricsFormat, exportToLRC, exportToSRT, lrcToTTML, srtToTTML } from '../engine/formats.ts';
import {
  detectTrackLanguage,
  getXmlLangForLanguage,
  LANGUAGES,
} from '../engine/multilang.ts';
import { transliterateLineWords } from '../engine/transliterator.ts';
import { alignWordToSpans, buildOutputTTML, parseTTML } from '../engine/ttml.ts';
import type {
  DialectId,
  LanguageId,
  OutputMode,
  ProcessedLine,
  ProcessedWord,
  ResolvedLanguageId,
  RomanizationStyle,
  TransliterateOptions,
  TTMLWord,
} from '../types.ts';

const API_VERSION = '1.0.0';
const MAX_TEXT_BODY_BYTES = 64 * 1024; // 64 KB for /v1/transliterate
const MAX_TTML_BODY_BYTES = 2 * 1024 * 1024; // 2 MB for /v1/ttml
const MAX_WORDS_PER_REQ = 1500;
const MAX_DICT_ENTRIES = 500;

const VALID_DIALECTS = new Set<string>(Object.keys(DIALECTS));
const VALID_LANGUAGES = new Set<string>(LANGUAGES.map((l) => l.id));
const VALID_STYLES = new Set<string>(['apple', 'academic', 'clean', 'arabizi']);
const VALID_MODES = new Set<string>(['replace', 'append']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let domShimInstalled = false;

/**
 * Installs a minimal browser-compatible DOMParser / XMLSerializer / Element shim
 * backed by @xmldom/xmldom when running in Node.js / Netlify Functions.
 */
function ensureServerXmlDom(): void {
  if (domShimInstalled || typeof globalThis.DOMParser !== 'undefined') return;
  domShimInstalled = true;

  class ServerDOMParser {
    parseFromString(xml: string, mimeType: string): Document {
      let parseErrMsg = '';
      const parser = new XmlDomParser({
        onError: (level: string, msg: string) => {
          if (level === 'error' || level === 'fatalError') {
            parseErrMsg = parseErrMsg || String(msg || 'Invalid XML');
          }
        },
      });

      const doc = parser.parseFromString(xml, mimeType as 'application/xml') as unknown as Document & {
        querySelector?: (sel: string) => Element | null;
      };

      // Polyfill Element.children on @xmldom/xmldom's Element prototype once
      const root = doc?.documentElement;
      if (root) {
        const elProto = Object.getPrototypeOf(root) as Record<string, unknown>;
        if (elProto && !Object.prototype.hasOwnProperty.call(elProto, 'children')) {
          Object.defineProperty(elProto, 'children', {
            configurable: true,
            get(this: { childNodes?: ArrayLike<{ nodeType: number }> }) {
              const out: unknown[] = [];
              const nodes = this.childNodes;
              if (nodes) {
                for (let i = 0; i < nodes.length; i++) {
                  if (nodes[i].nodeType === 1) out.push(nodes[i]);
                }
              }
              return out;
            },
          });
        }
        if (typeof globalThis.Element === 'undefined') {
          (globalThis as unknown as { Element: unknown }).Element = root.constructor;
        }
      }

      // Polyfill doc.querySelector('parsererror') used by parseTTML()
      doc.querySelector = (selector: string): Element | null => {
        if (selector === 'parsererror' && (parseErrMsg || !doc?.documentElement)) {
          return { textContent: parseErrMsg || 'Invalid XML document.' } as unknown as Element;
        }
        return null;
      };

      return doc;
    }
  }

  (globalThis as unknown as { DOMParser: unknown }).DOMParser = ServerDOMParser;
  (globalThis as unknown as { XMLSerializer: unknown }).XMLSerializer = XmlDomSerializer;
}

function getCorsOrigin(): string {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.NUTQ_CORS_ORIGIN?.trim() || '*';
}

function buildSecurityHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': getCorsOrigin(),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildSecurityHeaders('application/json; charset=utf-8'),
  });
}

function textResponse(body: string, contentType: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: buildSecurityHeaders(contentType),
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function sanitizeCustomDict(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (count >= MAX_DICT_ENTRIES) break;
    const key = k.trim();
    if (!key || FORBIDDEN_KEYS.has(key) || key.length > 200) continue;
    if (typeof v !== 'string') continue;
    const val = v.trim();
    if (!val || val.length > 300) continue;
    out[key] = val;
    count++;
  }
  return out;
}

async function readBoundedText(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; res: Response }> {
  const contentLen = req.headers.get('content-length');
  if (contentLen) {
    const declared = Number(contentLen);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, res: errorResponse(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`) };
    }
  }

  const reader = req.body?.getReader();
  if (!reader) {
    const text = await req.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false, res: errorResponse(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`) };
    }
    return { ok: true, text };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return { ok: false, res: errorResponse(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`) };
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(merged) };
}

function parseBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (val === 'true' || val === '1') return true;
  if (val === 'false' || val === '0') return false;
  return fallback;
}

interface ParsedApiOptions {
  dialectId: DialectId;
  options: TransliterateOptions;
}

function parseOptionsFromRecord(src: Record<string, unknown>, rawXmlHint = ''): ParsedApiOptions {
  const rawLang = typeof src.language === 'string' ? src.language.trim().toLowerCase() : 'auto';
  const language = (VALID_LANGUAGES.has(rawLang) ? rawLang : 'auto') as LanguageId;

  const rawStyle = typeof src.style === 'string' ? src.style.trim().toLowerCase() : 'apple';
  const style = (VALID_STYLES.has(rawStyle) ? rawStyle : 'apple') as RomanizationStyle;

  const rawMode = typeof src.mode === 'string' ? src.mode.trim().toLowerCase() : 'replace';
  const mode = (VALID_MODES.has(rawMode) ? rawMode : 'replace') as OutputMode;

  let dialectId: DialectId = 'khaleeji';
  const rawDialect = typeof src.dialect === 'string' ? src.dialect.trim().toLowerCase() : '';
  if (VALID_DIALECTS.has(rawDialect)) {
    dialectId = rawDialect as DialectId;
  } else if (rawXmlHint) {
    const langMatch = rawXmlHint.match(/<tt\b[^>]*\bxml:lang=["']([^"']+)["']/i);
    const tag = langMatch ? langMatch[1].toLowerCase() : '';
    if (tag === 'ar-eg') dialectId = 'egyptian';
    else if (/^ar-(lb|sy|jo|ps)$/.test(tag)) dialectId = 'levantine';
    else if (/^ar-(sa|ae|kw|qa|bh|om)$/.test(tag)) dialectId = 'khaleeji';
    else if (tag === 'ar-iq') dialectId = 'iraqi';
    else if (/^ar-(ma|dz|tn|ly)$/.test(tag)) dialectId = 'maghrebi';
  }

  return {
    dialectId,
    options: {
      language,
      nahwVocative: parseBool(src.nahwVocative, true),
      nahwIdafa: parseBool(src.nahwIdafa, true),
      sunLetters: parseBool(src.sunLetters, true),
      gulfJeem: parseBool(src.gulfJeem, false),
      gulfKaskasa: parseBool(src.gulfKaskasa, false),
      style,
      mode,
      prettyXml: parseBool(src.prettyXml, false),
      customDict: sanitizeCustomDict(src.customDict),
    },
  };
}

function handleHealth(): Response {
  return jsonResponse({
    ok: true,
    name: 'Nutq API',
    version: API_VERSION,
    endpoints: {
      health: 'GET /v1/health',
      transliterate: 'GET|POST /v1/transliterate',
      ttml: 'POST /v1/ttml',
    },
    languages: LANGUAGES.map((l) => ({ id: l.id, label: l.label, xmlLang: l.xmlLang })),
    dialects: Object.keys(DIALECTS),
    styles: Array.from(VALID_STYLES),
  });
}

async function handleTransliterate(req: Request, url: URL): Promise<Response> {
  let payload: Record<string, unknown> = {};

  if (req.method === 'GET') {
    for (const [k, v] of url.searchParams.entries()) {
      if (!FORBIDDEN_KEYS.has(k)) payload[k] = v;
    }
  } else if (req.method === 'POST') {
    const read = await readBoundedText(req, MAX_TEXT_BODY_BYTES);
    if (!read.ok) return read.res;
    const ct = (req.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json') || read.text.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(read.text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return errorResponse(400, 'INVALID_JSON', 'JSON body must be an object.');
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        return errorResponse(400, 'INVALID_JSON', 'Could not parse JSON request body.');
      }
    } else {
      payload = { text: read.text };
      for (const [k, v] of url.searchParams.entries()) {
        if (!FORBIDDEN_KEYS.has(k) && !(k in payload)) payload[k] = v;
      }
    }
  } else {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Use GET or POST for /v1/transliterate.');
  }

  let inputLines: string[] = [];
  if (Array.isArray(payload.words)) {
    const rawWords = payload.words.filter((w): w is string => typeof w === 'string' && w.trim().length > 0);
    if (rawWords.length === 0) {
      return errorResponse(400, 'MISSING_INPUT', 'Provide non-empty "text", "word", or "words".');
    }
    inputLines = [rawWords.join(' ')];
  } else {
    const rawText =
      typeof payload.text === 'string'
        ? payload.text
        : typeof payload.word === 'string'
          ? payload.word
          : '';
    if (!rawText.trim()) {
      return errorResponse(400, 'MISSING_INPUT', 'Provide non-empty "text", "word", or "words".');
    }
    inputLines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }

  const totalWords = inputLines.reduce((sum, l) => sum + l.split(/\s+/).filter(Boolean).length, 0);
  if (totalWords > MAX_WORDS_PER_REQ) {
    return errorResponse(400, 'TOO_MANY_WORDS', `Maximum ${MAX_WORDS_PER_REQ} words per /v1/transliterate request.`);
  }

  const { dialectId, options } = parseOptionsFromRecord(payload);
  const dialect = DIALECTS[dialectId];
  const resolvedLanguage: ResolvedLanguageId =
    options.language === 'auto' ? detectTrackLanguage(inputLines) : options.language;
  const runOptions: TransliterateOptions = {
    ...options,
    resolvedLanguage,
    xmlLang: getXmlLangForLanguage(resolvedLanguage),
  };

  const lines = inputLines.map((lineText, lineIdx) => {
    const tokens = lineText.split(/\s+/).filter(Boolean);
    const ttmlWords: TTMLWord[] = tokens.map((tok, wIdx) => ({
      id: `w_${lineIdx}_${wIdx}`,
      arabic: tok,
      isBg: false,
      trailingSpace: wIdx < tokens.length - 1 ? ' ' : '',
      spans: [{ arabic: tok, begin: '', end: '' }],
    }));
    const processed = transliterateLineWords(ttmlWords, dialect, runOptions);
    return {
      source: lineText,
      transliteration: processed.map((w) => w.latin).join(' '),
      words: processed.map((w) => ({
        source: w.arabic,
        latin: w.latin,
        tags: Array.from(w.tags),
      })),
    };
  });

  return jsonResponse({
    language: resolvedLanguage,
    xmlLang: runOptions.xmlLang,
    dialect: resolvedLanguage === 'ar' ? dialect.id : null,
    style: runOptions.style,
    result: lines.map((l) => l.transliteration).join('\n'),
    lines,
  });
}

async function handleTTML(req: Request, url: URL): Promise<Response> {
  if (req.method !== 'POST') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Use POST for /v1/ttml.');
  }

  const read = await readBoundedText(req, MAX_TTML_BODY_BYTES);
  if (!read.ok) return read.res;

  const ct = (req.headers.get('content-type') || '').toLowerCase();
  let payload: Record<string, unknown> = {};
  let rawInput = '';
  let fileName = url.searchParams.get('fileName') || '';

  if (ct.includes('application/json')) {
    try {
      const parsed = JSON.parse(read.text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return errorResponse(400, 'INVALID_JSON', 'JSON body must be an object.');
      }
      payload = parsed as Record<string, unknown>;
      rawInput =
        typeof payload.ttml === 'string'
          ? payload.ttml
          : typeof payload.input === 'string'
            ? payload.input
            : '';
      if (typeof payload.fileName === 'string') fileName = payload.fileName;
    } catch {
      return errorResponse(400, 'INVALID_JSON', 'Could not parse JSON request body.');
    }
  } else {
    rawInput = read.text;
    for (const [k, v] of url.searchParams.entries()) {
      if (!FORBIDDEN_KEYS.has(k)) payload[k] = v;
    }
  }

  if (!rawInput.trim()) {
    return errorResponse(400, 'MISSING_INPUT', 'Provide TTML, LRC, or SRT content in the request body.');
  }

  try {
    ensureServerXmlDom();

    const detectedFormat = detectLyricsFormat(rawInput, fileName);
    const ttmlInput =
      detectedFormat === 'lrc'
        ? lrcToTTML(rawInput)
        : detectedFormat === 'srt'
          ? srtToTTML(rawInput)
          : rawInput;

    const parsed = parseTTML(ttmlInput);
    const { dialectId, options } = parseOptionsFromRecord(payload, parsed.rawXml);
    const dialect = DIALECTS[dialectId];

    const lineTexts = parsed.lines.map((l) => l.plainText || l.words.map((w) => w.arabic).join(' '));
    const resolvedLanguage: ResolvedLanguageId =
      options.language === 'auto' ? detectTrackLanguage(lineTexts) : options.language;
    const runOptions: TransliterateOptions = {
      ...options,
      resolvedLanguage,
      xmlLang: getXmlLangForLanguage(resolvedLanguage),
    };

    const processedLines: ProcessedLine[] = parsed.lines.map((line) => {
      const translatedWords = transliterateLineWords(line.words, dialect, runOptions).map(
        (word): ProcessedWord => ({
          ...word,
          spanLatin: alignWordToSpans(
            word.latin,
            word.spans.map((s) => s.arabic),
            dialect,
            runOptions,
          ),
          edited: false,
        }),
      );
      return { ...line, words: translatedWords };
    });

    const outputXml = buildOutputTTML(parsed, processedLines, parsed.agents, runOptions);
    const outFormat = (
      (typeof payload.output === 'string' ? payload.output : url.searchParams.get('format')) ||
      ''
    ).toLowerCase();

    if (outFormat === 'lrc') {
      const lrc = exportToLRC(processedLines, {
        title: parsed.musicName,
        artist: parsed.artists.join(', '),
      });
      return textResponse(lrc, 'text/plain; charset=utf-8', 200);
    }

    if (outFormat === 'srt') {
      return textResponse(exportToSRT(processedLines), 'text/plain; charset=utf-8', 200);
    }

    const wantsJson =
      outFormat === 'json' ||
      (outFormat !== 'ttml' && (req.headers.get('accept') || '').includes('application/json') && ct.includes('application/json'));

    if (wantsJson) {
      return jsonResponse({
        inputFormat: detectedFormat,
        language: resolvedLanguage,
        xmlLang: runOptions.xmlLang,
        dialect: resolvedLanguage === 'ar' ? dialect.id : null,
        style: runOptions.style,
        lineCount: processedLines.length,
        ttml: outputXml,
      });
    }

    return textResponse(outputXml, 'application/ttml+xml; charset=utf-8', 200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to process lyrics input.';
    return errorResponse(400, 'PARSE_ERROR', msg);
  }
}

export async function handleV1Request(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: buildSecurityHeaders('text/plain; charset=utf-8'),
    });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/v1' || path === '/v1/health') {
    return handleHealth();
  }
  if (path === '/v1/transliterate') {
    return handleTransliterate(req, url);
  }
  if (path === '/v1/ttml') {
    return handleTTML(req, url);
  }

  return errorResponse(404, 'NOT_FOUND', `Unknown endpoint "${path}". Available: /v1/health, /v1/transliterate, /v1/ttml.`);
}
