/*
 * Nutq — Arabic TTML Transliteration Engine
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
      import type { DialectId, DialectProfile, MultiwordExpression } from '../types.ts';

/* =====================================================================
DIALECT PROFILES
       * Each dialect configures consonant reflexes, definite article vocalization,
       * taa marbuta behavior, pronominal suffixes, and vowel patterns.
       * ===================================================================== */
      export const DIALECTS: Record<DialectId, DialectProfile> = {
        khaleeji: {
          id: 'khaleeji',
          label: 'Khaleeji',
          arLabel: 'خليجي',
          qaf: 'g',
          jeem: 'j',
          tha: 'th',
          dhal: 'dh',
          dad: 'dh',
          zaa: 'dh',
          article: 'al',
          taaMarbuta: 'a',
          idafaTaa: 'at',
          wa: 'wa',
          shortDefault: 'a',
          diphthongAi: 'ai',
          suffixes: { ak: 'ak', ich: 'ich', hom: 'hom', kom: 'kom', ha: 'ha', na: 'na', i: 'i' },
        },
        egyptian: {
          id: 'egyptian',
          label: 'Egyptian',
          arLabel: 'مصري',
          qaf: "'",
          jeem: 'g',
          tha: 's',
          dhal: 'z',
          dad: 'd',
          zaa: 'z',
          article: 'el',
          taaMarbuta: 'a',
          idafaTaa: 'et',
          wa: 'we',
          shortDefault: 'a',
          diphthongAi: 'ei',
          suffixes: { ak: 'ak', hom: 'hom', kom: 'kom', ha: 'ha', na: 'na', i: 'i' },
        },
        levantine: {
          id: 'levantine',
          label: 'Levantine',
          arLabel: 'شامي',
          qaf: "'",
          jeem: 'j',
          tha: 't',
          dhal: 'z',
          dad: 'd',
          zaa: 'z',
          article: 'el',
          taaMarbuta: 'e', // Conditioned Imala where phonologically valid
          idafaTaa: 'et',
          wa: 'w',
          shortDefault: 'a',
          diphthongAi: 'ei',
          suffixes: { ak: 'ak', hom: 'on', kom: 'kon', ha: 'a', na: 'na', i: 'i' },
        },
        iraqi: {
          id: 'iraqi',
          label: 'Iraqi',
          arLabel: 'عراقي',
          qaf: 'g',
          jeem: 'j',
          tha: 'th',
          dhal: 'dh',
          dad: 'dh',
          zaa: 'dh',
          article: 'el',
          taaMarbuta: 'a',
          idafaTaa: 'at',
          wa: 'w',
          shortDefault: 'a',
          diphthongAi: 'ai',
          suffixes: { ak: 'ak', hom: 'hum', kom: 'kum', ha: 'ha', na: 'na', i: 'i' },
        },
        maghrebi: {
          id: 'maghrebi',
          label: 'Maghrebi',
          arLabel: 'مغاربي',
          qaf: 'q',
          jeem: 'j',
          tha: 't',
          dhal: 'd',
          dad: 'd',
          zaa: 'd',
          article: 'l',
          taaMarbuta: 'a',
          idafaTaa: 't',
          wa: 'w',
          shortDefault: '',
          diphthongAi: 'i',
          suffixes: { ak: 'ek', hom: 'hom', kom: 'kom', ha: 'ha', na: 'na', i: 'i' },
        },
        fusha: {
          id: 'fusha',
          label: 'Fusha',
          arLabel: 'فصحى',
          qaf: 'q',
          jeem: 'j',
          tha: 'th',
          dhal: 'dh',
          dad: 'd',
          zaa: 'z',
          article: 'al',
          taaMarbuta: 'ah',
          idafaTaa: 'at',
          wa: 'wa',
          shortDefault: 'a',
          diphthongAi: 'ay',
          suffixes: { ak: 'ka', hom: 'hum', kom: 'kum', ha: 'ha', na: 'na', i: 'i' },
        },
      };

      /* =====================================================================
       * 2. ARABIC CHARACTER & PHONOLOGY CONSTANTS
       * ===================================================================== */
      export const SUN_LETTERS: Set<string> = new Set(['ت', 'ث', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ل', 'ن']);
      export const EMPHATIC_OR_GUTTURAL: Set<string> = new Set(['ص', 'ض', 'ط', 'ظ', 'خ', 'غ', 'ق', 'ع', 'ح', 'ه', 'ر']);
      export const ARABIC_DIACRITICS_RE: RegExp = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
      export const ARABIC_LETTER_RE: RegExp = /[\u0621-\u064A\u0671\u067E\u0686\u0698\u06AF]/;

      // Elevated/classical words where ق stays 'q' even in dialects that shift ق -> ' or g
      export const KEEP_QAF_WORDS: Set<string> = new Set([
        'قران', 'قرآن', 'حق', 'حقيقة', 'حقيقه', 'مقام', 'قانون', 'مقدس', 'قدس',
        'قدر', 'تقدير', 'مستقبل', 'عشق', 'موسيقى', 'دقيقة', 'دقيقه', 'ثقة', 'ثقه',
        'قرار', 'قسم', 'يقين', 'منطق', 'حقيقية', 'قادر', 'قدير', 'قيوم', 'خالق',
        'قصة', 'قصه', 'موقف', 'فراق', 'لقاء', 'بقاء', 'إيقاع', 'ايقاع'
      ]);

      // Words where Gulf soft ج -> y should NOT apply (classical/elevated/loanwords)
      export const KEEP_HARD_JEEM_WORDS: Set<string> = new Set([
        'جمال', 'جميل', 'جميلة', 'جلال', 'مجيد', 'جبار', 'جنة', 'جرح', 'جروح', 'جمر'
      ]);

      // Vocative particles (أدوات النداء)
      export const VOCATIVE_PARTICLES: Set<string> = new Set(['يا', 'أيا', 'ايا', 'هيا', 'وا', 'أيها', 'ايها', 'أيتها', 'ايتها']);

      // Particles, pronouns, verbs & adjectives that cannot act as مضاف إليه in an Idafa
      export const NON_IDAFA_MODIFIERS: Set<string> = new Set([
        'و', 'في', 'من', 'على', 'عن', 'الى', 'إلى', 'مع', 'معاك', 'معك', 'يا', 'لا', 'ولا', 'ما', 'مو', 'مش',
        'بس', 'لو', 'إن', 'ان', 'أن', 'إلا', 'الا', 'هذا', 'هذه', 'ده', 'دي', 'دول', 'هيك', 'شو', 'شنو', 'وش',
        'ايش', 'إيش', 'شلون', 'شلونك', 'وين', 'فين', 'لفين', 'كيف', 'ليش', 'ليه', 'عشان', 'علشان', 'لكن', 'ولكن',
        'بعد', 'قبل', 'فوق', 'تحت', 'بين', 'جنبك', 'يمك', 'حولك', 'أنا', 'انا', 'آني', 'إنت', 'انت', 'أنت', 'إنتي', 'انتي',
        'هو', 'هي', 'إحنا', 'احنا', 'نحن', 'لنا', 'لي', 'ليك', 'لك', 'عليك', 'عليكي', 'علي', 'فيني', 'فيك', 'بيك',
        'وياك', 'وياي', 'والله', 'بالله', 'لله', 'شاء', 'حيل', 'زين', 'وايد', 'هواية', 'كتير', 'كثير', 'بزاف',
        'ديال', 'مزيان', 'شكو', 'ماكو', 'بدي', 'عم', 'محال', 'مكتوب', 'مجنون', 'مسلم', 'ماليش', 'مافيش', 'مفيش',
        'لآخر', 'حلو', 'حلوة', 'كبير', 'صغير', 'جميل', 'جميلة', 'كلش', 'هسة', 'دابا', 'أوي', 'خالص', 'تاني', 'لسه',
        // Verbs
        'قال', 'قول', 'صدق', 'شافك', 'شوف', 'أشوفك', 'اشوفك', 'بدوب', 'يدوب', 'يذوب', 'هتوب', 'أتوب', 'اتوب',
        'حن', 'مال', 'أنساك', 'انساك', 'هتغلى', 'تروح', 'أروح', 'اروح', 'بتمنى', 'أتمنى', 'اتمنى', 'يطول',
        'أسيبك', 'اسيبك', 'هبعد', 'أبعد', 'ابعد', 'احفظ', 'إحفظ', 'يحلو', 'أحبك', 'احبك', 'بحبك', 'أعشقك',
        'اعشقك', 'شتقتلك', 'اشتقتلك', 'نورلي', 'نورت', 'كان', 'كنت', 'يكون', 'تكون', 'صار', 'يصير', 'چان'
      ]);

      // Divine names & intensive epithets (الأسماء الحسنى وصفات النداء / فعّال)
      export const VOCATIVE_PROPER_MAP: Record<string, string> = {
        'ستار': 'Sattar',
        'غفار': 'Ghaffar',
        'جبار': 'Jabbar',
        'رزاق': 'Razzaq',
        'وهاب': 'Wahhab',
        'فتاح': 'Fattah',
        'تواب': 'Tawwab',
        'قهار': 'Qahhar',
        'صبار': 'Sabbar',
        'علام': "'Allam",
        'رحمن': 'Rahman',
        'رحيم': 'Raheem',
        'كريم': 'Kareem',
        'لطيف': 'Lateef',
        'عزيز': "'Azeez",
        'عظيم': "'Azeem",
        'حليم': 'Haleem',
        'حكيم': 'Hakeem',
        'مجيد': 'Majeed',
        'حميد': 'Hameed',
        'قادر': 'Qadir',
        'قدير': 'Qadeer',
        'ودود': 'Wadood',
        'شكور': 'Shakoor',
        'غفور': 'Ghafoor',
        'صبور': 'Saboor',
        'رب': 'Rabb',
        'ربي': 'Rabbi',
        'إلهي': 'Ilahi',
        'الهي': 'Ilahi',
        'مولاي': 'Mawlay',
        'سيدي': 'Seedi',
        'الله': 'Allah',
        'حبيب': 'Habeeb',
        'حبيبي': 'Habeebi',
        'حبيبتي': 'Habeebti',
        'غالي': 'Ghali',
        'غاليتي': 'Ghalyati',
      };

      // Multi-word fixed grammatical expressions (نحو / مركبات)
      export const MULTIWORD_EXPRESSIONS: MultiwordExpression[] = [
        { words: ['ما', 'شاء', 'الله'], out: { default: ['Ma', "sha'", 'Allah'] }, tag: 'تعبير' },
        { words: ['إن', 'شاء', 'الله'], out: { default: ['In', "sha'", 'Allah'] }, tag: 'تعبير' },
        { words: ['ان', 'شاء', 'الله'], out: { default: ['In', "sha'", 'Allah'] }, tag: 'تعبير' },
        { words: ['سبحان', 'الله'], out: { default: ['Subhan', 'Allah'] }, tag: 'تعبير' },
        { words: ['الحمد', 'لله'], out: { default: ['Al-hamdu', 'Lillah'] }, tag: 'تعبير' },
        { words: ['على', 'طول'], out: { default: ["'ala", 'tool'] }, tag: 'تعبير' },
        { words: ['عبد', 'الله'], out: { default: ["'Abd", 'Allah'] }, tag: 'إضافة' },
        { words: ['عبد', 'الرحمن'], out: { default: ["'Abd", 'ar-Rahman'] }, tag: 'إضافة' },
        { words: ['عبد', 'العزيز'], out: { default: ["'Abd", "al-'Azeez"] }, tag: 'إضافة' },
        { words: ['عبد', 'الستار'], out: { default: ["'Abd", 'as-Sattar'] }, tag: 'إضافة' },
        { words: ['عبد', 'الكريم'], out: { default: ["'Abd", 'al-Kareem'] }, tag: 'إضافة' },
        { words: ['لا', 'إله', 'إلا', 'الله'], out: { default: ['La', 'ilaha', 'illa', 'Allah'] }, tag: 'تعبير' },
      ];
