/*
 * Nutq — Multi-Language TTML Transliteration Studio
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import {
  ARABIC_DIACRITICS_RE,
  ARABIC_LETTER_RE,
  NON_IDAFA_MODIFIERS,
  VOCATIVE_PROPER_MAP,
} from '../config/dialects.ts';
import { LEXICON } from '../data/lexicon.ts';

/* =====================================================================
 * 4. UTILITY HELPERS
 * ===================================================================== */
const INVISIBLE_BIDI_RE = /[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function sanitizeInvisibleUnicode(str: string): string {
  return String(str || '').replace(INVISIBLE_BIDI_RE, '');
}

export function normalizeArabicPunctuation(str: string): string {
  return String(str || '')
    .replace(/،/g, ',')
    .replace(/؟/g, '?')
    .replace(/؛/g, ';')
    .replace(/[«»]/g, '"');
}

export function convertArabicIndicDigits(str: string): string {
  return String(str || '').replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC_DIGITS.indexOf(d)));
}

export function stripDiacritics(str: string): string {
  return sanitizeInvisibleUnicode(str).replace(ARABIC_DIACRITICS_RE, '').replace(/\u0640/g, '');
}

export function normalizeKey(word: string): string {
  return stripDiacritics(word)
    .replace(/[إأآٱ]/g, 'ا')
    .trim();
}

export function hasArabic(str: string): boolean {
  return ARABIC_LETTER_RE.test(str);
}

export function capitalizeFirst(str: string): string {
  if (!str) return str;
  const match = str.match(/^(['`’ʿʾ37]*)([a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])(.*)$/);
  if (!match) return str;
  return match[1] + match[2].toUpperCase() + match[3];
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function isProperLike(word: string): boolean {
  const clean = stripDiacritics(word);
  if (clean.startsWith('ال') && clean.length > 3) return true;
  if (clean === 'الله' || hasOwn(VOCATIVE_PROPER_MAP, clean)) return true;
  return false;
}

export function isDefiniteArabic(cleanWord: string): boolean {
  if (!cleanWord) return false;
  if (cleanWord.startsWith('ال') && cleanWord.length >= 4 && cleanWord !== 'اللي') return true;
  if (/^[وبفك]ال/.test(cleanWord) && cleanWord.length >= 5) return true;
  if (cleanWord.startsWith('لل') && cleanWord.length >= 4 && !hasOwn(LEXICON, cleanWord)) return true;
  return false;
}

export function hasPossessiveSuffix(word: string): boolean {
  const clean = stripDiacritics(word);
  return clean.length >= 4 && /(ي|ك|ها|هم|كم|نا)$/.test(clean);
}

export function isValidIdafaModifier(nextClean: string): boolean {
  if (!nextClean || nextClean.length < 2) return false;
  const norm = normalizeKey(nextClean);
  if (NON_IDAFA_MODIFIERS.has(nextClean) || NON_IDAFA_MODIFIERS.has(norm)) return false;
  if (/^(هت|بت|بن|بي|حي|حت|ست|سي)/.test(nextClean) && nextClean.length >= 4 && !hasOwn(LEXICON, nextClean)) return false;
  if (isDefiniteArabic(nextClean) || nextClean === 'الله' || hasOwn(VOCATIVE_PROPER_MAP, nextClean)) return true;
  if (nextClean.endsWith('ة')) return false;
  if (hasPossessiveSuffix(nextClean)) return true;
  if (hasOwn(LEXICON, nextClean) || hasOwn(LEXICON, norm)) return true;
  return false;
}
