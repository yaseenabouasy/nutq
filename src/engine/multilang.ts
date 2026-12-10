/*
 * Nutq — Multi-Language Apple Music Romanization Engine
 * Supports Arabic, Korean, Japanese, Chinese (via pinyin-pro), Russian, Kazakh, Ukrainian, Greek, and Hindi.
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { pinyin } from 'pinyin-pro';
import type { LanguageId, LanguageMeta, ResolvedLanguageId, RomanizationStyle } from '../types.ts';
import {
  capitalizeFirst,
  convertArabicIndicDigits,
  hasArabic,
  normalizeArabicPunctuation,
  sanitizeInvisibleUnicode,
} from './utils.ts';

export const LANGUAGES: LanguageMeta[] = [
  { id: 'auto', label: 'Auto-Detect', nativeLabel: 'Auto', xmlLang: 'auto' },
  { id: 'ar', label: 'Arabic', nativeLabel: 'العربية', xmlLang: 'ar-Latn', rtl: true },
  { id: 'ko', label: 'Korean', nativeLabel: '한국어', xmlLang: 'ko-Latn' },
  { id: 'ja', label: 'Japanese', nativeLabel: '日本語', xmlLang: 'ja-Latn' },
  { id: 'zh', label: 'Chinese', nativeLabel: '中文', xmlLang: 'zh-Latn' },
  { id: 'ru', label: 'Russian', nativeLabel: 'Русский', xmlLang: 'ru-Latn' },
  { id: 'kk', label: 'Kazakh', nativeLabel: 'Қазақша', xmlLang: 'kk-Latn' },
  { id: 'uk', label: 'Ukrainian', nativeLabel: 'Українська', xmlLang: 'uk-Latn' },
  { id: 'el', label: 'Greek', nativeLabel: 'Ελληνικά', xmlLang: 'el-Latn' },
  { id: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', xmlLang: 'hi-Latn' },
];

export const HANGUL_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/;
export const KANA_RE = /[\u3040-\u30FF\u31F0-\u31FF]/;
export const HANZI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
export const CYRILLIC_RE = /[\u0400-\u04FF]/;
export const KAZAKH_UNIQUE_RE = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/;
export const UKRAINIAN_UNIQUE_RE = /[єіїґЄІЇҐ]/;
export const UKRAINIAN_EXCLUSIVE_RE = /[єїґЄЇҐ]/;
export const GREEK_RE = /[\u0370-\u03FF\u1F00-\u1FFF]/;
export const DEVANAGARI_RE = /[\u0900-\u097F]/;

export function hasNonLatinScript(str: string): boolean {
  return (
    hasArabic(str) ||
    HANGUL_RE.test(str) ||
    KANA_RE.test(str) ||
    HANZI_RE.test(str) ||
    CYRILLIC_RE.test(str) ||
    GREEK_RE.test(str) ||
    DEVANAGARI_RE.test(str)
  );
}

export function getXmlLangForLanguage(lang: ResolvedLanguageId): string {
  const found = LANGUAGES.find((l) => l.id === lang);
  return found ? found.xmlLang : 'ar-Latn';
}

export function getLanguageMeta(lang: LanguageId): LanguageMeta {
  return LANGUAGES.find((l) => l.id === lang) || LANGUAGES[0];
}

export function normalizeMultilangPunctuation(str: string): string {
  return convertArabicIndicDigits(normalizeArabicPunctuation(str))
    .replace(/，/g, ',')
    .replace(/。/g, '.')
    .replace(/！/g, '!')
    .replace(/？/g, '?')
    .replace(/、/g, ',')
    .replace(/：/g, ':')
    .replace(/；/g, ';')
    .replace(/[「『]/g, '"')
    .replace(/[」』]/g, '"')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/〜/g, '~')
    .replace(/・/g, ' ');
}

/**
 * Inspects the full track's text lines to determine the primary language cleanly.
 */
export function detectTrackLanguage(rawTexts: string[]): ResolvedLanguageId {
  const joined = sanitizeInvisibleUnicode(rawTexts.join(' '));
  if (!joined.trim()) return 'ar';

  const arCount = (joined.match(/[\u0621-\u064A]/g) || []).length;
  const koCount = (joined.match(/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g) || []).length;
  const kanaCount = (joined.match(/[\u3040-\u30FF\u31F0-\u31FF]/g) || []).length;
  const hanCount = (joined.match(/[\u4E00-\u9FFF\u3400-\u4DBF]/g) || []).length;
  const cyrCount = (joined.match(/[\u0400-\u04FF]/g) || []).length;
  const elCount = (joined.match(/[\u0370-\u03FF\u1F00-\u1FFF]/g) || []).length;
  const hiCount = (joined.match(/[\u0900-\u097F]/g) || []).length;

  const isUk = UKRAINIAN_EXCLUSIVE_RE.test(joined);
  const isKk = !isUk && KAZAKH_UNIQUE_RE.test(joined);

  const scores: Array<[ResolvedLanguageId, number]> = [
    ['ar', arCount],
    ['ko', koCount],
    ['ja', kanaCount > 0 ? kanaCount * 2 + hanCount : 0],
    ['zh', kanaCount === 0 ? hanCount : 0],
    ['kk', isKk ? cyrCount * 2 : 0],
    ['uk', isUk ? cyrCount * 2 : 0],
    ['ru', cyrCount],
    ['el', elCount],
    ['hi', hiCount],
  ];

  scores.sort((a, b) => b[1] - a[1]);
  return scores[0][1] > 0 ? scores[0][0] : 'ar';
}

export function detectWordLanguage(
  word: string,
  preferred: LanguageId,
  trackLang: ResolvedLanguageId,
): ResolvedLanguageId | 'latin' {
  if (hasArabic(word)) return 'ar';
  if (HANGUL_RE.test(word)) return 'ko';
  if (KANA_RE.test(word)) return 'ja';
  if (HANZI_RE.test(word)) {
    if (preferred === 'ja' || preferred === 'zh') return preferred;
    return trackLang === 'ja' ? 'ja' : 'zh';
  }
  if (CYRILLIC_RE.test(word)) {
    if (UKRAINIAN_EXCLUSIVE_RE.test(word)) return 'uk';
    if (KAZAKH_UNIQUE_RE.test(word) && trackLang !== 'uk' && preferred !== 'uk') return 'kk';
    if (preferred === 'kk' || preferred === 'uk' || preferred === 'ru') return preferred;
    if (trackLang === 'kk' || trackLang === 'uk' || trackLang === 'ru') return trackLang;
    return 'ru';
  }
  if (GREEK_RE.test(word)) return 'el';
  if (DEVANAGARI_RE.test(word)) return 'hi';
  return 'latin';
}

/* =====================================================================
 * 1. KOREAN (Revised Romanization with Liaison & Assimilation)
 * ===================================================================== */
const CHO_TABLE = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const JUNG_TABLE = [
  'a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i',
];
const JONG_TABLE = [
  '', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't',
];
const JONG_LIAISON: Record<number, { coda: string; onset: string }> = {
  1: { coda: '', onset: 'g' },
  2: { coda: '', onset: 'kk' },
  3: { coda: 'k', onset: 's' },
  4: { coda: '', onset: 'n' },
  5: { coda: 'n', onset: 'j' },
  6: { coda: 'n', onset: 'h' },
  7: { coda: '', onset: 'd' },
  8: { coda: '', onset: 'r' },
  9: { coda: 'l', onset: 'g' },
  10: { coda: 'l', onset: 'm' },
  11: { coda: 'l', onset: 'b' },
  12: { coda: 'l', onset: 's' },
  13: { coda: 'l', onset: 't' },
  14: { coda: 'l', onset: 'p' },
  15: { coda: 'l', onset: 'h' },
  16: { coda: '', onset: 'm' },
  17: { coda: '', onset: 'b' },
  18: { coda: 'p', onset: 's' },
  19: { coda: '', onset: 's' },
  20: { coda: '', onset: 'ss' },
  21: { coda: 'ng', onset: '' },
  22: { coda: '', onset: 'j' },
  23: { coda: '', onset: 'ch' },
  24: { coda: '', onset: 'k' },
  25: { coda: '', onset: 't' },
  26: { coda: '', onset: 'p' },
  27: { coda: '', onset: '' },
};

const JAMO_COMPAT: Record<string, string> = {
  'ㄱ': 'g', 'ㄲ': 'kk', 'ㄴ': 'n', 'ㄷ': 'd', 'ㄸ': 'tt', 'ㄹ': 'r', 'ㅁ': 'm', 'ㅂ': 'b',
  'ㅃ': 'pp', 'ㅅ': 's', 'ㅆ': 'ss', 'ㅇ': '', 'ㅈ': 'j', 'ㅉ': 'jj', 'ㅊ': 'ch', 'ㅋ': 'k',
  'ㅌ': 't', 'ㅍ': 'p', 'ㅎ': 'h',
  'ㅏ': 'a', 'ㅐ': 'ae', 'ㅑ': 'ya', 'ㅒ': 'yae', 'ㅓ': 'eo', 'ㅔ': 'e', 'ㅕ': 'yeo', 'ㅖ': 'ye',
  'ㅗ': 'o', 'ㅘ': 'wa', 'ㅙ': 'wae', 'ㅚ': 'oe', 'ㅛ': 'yo', 'ㅜ': 'u', 'ㅝ': 'wo', 'ㅞ': 'we',
  'ㅟ': 'wi', 'ㅠ': 'yu', 'ㅡ': 'eu', 'ㅢ': 'ui', 'ㅣ': 'i',
};

export function romanizeKorean(input: string, koreanStyle: 'rr' | 'mr' | 'kpop' = 'rr'): string {
  const chars = Array.from(input);
  interface Syl {
    raw: string;
    isHangul: boolean;
    cho: number;
    jung: number;
    jong: number;
  }

  const syls: Syl[] = chars.map((ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const idx = code - 0xac00;
      const cho = Math.floor(idx / 588);
      const jung = Math.floor((idx % 588) / 28);
      const jong = idx % 28;
      return { raw: ch, isHangul: true, cho, jung, jong };
    }
    return { raw: ch, isHangul: false, cho: -1, jung: -1, jong: 0 };
  });

  let out = '';
  let carryOnset: string | null = null;

  for (let i = 0; i < syls.length; i++) {
    const cur = syls[i];
    if (!cur.isHangul) {
      carryOnset = null;
      out += JAMO_COMPAT[cur.raw] ?? cur.raw;
      continue;
    }

    const next = i + 1 < syls.length && syls[i + 1].isHangul ? syls[i + 1] : null;
    let onset = carryOnset !== null ? carryOnset : CHO_TABLE[cur.cho];
    carryOnset = null;

    // Between-vowel ㄹ is r, word-initial is r, coda is l
    let vowel = JUNG_TABLE[cur.jung];
    if (koreanStyle === 'mr') {
      if (vowel === 'eo') vowel = 'ŏ';
      else if (vowel === 'eu') vowel = 'ŭ';
    } else if (koreanStyle === 'kpop') {
      if (vowel === 'eo') vowel = 'uh';
    }
    let coda = JONG_TABLE[cur.jong];

    // Palatalization: ㄷ/ㅌ batchim + 이 -> j/ch (e.g., 같이 -> gachi)
    if (next && next.cho === 11 && next.jung === 20) {
      if (cur.jong === 25) {
        coda = '';
        carryOnset = 'ch';
      } else if (cur.jong === 7) {
        coda = '';
        carryOnset = 'j';
      }
    }

    if (next && cur.jong > 0) {
      // Liaison when next initial is ㅇ (cho === 11)
      if (next.cho === 11) {
        // Palatalization for ㄷ/ㅌ + 이
        if (cur.jong === 7 && next.jung === 20) {
          coda = '';
          carryOnset = 'j';
        } else if (cur.jong === 25 && next.jung === 20) {
          coda = '';
          carryOnset = 'ch';
        } else {
          const liaz = JONG_LIAISON[cur.jong];
          if (liaz) {
            coda = liaz.coda;
            carryOnset = liaz.onset;
          }
        }
      } else {
        // Nasalization before ㄴ(2) or ㅁ(6)
        if (next.cho === 2 || next.cho === 6) {
          if (coda === 'k') coda = 'ng';
          else if (coda === 't') coda = 'n';
          else if (coda === 'p') coda = 'm';
        }
        // Liquidization ㄴ + ㄹ or ㄹ + ㄴ -> l + l
        if (cur.jong === 4 && next.cho === 5) {
          coda = 'l';
          carryOnset = 'l';
        } else if (cur.jong === 8 && next.cho === 2) {
          coda = 'l';
          carryOnset = 'l';
        } else if (cur.jong === 8 && next.cho === 5) {
          coda = 'l';
          carryOnset = 'l';
        }
        // ㅎ aspiration with ㄱ(0)->k, ㄷ(3)->t, ㅈ(12)->ch
        if (cur.jong === 27) {
          if (next.cho === 0) { coda = ''; carryOnset = 'k'; }
          else if (next.cho === 3) { coda = ''; carryOnset = 't'; }
          else if (next.cho === 12) { coda = ''; carryOnset = 'ch'; }
        }
      }
    }

    // Standardize ㅅ/ㅆ + 이 -> shi / sshi in Apple Music style
    if ((onset === 's' || onset === 'ss') && (vowel === 'i' || vowel.startsWith('y'))) {
      onset = onset === 'ss' ? 'ssh' : 'sh';
    }

    out += onset + vowel + coda;
  }

  return out;
}

/* =====================================================================
 * 2. CYRILLIC: RUSSIAN, KAZAKH & UKRAINIAN
 * ===================================================================== */
function matchCase(source: string, mapped: string, nextChar?: string): string {
  if (!mapped) return '';
  const isUpper = source === source.toUpperCase() && source !== source.toLowerCase();
  if (!isUpper) return mapped;
  const nextIsUpper =
    nextChar !== undefined && nextChar === nextChar.toUpperCase() && nextChar !== nextChar.toLowerCase();
  if (nextIsUpper && mapped.length > 1) return mapped.toUpperCase();
  return mapped[0].toUpperCase() + mapped.slice(1);
}

const CYRILLIC_VOWELS = new Set(['а', 'е', 'ё', 'и', 'о', 'у', 'ы', 'э', 'ю', 'я', 'ә', 'ө', 'ү', 'ұ', 'і', 'є', 'ї']);

export function romanizeRussian(input: string): string {
  const chars = Array.from(input);
  let out = '';

  const map: Record<string, string> = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'ж': 'zh', 'з': 'z',
    'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o',
    'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh',
    'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '',
    'э': 'e', 'ю': 'yu', 'я': 'ya', 'ё': 'yo',
  };

  for (let i = 0; i < chars.length; i++) {
    const raw = chars[i];
    const ch = raw.toLowerCase();
    const prev = i > 0 ? chars[i - 1].toLowerCase() : '';
    const next = i + 1 < chars.length ? chars[i + 1] : undefined;
    const nextLower = next ? next.toLowerCase() : '';

    // Collapse word-final -ий / -ый -> -y (Apple Music / common convention)
    if ((ch === 'и' || ch === 'ы') && nextLower === 'й' && i + 2 === chars.length) {
      out += matchCase(raw, 'y', next);
      i++;
      continue;
    }

    if (ch === 'е') {
      const isInitialOrAfterVowel = i === 0 || !/[а-яё]/i.test(prev) || CYRILLIC_VOWELS.has(prev) || prev === 'ъ' || prev === 'ь';
      out += matchCase(raw, isInitialOrAfterVowel ? 'ye' : 'e', next);
      continue;
    }

    if (ch in map) {
      out += matchCase(raw, map[ch], next);
    } else {
      out += raw;
    }
  }
  return out;
}

export function romanizeKazakh(input: string, style: RomanizationStyle, preset?: '2021' | '2023'): string {
  const academic = style === 'academic' || preset === '2021' || preset === '2023';
  const chars = Array.from(input);
  let out = '';

  const map: Record<string, string> = {
    'а': 'a',
    'ә': academic ? 'ä' : 'a',
    'б': 'b',
    'в': 'v',
    'г': 'g',
    'ғ': academic ? 'ğ' : 'gh',
    'д': 'd',
    'ё': 'yo',
    'ж': 'zh',
    'з': 'z',
    'и': 'i',
    'й': 'y',
    'к': 'k',
    'қ': 'q',
    'л': 'l',
    'м': 'm',
    'н': 'n',
    'ң': academic ? 'ñ' : 'ng',
    'о': 'o',
    'ө': academic ? 'ö' : 'o',
    'п': 'p',
    'р': 'r',
    'с': 's',
    'т': 't',
    'у': 'u',
    'ұ': academic ? 'ū' : 'u',
    'ү': academic ? 'ü' : 'u',
    'ф': 'f',
    'х': 'kh',
    'һ': 'h',
    'ц': 'ts',
    'ч': 'ch',
    'ш': 'sh',
    'щ': 'shch',
    'ъ': '',
    'ы': 'y',
    'і': academic ? 'ı' : 'i',
    'ь': '',
    'э': 'e',
    'ю': 'yu',
    'я': 'ya',
  };

  for (let i = 0; i < chars.length; i++) {
    const raw = chars[i];
    const ch = raw.toLowerCase();
    const prev = i > 0 ? chars[i - 1].toLowerCase() : '';
    const next = i + 1 < chars.length ? chars[i + 1] : undefined;

    if (ch === 'е') {
      const isInitialOrAfterVowel = i === 0 || CYRILLIC_VOWELS.has(prev) || prev === 'ъ' || prev === 'ь';
      out += matchCase(raw, isInitialOrAfterVowel ? 'ye' : 'e', next);
      continue;
    }

    if (ch in map) {
      out += matchCase(raw, map[ch], next);
    } else {
      out += raw;
    }
  }
  return out;
}

export function romanizeUkrainian(input: string): string {
  const chars = Array.from(input);
  let out = '';

  const map: Record<string, string> = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'h', 'ґ': 'g', 'д': 'd', 'е': 'e',
    'ж': 'zh', 'з': 'z', 'и': 'y', 'і': 'i', 'й': 'y', 'к': 'k', 'л': 'l',
    'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't',
    'у': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
    'ь': '', 'ю': 'yu', 'я': 'ya', '’': '', "'": '',
  };

  for (let i = 0; i < chars.length; i++) {
    const raw = chars[i];
    const ch = raw.toLowerCase();
    const prev = i > 0 ? chars[i - 1].toLowerCase() : '';
    const next = i + 1 < chars.length ? chars[i + 1] : undefined;

    if (ch === 'є') {
      const init = i === 0 || CYRILLIC_VOWELS.has(prev);
      out += matchCase(raw, init ? 'ye' : 'ie', next);
      continue;
    }
    if (ch === 'ї') {
      out += matchCase(raw, i === 0 ? 'yi' : 'i', next);
      continue;
    }
    if (ch in map) {
      out += matchCase(raw, map[ch], next);
    } else {
      out += raw;
    }
  }
  return out;
}

/* =====================================================================
 * 3. JAPANESE (Curated Lyric Kanji + Complete Kana Hepburn)
 * ===================================================================== */
const JA_KANJI_MAP: Record<string, string> = {
  // Common lyric compounds (longest match first)
  'ありがとう': 'arigatou', 'さようなら': 'sayounara', 'おはようございます': 'ohayou gozaimasu',
  '大好き': 'daisuki', '大丈夫': 'daijoubu', '大切': 'taisetsu', '会いたい': 'aitai',
  '永遠': 'eien', '世界': 'sekai', '時間': 'jikan', '記憶': 'kioku', '笑顔': 'egao',
  '言葉': 'kotoba', '気持ち': 'kimochi', '明日': 'ashita', '昨日': 'kinou', '今日': 'kyou',
  '本当': 'hontou', '一人': 'hitori', '二人': 'futari', '季節': 'kisetsu', '運命': 'unmei',
  '奇跡': 'kiseki', '未来': 'mirai', '過去': 'kako', '現在': 'genzai', '秘密': 'himitsu',
  '約束': 'yakusoku', '太陽': 'taiyou', '音楽': 'ongaku', '場所': 'basho', '名前': 'namae',
  '理由': 'riyuu', '意味': 'imi', '幸せ': 'shiawase', '悲しみ': 'kanashimi', '優しさ': 'yasashisa',
  '強さ': 'tsuyosa', '弱さ': 'yowasa', '真実': 'shinjitsu', '自由': 'jiyuu', '希望': 'kibou',
  '孤独': 'kodoku', '毎日': 'mainichi', '全部': 'zenbu', '何も': 'nanimo', '青空': 'aozora',
  '星空': 'hoshizora', '夜空': 'yozora', '桜': 'sakura', '花火': 'hanabi', '青春': 'seishun',
  '東京': 'toukyou', '日本': 'nihon', '天使': 'tenshi', '悪魔': 'akuma', '魔法': 'mahou',
  '宇宙': 'uchuu', '地球': 'chikyuu', '流れ星': 'nagareboshi', '思い出': 'omoide',
  '約束の': 'yakusoku no', '恋人': 'koibito', '友達': 'tomodachi', '家族': 'kazoku',
  '仲間': 'nakama', '人生': 'jinsei', '自分': 'jibun', '心の中': 'kokoro no naka',
  '最初': 'saisho', '最後': 'saigo', '瞬間': 'shunkan', '感情': 'kanjou', '物語': 'monogatari',
  '幻想': 'gensou', '現実': 'genjitsu', '輝き': 'kagayaki', '囁き': 'sasayaki',
  // High-frequency single kanji in lyrics
  '愛': 'ai', '恋': 'koi', '心': 'kokoro', '君': 'kimi', '私': 'watashi', '僕': 'boku',
  '俺': 'ore', '今': 'ima', '夜': 'yoru', '朝': 'asa', '昼': 'hiru', '夢': 'yume',
  '光': 'hikari', '闇': 'yami', '影': 'kage', '涙': 'namida', '空': 'sora', '風': 'kaze',
  '星': 'hoshi', '月': 'tsuki', '花': 'hana', '雨': 'ame', '雪': 'yuki', '海': 'umi',
  '山': 'yama', '川': 'kawa', '夏': 'natsu', '冬': 'fuyu', '春': 'haru', '秋': 'aki',
  '声': 'koe', '音': 'oto', '歌': 'uta', '手': 'te', '目': 'me', '瞳': 'hitomi',
  '胸': 'mune', '唇': 'kuchibiru', '髪': 'kami', '道': 'michi', '街': 'machi', '部屋': 'heya',
  '窓': 'mado', '扉': 'tobira', '鍵': 'kagi', '嘘': 'uso', '傷': 'kizu', '痛': 'ita',
  '笑': 'wara', '泣': 'na', '走': 'hashi', '飛': 'to', '歩': 'aru', '見': 'mi',
  '聞': 'ki', '言': 'i', '思': 'omo', '知': 'shi', '忘': 'wasu', '信': 'shin',
  '待': 'ma', '帰': 'kae', '行': 'i', '来': 'ki', '生': 'i', '死': 'shi',
  '誰': 'dare', '何': 'nani', '時': 'toki', '日': 'hi', '年': 'toshi', '人': 'hito',
  '男': 'otoko', '女': 'onna', '子': 'ko', '神': 'kami', '王': 'ou', '炎': 'honoo',
  '水': 'mizu', '火': 'hi', '木': 'ki', '金': 'kane', '土': 'tsuchi', '色': 'iro',
  '白': 'shiro', '黒': 'kuro', '赤': 'aka', '青': 'ao', '藍': 'ai', '紫': 'murasaki',
  '新': 'atarashi', '古': 'furu', '高': 'taka', '遠': 'too', '近': 'chika', '長': 'naga',
  '深': 'fuka', '強': 'tsuyo', '弱': 'yowa', '優': 'yasa', '美': 'utsuku', '甘': 'ama',
  '苦': 'kuru', '悲': 'kana', '嬉': 'ure', '楽': 'tano', '好': 'su', '嫌': 'kira',
  '一': 'ichi', '二': 'ni', '三': 'san', '四': 'shi', '五': 'go', '六': 'roku',
  '七': 'nana', '八': 'hachi', '九': 'kyuu', '十': 'juu', '百': 'hyaku', '千': 'sen', '万': 'man',
};

const JA_KANJI_KEYS = Object.keys(JA_KANJI_MAP).sort((a, b) => b.length - a.length);

const KANA_DIGRAPHS: Record<string, string> = {
  'きゃ': 'kya', 'きゅ': 'kyu', 'きょ': 'kyo',
  'しゃ': 'sha', 'しゅ': 'shu', 'しょ': 'sho',
  'ちゃ': 'cha', 'ちゅ': 'chu', 'ちょ': 'cho',
  'にゃ': 'nya', 'にゅ': 'nyu', 'にょ': 'nyo',
  'ひゃ': 'hya', 'ひゅ': 'hyu', 'ひょ': 'hyo',
  'みゃ': 'mya', 'みゅ': 'myu', 'みょ': 'myo',
  'りゃ': 'rya', 'りゅ': 'ryu', 'りょ': 'ryo',
  'ぎゃ': 'gya', 'ぎゅ': 'gyu', 'ぎょ': 'gyo',
  'じゃ': 'ja', 'じゅ': 'ju', 'じょ': 'jo',
  'びゃ': 'bya', 'びゅ': 'byu', 'びょ': 'byo',
  'ぴゃ': 'pya', 'ぴゅ': 'pyu', 'ぴょ': 'pyo',
  'ふぁ': 'fa', 'ふぃ': 'fi', 'ふぇ': 'fe', 'ふぉ': 'fo',
  'てぃ': 'ti', 'でぃ': 'di', 'うぃ': 'wi', 'うぇ': 'we', 'うぉ': 'wo',
  'ゔぁ': 'va', 'ゔぃ': 'vi', 'ゔぇ': 've', 'ゔぉ': 'vo',
  'しぇ': 'she', 'じぇ': 'je', 'ちぇ': 'che', 'つぁ': 'tsa',
};

const KANA_MONOGRAPHS: Record<string, string> = {
  'あ': 'a', 'い': 'i', 'う': 'u', 'え': 'e', 'お': 'o',
  'か': 'ka', 'き': 'ki', 'く': 'ku', 'け': 'ke', 'こ': 'ko',
  'さ': 'sa', 'し': 'shi', 'す': 'su', 'せ': 'se', 'そ': 'so',
  'た': 'ta', 'ち': 'chi', 'つ': 'tsu', 'て': 'te', 'と': 'to',
  'な': 'na', 'に': 'ni', 'ぬ': 'nu', 'ね': 'ne', 'の': 'no',
  'は': 'ha', 'ひ': 'hi', 'ふ': 'fu', 'へ': 'he', 'ほ': 'ho',
  'ま': 'ma', 'み': 'mi', 'む': 'mu', 'め': 'me', 'も': 'mo',
  'や': 'ya', 'ゆ': 'yu', 'よ': 'yo',
  'ら': 'ra', 'り': 'ri', 'る': 'ru', 'れ': 're', 'ろ': 'ro',
  'わ': 'wa', 'ゐ': 'wi', 'ゑ': 'we', 'を': 'o', 'ん': 'n',
  'が': 'ga', 'ぎ': 'gi', 'ぐ': 'gu', 'げ': 'ge', 'ご': 'go',
  'ざ': 'za', 'じ': 'ji', 'ず': 'zu', 'ぜ': 'ze', 'ぞ': 'zo',
  'だ': 'da', 'ぢ': 'ji', 'づ': 'zu', 'で': 'de', 'ど': 'do',
  'ば': 'ba', 'び': 'bi', 'ぶ': 'bu', 'べ': 'be', 'ぼ': 'bo',
  'ぱ': 'pa', 'ぴ': 'pi', 'ぷ': 'pu', 'ぺ': 'pe', 'ぽ': 'po',
  'ぁ': 'a', 'ぃ': 'i', 'ぅ': 'u', 'ぇ': 'e', 'ぉ': 'o',
  'ゃ': 'ya', 'ゅ': 'yu', 'ょ': 'yo', 'ゔ': 'vu',
};

function katakanaToHiragana(str: string): string {
  return str.replace(/[\u30A1-\u30F6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function romanizeJapanese(input: string, style: RomanizationStyle): string {
  const trimmed = input.trim();
  // Standalone Japanese grammatical particles
  if (trimmed === 'は') return 'wa';
  if (trimmed === 'へ') return 'e';
  if (trimmed === 'を') return 'o';

  // Convert katakana to hiragana (preserving ー choonpu)
  const norm = katakanaToHiragana(input);
  let out = '';
  let doubleNext = false;

  for (let i = 0; i < norm.length; ) {
    // 1. Check Kanji compounds/chars longest-first
    let matchedKanji = false;
    for (const k of JA_KANJI_KEYS) {
      if (norm.startsWith(k, i)) {
        let rep = JA_KANJI_MAP[k];
        if (doubleNext && rep) {
          rep = (rep.startsWith('ch') ? 't' : rep[0]) + rep;
          doubleNext = false;
        }
        out += rep;
        i += k.length;
        matchedKanji = true;
        break;
      }
    }
    if (matchedKanji) continue;

    const ch = norm[i];
    // 2. Sokuon (っ) doubles following consonant
    if (ch === 'っ') {
      doubleNext = true;
      i++;
      continue;
    }

    // 3. Choonpu (ー) elongates previous vowel
    if (ch === 'ー') {
      const last = out.slice(-1);
      if ('aeiou'.includes(last)) {
        out += last;
      }
      i++;
      continue;
    }

    // 4. Kana digraph or monograph
    const pair = norm.slice(i, i + 2);
    let syl = KANA_DIGRAPHS[pair];
    let step = 2;
    if (!syl) {
      syl = KANA_MONOGRAPHS[ch];
      step = 1;
    }

    if (syl) {
      if (doubleNext) {
        syl = (syl.startsWith('ch') ? 't' : syl[0]) + syl;
        doubleNext = false;
      }
      out += syl;
      i += step;
    } else {
      doubleNext = false;
      out += ch;
      i++;
    }
  }

  if (style === 'academic') {
    out = out
      .replace(/ou/g, 'ō')
      .replace(/uu/g, 'ū')
      .replace(/aa/g, 'ā')
      .replace(/ee/g, 'ē');
  }
  return out;
}

/* =====================================================================
 * 4. CHINESE (Mandarin Pinyin via pinyin-pro)
 * ===================================================================== */
export function romanizeChinese(input: string, style: RomanizationStyle): string {
  const toneType = style === 'academic' ? 'symbol' : 'none';
  const raw = pinyin(input, {
    toneType,
    nonZh: 'consecutive',
    v: true,
    separator: ' ',
  });
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

/* =====================================================================
 * 5. GREEK (el-Latn) & HINDI / DEVANAGARI (hi-Latn)
 * ===================================================================== */
const GREEK_DIGRAPHS: Record<string, string> = {
  'αι': 'ai', 'ει': 'i', 'οι': 'i', 'υι': 'yi', 'ου': 'ou',
  'αυ': 'av', 'ευ': 'ev', 'ηυ': 'iv', 'μπ': 'b', 'ντ': 'd',
  'γκ': 'g', 'γγ': 'ng', 'τσ': 'ts', 'τζ': 'tz',
};
const GREEK_LETTERS: Record<string, string> = {
  'α': 'a', 'β': 'v', 'γ': 'g', 'δ': 'd', 'ε': 'e', 'ζ': 'z', 'η': 'i', 'θ': 'th',
  'ι': 'i', 'κ': 'k', 'λ': 'l', 'μ': 'm', 'ν': 'n', 'ξ': 'x', 'ο': 'o', 'π': 'p',
  'ρ': 'r', 'σ': 's', 'ς': 's', 'τ': 't', 'υ': 'y', 'φ': 'f', 'χ': 'ch', 'ψ': 'ps', 'ω': 'o',
};

export function romanizeGreek(input: string): string {
  const clean = input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const chars = Array.from(clean);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const raw = chars[i];
    const next = i + 1 < chars.length ? chars[i + 1] : undefined;
    const pair = next ? (raw + next).toLowerCase() : '';
    if (pair && GREEK_DIGRAPHS[pair]) {
      let rep = GREEK_DIGRAPHS[pair];
      if ((pair === 'μπ' || pair === 'ντ') && i > 0) {
        rep = pair === 'μπ' ? 'mb' : 'nd';
      }
      out += matchCase(raw, rep, next);
      i++;
      continue;
    }
    const lower = raw.toLowerCase();
    out += lower in GREEK_LETTERS ? matchCase(raw, GREEK_LETTERS[lower], next) : raw;
  }
  return out;
}

const DEVA_VOWELS: Record<string, string> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo',
  'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'अं': 'am', 'अः': 'ah',
};
const DEVA_CONSONANTS: Record<string, string> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'kh', 'ग़': 'gh', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f',
};
const DEVA_MATRAS: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo',
  'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
};

export function romanizeHindi(input: string): string {
  const chars = Array.from(input);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = i + 1 < chars.length ? chars[i + 1] : '';
    const pair = ch + next;

    // Nukta consonant (e.g. ज़, फ़)
    if (next === '़' && pair in DEVA_CONSONANTS) {
      const after = i + 2 < chars.length ? chars[i + 2] : '';
      if (after === '्') {
        out += DEVA_CONSONANTS[pair];
        i += 2;
      } else if (after in DEVA_MATRAS) {
        out += DEVA_CONSONANTS[pair] + DEVA_MATRAS[after];
        i += 2;
      } else {
        const isWordEnd = !after || !DEVANAGARI_RE.test(after);
        out += DEVA_CONSONANTS[pair] + (isWordEnd ? '' : 'a');
        i += 1;
      }
      continue;
    }

    if (ch in DEVA_VOWELS) {
      out += DEVA_VOWELS[ch];
    } else if (ch in DEVA_CONSONANTS) {
      if (next === '्') {
        out += DEVA_CONSONANTS[ch];
        i++;
      } else if (next in DEVA_MATRAS) {
        out += DEVA_CONSONANTS[ch] + DEVA_MATRAS[next];
        i++;
      } else {
        const isWordEnd = !next || !DEVANAGARI_RE.test(next);
        out += DEVA_CONSONANTS[ch] + (isWordEnd ? '' : 'a');
      }
    } else if (ch === 'ं' || ch === 'ँ') {
      out += 'n';
    } else if (ch === 'ः') {
      out += 'h';
    } else {
      out += ch;
    }
  }
  return out;
}

/* =====================================================================
 * 6. UNIFIED MULTI-LANGUAGE ENTRYPOINT
 * ===================================================================== */
export function transliterateMultilangWord(
  rawWord: string,
  lang: ResolvedLanguageId | 'latin',
  style: RomanizationStyle,
  isLineStart: boolean,
): string {
  const normalized = normalizeMultilangPunctuation(sanitizeInvisibleUnicode(rawWord));
  if (!normalized || lang === 'latin') return normalized;

  let res = normalized;
  switch (lang) {
    case 'ko':
      res = romanizeKorean(normalized);
      break;
    case 'ja':
      res = romanizeJapanese(normalized, style);
      break;
    case 'zh':
      res = romanizeChinese(normalized, style);
      break;
    case 'ru':
      res = romanizeRussian(normalized);
      break;
    case 'kk':
      res = romanizeKazakh(normalized, style);
      break;
    case 'uk':
      res = romanizeUkrainian(normalized);
      break;
    case 'el':
      res = romanizeGreek(normalized);
      break;
    case 'hi':
      res = romanizeHindi(normalized);
      break;
    default:
      res = normalized;
  }

  if (style === 'clean') {
    res = res.replace(/['’`]/g, '');
  }

  if (isLineStart && res) {
    res = capitalizeFirst(res);
  }
  return res;
}

const SENTENCE_END_RE = /[.!?؟。！？]["'”’)\]]*$/;

/**
 * Context-aware line-level multi-language romanizer.
 * - Chinese: passes the full line to `pinyin-pro` so polyphonic characters (多音字)
 *   disambiguate from phrase context, then aligns back to each word token.
 * - Japanese: resolves standalone particles (は→wa, へ→e, を→o) from neighboring context.
 * - All languages: applies sentence-boundary capitalization after terminal punctuation.
 */
export function transliterateMultilangLine(
  words: string[],
  preferred: LanguageId,
  trackLang: ResolvedLanguageId,
  style: RomanizationStyle,
): Array<{ latin: string; lang: ResolvedLanguageId | 'latin' }> {
  const langs = words.map((w) => detectWordLanguage(w, preferred, trackLang));

  // Pre-compute full-line Chinese pinyin with phrase context when zh tokens are present
  let zhWordOutputs: string[] | null = null;
  if (langs.some((l) => l === 'zh')) {
    const toneType = style === 'academic' ? 'symbol' : 'none';
    const zhTokens: string[] = [];
    const wordCharCounts: number[] = [];
    const normWords = words.map((w) => normalizeMultilangPunctuation(sanitizeInvisibleUnicode(w)));

    for (let i = 0; i < normWords.length; i++) {
      if (langs[i] === 'zh') {
        const chars = Array.from(normWords[i]);
        wordCharCounts.push(chars.length);
        zhTokens.push(normWords[i]);
      } else {
        wordCharCounts.push(0);
      }
    }

    const fullZh = zhTokens.join('');
    if (fullZh) {
      try {
        const fullArr = pinyin(fullZh, {
          toneType,
          type: 'array',
          nonZh: 'consecutive',
        });
        // Map pinyin syllables back per character count when lengths align cleanly
        if (Array.isArray(fullArr) && fullArr.length === Array.from(fullZh).length) {
          zhWordOutputs = [];
          let cursor = 0;
          for (let i = 0; i < normWords.length; i++) {
            const count = wordCharCounts[i];
            if (count > 0) {
              const slice = fullArr.slice(cursor, cursor + count);
              cursor += count;
              zhWordOutputs.push(
                slice
                  .join(' ')
                  .replace(/\s+([,.;:!?])/g, '$1')
                  .replace(/\s+/g, ' ')
                  .trim(),
              );
            } else {
              zhWordOutputs.push('');
            }
          }
        }
      } catch {
        zhWordOutputs = null;
      }
    }
  }

  return words.map((rawWord, idx) => {
    const lang = langs[idx];
    const prevRaw = idx > 0 ? words[idx - 1] : '';
    const isSentenceStart = idx === 0 || SENTENCE_END_RE.test(prevRaw.trim());

    if (lang === 'latin' || lang === 'ar') {
      return { latin: rawWord, lang };
    }

    // Context-aware Japanese standalone particles
    if (lang === 'ja') {
      const trimmed = sanitizeInvisibleUnicode(rawWord).trim();
      if (idx > 0 && !isSentenceStart) {
        if (trimmed === 'は') return { latin: 'wa', lang };
        if (trimmed === 'へ') return { latin: 'e', lang };
        if (trimmed === 'を') return { latin: 'o', lang };
      }
    }

    // Use full-line contextual Chinese pinyin if aligned
    if (lang === 'zh' && zhWordOutputs && zhWordOutputs[idx]) {
      let out = zhWordOutputs[idx];
      if (style === 'clean') out = out.replace(/['’`]/g, '');
      if (isSentenceStart && out) out = capitalizeFirst(out);
      return { latin: out, lang };
    }

    return {
      latin: transliterateMultilangWord(rawWord, lang, style, isSentenceStart),
      lang,
    };
  });
}
