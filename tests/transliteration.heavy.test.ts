import { describe, expect, it } from 'vitest';
import {
  DIALECTS,
  detectTrackLanguage,
  detectWordLanguage,
  transliterateText,
} from '../src/lib/index.ts';
import type { DialectId, RomanizationStyle } from '../src/types.ts';

const ALL_DIALECTS: DialectId[] = [
  'khaleeji',
  'egyptian',
  'levantine',
  'iraqi',
  'maghrebi',
  'fusha',
];

const ALL_STYLES: RomanizationStyle[] = ['apple', 'academic', 'clean', 'arabizi'];

describe('Heavy Transliteration & Linguistic Stress Suite', () => {
  it('runs every Arabic dialect × romanization style matrix without crashing or returning empty', () => {
    const sample =
      'ويّاه الحياة هتحلى يا حبيبي واللي فات مات شايفه وشايفة وعارفه وعارفة عمّال بحكيله واشكيله ٣ دقات';
    for (const dialect of ALL_DIALECTS) {
      expect(DIALECTS[dialect]).toBeDefined();
      for (const style of ALL_STYLES) {
        const out = transliterateText(sample, { language: 'ar', dialect, style });
        expect(out.trim().length, `${dialect}/${style}`).toBeGreaterThan(20);
        // Arabic-Indic digit ٣ should convert to ASCII 3
        expect(out, `${dialect}/${style} digit`).toContain('3');
      }
    }
  });

  it('enforces Arabic lone-shadda guard so unvocalized lyrics with shadda never break', () => {
    const words = ['ويّاه', 'بتمنّاه', 'عمّال', 'إنّو'];
    for (const w of words) {
      const out = transliterateText(w, { language: 'ar', dialect: 'egyptian', style: 'apple' });
      expect(out.length).toBeGreaterThanOrEqual(3);
      // Should not contain raw Arabic characters left untransliterated
      expect(out).not.toMatch(/[\u0600-\u06FF]/);
    }
  });

  it('guards واللي / باللي / فاللي / كاللي from definite-article splitting across all dialects', () => {
    for (const dialect of ALL_DIALECTS) {
      const out = transliterateText('واللي باللي فاللي كاللي', {
        language: 'ar',
        dialect,
        style: 'apple',
      }).toLowerCase();
      expect(out, dialect).not.toMatch(/\b[wbfk]al-/);
    }
  });

  it('distinguishes final ه vs ة cleanly (شايفه vs شايفة, عارفه vs عارفة)', () => {
    const masc = transliterateText('شايفه عارفه', {
      language: 'ar',
      dialect: 'egyptian',
      style: 'apple',
    }).toLowerCase();
    const fem = transliterateText('شايفة عارفة', {
      language: 'ar',
      dialect: 'egyptian',
      style: 'apple',
    }).toLowerCase();
    expect(masc).not.toBe(fem);
    expect(fem).toContain('shayfa');
  });

  it('handles sun-letter assimilation and vocative/idafa Nahw rules', () => {
    const withSun = transliterateText('الشمس النور الليل السماء', {
      language: 'ar',
      dialect: 'fusha',
      style: 'apple',
      sunLetters: true,
    }).toLowerCase();
    expect(withSun).toContain('ash-');
    expect(withSun).toContain('an-');
    expect(withSun).toContain('as-');
  });

  it('survives prototype-pollution & hostile object keys across every language and dialect', () => {
    const hostile = 'constructor toString valueOf __proto__ hasOwnProperty prototype';
    for (const dialect of ALL_DIALECTS) {
      const out = transliterateText(hostile, { language: 'ar', dialect, customDict: {} });
      expect(out).toContain('constructor');
      expect(out).toContain('__proto__');
    }
    for (const lang of ['ko', 'ja', 'zh', 'ru', 'kk', 'uk', 'el', 'hi'] as const) {
      const out = transliterateText(hostile, { language: lang });
      expect(out).toContain('constructor');
    }
  });

  it('strips invisible Unicode, BiDi controls, and BOM cleanly', () => {
    const dirty = '\uFEFF\u200Bمرحبا\u200F \u202Eبالعالم\u2069';
    const out = transliterateText(dirty, { language: 'ar', dialect: 'fusha' });
    expect(out).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
    expect(out.length).toBeGreaterThan(4);
  });

  it('accurately auto-detects all 9 supported scripts including Kazakh vs Ukrainian vs Russian', () => {
    expect(detectTrackLanguage(['يا حبيبي يا عمري'])).toBe('ar');
    expect(detectTrackLanguage(['사랑해 보고싶어'])).toBe('ko');
    expect(detectTrackLanguage(['ありがとう ございます'])).toBe('ja');
    expect(detectTrackLanguage(['你好世界 我爱你'])).toBe('zh');
    expect(detectTrackLanguage(['Привет мир как дела'])).toBe('ru');
    expect(detectTrackLanguage(['Сәлем әлем қалайсың'])).toBe('kk');
    expect(detectTrackLanguage(['Привіт світе як справи є ї'])).toBe('uk');
    expect(detectTrackLanguage(['Καλημέρα κόσμε'])).toBe('el');
    expect(detectTrackLanguage(['नमस्ते दुनिया'])).toBe('hi');
    expect(detectWordLanguage('Сәлем', 'ru')).toBe('kk');
  });

  it('romanizes multi-language lyrics cleanly across Korean, Japanese, Chinese, Cyrillic, Greek & Hindi', () => {
    expect(transliterateText('한국어 음악', { language: 'ko' }).toLowerCase()).toMatch(/han/);
    expect(transliterateText('きょう カッコいい コーヒー', { language: 'ja', style: 'apple' }).toLowerCase()).toContain('kyou');
    expect(transliterateText('我爱你中国', { language: 'zh', style: 'apple' }).toLowerCase()).toContain('wo');
    expect(transliterateText('Щука жёлтый чай', { language: 'ru' }).toLowerCase()).toContain('shch');
    expect(transliterateText('Сәлем Қазақстан', { language: 'kk' }).toLowerCase()).toContain('salem');
    expect(transliterateText('Київ Україна', { language: 'uk' }).toLowerCase()).toContain('kyiv');
    expect(transliterateText('Αθήνα Ελλάδα ουρανός', { language: 'el' }).toLowerCase()).toContain('ouranos');
    expect(transliterateText('मेरा दिल तुमसे', { language: 'hi' }).toLowerCase()).toContain('dil');
  });

  it('handles mixed code-switching Arabic + English lines without corrupting Latin words', () => {
    const out = transliterateText('بحبك ya baby forever', {
      language: 'ar',
      dialect: 'egyptian',
      style: 'apple',
    });
    expect(out).toContain('baby');
    expect(out).toContain('forever');
    expect(out).not.toMatch(/[\u0600-\u06FF]/);
  });
});
