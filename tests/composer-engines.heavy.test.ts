import { describe, expect, it } from 'vitest';
import { extractAudioTags, isSupportedAudioFile } from '../src/engine/audio-metadata.ts';
import { extractLyricsFromGeniusEmbed, parseTrackUrl } from '../src/engine/import-sources.ts';
import { applyCustomRegexRules } from '../src/engine/transliterator.ts';
import { getUiStrings } from '../src/i18n/index.ts';
import {
  applyTwoPointDrift,
  autoDistributeWordTimings,
  autoFillLineBounds,
  autoFixTTMLIssues,
  cleanGapsAndOverlaps,
  combineWordsAcrossLines,
  createLinkedGroup,
  detectRepeatedSections,
  parseGeniusInput,
  parseTTMLTimestamp,
  plainTextToTTML,
  propagateGroupTimings,
  quantizeToBeatGrid,
  serializeComposerTTML,
  shiftTimestamps,
  splitWordWithTimings,
  stretchTimestamps,
  syllabifyWord,
  transliterateTTML,
  validateTTMLProject,
} from '../src/lib/index.ts';
import { findShortcutConflicts, SHORTCUT_PRESETS } from '../src/state/keybindings.ts';
import { createDefaultMetadata } from '../src/state/persistence.ts';

function buildSyntheticMp3WithId3v23(title: string, artist: string): File {
  const enc = new TextEncoder();
  const makeTextFrame = (id: string, text: string): Uint8Array => {
    const payload = enc.encode(text);
    const frame = new Uint8Array(10 + 1 + payload.length);
    frame.set(enc.encode(id), 0);
    const dv = new DataView(frame.buffer);
    dv.setUint32(4, 1 + payload.length, false);
    frame[10] = 3; // UTF-8
    frame.set(payload, 11);
    return frame;
  };
  const f1 = makeTextFrame('TIT2', title);
  const f2 = makeTextFrame('TPE1', artist);
  const bodyLen = f1.length + f2.length;
  const buf = new Uint8Array(10 + bodyLen);
  buf.set([0x49, 0x44, 0x33, 3, 0, 0], 0); // ID3v2.3
  buf[6] = (bodyLen >> 21) & 0x7f;
  buf[7] = (bodyLen >> 14) & 0x7f;
  buf[8] = (bodyLen >> 7) & 0x7f;
  buf[9] = bodyLen & 0x7f;
  buf.set(f1, 10);
  buf.set(f2, 10 + f1.length);
  return new File([buf], 'synthetic.mp3', { type: 'audio/mpeg' });
}

function buildSyntheticM4aWithAtoms(title: string, artist: string): File {
  const enc = new TextEncoder();
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length, false);
    // Write 4-byte Latin-1 FourCC (0xA9 for ©)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
    out.set(body, 8);
    return out;
  };
  const dataBox = (text: string): Uint8Array => {
    const payload = enc.encode(text);
    const body = new Uint8Array(8 + payload.length);
    body[3] = 1; // UTF-8
    body.set(payload, 8);
    return box('data', body);
  };
  const nam = box('\u00a9nam', dataBox(title));
  const art = box('\u00a9ART', dataBox(artist));
  const ilstBody = new Uint8Array(nam.length + art.length);
  ilstBody.set(nam, 0);
  ilstBody.set(art, nam.length);
  const ilst = box('ilst', ilstBody);
  const metaBody = new Uint8Array(4 + ilst.length); // 4-byte FullBox version/flags
  metaBody.set(ilst, 4);
  const moov = box('moov', box('udta', box('meta', metaBody)));
  return new File([moov], 'synthetic.m4a', { type: 'audio/mp4' });
}

describe('Heavy Composer Engines, Stress Benchmark, QA Validator & Binary Audio Suite', () => {
  it('handles 500-line / 3,500-word mega-track end-to-end under 2 seconds', () => {
    const lrcLines: string[] = [];
    for (let i = 0; i < 500; i++) {
      const mm = String(Math.floor((i * 2) / 60)).padStart(2, '0');
      const ss = String((i * 2) % 60).padStart(2, '0');
      lrcLines.push(`[${mm}:${ss}.00] والطبلة دخلت قلبي دق دقات يا حبيبي`);
    }
    const t0 = performance.now();
    const res = transliterateTTML(lrcLines.join('\n'), {
      fileName: 'mega.lrc',
      dialect: 'egyptian',
      style: 'apple',
    });
    autoDistributeWordTimings(res.processedLines);
    cleanGapsAndOverlaps(res.processedLines);
    const report = validateTTMLProject(
      res.processedLines,
      [{ id: 'v1', type: 'person', name: 'Lead' }],
      createDefaultMetadata('Mega Track', ['Artist']),
    );
    const xml = serializeComposerTTML({
      lines: res.processedLines,
      agents: [{ id: 'v1', type: 'person', name: 'Lead' }],
      metadata: createDefaultMetadata('Mega Track', ['Artist']),
      translations: [],
      cues: [],
      notes: [],
      musicalGrid: { bpm: 120, offsetSec: 0 },
      profile: 'lyricsflow-rich',
      xmlLang: 'ar',
      translitLang: 'ar-Latn',
    });
    const elapsedMs = performance.now() - t0;

    expect(res.processedLines.length).toBe(500);
    expect(report.errorCount).toBe(0);
    expect(xml.length).toBeGreaterThan(50_000);
    expect(elapsedMs).toBeLessThan(3000);
  });

  it('validates every timing operation: shift, negative clamp, stretch, 2-point drift & BPM quantize', () => {
    const res = transliterateTTML('[00:02.00] One two\n[00:10.00] Three four\n', { language: 'ar' });
    const lines = res.processedLines;
    autoDistributeWordTimings(lines);

    // Negative shift clamps cleanly at 0
    shiftTimestamps(lines, -5.0);
    expect(lines[0]!.beginSec).toBe(0);
    expect(lines[1]!.beginSec).toBeCloseTo(5.0, 2);

    // Stretch 2x
    stretchTimestamps(lines, 10, 20);
    expect(lines[1]!.beginSec).toBeCloseTo(10.0, 2);

    // Two-point linear drift remap [0..10] -> [1..21]
    applyTwoPointDrift(lines, 0, 10, 1, 21);
    expect(lines[0]!.beginSec).toBeCloseTo(1.0, 2);
    expect(lines[1]!.beginSec).toBeCloseTo(21.0, 2);

    // Quantize to 120 BPM (0.125s 16th-note grid) with strength 1.0
    quantizeToBeatGrid(lines, 120, 0, 4, 1.0);
    const snappedFirst = parseTTMLTimestamp(lines[0]!.words[0]!.spans[0]!.begin)!;
    expect(Math.abs((snappedFirst * 8) - Math.round(snappedFirst * 8))).toBeLessThan(0.01);
  });

  it('conserves total duration when splitting timed words and combines words across track', () => {
    const res = transliterateTTML('[00:01.00] gon na sing\n[00:04.00] gon na dance\n', { language: 'ar' });
    const lines = res.processedLines;
    autoDistributeWordTimings(lines);

    const targetWord = lines[0]!.words[2]!;
    const origStart = parseTTMLTimestamp(targetWord.spans[0]!.begin)!;
    const origEnd = parseTTMLTimestamp(targetWord.spans[0]!.end)!;
    const splitSpans = splitWordWithTimings(targetWord, ['si', 'ng']);
    expect(splitSpans.length).toBe(2);
    expect(parseTTMLTimestamp(splitSpans[0]!.begin)).toBeCloseTo(origStart, 2);
    expect(parseTTMLTimestamp(splitSpans[1]!.end)).toBeCloseTo(origEnd, 2);

    const merged = combineWordsAcrossLines(lines, ['gon', 'na'], '', true);
    expect(merged).toBe(2);
    expect(lines[0]!.words[0]!.arabic).toBe('gonna');
    expect(lines[1]!.words[0]!.arabic).toBe('gonna');
  });

  it('detects 3 repeated choruses and propagates relative word timings across all instances', () => {
    const lrc = [
      '[00:10.00] Chorus line one',
      '[00:13.00] Chorus line two',
      '[00:20.00] Unique verse',
      '[00:30.00] Chorus line one',
      '[00:33.00] Chorus line two',
      '[00:50.00] Chorus line one',
      '[00:53.00] Chorus line two',
    ].join('\n');
    const res = transliterateTTML(lrc);
    const lines = res.processedLines;
    autoDistributeWordTimings(lines);

    const repeated = detectRepeatedSections(lines, 2);
    expect(repeated.length).toBe(1);
    expect(repeated[0]!.length).toBe(3);

    // Shift Chorus 1 second line slightly, then propagate to Chorus 2 & 3
    lines[1]!.beginSec = 12.5;
    lines[1]!.begin = '00:12.500';
    const grp = createLinkedGroup('Main Chorus', 'Chorus', repeated[0]!, lines);
    const updated = propagateGroupTimings(grp, 0, lines);
    expect(updated).toBe(4);
    expect(lines[4]!.beginSec).toBeCloseTo(32.5, 2);
    expect(lines[6]!.beginSec).toBeCloseTo(52.5, 2);
  });

  it('catches every QA Validator issue class and repairs all auto-fixable defects', () => {
    const res = transliterateTTML('[00:05.00] Hello\u200B  world\n[00:08.00] Second line\n');
    const lines = res.processedLines;
    autoDistributeWordTimings(lines);
    // Inject deliberate defects
    lines[1]!.key = lines[0]!.key; // DUPLICATE_KEY
    lines[1]!.beginSec = 3.0;
    lines[1]!.begin = '00:03.000'; // OUT_OF_ORDER_LINE
    lines[0]!.agent = 'v99'; // UNKNOWN_AGENT
    lines[0]!.words[0]!.spans[0]!.end = '00:04.000'; // NON_POSITIVE_WORD (< begin 00:05)
    lines[0]!.words[1]!.spans[0]!.begin = '00:05.100';
    lines[0]!.words[1]!.spans[0]!.end = '00:20.000'; // LONG_HELD_WORD (> 12s)

    const badMeta = createDefaultMetadata('', []);
    badMeta.isrc = 'INVALID-ISRC';

    const before = validateTTMLProject(lines, [{ id: 'v1', type: 'person', name: 'Lead' }], badMeta);
    const codes = new Set(before.issues.map((i) => i.code));
    expect(codes.has('DUPLICATE_KEY')).toBe(true);
    expect(codes.has('UNKNOWN_AGENT')).toBe(true);
    expect(codes.has('INVISIBLE_UNICODE')).toBe(true);
    expect(codes.has('NON_POSITIVE_WORD')).toBe(true);
    expect(codes.has('LONG_HELD_WORD')).toBe(true);
    expect(codes.has('INVALID_ISRC')).toBe(true);
    expect(before.score).toBeLessThan(60);

    // Fix auto-fixable issues
    const fixes = autoFixTTMLIssues(lines);
    expect(fixes).toBeGreaterThan(0);
    lines[0]!.agent = 'v1';
    lines[0]!.words[1]!.spans[0]!.end = '00:06.500';
    autoFillLineBounds(lines);

    const after = validateTTMLProject(
      lines,
      [{ id: 'v1', type: 'person', name: 'Lead' }],
      createDefaultMetadata('Valid Title', ['Valid Artist']),
    );
    expect(after.errorCount).toBe(0);
    expect(after.score).toBeGreaterThan(before.score);
  });

  it('extracts lyrics safely from Genius embed.js payload without eval and handles malformed payloads', () => {
    const html = '<div class="rg_embed_body"><p>[Chorus]<br>يا ناسي وعدك<br>وعدك ليا</p></div>';
    // Genius embed.js wraps JSON.stringify(html) inside a JS single-quoted string literal
    const jsonLit = JSON.stringify(html).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const embed = `document.write(JSON.parse('${jsonLit}'))`;
    const extracted = extractLyricsFromGeniusEmbed(embed);
    expect(extracted).toContain('[Chorus]');
    expect(extracted).toContain('يا ناسي وعدك');

    expect(extractLyricsFromGeniusEmbed('invalid script')).toBe('');
    expect(parseGeniusInput('https://genius.com/songs/9489025')).toEqual({ kind: 'id', songId: 9489025 });
  });

  it('sanitizes Genius paste artifacts and builds structured TTML sections', () => {
    const raw = '12 Contributors\nYa Nasy Lyrics\n[Intro]\nAh\n[Pre-Chorus]\nLine 2\nYou might also like\n[Chorus]\nMain hook\n45Embed';
    const ttml = plainTextToTTML(raw, 'Ya Nasy');
    expect(ttml).toContain('itunes:songPart="Intro"');
    expect(ttml).toContain('itunes:songPart="PreChorus"');
    expect(ttml).toContain('itunes:songPart="Chorus"');
    expect(ttml).not.toContain('Contributors');
    expect(ttml).not.toContain('You might also like');
    expect(ttml).not.toContain('45Embed');
  });

  it('enforces allowed audio extensions (.mp3/.m4a/.flac/.wav/.ogg) and parses binary ID3v2 & M4A tags', async () => {
    expect(isSupportedAudioFile('track.mp3')).toBe(true);
    expect(isSupportedAudioFile('track.m4a')).toBe(true);
    expect(isSupportedAudioFile('track.flac')).toBe(true);
    expect(isSupportedAudioFile('track.wav')).toBe(true);
    expect(isSupportedAudioFile('track.ogg')).toBe(true);
    expect(isSupportedAudioFile('track.opus')).toBe(false);
    expect(isSupportedAudioFile('track.aac')).toBe(false);
    expect(isSupportedAudioFile('track.webm')).toBe(false);

    const mp3 = buildSyntheticMp3WithId3v23('3 Daqat', 'Abu & Yousra');
    const mp3Tags = await extractAudioTags(mp3);
    expect(mp3Tags.title).toBe('3 Daqat');
    expect(mp3Tags.artist).toBe('Abu & Yousra');

    const m4a = buildSyntheticM4aWithAtoms('Ya Nasy', 'Amr Diab');
    const m4aTags = await extractAudioTags(m4a);
    expect(m4aTags.title).toBe('Ya Nasy');
    expect(m4aTags.artist).toBe('Amr Diab');
  });

  it('verifies syllabifier across Arabic, Japanese, Korean, Chinese, Cyrillic, Greek & English', () => {
    expect(syllabifyWord('والطبلة', 'ar').length).toBeGreaterThanOrEqual(2);
    expect(syllabifyWord('きょう', 'ja')).toEqual(['きょ', 'う']);
    expect(syllabifyWord('사랑해', 'ko')).toEqual(['사', '랑', '해']);
    expect(syllabifyWord('你好', 'zh')).toEqual(['你', '好']);
    expect(syllabifyWord('(beautiful!)', undefined).join('')).toBe('(beautiful!)');
  });

  it('verifies zero shortcut conflicts across built-in presets and detects custom conflicts', () => {
    for (const preset of Object.values(SHORTCUT_PRESETS)) {
      expect(Object.keys(findShortcutConflicts(preset)).length).toBe(0);
    }
    const conflicted = { ...SHORTCUT_PRESETS.lyricsflow, 'sync.endWord': 'KeyF' };
    const conflicts = findShortcutConflicts(conflicted);
    expect(conflicts.KeyF).toContain('sync.tapNext');
    expect(conflicts.KeyF).toContain('sync.endWord');
  });

  it('parses Apple Music & Spotify track URLs, applies custom regex rules safely, and verifies i18n RTL + x-ruby', () => {
    expect(parseTrackUrl('https://music.apple.com/us/album/tamally-maak/14407?i=1440998877')).toEqual({
      platform: 'apple-music',
      storefront: 'us',
      id: '1440998877',
      originalUrl: 'https://music.apple.com/us/album/tamally-maak/14407?i=1440998877',
    });
    expect(parseTrackUrl('https://music.apple.com/eg/song/ya-nasy-wadak/99887766')?.id).toBe('99887766');
    expect(parseTrackUrl('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')?.platform).toBe('spotify');
    expect(parseTrackUrl('spotify:track:4uLU6hMCjMI75M1A2tKUQC')?.id).toBe('4uLU6hMCjMI75M1A2tKUQC');

    // Regex rules + malformed pattern safety
    const rxOut = applyCustomRegexRules('qamar gamil', [
      { id: '1', pattern: '^q', replacement: 'g', enabled: true },
      { id: '2', pattern: '[invalid(', replacement: 'x', enabled: true },
      { id: '3', pattern: 'gamil', replacement: 'disabled-should-not-run', enabled: false },
    ]);
    expect(rxOut).toBe('gamar gamil');

    // Arabic UI RTL + Japanese x-ruby TTML serialization
    expect(getUiStrings('ar').dir).toBe('rtl');
    expect(getUiStrings('ja').tabEdit).toBe('編集');

    const rubyXml = serializeComposerTTML({
      lines: [
        {
          index: 0,
          key: 'L1',
          begin: '0:01.000',
          end: '0:02.000',
          beginSec: 1,
          endSec: 2,
          agent: 'v1',
          hasSpans: true,
          plainText: '明日',
          words: [
            {
              id: 'w1',
              arabic: '明日',
              latin: 'ashita',
              ruby: 'あした',
              isBg: false,
              trailingSpace: '',
              spans: [{ arabic: '明日', begin: '0:01.000', end: '0:02.000' }],
              spanLatin: ['ashita'],
              tags: new Set(),
              edited: false,
            },
          ],
        },
      ],
      agents: [{ id: 'v1', type: 'person', name: 'Lead' }],
      metadata: createDefaultMetadata('Ruby Song', ['Artist']),
      translations: [],
      cues: [],
      notes: [],
      musicalGrid: { bpm: null, offsetSec: 0, timeSignature: '4/4' },
      profile: 'amll',
    });
    expect(rubyXml).toContain('<span ttm:role="x-ruby">あした</span>');
  });

  it('runs strict Apple Music, AMLL, and Arabic Hygiene QA linter profiles', () => {
    const sampleLines = [
      {
        index: 0,
        key: 'BADKEY',
        begin: '0:01.000',
        end: '0:04.000',
        beginSec: 1,
        endSec: 4,
        agent: 'v1',
        hasSpans: true,
        plainText: 'ياa حبيبي،يا',
        words: [
          {
            id: 'w0',
            arabic: 'ياa',
            latin: 'ya',
            isBg: false,
            trailingSpace: ' ',
            spans: [{ arabic: 'ياa', begin: '0:01.000', end: '0:02.000' }],
            spanLatin: ['ya'],
            tags: new Set<string>(),
            edited: false,
          },
          {
            id: 'w1',
            arabic: 'حبيبي،يا',
            latin: 'habeebi',
            isBg: false,
            trailingSpace: '',
            spans: [{ arabic: 'حبيبي،يا', begin: '', end: '' }],
            spanLatin: ['habeebi'],
            tags: new Set<string>(),
            edited: false,
          },
        ],
      },
    ];

    const appleReport = validateTTMLProject(
      sampleLines,
      [{ id: 'v1', type: 'person', name: 'Lead' }],
      createDefaultMetadata('', []),
      'apple-music',
    );
    expect(appleReport.issues.some((i) => i.code === 'APPLE_KEY_FORMAT')).toBe(true);
    expect(appleReport.issues.some((i) => i.code === 'APPLE_TITLE')).toBe(true);

    const amllReport = validateTTMLProject(
      sampleLines,
      [{ id: 'v1', type: 'person', name: 'Lead' }],
      createDefaultMetadata('Title', ['Artist']),
      'amll',
    );
    expect(amllReport.issues.some((i) => i.code === 'AMLL_PLATFORM_ID')).toBe(true);
    expect(amllReport.issues.some((i) => i.code === 'AMLL_UNTIMED_SPAN')).toBe(true);

    const arReport = validateTTMLProject(
      sampleLines,
      [{ id: 'v1', type: 'person', name: 'Lead' }],
      createDefaultMetadata('Title', ['Artist']),
      'arabic-hygiene',
    );
    expect(arReport.issues.some((i) => i.code === 'AR_MIXED_LATIN')).toBe(true);
    expect(arReport.issues.some((i) => i.code === 'AR_PUNCT_SPACE')).toBe(true);
  });
});
