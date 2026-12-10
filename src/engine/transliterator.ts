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
  DIALECTS,
  SUN_LETTERS,
  EMPHATIC_OR_GUTTURAL,
  ARABIC_DIACRITICS_RE,
  ARABIC_LETTER_RE,
  KEEP_QAF_WORDS,
  KEEP_HARD_JEEM_WORDS,
  VOCATIVE_PARTICLES,
  NON_IDAFA_MODIFIERS,
  VOCATIVE_PROPER_MAP,
  MULTIWORD_EXPRESSIONS,
} from '../config/dialects.ts';
import { LEXICON } from '../data/lexicon.ts';
import {
  stripDiacritics,
  normalizeKey,
  hasArabic,
  capitalizeFirst,
  isProperLike,
  isDefiniteArabic,
  isValidIdafaModifier,
  hasPossessiveSuffix,
  normalizeArabicPunctuation,
  convertArabicIndicDigits,
} from './utils.ts';
import { hasNonLatinScript, transliterateMultilangLine } from './multilang.ts';
import type {
  DialectProfile,
  ProcessedWord,
  RomanizationStyle,
  TransliterateOptions,
  TTMLWord,
} from '../types.ts';

interface MorphContext {
  isVocativeTarget?: boolean;
  isIdafaHead?: boolean;
  tags: Set<string>;
}

function safeOwnGet<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  if (!record || !key) return undefined;
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

const NON_IDAFA_HEADS = new Set(['فجأة', 'فجاه', 'مرة', 'مره', 'بسرعة', 'بسرعه', 'حاجة', 'حاجه']);

function extractShaddaIndices(rawWord: string): Set<number> {
  const indices = new Set<number>();
  const chars = Array.from(rawWord);
  let baseIdx = -1;
  for (const ch of chars) {
    if (ch === '\u0651') {
      if (baseIdx >= 0) indices.add(baseIdx);
    } else if (!/[\u064B-\u065F\u0670\u0640]/.test(ch)) {
      baseIdx++;
    }
  }
  return indices;
}
      /* =====================================================================
PHONOLOGICAL & MORPHOLOGICAL ARABIC TRANSLITERATOR
       * ===================================================================== */
      const SPECIAL_PHRASES_AND_LOANWORDS: Record<string, string> = {
        'والله': 'Wallah',
        'انشالله': 'Inshallah',
        'ماشاءالله': 'Mashallah',
        'الحمدلله': 'Alhamdulillah',
        'سبحان': 'Subhan',
        'كول': 'cool',
        'ستوري': 'story',
        'لايف': 'live',
        'فولو': 'follow',
        'شير': 'share',
        'براند': 'brand',
        'ستايل': 'style',
      };

      export function mapConsonant(ch: string, dialect: DialectProfile, options: TransliterateOptions, wordClean: string, indexInWord: number): string {
        const keepQaf = KEEP_QAF_WORDS.has(wordClean) || KEEP_QAF_WORDS.has(normalizeKey(wordClean));
        switch (ch) {
          case 'ب': return 'b';
          case 'ت': return 't';
          case 'ث': return dialect.tha;
          case 'ج':
            if (options.jeemReflex) return options.jeemReflex;
            if (dialect.id === 'khaleeji' && options.gulfJeem) return 'y';
            return dialect.jeem;
          case 'ح': return 'h';
          case 'خ': return 'kh';
          case 'د': return 'd';
          case 'ذ': return dialect.dhal;
          case 'ر': return 'r';
          case 'ز': return 'z';
          case 'س': return 's';
          case 'ش': return 'sh';
          case 'ص': return 's';
          case 'ض': return dialect.dad;
          case 'ط': return 't';
          case 'ظ': return dialect.zaa;
          case 'ع': return "'";
          case 'غ': return 'gh';
          case 'ف': return 'f';
          case 'ق':
            if (options.qafReflex) return options.qafReflex;
            return keepQaf ? 'q' : dialect.qaf;
          case 'ك': return 'k';
          case 'ل': return 'l';
          case 'م': return 'm';
          case 'ن': return 'n';
          case 'ه': return 'h';
          case 'و': return 'w';
          case 'ي': return 'y';
          case 'ى': return 'a';
          case 'ة': return dialect.taaMarbuta;
          case 'ء': return "'";
          case 'ئ': return "'";
          case 'ؤ': return "'";
          case 'أ': return indexInWord === 0 ? 'a' : "'";
          case 'إ': return indexInWord === 0 ? 'i' : "'";
          case 'آ': return 'aa';
          case 'ا': return 'a';
          // Persian/Iraqi/Gulf extended letters
          case 'پ': return 'p';
          case 'چ': return 'ch';
          case 'ڤ': return 'v';
          case 'گ': return 'g';
          default: return ch;
        }
      }

      /**
       * Check if a word contains explicit Arabic diacritics (تشكيل).
       * If so, transliterate directly honoring fatha, kasra, damma, shadda, sukun.
       */
      export function hasExplicitHarakat(word: string): boolean {
        const vowelMarks = word.match(/[\u064B-\u0650]/g);
        if (!vowelMarks || vowelMarks.length === 0) return false;
        const baseLetters = stripDiacritics(word).replace(/[^ء-يٱپچڤگ]/g, '');
        if (baseLetters.length <= 2) return vowelMarks.length >= 1;
        return vowelMarks.length >= 2 || vowelMarks.length / baseLetters.length >= 0.4;
      }

      /**
       * True when a word carries at least one explicit short-vowel mark (fatha/kasra/damma/tanween)
       * but isn't fully vocalized (e.g. حُبّ, عِلم, عَلم, شِعر, شَعر, مِن, مَن).
       */
      export function hasPartialVowelTashkeel(word: string): boolean {
        return /[\u064B-\u0650]/.test(word) && !hasExplicitHarakat(word);
      }

      /**
       * Hybrid vocalizer for partially diacritized Arabic words:
       * honors every explicit fatha/kasra/damma/tanween/shadda/sukun written by the author,
       * and supplies natural dialect short vowels on unmarked consonants so unwritten vowels
       * are never dropped.
       */
      export function transliteratePartialTashkeel(
        word: string,
        dialect: DialectProfile,
        options: TransliterateOptions,
      ): string {
        const clean = stripDiacritics(word);
        // Peel conjunction و on partially vocalized words (e.g. وعَلم -> wa 'alam, ومِن -> wa min)
        if (clean.startsWith('و') && clean.length >= 3 && !clean.startsWith('وي') && !/^و(لا|ال)/.test(clean)) {
          const rawChars = Array.from(word);
          let idx = 1;
          while (idx < rawChars.length && /[\u064B-\u0652]/.test(rawChars[idx])) idx++;
          const restRaw = rawChars.slice(idx).join('');
          if (/[\u064B-\u0650]/.test(restRaw)) {
            const wPrefix = dialect.id === 'egyptian' ? 'we ' : (dialect.id === 'khaleeji' || dialect.id === 'fusha' ? 'wa ' : 'w ');
            return wPrefix + transliteratePartialTashkeel(restRaw, dialect, options);
          }
        }
        // Handle definite article الـ + sun letters before vocalizing stem (e.g. الرِّق -> er-ri')
        if (clean.startsWith('ال') && clean.length >= 4 && clean !== 'اللي') {
          let stripCount = 0;
          let idx = 0;
          const rawChars = Array.from(word);
          while (idx < rawChars.length && stripCount < 2) {
            if (!/[\u064B-\u065F\u0670\u0640]/.test(rawChars[idx])) stripCount++;
            idx++;
          }
          while (idx < rawChars.length && /[\u064B-\u0652]/.test(rawChars[idx])) idx++;
          const restRaw = rawChars.slice(idx).join('');
          const firstLetter = clean[2];
          const artVowel = dialect.article === 'l' ? '' : dialect.article[0];
          const prefix =
            options.sunLetters && SUN_LETTERS.has(firstLetter)
              ? `${artVowel}${mapConsonant(firstLetter, dialect, options, clean.slice(2), 0)}-`
              : `${dialect.article}-`;
          return prefix + transliteratePartialTashkeel(restRaw, dialect, options).replace(/^([a-z])\1/i, '$1');
        }
        // Preserve known LEXICON stem vowels when only a trailing kasra marks feminine -ek/-ik (e.g. حبِّك -> hobbek/hobbik)
        const lexBase = lookupLexicon(clean, dialect, options);
        if (lexBase && /[\u0650][ك]$/.test(word) && /ak$/i.test(lexBase)) {
          return lexBase.replace(/ak$/i, dialect.id === 'egyptian' || dialect.id === 'levantine' ? 'ek' : 'ik');
        }
        const chars = Array.from(word);
        const tokens: Array<{ ch: string; shadda: boolean; vowel: string | null; sukun: boolean }> = [];

        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i];
          if (/[\u064B-\u0652]/.test(ch)) continue;
          let shadda = false;
          let vowel: string | null = null;
          let sukun = false;
          let j = i + 1;
          while (j < chars.length && /[\u064B-\u0652]/.test(chars[j])) {
            const d = chars[j];
            if (d === '\u0651') shadda = true;
            else if (d === '\u064E') vowel = 'a';
            else if (d === '\u064F') vowel = 'u';
            else if (d === '\u0650') vowel = 'i';
            else if (d === '\u064B') vowel = 'an';
            else if (d === '\u064C') vowel = 'un';
            else if (d === '\u064D') vowel = 'in';
            else if (d === '\u0652') sukun = true;
            j++;
          }
          tokens.push({ ch, shadda, vowel, sukun });
        }

        let out = '';
        for (let i = 0; i < tokens.length; i++) {
          const { ch, shadda, vowel, sukun } = tokens[i];
          const isLast = i === tokens.length - 1;
          const next = !isLast ? tokens[i + 1] : null;

          if (ch === 'ا' && isLast && out.endsWith('an')) continue;
          if (ch === 'ا' && i > 0) {
            if (!out.endsWith('a')) out += 'a';
            continue;
          }
          if (ch === 'و' && !vowel && !shadda && !sukun && i > 0) {
            if (out.endsWith('u')) {
              out = out.slice(0, -1) + 'oo';
            } else if (!/[aeiou]$/.test(out)) {
              out += 'oo';
            }
            continue;
          }
          if (ch === 'ي' && !vowel && !shadda && !sukun && i > 0) {
            if (out.endsWith('i')) {
              out = out.slice(0, -1) + 'ee';
            } else if (!/[aeiou]$/.test(out)) {
              out += isLast ? 'i' : 'ee';
            }
            continue;
          }

          const mapped = mapConsonant(ch, dialect, options, clean, i);
          out += shadda ? mapped + mapped : mapped;

          if (vowel !== null) {
            out += vowel;
          } else if (!sukun && !isLast && next && !'اوىة'.includes(ch) && !'اوي'.includes(next.ch)) {
            if (tokens.length >= 3 && i === 0) {
              out += dialect.shortDefault;
            } else if (tokens.length === 3 && i === 1 && !tokens[0].sukun && tokens[0].vowel === 'a') {
              out += 'a';
            } else if (tokens.length >= 4 && i === 1 && !tokens[0].sukun && !/[aeiou]$/.test(out)) {
              out += 'a';
            }
          }
        }
        return out;
      }

      export function transliterateVocalized(word: string, dialect: DialectProfile, options: TransliterateOptions): string {
        const clean = stripDiacritics(word);
        // Handle definite article الـ + sun-letter assimilation (e.g. السَّهَرُ -> as-saharu, العِيدِ -> al-'eedi)
        if (clean.startsWith('ال') && clean.length >= 4 && clean !== 'اللي') {
          let stripCount = 0;
          let idx = 0;
          const rawChars = Array.from(word);
          while (idx < rawChars.length && stripCount < 2) {
            if (!/[\u064B-\u065F\u0670\u0640]/.test(rawChars[idx])) stripCount++;
            idx++;
          }
          while (idx < rawChars.length && /[\u064B-\u0652]/.test(rawChars[idx])) idx++;
          const restRaw = rawChars.slice(idx).join('');
          const firstLetter = clean[2];
          const artVowel = dialect.article === 'l' ? '' : dialect.article[0];
          const prefix =
            options.sunLetters && SUN_LETTERS.has(firstLetter)
              ? `${artVowel}${mapConsonant(firstLetter, dialect, options, clean.slice(2), 0)}-`
              : `${dialect.article}-`;
          return prefix + transliterateVocalized(restRaw, dialect, options).replace(/^([a-z])\1/i, '$1');
        }

        let out = '';
        const chars = Array.from(word);

        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i];

          if (/[\u064B-\u0652]/.test(ch)) continue; // handled with base letter

          // Skip silent Alif of Tanween Fath (e.g. شكراً -> shukran, not shukrana)
          if (ch === 'ا' && i === chars.length - 1 && out.endsWith('an')) {
            continue;
          }

          // Collect diacritics right after this letter
          let shadda = false;
          let vowel = '';
          let j = i + 1;
          while (j < chars.length && /[\u064B-\u0652]/.test(chars[j])) {
            const d = chars[j];
            if (d === '\u0651') shadda = true;
            else if (d === '\u064E') vowel = 'a'; // fatha
            else if (d === '\u064F') vowel = 'u'; // damma
            else if (d === '\u0650') vowel = 'i'; // kasra
            else if (d === '\u064B') vowel = 'an';
            else if (d === '\u064C') vowel = 'un';
            else if (d === '\u064D') vowel = 'in';
            else if (d === '\u0652') vowel = ''; // sukun
            j++;
          }

          if (ch === 'ا' && i > 0) {
            if (!out.endsWith('a')) out += 'a';
            continue;
          }
          if (ch === 'و' && !vowel && !shadda && out.endsWith('u')) {
            out = out.slice(0, -1) + 'oo';
            continue;
          }
          if (ch === 'ي' && !vowel && !shadda && out.endsWith('i')) {
            out = out.slice(0, -1) + 'ee';
            continue;
          }
          // Taa marbuta carrying an explicit vowel is pronounced 't' (e.g. لَيْلَةِ -> laylati)
          if (ch === 'ة' && vowel) {
            out += 't' + vowel;
            continue;
          }

          const mapped = mapConsonant(ch, dialect, options, clean, i);
          out += shadda ? mapped + mapped : mapped;
          out += vowel;
        }
        return out;
      }

      /**
       * Morphological pattern transliterator for unvocalized Arabic words not in lexicon.
       * Handles fused vocative يالـ, definite article ال (with sun-letter assimilation),
       * clitic prefixes, dialect-aware suffixes, and Arabic wazn templates.
       */
      export function transliterateMorphological(rawWord: string, dialect: DialectProfile, options: TransliterateOptions, context: MorphContext): string {
        if (hasExplicitHarakat(rawWord)) {
          return transliterateVocalized(rawWord, dialect, options);
        }

        let word = stripDiacritics(rawWord).replace(/\u0640+/g, '');
        if (!word) return rawWord;

        // Poetic elongation (Madd/Tarannum): collapse 3+ identical letters (e.g. ياااا -> يا + aa)
        let maddSuffix = '';
        const maddMatch = word.match(/([اوي])\1{2,}$/);
        if (maddMatch) {
          const ch = maddMatch[1];
          maddSuffix = ch === 'ا' ? 'aa' : (ch === 'و' ? 'uu' : 'ii');
          word = word.slice(0, word.length - maddMatch[0].length + 1);
        }

        // Preposition + ما/من contractions
        const prepContractions: Record<string, string> = {
          'عما': "'amma",
          'مما': 'mimma',
          'فيما': 'feema',
          'بما': 'bima',
          'عم': "'am",
        };
        if (Object.prototype.hasOwnProperty.call(prepContractions, word)) {
          return prepContractions[word] + maddSuffix;
        }

        // 0. Fused Vocative + Definite Article (Khaleeji/Iraqi: يالغالي، يالحبيب، يالقمر)
        if (options.nahwVocative && word.startsWith('يال') && word.length >= 5) {
          const rest = word.slice(3);
          const firstLetter = rest[0];
          if (context) context.tags.add('نداء');
          const sep = options.vocativeStyle === 'space' ? ' ' : '-';
          const stemRes = capitalizeFirst(lookupOrStem(rest, dialect, options, context));
          if (options.sunLetters && SUN_LETTERS.has(firstLetter)) {
            const sunC = mapConsonant(firstLetter, dialect, options, rest, 0);
            if (context) context.tags.add('شمسية');
            return `Ya${sunC}${sep}${stemRes}${maddSuffix}`;
          }
          return `Yal${sep}${stemRes}${maddSuffix}`;
        }

        // Negation ما...ش (Egyptian/Levantine circumfix)
        if ((dialect.id === 'egyptian' || dialect.id === 'levantine') && word.startsWith('ما') && word.endsWith('ش') && word.length >= 5 && !safeOwnGet(LEXICON, word)) {
          const inner = word.slice(2, -1);
          return `ma-${lookupOrStem(inner, dialect, options, context)}sh${maddSuffix}`;
        }

        // Future prefix هـ / حـ (Egyptian/Levantine) or سـ (Fusha)
        if (word.length >= 4 && !safeOwnGet(LEXICON, word)) {
          const first = word[0];
          const second = word[1];
          const isImperfectPrefix = second === 'ي' || second === 'ن' || second === 'ت' || second === 'ا' || second === 'أ';
          if (isImperfectPrefix && ((first === 'ه' || first === 'ح') && (dialect.id === 'egyptian' || dialect.id === 'levantine'))) {
            return `ha-${lookupOrStem(word.slice(1), dialect, options, context)}${maddSuffix}`;
          }
          if (isImperfectPrefix && first === 'س' && dialect.id === 'fusha') {
            return `sa-${lookupOrStem(word.slice(1), dialect, options, context)}${maddSuffix}`;
          }
        }

        // 1. Definite article الـ (and prefixed clitic + الـ like بالـ، والـ، للـ)
        let prefixOut = '';
        let matchedSun = false;

        // Check clitic + الـ (e.g., والليل، بالحب، كالقمر), excluding اللي
        const cliticAlMatch = word.match(/^([وبفك])ال(.{2,})$/);
        if (cliticAlMatch && cliticAlMatch[2] === 'لي') {
          const clitic = cliticAlMatch[1];
          const cMap: Record<string, string> = {
            'و': dialect.id === 'egyptian' ? 'w' : (dialect.id === 'khaleeji' || dialect.id === 'fusha' ? 'wa' : 'w'),
            'ب': 'b',
            'ف': 'fa',
            'ك': 'ka',
          };
          return (cMap[clitic] || '') + (lookupLexicon('اللي', dialect, options) || 'elli');
        }
        if (cliticAlMatch) {
          const clitic = cliticAlMatch[1];
          const rest = cliticAlMatch[2];
          const firstLetter = rest[0];
          const cliticMap: Record<string, string> = {
            'و': dialect.id === 'egyptian' ? 'we' : (dialect.id === 'khaleeji' || dialect.id === 'fusha' ? 'wa' : 'w'),
            'ب': dialect.id === 'maghrebi' ? 'be' : 'b',
            'ف': 'fa',
            'ك': 'ka',
          };
          const cliticPrefix = cliticMap[clitic] || '';

          if (options.sunLetters && SUN_LETTERS.has(firstLetter)) {
            const sunC = mapConsonant(firstLetter, dialect, options, rest, 0);
            const artVowel = dialect.article === 'l' ? '' : dialect.article[0];
            const v = cliticPrefix.endsWith(artVowel) ? '' : artVowel;
            prefixOut = `${cliticPrefix}${v}${sunC}-`;
            matchedSun = true;
          } else {
            const art = cliticPrefix.endsWith(dialect.article[0]) ? dialect.article.slice(1) : dialect.article;
            prefixOut = `${cliticPrefix}${art}-`;
          }
          if (matchedSun && context) context.tags.add('شمسية');
          const stemRes = lookupOrStem(rest, dialect, options, context);
          return prefixOut + stemRes;
        }

        // Direct للـ (li + al)
        if (word.startsWith('لل') && word.length >= 4 && !safeOwnGet(LEXICON, word)) {
          const rest = word.slice(2);
          const firstLetter = rest[0];
          if (options.sunLetters && SUN_LETTERS.has(firstLetter)) {
            const sunC = mapConsonant(firstLetter, dialect, options, rest, 0);
            if (context) context.tags.add('شمسية');
            return `l${dialect.article === 'el' ? 'e' : (dialect.article === 'l' ? '' : 'a')}${sunC}-` + lookupOrStem(rest, dialect, options, context);
          }
          return `l${dialect.article}-` + lookupOrStem(rest, dialect, options, context);
        }

        // Standard الـ
        if (word.startsWith('ال') && word.length >= 4) {
          const rest = word.slice(2);
          const firstLetter = rest[0];
          if (options.sunLetters && SUN_LETTERS.has(firstLetter)) {
            const sunC = mapConsonant(firstLetter, dialect, options, rest, 0);
            const artVowel = dialect.article === 'l' ? '' : dialect.article[0];
            if (context) context.tags.add('شمسية');
            return `${artVowel}${sunC}-` + lookupOrStem(rest, dialect, options, context);
          } else {
            return `${dialect.article}-` + lookupOrStem(rest, dialect, options, context);
          }
        }

        // 2. Single-letter clitic prefix (e.g. بجمالك -> ب + جمالك, وهواك -> و + هواك)
        if (/^[وبفل]/.test(word) && word.length >= 4) {
          const c = word[0];
          const rest = word.slice(1);
          const restLex = lookupLexicon(rest, dialect, options);
          if (restLex) {
            const cMap: Record<string, string> = {
              'و': dialect.id === 'egyptian' ? 'we ' : (dialect.id === 'khaleeji' || dialect.id === 'fusha' ? 'wa ' : 'w '),
              'ب': 'b',
              'ف': 'fa',
              'ل': 'le',
            };
            return cMap[c] + restLex;
          }
          // Peel conjunction و before verb/word starting with أ/إ/ا or common prefixes (e.g. واشكيله، واشرح، وطلتها)
          if (c === 'و' && word.length >= 4 && (/^[أإا]/.test(rest) || rest.endsWith('ها') || rest.endsWith('له'))) {
            const wPrefix = dialect.id === 'egyptian' ? 'we ' : (dialect.id === 'khaleeji' || dialect.id === 'fusha' ? 'wa ' : 'w ');
            return wPrefix + transliterateMorphological(rest, dialect, options, context);
          }
        }

        return stemToLatin(word, dialect, options, context, extractShaddaIndices(rawWord));
      }

      export function lookupLexicon(word: string, dialect: DialectProfile, options: TransliterateOptions): string | null {
        const clean = stripDiacritics(word);
        const norm = normalizeKey(word);

        // User custom dictionary has highest priority
        const customHit = safeOwnGet(options?.customDict, clean) ?? safeOwnGet(options?.customDict, norm);
        if (typeof customHit === 'string' && customHit.length > 0) return customHit;

        // Religious phrases & modern slang/loanwords passthrough
        const specialHit =
          safeOwnGet(SPECIAL_PHRASES_AND_LOANWORDS, clean) ??
          safeOwnGet(SPECIAL_PHRASES_AND_LOANWORDS, norm);
        if (specialHit) return specialHit;

        const entry = safeOwnGet(LEXICON, clean) ?? safeOwnGet(LEXICON, norm);
        if (!entry) return null;

        let val = typeof entry === 'string' ? entry : (entry[dialect.id] || entry.default);

        // Apply Khaleeji soft jeem -> y across initial/medial/final non-classical ج
        if (
          dialect.id === 'khaleeji' &&
          options.gulfJeem &&
          clean.includes('ج') &&
          !KEEP_HARD_JEEM_WORDS.has(clean)
        ) {
          val = val.replace(/j/gi, (m) => (m === 'J' ? 'Y' : 'y'));
        }

        // Apply Khaleeji feminine kaskasa (ك -> ch) on 2nd-person -ak / -aik endings
        if (
          dialect.id === 'khaleeji' &&
          options.gulfKaskasa &&
          clean.endsWith('ك') &&
          clean.length >= 3 &&
          !clean.endsWith('لك')
        ) {
          val = val.replace(/(ai|ee|oo|a|i)k$/i, (_, v) => {
            if (v.toLowerCase() === 'a') return 'ich';
            return v + 'ch';
          });
        }

        return val;
      }

      export function lookupOrStem(word: string, dialect: DialectProfile, options: TransliterateOptions, context: MorphContext): string {
        const lex = lookupLexicon(word, dialect, options);
        if (lex) return lex;
        return stemToLatin(word, dialect, options, context);
      }

      /**
       * Core stem transliterator with Arabic morphological wazn & dialect-suffix awareness.
       */
      export function stemToLatin(
        word: string,
        dialect: DialectProfile,
        options: TransliterateOptions,
        context: MorphContext,
        shaddaIndices?: Set<number>,
      ): string {
        const chars = Array.from(word);
        const len = chars.length;
        const sfx = dialect.suffixes || { ak: 'ak', hom: 'hom', kom: 'kom', ha: 'ha', na: 'na', i: 'i' };

        // Indirect-object suffix -له ("to him"): بحكيله -> bahkeeloh / bahkeelo / bahkeelah
        if (len >= 5 && word.endsWith('له')) {
          const stem = word.slice(0, -2);
          const loSuffix = dialect.id === 'egyptian' ? 'loh' : (dialect.id === 'levantine' ? 'lo' : 'lah');
          const stemLat = lookupOrStem(stem, dialect, options, context);
          return stemLat.replace(/i$/i, 'ee') + loSuffix;
        }
        // Indirect-object suffix -لها ("to her"): قولتلها / روحلها
        if (len >= 6 && word.endsWith('لها')) {
          const stem = word.slice(0, -3);
          const stemLat = lookupOrStem(stem, dialect, options, context);
          return stemLat + (/[aeiou]$/i.test(stemLat) ? 'lha' : 'laha');
        }

        // Egyptian / Levantine / Maghrebi ma-...-sh negation suffix (e.g. مبحبش، معرفش، مقدرش)
        if (
          (dialect.id === 'egyptian' || dialect.id === 'levantine' || dialect.id === 'maghrebi') &&
          word.startsWith('م') &&
          word.endsWith('ش') &&
          len >= 5
        ) {
          const inner = word.slice(1, -1);
          const innerLat = lookupOrStem(inner, dialect, options, context);
          return `ma${innerLat}sh`;
        }

        // Dialect-aware possessive / plural suffixes against lexicon stem
        const kSuffix = dialect.id === 'khaleeji' && options.gulfKaskasa ? 'ich' : sfx.ak;
        const suffixPatterns = [
          { re: /^(.{2,})تي$/, out: 'ti' },
          { re: /^(.{2,})ني$/, out: 'ni' },
          { re: /^(.{2,})لي$/, out: 'li' },
          { re: /^(.{2,})نا$/, out: sfx.na },
          { re: /^(.{2,})ها$/, out: sfx.ha },
          { re: /^(.{2,})هم$/, out: sfx.hom },
          { re: /^(.{2,})كم$/, out: sfx.kom },
          { re: /^(.{2,})ين$/, out: 'een' },
          { re: /^(.{2,})ون$/, out: 'oon' },
          { re: /^(.{2,})ات$/, out: 'at' },
          { re: /^(.{2,})چ$/, out: 'ich' },
          { re: /^(.{2,})ك$/, out: kSuffix },
          { re: /^(.{2,})ي$/, out: sfx.i },
          { re: /^(.{2,})ه$/, out: dialect.id === 'egyptian' ? 'oh' : (dialect.id === 'levantine' ? 'o' : 'ah') },
        ];

        for (const sp of suffixPatterns) {
          const m = word.match(sp.re);
          if (m) {
            const base = m[1];
            const baseLex =
              lookupLexicon(base, dialect, options) ||
              lookupLexicon(base + 'ة', dialect, options) ||
              (base.endsWith('ا') ? lookupLexicon(base.slice(0, -1) + 'ى', dialect, options) : null);
            if (baseLex) {
              let joined = baseLex;
              if (sp.re.source.endsWith('ه$') && /[aeiou]$/i.test(joined)) {
                return joined + 'h';
              }
              if (sp.out !== 'at' && (base.endsWith('ة') || safeOwnGet(LEXICON, base + 'ة'))) {
                joined = joined.replace(/[ae]h?$/, '') + 't';
              }
              if (sp.out === 'at' && /[ae]h?$/.test(joined)) {
                joined = joined.replace(/[ae]h?$/, '');
              }
              if (/^[aeio]/.test(sp.out) && /[aei]$/.test(joined)) {
                joined = joined.slice(0, -1);
              }
              return joined + sp.out;
            }
          }
        }

        // Pattern: مفعول (maC1C2ooC3) e.g. مكتوب، مسحور، مشهور، مظلوم
        if (len === 5 && chars[0] === 'م' && chars[3] === 'و') {
          const c1 = mapConsonant(chars[1], dialect, options, word, 1);
          const c2 = mapConsonant(chars[2], dialect, options, word, 2);
          const c3 = mapConsonant(chars[4], dialect, options, word, 4);
          return `ma${c1}${c2}oo${c3}`;
        }

        // Pattern: فعّال (C1aC2C2aaC3) when in vocative or intensive epithet (e.g., ستار، صبار، رحال)
        if (len === 4 && chars[2] === 'ا' && context && context.isVocativeTarget) {
          const c1 = mapConsonant(chars[0], dialect, options, word, 0);
          const c2 = mapConsonant(chars[1], dialect, options, word, 1);
          const c3 = mapConsonant(chars[3], dialect, options, word, 3);
          return `${c1}a${c2}${c2}a${c3}`;
        }

        // Pattern: فعيل (C1aC2eeC3) e.g. جميل، كريم، طويل، سعيد
        if (len === 4 && chars[2] === 'ي' && !'اويأإ'.includes(chars[0])) {
          const c1 = mapConsonant(chars[0], dialect, options, word, 0);
          const c2 = mapConsonant(chars[1], dialect, options, word, 1);
          const c3 = mapConsonant(chars[3], dialect, options, word, 3);
          if (dialect.id === 'maghrebi') {
            return `${c1}${c2}ee${c3}`;
          }
          return `${c1}a${c2}ee${c3}`;
        }

        // Pattern: فاعلة / فاعله (C1aC2C3a) e.g. خارجة/خارجه، عايشة، فاكرة
        if (len === 5 && chars[1] === 'ا' && (chars[4] === 'ة' || chars[4] === 'ه') && !'اوي'.includes(chars[0])) {
          const c1 = mapConsonant(chars[0], dialect, options, word, 0);
          const c2 = mapConsonant(chars[2], dialect, options, word, 2);
          const c3 = mapConsonant(chars[3], dialect, options, word, 3);
          return `${c1}a${c2}${c3}${dialect.taaMarbuta}`;
        }

        // Pattern: فاعل (C1aaC2eC3) e.g. ساهر، عاشق، عابر، شاعر
        if (len === 4 && chars[1] === 'ا' && !'اوي'.includes(chars[0])) {
          const c1 = mapConsonant(chars[0], dialect, options, word, 0);
          const c2 = mapConsonant(chars[2], dialect, options, word, 2);
          const c3 = mapConsonant(chars[3], dialect, options, word, 3);
          return `${c1}a${c2}e${c3}`;
        }

        // General letter-by-letter transliteration with dialect-aware vowel insertion
        let out = '';
        for (let i = 0; i < len; i++) {
          const ch = chars[i];
          const prev = i > 0 ? chars[i - 1] : '';
          const next = i < len - 1 ? chars[i + 1] : '';

          // Long vowels
          if (ch === 'ا') {
            if (i === 0) out += 'a';
            else if (!out.endsWith('a')) out += 'a';
            continue;
          }
          if (ch === 'ى') {
            out += 'a';
            continue;
          }
          if (ch === 'و') {
            if (i === 0) out += dialect.id === 'maghrebi' ? 'w' : 'wa';
            else if (i === len - 1) out += 'o';
            else if (next === 'ا' && i === len - 2 && len >= 4) { out += 'oo'; i++; }
            else if (next === 'ى' || next === 'ة' || next === 'ا') out += 'w';
            else out += 'oo';
            continue;
          }
          if (ch === 'ي') {
            if (i === 0) out += 'ya';
            else if (i === len - 1) out += 'i';
            else if (prev === 'ا' || prev === 'و' || next === 'ا' || next === 'ى' || next === 'ة' || next === 'و') {
              if (prev && !'اويإأآ'.includes(prev) && !/[aeiou]$/.test(out)) out += 'a';
              out += 'y';
            }
            else if (prev === 'إ') out += 'e';
            else out += 'ee';
            continue;
          }
          if (ch === 'ة') {
            // Conditioned Imala in Levantine: 'e' unless preceded by emphatic/guttural
            if (dialect.id === 'levantine' && !EMPHATIC_OR_GUTTURAL.has(prev)) {
              out += 'e';
            } else {
              out += dialect.taaMarbuta;
            }
            continue;
          }

          // Khaleeji feminine kaskasa on final ك
          if (ch === 'ك' && i === len - 1 && dialect.id === 'khaleeji' && options.gulfKaskasa && len >= 3) {
            out += 'ch';
            continue;
          }

          const mapped = mapConsonant(ch, dialect, options, word, i);
          out += shaddaIndices && shaddaIndices.has(i) ? mapped + mapped : mapped;

          // Insert natural short vowel between consecutive consonants where Arabic phonology expects one
          const nextIsConsonantalGlide = (next === 'و' || next === 'ي') && i + 2 < len && 'اىة'.includes(chars[i + 2]);
          const isLongNext =
            next === 'ا' || ((next === 'و' || next === 'ي') && !nextIsConsonantalGlide) || next === 'ى' || next === 'ة';
          if (next && !isLongNext && i < len - 1) {
            const isConsonantNow = !'اويىأإآة'.includes(ch);
            const isConsonantNext = !'اويىأإآة'.includes(next) || nextIsConsonantalGlide;
            if (isConsonantNow && isConsonantNext) {
              const shouldInsert =
                dialect.id === 'maghrebi'
                  ? (i === len - 2 && len >= 3)
                  : (i === 0 || (i === len - 2 && (len === 3 || next === 'ك')) || (len >= 4 && i % 2 === 0 && i < len - 1));
              if (shouldInsert) {
                if (dialect.id === 'iraqi' && len === 3 && i === 1) {
                  out += 'u';
                } else if (dialect.id === 'maghrebi') {
                  out += 'e';
                } else {
                  out += (i === 0 && (ch === 'ي' || ch === 'ت' || ch === 'ن')) ? 'e' : 'a';
                }
              }
            }
          }
        }

        return out;
      }

      /* =====================================================================
       * 6. NAHW (نحو) LINE-LEVEL CONTEXT ENGINE
       * Processes an array of word objects in a lyric line so each word knows
       * its grammatical neighbors: Vocative (نداء), Idafa (إضافة), fixed phrases.
       * ===================================================================== */
      export function transliterateLineWords(
        words: TTMLWord[],
        dialect: DialectProfile,
        options: TransliterateOptions,
      ): ProcessedWord[] {
        const results: ProcessedWord[] = words.map((w) => ({
          ...w,
          latin: '',
          tags: new Set<string>(),
          lockedByPhrase: false,
          spanLatin: [],
          edited: false,
        }));
        const trackLang = options.language !== 'auto'
          ? options.language
          : (options.resolvedLanguage || 'ar');

        // Pre-compute context-aware multi-language romanization for non-Arabic tokens in this line
        const multilangLine = transliterateMultilangLine(
          results.map((w) => w.arabic),
          options.language,
          trackLang,
          options.style,
        );

        // Pass 1: Multi-word grammatical expressions (ما شاء الله، عبد الله، على طول...)
        for (let i = 0; i < results.length; i++) {
          for (const expr of MULTIWORD_EXPRESSIONS) {
            const mLen = expr.words.length;
            if (i + mLen > results.length) continue;
            let match = true;
            for (let k = 0; k < mLen; k++) {
              const normW = normalizeKey(results[i + k].arabic);
              const normE = normalizeKey(expr.words[k]);
              if (normW !== normE) { match = false; break; }
            }
            if (match) {
              const phraseOut = expr.out[dialect.id] || expr.out.default;
              for (let k = 0; k < mLen; k++) {
                results[i + k].latin = phraseOut[k];
                results[i + k].lockedByPhrase = true;
                results[i + k].tags.add(expr.tag);
              }
              i += mLen - 1;
              break;
            }
          }
        }

        // Pass 2: Word-by-word with Nahw context (Vocative + Idafa)
        for (let i = 0; i < results.length; i++) {
          const cur = results[i];
          if (cur.lockedByPhrase) continue;

          // Non-Arabic words: check Custom Dict first, then route Korean/Japanese/Chinese/Cyrillic/Greek/Hindi
          if (!hasArabic(cur.arabic)) {
            const trimmedRaw = cur.arabic.trim();
            const customVal = safeOwnGet(options.customDict, trimmedRaw);
            if (typeof customVal === 'string' && customVal.length > 0) {
              cur.latin = customVal;
              continue;
            }
            if (hasNonLatinScript(cur.arabic)) {
              const ml = multilangLine[i];
              if (ml && ml.lang !== 'latin' && ml.lang !== 'ar') {
                cur.latin = ml.latin;
                cur.tags.add(ml.lang.toUpperCase());
                continue;
              }
            }
            cur.latin = convertArabicIndicDigits(normalizeArabicPunctuation(cur.arabic));
            continue;
          }

          // Separate leading/trailing punctuation from Arabic core (including Arabic punctuation ، ؟ ؛)
          const puncMatch = cur.arabic.match(/^([^\u0621-\u064A\u0671\u067E\u0686\u0698\u06AF\u0640\u064B-\u065F]*)([\u0621-\u064A\u0671\u067E\u0686\u0698\u06AF\u0640\u064B-\u065F]+)([^\u0621-\u064A\u0671\u067E\u0686\u0698\u06AF\u0640\u064B-\u065F]*)$/);
          const leadPunc = convertArabicIndicDigits(normalizeArabicPunctuation(puncMatch ? puncMatch[1] : ''));
          const rawCoreAr = puncMatch ? puncMatch[2] : cur.arabic;
          const trailPunc = convertArabicIndicDigits(normalizeArabicPunctuation(puncMatch ? puncMatch[3] : ''));

          // Detect sustained sung vowel elongation (e.g., آاااه, يااااا, حبييييبي)
          let stretchVowel = null;
          let stretchExtra = 0;
          const elongMatch = rawCoreAr.match(/([اويآ])\1{2,}/);
          let coreAr = rawCoreAr;
          if (elongMatch) {
            const ch = elongMatch[1];
            stretchVowel = ch === 'و' ? 'o' : (ch === 'ي' ? 'e' : 'a');
            stretchExtra = Math.min(6, elongMatch[0].length - 1);
            coreAr = rawCoreAr.replace(/([اويآ])\1{2,}/g, '$1');
          }
          const cleanCore = stripDiacritics(coreAr);

          const prevClean = i > 0 ? stripDiacritics(results[i - 1].arabic) : '';
          const nextClean = i < results.length - 1 ? stripDiacritics(results[i + 1].arabic) : '';

          // Check Vocative target (المنادى): preceded by يا / أيا / هيا
          const isVocativeTarget = options.nahwVocative && VOCATIVE_PARTICLES.has(prevClean);
          const isVocativeParticle = options.nahwVocative && VOCATIVE_PARTICLES.has(cleanCore) && i < results.length - 1;

          // Check Idafa (الإضافة): indefinite head ending in ة (never prefixed with الـ or adverb) + valid مضاف إليه
          const isIdafaHead =
            options.nahwIdafa &&
            cleanCore.endsWith('ة') &&
            !NON_IDAFA_HEADS.has(cleanCore) &&
            !isDefiniteArabic(cleanCore) &&
            isValidIdafaModifier(nextClean);

          const ctx = {
            isVocativeTarget,
            isIdafaHead,
            tags: cur.tags,
          };

          let latin = '';
          const hasFullVowel = hasExplicitHarakat(coreAr);
          const hasPartialVowel = hasPartialVowelTashkeel(coreAr);

          if (hasFullVowel) {
            latin = transliterateVocalized(coreAr, dialect, options);
            cur.tags.add('تشكيل');
          } else if (hasPartialVowel) {
            latin = transliteratePartialTashkeel(coreAr, dialect, options);
            cur.tags.add('تشكيل');
          } else if (cleanCore === 'من' && nextClean) {
            // Line-context homograph: من + verb ("who/whoever") vs من + noun/article ("from")
            const verbAfterMin =
              /^(قال|راح|جاء|جا|جه|كان|شاف|سمع|عاش|مات|حب|نسي|مشى|دار|صار|ي[ء-ي]{2,}|ت[ء-ي]{2,})/.test(nextClean) &&
              !isDefiniteArabic(nextClean);
            if (verbAfterMin) {
              latin = dialect.id === 'khaleeji' || dialect.id === 'iraqi' || dialect.id === 'fusha' ? 'man' : 'men';
            } else {
              latin = lookupLexicon(coreAr, dialect, options) || 'min';
            }
          } else if (cleanCore === 'ويا' && /^(عيني|قلبي|روحي|سيدي|حبيبي|ليلي|حياتي|عمري)$/.test(nextClean)) {
            latin = dialect.id === 'egyptian' ? 'we ya' : 'wa ya';
            cur.tags.add('نداء');
          } else if (isVocativeTarget && safeOwnGet(VOCATIVE_PROPER_MAP, cleanCore)) {
            latin = safeOwnGet(VOCATIVE_PROPER_MAP, cleanCore)!;
            cur.tags.add('نداء');
          } else {
            const lex = lookupLexicon(coreAr, dialect, options);
            if (lex) {
              latin = lex;
            } else {
              latin = transliterateMorphological(coreAr, dialect, options, ctx);
            }
          }

          // Re-apply sustained sung vowel elongation on the LAST matching vowel cluster
          if (stretchVowel && stretchExtra > 0) {
            const re = new RegExp(`(${stretchVowel}+)(?=[^${stretchVowel}]*$)`, 'i');
            if (re.test(latin)) {
              latin = latin.replace(re, (m) => m + stretchVowel.repeat(stretchExtra));
            }
          }

          // Apply Vocative capitalization ("يا ستار" -> "Ya Sattar", "يا قمر" -> "Ya Gamar")
          if (isVocativeParticle) {
            latin = capitalizeFirst(latin);
          }
          if (isVocativeTarget) {
            latin = capitalizeFirst(latin);
            cur.tags.add('نداء');
          }

          // Apply Idafa taa-marbuta rule ("ليلة العيد" -> "leilet el-'eed" / "lailat al-'eed")
          if (isIdafaHead) {
            latin = latin.replace(/(ah|a|e)$/i, dialect.idafaTaa);
            cur.tags.add('إضافة');
          }

          // Capitalize first word of the line or after sentence-ending punctuation
          const prevRawToken = i > 0 ? results[i - 1].arabic.trim() : '';
          if (i === 0 || /[.!?؟]["'”’)\]]*$/.test(prevRawToken)) {
            latin = capitalizeFirst(latin);
          }

          // Apply Romanization style (Apple Music vs Clean Latin vs Arabizi)
          latin = applyRomanizationStyle(latin, cleanCore, options.style);
          if (options.customRegexRules && options.customRegexRules.length > 0) {
            latin = applyCustomRegexRules(latin, options.customRegexRules);
          }

          cur.latin = leadPunc + latin + trailPunc;
        }

        // Apply romanization style to locked multiword phrases & apply custom regex rules to every locked word
        for (const item of results) {
          if (item.lockedByPhrase) {
            item.latin = applyRomanizationStyle(item.latin, stripDiacritics(item.arabic), options.style);
            if (options.customRegexRules && options.customRegexRules.length > 0) {
              item.latin = applyCustomRegexRules(item.latin, options.customRegexRules);
            }
          }
        }

        return results;
      }

      /**
       * Apply user-defined regex pronunciation post-processing rules cleanly and safely.
       */
      export function applyCustomRegexRules(
        text: string,
        rules?: import('../types.ts').CustomRegexRule[],
      ): string {
        if (!text || !rules || rules.length === 0) return text;
        let out = text;
        for (const r of rules) {
          if (!r || !r.enabled || !r.pattern) continue;
          try {
            const re = new RegExp(r.pattern, r.flags || 'g');
            out = out.replace(re, r.replacement ?? '');
          } catch {
            // Skip invalid user regex without throwing
          }
        }
        return out;
      }

      /**
       * Transforms base Latin into Apple Music house-style, Academic (ALA-LC / DIN 31635),
       * Clean Sing-Along, or exact letter-driven Arabizi.
       */
      export function applyRomanizationStyle(latin: string, cleanAr: string, style: RomanizationStyle | 'standard'): string {
        if (!latin) return latin;

        latin = latin.replace(/'{2,}/g, "'");

        if (style === 'apple' || style === 'standard') {
          // Apple Music house-style: clean straight apostrophe, natural hyphenation
          return latin.replace(/[’`]/g, "'");
        }

        if (style === 'academic') {
          // Academic / ALA-LC / DIN 31635 scholarly diacritics
          let out = latin;
          // Long vowels -> macrons (aa -> ā, ee -> ī, oo -> ū)
          out = out
            .replace(/aa/g, 'ā').replace(/Aa/g, 'Ā')
            .replace(/ee/g, 'ī').replace(/Ee/g, 'Ī')
            .replace(/oo/g, 'ū').replace(/Oo/g, 'Ū');

          // Ayn (ع) -> ʿ, Hamza (ء أ إ ئ ؤ) -> ʾ
          if (cleanAr.includes('ع')) {
            out = out.replace(/'/g, 'ʿ');
          } else if (/[ءأإئؤق]/.test(cleanAr)) {
            out = out.replace(/'/g, 'ʾ');
          }

          // Emphatics & pharyngeals based on source Arabic letters
          if (cleanAr.includes('ح')) {
            out = out.replace(/(^|[^kcsgt])h/g, '$1ḥ').replace(/(^|[^kcsgt])H/g, '$1Ḥ');
          }
          if (cleanAr.includes('ص')) {
            out = out.replace(/s(?!h)/g, 'ṣ').replace(/S(?!h)/g, 'Ṣ');
          }
          if (cleanAr.includes('ط')) {
            out = out.replace(/t(?!h)/g, 'ṭ').replace(/T(?!h)/g, 'Ṭ');
          }
          if (cleanAr.includes('ض')) {
            out = out.replace(/d(?!h)/g, 'ḍ').replace(/D(?!h)/g, 'Ḍ');
          }
          if (cleanAr.includes('ظ')) {
            out = out.replace(/dh/g, 'ẓ').replace(/Dh/g, 'Ẓ').replace(/z/g, 'ẓ').replace(/Z/g, 'Ẓ');
          }
          return out;
        }

        if (style === 'clean') {
          // Zero-symbol Sing-Along mode
          return latin.replace(/['’`]/g, '').replace(/-/g, ' ');
        }

        if (style === 'arabizi') {
          let out = latin;
          if (cleanAr.includes('ع')) {
            out = out.replace(/'/g, '3');
          } else if (/[قءأإئؤ]/.test(cleanAr)) {
            out = out.replace(/'/g, '2');
          }
          if (cleanAr.includes('غ')) {
            out = out.replace(/gh/gi, "3'");
          }
          if (cleanAr.includes('ح')) {
            out = out.replace(/(^|[^kcsgt])h/gi, '$17');
          }
          if (cleanAr.includes('خ')) {
            out = out.replace(/kh/gi, '5');
          }
          if (cleanAr.includes('ط')) {
            out = out.replace(/t(?!h)/gi, '6');
          }
          if (cleanAr.includes('ص')) {
            out = out.replace(/s(?!h)/gi, '9');
          }
          return out;
        }

        return latin;
      }
