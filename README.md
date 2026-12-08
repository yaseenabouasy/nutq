# Nutq (نُطْق)

**Client-side multi-language TTML, LRC, and SRT lyrics transliteration studio with live Apple-style synced preview.**

Nutq runs 100% locally in your browser — no backend, no uploads, no API keys. Drop a `.ttml`, `.lrc` (standard or Enhanced LRC), or `.srt` file, tune dialect and romanization rules, review line by line with keyboard shortcuts and undo/redo, preview against local audio in the live synced renderer, and export clean Apple Music / AMLL-compatible TTML, LRC, or SRT.

---

## Supported Languages

Auto-detected from the track script or selectable manually, exporting the matching `<transliteration xml:lang="…-Latn">` track:

| Language | Tag | Engine Highlights |
| --- | --- | --- |
| **Arabic** | `ar-Latn` | 6 dialect profiles (Khaleeji, Egyptian, Levantine, Iraqi, Maghrebi, Fusha), Nahw context (Vocative, Idafa, Sun Letters, fixed expressions), Harakat & sung vowel elongation |
| **Korean** | `ko-Latn` | Hangul Jamo decomposition with phonological liaison (`연음`), nasalization, liquidization, and palatalization |
| **Japanese** | `ja-Latn` | Hiragana & Katakana Hepburn (digraphs, `っ`/`ッ` gemination, `ー` elongation, particles `は/へ/を`), J-Pop/lyric Kanji dictionary, and Academic macrons |
| **Chinese** | `zh-Latn` | Mandarin Pinyin via `pinyin-pro` (clean toneless Apple Music style & tone-marked Academic style) |
| **Russian** | `ru-Latn` | Apple Music / BGN-PCGN (`ж→zh`, `х→kh`, `ц→ts`, `ч→ch`, `ш→sh`, `щ→shch`, `ё→yo`, `ю→yu`, `я→ya`) |
| **Kazakh** | `kk-Latn` | Auto-detected via Kazakh Cyrillic (`ә, ғ, қ, ң, ө, ұ, ү, һ, і`) with Apple Music clean & Academic styles |
| **Ukrainian** | `uk-Latn` | `г→h`, `ґ→g`, `є→ye/ie`, `и→y`, `і→i`, `ї→yi/i` |
| **Greek** | `el-Latn` | NFD accent stripping + digraphs (`αι, ει, οι, ου, αυ, ευ, μπ, ντ, γκ/γγ`) |
| **Hindi** | `hi-Latn` | Devanagari consonants, matras, independent vowels, halant, nukta, anusvara, and final schwa deletion |

---

## Studio Features

- **Romanization Styles:** Apple Music House-Style (`'`), Academic (`ALA-LC / DIN`), Clean Sing-Along, and letter-driven Arabizi (`3, 7, 5`).
- **Format Import & Export:** Import `.ttml`, `.xml`, `.lrc`, Enhanced LRC (`<mm:ss.xx>`), and `.srt`; export Apple Music / AMLL `.ttml`, `.lrc`, or `.srt`.
- **Syllable-Span Alignment:** Splits transliterated words cleanly across word/syllable `<span>` boundaries without breaking digraphs or leaving orphan apostrophes/hyphens.
- **Live Synced Preview:** Built-in local audio sync (`.mp3`, `.m4a`, `.flac`, `.wav`, `.ogg`) or simulated clock driving the vendored `YourLyrics` Apple-style animated renderer.
- **Inline Editing, Personal Dictionary & Agents:** Click any word to override pronunciation (single word, all matches, or save to local browser dictionary), restore automatic pronunciation, and manage `ttm:agent` vocalist roles individually or in batches.
- **Undo / Redo History:** Full undo/redo stack (`Ctrl+Z` / `Ctrl+Y`) across word overrides and agent assignments.
- **Keyboard-Driven Review:** Step through lines, seek playback, and edit pronunciations without touching the mouse.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Space` | Play / pause audio or simulated sync clock |
| `J` / `K` | Step to next / previous lyric line (and seek playback) |
| `←` / `→` | Seek playback backward / forward by 2 seconds |
| `Enter` | Edit first word of the currently focused line |
| `Ctrl+Z` / `Cmd+Z` | Undo last pronunciation or agent change |
| `Ctrl+Y` / `Cmd+Shift+Z` | Redo |
| `Esc` | Close active modal |

---

## Quick Start

Requires **Node.js ≥ 24** and **pnpm ≥ 10**.

```bash
git clone --recurse-submodules https://github.com/yaseenabouasy/nutq.git
cd nutq
pnpm install
pnpm dev
```

Build and typecheck:

```bash
pnpm typecheck
pnpm build
pnpm preview
```

---

## HTTP API (`/v1/`)

When deployed on **Netlify** (configured via `netlify.toml` and `netlify/functions/v1.ts`), both the web studio (`/`) and the `/v1/` REST API are served on the same domain:

- `GET /v1/health` — API status, supported languages, dialects, and styles
- `GET | POST /v1/transliterate` — transliterate a single word, word array, or multi-line text
- `POST /v1/ttml` — transliterate full TTML, LRC, Enhanced LRC, or SRT (returns `application/ttml+xml`, or JSON with `?format=json`, or LRC/SRT with `?format=lrc` / `?format=srt`)

```bash
# Single word / line
curl "https://nutq-studio.netlify.app/v1/transliterate?text=ويّاه+الحياة+هتحلى&dialect=egyptian&style=apple"

# JSON POST (per-word or multi-line)
curl -X POST "https://nutq-studio.netlify.app/v1/transliterate" \
  -H "Content-Type: application/json" \
  -d '{"text":"عمّال بحكيله واشكيله","dialect":"egyptian","style":"apple"}'

# Full TTML / LRC / SRT
curl -X POST "https://nutq-studio.netlify.app/v1/ttml?dialect=egyptian&style=apple" \
  -H "Content-Type: application/xml" \
  --data-binary @lyrics.ttml
```

---

## Project Structure

```text
nutq/
├── index.html                  # Studio shell
├── src/
│   ├── main.ts                 # State, controller, undo/redo, keyboard shortcuts & modals
│   ├── types.ts                # Domain interfaces
│   ├── config/dialects.ts      # Arabic dialect profiles & Nahw constants
│   ├── data/lexicon.ts         # Dialect-aware Arabic lexicon
│   ├── engine/
│   │   ├── formats.ts          # LRC, Enhanced LRC & SRT ↔ TTML converters
│   │   ├── multilang.ts        # Korean, Japanese, Chinese, Russian, Kazakh, Ukrainian, Greek, Hindi
│   │   ├── transliterator.ts   # Arabic + multi-language transliteration pipeline
│   │   ├── ttml.ts             # TTML parser, syllable aligner & XML serializer
│   │   └── utils.ts            # Unicode sanitizer & linguistic predicates
│   ├── ui/renderer-bridge.ts   # Typed bridge to vendor/yourlyrics
│   └── styles/
│       ├── main.css            # Tailwind entrypoint, platform fonts & fluid transitions
│       └── yourlyrics-embed.css
└── vendor/yourlyrics/          # Vendored LyricsFlow renderer (credit: Nurislam Aibekuly)
```

---

## Credits & License

- **Live App & API:** [nutq-studio.netlify.app](https://nutq-studio.netlify.app/) (`https://nutq-studio.netlify.app/v1/health`)
- **Repository:** [github.com/yaseenabouasy/nutq](https://github.com/yaseenabouasy/nutq)
- **Author:** Copyright © 2026 Yaseen Abou'asy
- **License:** [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)
- **Apple-Style Lyrics Renderer:** Powered by `vendor/yourlyrics` (originally LyricsFlow) by [Nurislam Aibekuly](https://github.com/nurislamaibekuly).
