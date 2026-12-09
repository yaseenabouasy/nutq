import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  autoFixTTMLIssues,
  cleanGapsAndOverlaps,
  convertLyricsToTTML,
  createLinkedGroup,
  detectRepeatedSections,
  exportToASS,
  exportToJSON,
  exportToVTT,
  parseGeniusInput,
  parseTTML,
  plainTextToTTML,
  propagateGroupTimings,
  qrcToTTML,
  serializeComposerTTML,
  shiftTimestamps,
  stretchTimestamps,
  syllabifyWord,
  transliterateText,
  transliterateTTML,
  validateTTMLProject,
} from '../src/lib/index.ts';
import { graphemeUnits, inferPairedSplitPoints, splitTextAtPoints } from '../src/engine/syllabifier.ts';
import { createDefaultMetadata } from '../src/state/persistence.ts';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('LyricsFlow TTML Composer — Critical Invariants & Composer Engines', () => {
  it('never uses innerHTML anywhere in src/', () => {
    const files = collectTsFiles(join(process.cwd(), 'src'));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `innerHTML found in ${file}`).not.toMatch(/\.innerHTML\b/);
    }
  });

  it('rejects XML DOCTYPE and ENTITY declarations in parseTTML()', () => {
    const xxeDoctype = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:00.000" end="00:01.000">&xxe;</p></div></body></tt>`;
    expect(() => parseTTML(xxeDoctype)).toThrow();
  });

  it('is prototype-safe for Object.prototype property names', () => {
    const out = transliterateText('constructor toString __proto__ valueOf', {
      language: 'ar',
      dialect: 'egyptian',
    });
    expect(out).toContain('constructor');
    expect(out).toContain('toString');
  });

  it('handles lone shadda in Arabic words without breaking into raw vocalized mode', () => {
    const out = transliterateText('ويّاه الحياة', {
      language: 'ar',
      dialect: 'egyptian',
      style: 'apple',
    });
    expect(out.toLowerCase()).toContain('wayyah');
  });

  it('guards واللي / باللي from being mis-split by the definite article matcher', () => {
    const out = transliterateText('واللي باللي', {
      language: 'ar',
      dialect: 'egyptian',
      style: 'apple',
    });
    expect(out.toLowerCase()).not.toContain('wal-');
    expect(out.toLowerCase()).not.toContain('bal-');
  });

  it('supports multi-language transliteration across Korean, Japanese, Chinese, Russian, Greek & Hindi', () => {
    expect(transliterateText('사랑해', { language: 'ko' }).toLowerCase()).toContain('sarang');
    expect(transliterateText('ありがとう', { language: 'ja' }).toLowerCase()).toContain('arigatou');
    expect(transliterateText('你好世界', { language: 'zh' }).toLowerCase()).toContain('ni');
    expect(transliterateText('Привет', { language: 'ru' }).toLowerCase()).toContain('privet');
    expect(transliterateText('Καλημέρα', { language: 'el' }).toLowerCase()).toContain('kalimera');
    expect(transliterateText('नमस्ते', { language: 'hi' }).toLowerCase()).toContain('namast');
  });

  it('converts LRC to TTML and emits valid transliteration track via transliterateTTML()', () => {
    const lrc = '[00:01.00] مرحبا بالعالم\n[00:04.50] أهلا وسهلا\n';
    const rawTtml = convertLyricsToTTML(lrc, 'demo.lrc');
    expect(rawTtml).toContain('<tt ');
    const result = transliterateTTML(lrc, {
      fileName: 'demo.lrc',
      dialect: 'fusha',
      style: 'apple',
    });
    expect(result.resolvedLanguage).toBe('ar');
    expect(result.ttml).toContain('xml:lang="ar-Latn"');
    expect(result.processedLines.length).toBe(2);
  });

  it('parses Genius direct URLs, /songs/:id links, raw IDs, and search queries', () => {
    expect(parseGeniusInput('123456')).toEqual({ kind: 'id', songId: 123456 });
    expect(parseGeniusInput('https://genius.com/songs/987654')).toEqual({ kind: 'id', songId: 987654 });
    const urlRes = parseGeniusInput('https://genius.com/Ramy-sabry-alf-mashallah-lyrics');
    expect(urlRes.kind).toBe('url');
    if (urlRes.kind === 'url') {
      expect(urlRes.slugQuery.toLowerCase()).toContain('alf mashallah');
    }
    expect(parseGeniusInput('Fairuz Habibi')).toEqual({ kind: 'search', query: 'Fairuz Habibi' });
  });

  it('sanitizes plain text lyrics and preserves [Section] headers into TTML', () => {
    const xml = plainTextToTTML('[Verse 1]\nHello world\n[Chorus]\nSing along\n12Embed', 'Test Song');
    expect(xml).toContain('itunes:songPart="Verse"');
    expect(xml).toContain('itunes:songPart="Chorus"');
    expect(xml).not.toContain('12Embed');
  });

  it('syllabifies Arabic, English, Japanese, and respects learned overrides', () => {
    expect(syllabifyWord('beautiful').length).toBeGreaterThanOrEqual(2);
    expect(syllabifyWord('ありがとう').length).toBe(5);
    expect(syllabifyWord('الحياة', 'ar').length).toBeGreaterThanOrEqual(2);
    expect(syllabifyWord('habibi', 'ar', { habibi: ['ha', 'bi', 'bi'] })).toEqual(['ha', 'bi', 'bi']);
  });

  it('supports 3-tier TTML export profiles (strict-apple, amll, lyricsflow-rich)', () => {
    const res = transliterateTTML('[00:01.00] مرحبا بالعالم\n[00:04.50] أهلا وسهلا\n', {
      dialect: 'fusha',
    });
    const meta = createDefaultMetadata('Demo Song', ['Demo Artist']);
    meta.songwriters = ['Writer One'];
    meta.spotifyId = 'sp_123';

    const strictXml = serializeComposerTTML({
      lines: res.processedLines,
      agents: [{ id: 'v1', type: 'person', name: 'Lead' }],
      metadata: meta,
      translations: [{ lang: 'en-US', type: 'subtitle', lines: { L1: 'Hello world' } }],
      cues: [{ id: 'c1', time: 1.0, label: 'Intro' }],
      notes: [{ id: 'n1', lineKey: 'L1', text: 'Verify', status: 'open', createdAt: 0 }],
      musicalGrid: { bpm: 120, offsetSec: 0 },
      profile: 'strict-apple',
      xmlLang: 'ar',
      translitLang: 'ar-Latn',
    });
    expect(strictXml).toContain('<songwriter>Writer One</songwriter>');
    expect(strictXml).toContain('<translations>');
    expect(strictXml).not.toContain('amll:meta');
    expect(strictXml).not.toContain('xmlns:lf');

    const richXml = serializeComposerTTML({
      lines: res.processedLines,
      agents: [{ id: 'v1', type: 'person', name: 'Lead' }],
      metadata: meta,
      translations: [],
      cues: [{ id: 'c1', time: 1.0, label: 'Intro' }],
      notes: [{ id: 'n1', lineKey: 'L1', text: 'Verify', status: 'open', createdAt: 0 }],
      musicalGrid: { bpm: 120, offsetSec: 0 },
      profile: 'lyricsflow-rich',
      xmlLang: 'ar',
      translitLang: 'ar-Latn',
    });
    expect(richXml).toContain('xmlns:lf="https://lyricsflow.dev/ns/ttml"');
    expect(richXml).toContain('<lf:musical');
    expect(richXml).toContain('<lf:cues>');
    expect(richXml).toContain('amll:meta key="spotifyId"');
  });

  it('validates TTML, auto-fixes issues, shifts/stretches timings, and links repeated choruses', () => {
    const lrc =
      '[00:01.00] Line A\n[00:03.00] Line B\n[00:10.00] Line A\n[00:12.00] Line B\n';
    const res = transliterateTTML(lrc, { language: 'ar' });
    const lines = res.processedLines;

    const repeated = detectRepeatedSections(lines, 2);
    expect(repeated.length).toBe(1);
    const grp = createLinkedGroup('Chorus 1', 'Chorus', repeated[0]!, lines);
    expect(propagateGroupTimings(grp, 0, lines)).toBe(2);

    shiftTimestamps(lines, 1.0);
    expect(lines[0]!.beginSec).toBeCloseTo(2.0, 2);
    stretchTimestamps(lines, 20, 40);
    expect(lines[0]!.beginSec).toBeCloseTo(4.0, 2);

    cleanGapsAndOverlaps(lines);
    autoFixTTMLIssues(lines);
    const report = validateTTMLProject(lines, [{ id: 'v1', type: 'person', name: 'Lead' }], createDefaultMetadata('T', ['A']));
    expect(report.errorCount).toBe(0);
    expect(report.score).toBeGreaterThanOrEqual(80);
  });

  it('exports WebVTT, ASS Karaoke, JSON and imports QRC cleanly', () => {
    const qrc = '[1000,2000]Hel(1000,800)lo(1800,900)\n';
    const ttml = qrcToTTML(qrc);
    expect(ttml).toContain('<span begin=');
    const res = transliterateTTML(ttml);
    expect(exportToVTT(res.processedLines)).toContain('WEBVTT');
    expect(exportToASS(res.processedLines, { title: 'Demo' })).toContain('{\\kf');
    expect(exportToJSON(res.processedLines)).toContain('lyricsflow-ttml-composer/v3');
  });

  it('syllabifies vocalized and unvocalized Arabic words with diacritic safety and paired transliteration points', () => {
    expect(syllabifyWord('حبيبي', 'ar')).toEqual(['ح', 'بي', 'بي']);
    expect(syllabifyWord('سلام', 'ar')).toEqual(['س', 'لام']);
    expect(syllabifyWord('قلبي', 'ar')).toEqual(['قل', 'بي']);
    expect(syllabifyWord('الدنيا', 'ar')).toEqual(['ال', 'دن', 'يا']);
    expect(syllabifyWord('مشتاق', 'ar')).toEqual(['مش', 'تاق']);
    expect(syllabifyWord('عيوني', 'ar')).toEqual(['ع', 'يو', 'ني']);
    expect(syllabifyWord('مَكْتَب', 'ar')).toEqual(['مَكْ', 'تَب']);
    expect(syllabifyWord('حَبِيبِي', 'ar')).toEqual(['حَ', 'بِي', 'بِي']);

    // Grapheme clustering keeps harakat bound to their base letters
    const units = graphemeUnits('حَبِيبِي');
    expect(units.map((u) => u.text)).toEqual(['حَ', 'بِ', 'ي', 'بِ', 'ي']);

    // Paired split-point inference aligns Arabic splits onto transliteration
    const arSplit = [1, 3]; // ح | بي | بي
    const latPoints = inferPairedSplitPoints('حبيبي', arSplit, 'habibi');
    expect(latPoints.length).toBe(2);
    expect(splitTextAtPoints('habibi', latPoints).length).toBe(3);
  });
});
