/*
 * Nutq — Arabic TTML Transliteration Engine
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import {
  stripDiacritics,
  hasArabic,
} from './utils.ts';
import {
  stemToLatin,
} from './transliterator.ts';
import { hasNonLatinScript } from './multilang.ts';
import type {
  DialectProfile,
  ParsedTTML,
  ProcessedLine,
  TransliterateOptions,
  TTMLAgent,
  TTMLLine,
  TTMLWord,
} from '../types.ts';
      /* =====================================================================
SYLLABLE-SPAN ALIGNER
       * Splits a full transliterated word cleanly across its original syllable
       * <span> segments (e.g. "حيا" + "تي" -> "haya" + "ti", "أ" + "نا" -> "A" + "na")
       * without breaking digraphs like sh, th, kh, gh, oo, ee.
       * ===================================================================== */
      export function alignWordToSpans(fullLatin: string, spanArabicParts: string[], dialect: DialectProfile, options: TransliterateOptions): string[] {
        const count = spanArabicParts.length;
        if (count <= 1) return [fullLatin];

        // Estimate relative phonetic weight of each syllable chunk
        const weights = spanArabicParts.map((part) => {
          if (hasArabic(part)) {
            const raw = stemToLatin(stripDiacritics(part), dialect, options, { tags: new Set() });
            return Math.max(1, raw.length);
          }
          if (hasNonLatinScript(part)) {
            return Math.max(1, Array.from(part.trim()).length * 2);
          }
          return Math.max(1, part.trim().length);
        });
        const totalWeight = weights.reduce((a, b) => a + b, 0);

        const digraphs = new Set(['sh', 'th', 'dh', 'kh', 'gh', 'ch', 'oo', 'ee', 'aa', 'ei', 'ai', 'ay']);
        const out = [];
        let cursor = 0;
        let cumWeight = 0;

        for (let i = 0; i < count; i++) {
          if (i === count - 1) {
            out.push(fullLatin.slice(cursor));
            break;
          }
          cumWeight += weights[i];
          let targetIdx = Math.round((cumWeight / totalWeight) * fullLatin.length);

          // Keep at least 1 char per span when possible
          targetIdx = Math.max(cursor + 1, Math.min(fullLatin.length - (count - 1 - i), targetIdx));

          // Avoid splitting right through the middle of a digraph or hyphen
          if (targetIdx > cursor && targetIdx < fullLatin.length) {
            const pair = fullLatin.slice(targetIdx - 1, targetIdx + 1).toLowerCase();
            if (digraphs.has(pair)) {
              if (targetIdx + 1 <= fullLatin.length - (count - 1 - i)) {
                targetIdx += 1;
              } else if (targetIdx - 1 > cursor) {
                targetIdx -= 1;
              }
            }
          }

          out.push(fullLatin.slice(cursor, targetIdx));
          cursor = targetIdx;
        }

        // Orphan apostrophe/hyphen guard: never leave a bare ' or - alone in a span
        for (let i = 0; i < out.length; i++) {
          if (/^['’ʿʾ-]+$/.test(out[i])) {
            if (i + 1 < out.length) {
              out[i + 1] = out[i] + out[i + 1];
              out[i] = '';
            } else if (i > 0) {
              out[i - 1] = out[i - 1] + out[i];
              out[i] = '';
            }
          }
        }
        return out;
      }

      /* =====================================================================
       * 8. TTML PARSER & SERIALIZER
       * Reads any standard Apple Music / AMLL / W3C TTML XML, extracts lines
       * and syllable-grouped word tokens, and builds a clean output TTML with
       * <iTunesMetadata><transliterations><transliteration> injected.
       * ===================================================================== */
      const NS_TTML = 'http://www.w3.org/ns/ttml';
      const NS_ITUNES = 'http://music.apple.com/lyric-ttml-internal';
      const NS_TTM = 'http://www.w3.org/ns/ttml#metadata';
      const NS_XML = 'http://www.w3.org/XML/1998/namespace';

      // Subtle semantic dot colors for distinguishing agents at a glance
      export const AGENT_COLORS = [
        '#0071E3', // Blue
        '#AF52DE', // Purple
        '#FF9500', // Orange
        '#34C759', // Green
        '#FF2D55', // Pink
        '#5AC8FA', // Teal
      ];

      export function sanitizeXmlId(raw: string): string {
        let id = String(raw || '').trim().replace(/\s+/g, '_').replace(/[^A-Za-z0-9_.-]/g, '');
        if (!id) return '';
        if (!/^[A-Za-z_]/.test(id)) id = 'a_' + id;
        return id;
      }

      /**
       * Parses any standard TTML time expression into seconds:
       * HH:MM:SS.mmm, MM:SS.mmm, SS.mmm, 12.45s, 12450ms, 1000000t, or HH:MM:SS:FF.
       */
      export function parseTTMLTimestamp(ts: string, tickRate = 10000000, frameRate = 30): number | null {
        if (!ts || typeof ts !== 'string') return null;
        const v = ts.trim();
        if (!v) return null;
        if (/^[0-9.]+ms$/i.test(v)) return parseFloat(v) / 1000;
        if (/^[0-9.]+s$/i.test(v)) return parseFloat(v);
        if (/^[0-9.]+m$/i.test(v)) return parseFloat(v) * 60;
        if (/^[0-9.]+h$/i.test(v)) return parseFloat(v) * 3600;
        if (/^[0-9]+t$/i.test(v)) return parseFloat(v) / tickRate;
        const parts = v.split(':');
        if (parts.length === 4) {
          const [h, m, sec, f] = parts.map(Number);
          if ([h, m, sec, f].every(Number.isFinite)) return h * 3600 + m * 60 + sec + f / frameRate;
        } else if (parts.length === 3) {
          const [h, m, sec] = parts.map(Number);
          if ([h, m, sec].every(Number.isFinite)) return h * 3600 + m * 60 + sec;
        } else if (parts.length === 2) {
          const [m, sec] = parts.map(Number);
          if ([m, sec].every(Number.isFinite)) return m * 60 + sec;
        } else if (parts.length === 1 && /^[0-9.]+$/.test(v)) {
          return parseFloat(v);
        }
        return null;
      }

      function isElementNode(node: Node): node is Element {
  return node.nodeType === 1;
}

export function parseTTML(xmlString: string): ParsedTTML {
        const parser = new DOMParser();
        let cleanedXml = String(xmlString || '').replace(/^\uFEFF/, '').trim();
        if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(cleanedXml)) {
          throw new Error('XML DOCTYPE and ENTITY declarations are not permitted in TTML files.');
        }
        let doc: Document | null = null;
        let errNode: Element | null = null;
        try {
          doc = parser.parseFromString(cleanedXml, 'application/xml');
          errNode = doc.getElementsByTagName('parsererror')[0] ?? null;
        } catch {
          errNode = {} as Element;
        }

        // Broken-namespace recovery: auto-inject missing xmlns:itunes / xmlns:ttm on <tt>
        if (errNode && /<tt\b/i.test(cleanedXml)) {
          let recovered = cleanedXml;
          if (/itunes:/i.test(recovered) && !/xmlns:itunes=/i.test(recovered)) {
            recovered = recovered.replace(/<tt\b/i, '<tt xmlns:itunes="http://music.apple.com/lyric-ttml-internal"');
          }
          if (/ttm:/i.test(recovered) && !/xmlns:ttm=/i.test(recovered)) {
            recovered = recovered.replace(/<tt\b/i, '<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata"');
          }
          if (/amll:/i.test(recovered) && !/xmlns:amll=/i.test(recovered)) {
            recovered = recovered.replace(/<tt\b/i, '<tt xmlns:amll="http://www.example.com/ns/amll"');
          }
          if (recovered !== cleanedXml) {
            cleanedXml = recovered;
            doc = parser.parseFromString(recovered, 'application/xml');
            errNode = doc.getElementsByTagName('parsererror')[0] ?? null;
          }
        }

        if (errNode || !doc) {
          throw new Error('Invalid XML: ' + (errNode?.textContent || 'Could not parse TTML file.').split('\n')[0]);
        }

        const root = doc.documentElement;
        if (!root || root.localName !== 'tt') {
          throw new Error('Root element must be <tt>. Please provide a valid TTML file.');
        }

        // Extract optional AMLL metadata for display
        let musicName = '';
        const artists: string[] = [];
        const amllMetas = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'meta');
        for (const m of amllMetas) {
          const k = m.getAttribute('key');
          const v = m.getAttribute('value');
          if (k === 'musicName' && v) musicName = v;
          if (k === 'artists' && v) artists.push(v);
        }

        // Extract declared <ttm:agent> definitions from <metadata>
        const agents: TTMLAgent[] = [];
        const seenAgentIds = new Set();
        const agentNodes = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'agent');
        for (const agEl of agentNodes) {
          const id = agEl.getAttributeNS(NS_XML, 'id') || agEl.getAttribute('xml:id') || agEl.getAttribute('id') || '';
          if (!id || seenAgentIds.has(id)) continue;
          seenAgentIds.add(id);
          const type = agEl.getAttribute('type') || 'person';
          const nameNode = Array.from(agEl.children).find((c) => c.localName === 'name');
          const name = nameNode ? nameNode.textContent.trim() : '';
          agents.push({ id, type, name });
        }

        // Extract <p> lyric lines inside <body>
        const body = Array.from(root.children).find((el) => el.localName === 'body');
        if (!body) {
          throw new Error('No <body> element found in this TTML file.');
        }

        const pElements = Array.from(body.getElementsByTagName('*')).filter((el) => el.localName === 'p');
        const lines: TTMLLine[] = [];
        const seenKeys = new Set();

        pElements.forEach((pEl, idx) => {
          // Ensure each <p> has a unique itunes:key attribute (repairs missing or duplicate keys)
          let key = pEl.getAttribute('itunes:key') || pEl.getAttributeNS(NS_ITUNES, 'key');
          if (!key || seenKeys.has(key)) {
            let n = idx + 1;
            while (seenKeys.has(`L${n}`)) n++;
            key = `L${n}`;
          }
          seenKeys.add(key);

          const begin = pEl.getAttribute('begin') || '';
          const end = pEl.getAttribute('end') || '';
          const agent = pEl.getAttribute('ttm:agent') || pEl.getAttributeNS(NS_TTM, 'agent') || '';
          if (agent && !seenAgentIds.has(agent)) {
            seenAgentIds.add(agent);
            agents.push({ id: agent, type: 'person', name: '' });
          }

          // Inspect child nodes to separate word groups while keeping exact span boundaries & spaces
          const directSpans = Array.from(pEl.childNodes).filter(
            (n): n is Element => isElementNode(n) && n.localName === 'span'
          );

          const words: TTMLWord[] = [];
          const hasSpans = directSpans.length > 0;

          if (hasSpans) {
            // Walk childNodes; adjacent <span>s without whitespace between them form 1 logical word
            let currentWord: TTMLWord | null = null;

            const pushCurrent = () => {
              if (currentWord && currentWord.spans.length > 0) {
                currentWord.arabic = currentWord.spans.map((s) => s.arabic).join('');
                words.push(currentWord);
              }
              currentWord = null;
            };

            const walkNodes = (nodeList: NodeListOf<ChildNode>, isBg = false): void => {
              for (const node of Array.from(nodeList)) {
                if (node.nodeType === 3) {
                  const text = node.textContent ?? '';
                  // Text node: if it contains whitespace, terminate current word
                  if (/\s/.test(text)) {
                    if (currentWord) currentWord.trailingSpace = text;
                    pushCurrent();
                  } else if (text.trim()) {
                    // Rare bare text between spans
                    pushCurrent();
                    words.push({
                      id: `w_${idx}_${words.length}`,
                      arabic: text,
                      isBg,
                      isRawText: true,
                      trailingSpace: '',
                      spans: [{ arabic: text, begin: '', end: '', isBg }],
                    });
                  }
                } else if (isElementNode(node) && node.localName === 'span') {
                  const role = node.getAttribute('ttm:role') || node.getAttributeNS(NS_TTM, 'role') || '';
                  if (role === 'x-translation' || role === 'x-roman') {
                    continue;
                  }
                  if (role === 'x-bg') {
                    // Background vocal wrapper containing nested spans or text
                    pushCurrent();
                    const nestedSpans = Array.from(node.childNodes).filter(
                      (c): c is Element => isElementNode(c) && c.localName === 'span'
                    );
                    if (nestedSpans.length > 0) {
                      walkNodes(node.childNodes, true);
                      pushCurrent();
                    } else {
                      // Plain text inside bg span
                      const bgTokens = (node.textContent ?? '').trim().split(/(\s+)/);
                      bgTokens.forEach((tok) => {
                        if (!tok) return;
                        if (/^\s+$/.test(tok)) {
                          if (words.length) words[words.length - 1].trailingSpace = tok;
                        } else {
                          words.push({
                            id: `w_${idx}_${words.length}`,
                            arabic: tok,
                            isBg: true,
                            trailingSpace: '',
                            spans: [{ arabic: tok, begin: node.getAttribute('begin') || '', end: node.getAttribute('end') || '', isBg: true }],
                          });
                        }
                      });
                    }
                  } else {
                    if (!currentWord) {
                      currentWord = {
                        id: `w_${idx}_${words.length}`,
                        arabic: '',
                        isBg,
                        trailingSpace: '',
                        spans: [],
                      };
                    }
                    currentWord.spans.push({
                      arabic: node.textContent ?? '',
                      begin: node.getAttribute('begin') || '',
                      end: node.getAttribute('end') || '',
                      isBg,
                    });
                  }
                }
              }
            };

            walkNodes(pEl.childNodes, false);
            pushCurrent();
          } else {
            // Line-timed TTML (plain text inside <p>, no word <span>s)
            const tokens = (pEl.textContent ?? '').trim().split(/(\s+)/);
            tokens.forEach((tok) => {
              if (!tok) return;
              if (/^\s+$/.test(tok)) {
                if (words.length) words[words.length - 1].trailingSpace = tok;
              } else {
                words.push({
                  id: `w_${idx}_${words.length}`,
                  arabic: tok,
                  isBg: false,
                  trailingSpace: '',
                  spans: [{ arabic: tok, begin: '', end: '', isBg: false }],
                });
              }
            });
          }

          lines.push({
            index: idx,
            key,
            begin,
            end,
            beginSec: parseTTMLTimestamp(begin),
            endSec: parseTTMLTimestamp(end),
            agent,
            hasSpans,
            words,
            plainText: words.map((w) => w.arabic).join(' '),
          });
        });

        if (agents.length === 0) {
          agents.push({ id: 'v1', type: 'person', name: '' });
        }

        return {
          rawXml: cleanedXml,
          musicName,
          artists,
          agents,
          lines,
        };
      }

      /**
       * Serializes the original TTML XML with the generated <transliterations> block
       * and updated <ttm:agent> declarations / line assignments injected.
       */
      export function buildOutputTTML(parsed: ParsedTTML, processedLines: ProcessedLine[], agents: TTMLAgent[], options: TransliterateOptions): string {
        const parser = new DOMParser();
        const doc = parser.parseFromString(parsed.rawXml, 'application/xml');
        const root = doc.documentElement;

        // Ensure itunes and ttm namespaces are declared on <tt>
        if (!root.getAttribute('xmlns:itunes')) {
          root.setAttribute('xmlns:itunes', NS_ITUNES);
        }
        if (!root.getAttribute('xmlns:ttm')) {
          root.setAttribute('xmlns:ttm', NS_TTM);
        }

        // Sync itunes:key and ttm:agent attributes on every <p> in <body>
        const body = Array.from(root.children).find((el) => el.localName === 'body') ?? null;
        if (!body) {
          throw new Error('No <body> element found in TTML document.');
        }
        const pElements = Array.from(body.getElementsByTagName('*')).filter((el) => el.localName === 'p');
        pElements.forEach((pEl, idx) => {
          const line = processedLines[idx];
          if (!line) return;
          const existingKey = pEl.getAttribute('itunes:key') || pEl.getAttributeNS(NS_ITUNES, 'key');
          if (existingKey !== line.key) {
            pEl.setAttributeNS(NS_ITUNES, 'itunes:key', line.key);
          }
          pEl.removeAttribute('ttm:agent');
          pEl.removeAttributeNS(NS_TTM, 'agent');
          if (line.agent) {
            pEl.setAttributeNS(NS_TTM, 'ttm:agent', line.agent);
          }
        });

        // Locate or create <head><metadata>
        let head = Array.from(root.children).find((el) => el.localName === 'head');
        if (!head) {
          head = doc.createElementNS(NS_TTML, 'head');
          root.insertBefore(head, body);
        }
        let metadata = Array.from(head.children).find((el) => el.localName === 'metadata');
        if (!metadata) {
          metadata = doc.createElementNS(NS_TTML, 'metadata');
          head.appendChild(metadata);
        }

        // Sync <ttm:agent> definitions at the top of <metadata>
        const oldAgents = Array.from(metadata.children).filter((el) => el.localName === 'agent');
        oldAgents.forEach((el) => metadata.removeChild(el));

        const firstMetaChild = metadata.firstChild;
        for (const ag of agents) {
          const agEl = doc.createElementNS(NS_TTM, 'ttm:agent');
          agEl.setAttribute('type', ag.type || 'person');
          agEl.setAttributeNS(NS_XML, 'xml:id', ag.id);
          if (ag.name) {
            const nameEl = doc.createElementNS(NS_TTM, 'ttm:name');
            nameEl.setAttribute('type', 'full');
            nameEl.textContent = ag.name;
            agEl.appendChild(nameEl);
          }
          metadata.insertBefore(agEl, firstMetaChild);
        }

        // Find existing <transliterations> container inside <metadata>
        let existingTranslitContainer = Array.from(metadata.getElementsByTagName('*')).find(
          (el) => el.localName === 'transliterations'
        );

        const targetXmlLang = options.xmlLang || 'ar-Latn';
        let transliterationsEl: Element;
        if (existingTranslitContainer) {
          transliterationsEl = existingTranslitContainer;
          if (options.mode === 'replace') {
            // Remove only matching language track (or untagged) to preserve bilingual tracks
            const toRemove = Array.from(transliterationsEl.children).filter((child) => {
              const lang = child.getAttribute('xml:lang') || child.getAttributeNS(NS_XML, 'lang') || '';
              return !lang || lang === targetXmlLang;
            });
            toRemove.forEach((el) => transliterationsEl.removeChild(el));
          }
        } else {
          const itunesMeta = doc.createElementNS(NS_ITUNES, 'iTunesMetadata');
          transliterationsEl = doc.createElementNS(NS_ITUNES, 'transliterations');
          itunesMeta.appendChild(transliterationsEl);
          metadata.appendChild(itunesMeta);
        }

        // Build <transliteration> with dynamic xml:lang (ar-Latn, ko-Latn, ja-Latn, zh-Latn, ru-Latn, kk-Latn, etc.)
        const translitEl = doc.createElementNS(NS_ITUNES, 'transliteration');
        translitEl.setAttribute('xml:lang', targetXmlLang);

        for (const line of processedLines) {
          const textEl = doc.createElementNS(NS_ITUNES, 'text');
          textEl.setAttribute('for', line.key);

          if (line.hasSpans) {
            let bgWrapper: Element | null = null;

            const flushBg = () => {
              if (bgWrapper) {
                textEl.appendChild(bgWrapper);
                bgWrapper = null;
              }
            };

            line.words.forEach((word, wIdx) => {
              let targetContainer: Element;
              if (word.isBg) {
                if (!bgWrapper) {
                  bgWrapper = doc.createElementNS(NS_ITUNES, 'span');
                  bgWrapper.setAttributeNS(NS_TTM, 'ttm:role', 'x-bg');
                }
                targetContainer = bgWrapper;
              } else {
                flushBg();
                targetContainer = textEl;
              }

              word.spans.forEach((sp, sIdx) => {
                const spanText = word.spanLatin[sIdx] ?? '';
                if (word.isRawText) {
                  targetContainer.appendChild(doc.createTextNode(spanText));
                } else {
                  const spEl = doc.createElementNS(NS_ITUNES, 'span');
                  if (sp.begin) spEl.setAttribute('begin', sp.begin);
                  if (sp.end) spEl.setAttribute('end', sp.end);
                  spEl.textContent = spanText;
                  targetContainer.appendChild(spEl);
                }
              });

              if (word.trailingSpace && wIdx < line.words.length - 1) {
                targetContainer.appendChild(doc.createTextNode(word.trailingSpace));
              } else if (!word.trailingSpace && wIdx < line.words.length - 1 && word.isBg === line.words[wIdx + 1].isBg) {
                // Ensure space between distinct words if source had one implicitly
                targetContainer.appendChild(doc.createTextNode(' '));
              }
            });

            flushBg();
          } else {
            // Line-timed TTML: plain transliterated text
            const lineStr = line.words.map((w) => w.spanLatin.join('')).join(' ');
            textEl.textContent = lineStr;
          }

          translitEl.appendChild(textEl);
        }

        transliterationsEl.appendChild(translitEl);

        const serializer = new XMLSerializer();
        let serialized = serializer.serializeToString(doc);

        // Clean redundant xmlns declarations XMLSerializer sometimes repeats on child spans
        serialized = serialized.replace(/ xmlns="http:\/\/music\.apple\.com\/lyric-ttml-internal"(?=[^>]*>)/g, (match, offset, full) => {
          // Keep xmlns on <iTunesMetadata>, strip on inner <transliterations>/<transliteration>/<text>/<span>
          const before = full.slice(Math.max(0, offset - 20), offset);
          return before.includes('<iTunesMetadata') ? match : '';
        });

        // Strip redundant xmlns:ttm repeated on child tags when already declared on <tt>
        let seenTtmNs = false;
        serialized = serialized.replace(/ xmlns:ttm="http:\/\/www\.w3\.org\/ns\/ttml#metadata"/g, (match) => {
          if (!seenTtmNs) {
            seenTtmNs = true;
            return match;
          }
          return '';
        });

        if (options.prettyXml) {
          serialized = formatXmlPretty(serialized);
        }

        return serialized;
      }

      /**
       * Minimal pretty-printer for TTML XML that preserves inline <p> and <text> span spacing.
       */
      export function formatXmlPretty(xml: string): string {
        return xml
          .replace(/></g, '>\n<')
          .replace(/(<p\b[^>]*>)([\s\S]*?)(<\/p>)/g, (_, open, inner, close) => {
            return open + inner.replace(/\n/g, '') + close;
          })
          .replace(/(<text\b[^>]*>)([\s\S]*?)(<\/text>)/g, (_, open, inner, close) => {
            return open + inner.replace(/\n/g, '') + close;
          });
      }

      /* =====================================================================
       * 9. SAMPLE TTML (Original 4-line demonstration showcasing Nahw,
       *    syllable-splits, sun letters, idafa, and dialect phonology)
       * ===================================================================== */
      export const SAMPLE_TTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:amll="http://www.example.com/ns/amll" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word"><head><metadata><ttm:agent type="person" xml:id="v1"/><amll:meta key="musicName" value="Example Arabic Lyric"/><amll:meta key="artists" value="Demo Track"/></metadata></head><body dur="00:18.400"><div begin="00:01.000" end="00:18.400"><p begin="00:01.000" end="00:05.200" ttm:agent="v1" itunes:key="L1"><span begin="00:01.000" end="00:01.400">يا</span> <span begin="00:01.400" end="00:02.300">ستار</span> <span begin="00:02.300" end="00:03.100">احفظ</span> <span begin="00:03.100" end="00:03.700">لنا</span> <span begin="00:03.700" end="00:04.300">هذا</span> <span begin="00:04.300" end="00:05.200">المساء</span></p><p begin="00:05.500" end="00:09.600" ttm:agent="v1" itunes:key="L2"><span begin="00:05.500" end="00:05.900">يا</span> <span begin="00:05.900" end="00:06.800">قمر</span> <span begin="00:06.800" end="00:07.600">نور</span> <span begin="00:07.600" end="00:08.500">دروبنا</span> <span begin="00:08.500" end="00:09.100">بجما</span><span begin="00:09.100" end="00:09.600">لك</span></p><p begin="00:10.000" end="00:14.200" ttm:agent="v1" itunes:key="L3"><span begin="00:10.000" end="00:10.400">في</span> <span begin="00:10.400" end="00:11.100">ليلة</span> <span begin="00:11.100" end="00:11.900">العيد</span> <span begin="00:11.900" end="00:12.600">يحلو</span> <span begin="00:12.600" end="00:13.300">السهر</span> <span begin="00:13.300" end="00:13.600">و</span><span begin="00:13.600" end="00:14.200">قلبي</span></p><p begin="00:14.500" end="00:18.400" ttm:agent="v1" itunes:key="L4"><span begin="00:14.500" end="00:14.800">ما</span> <span begin="00:14.800" end="00:15.200">شاء</span> <span begin="00:15.200" end="00:15.800">الله</span> <span begin="00:15.800" end="00:16.400">على</span> <span begin="00:16.400" end="00:17.200">عينيك</span> <span begin="00:17.200" end="00:17.900">وحيا</span><span begin="00:17.900" end="00:18.400">تي</span></p></div></body></tt>`;
