# AGENTS.md — LyricsFlow TTML Composer Engineering Guide

Instructions for coding agents and contributors working on **LyricsFlow TTML Composer** (`https://tool.trylyricsflow.com/`).

---

## Stack & Commands

- **Runtime:** 100% client-side TypeScript + Vite + Tailwind CSS, deployed as a static site on **GitHub Pages** (`tool.trylyricsflow.com`). No backend, no Netlify, no server uploads.
- **Package manager:** `pnpm` is enforced (`preinstall: npx only-allow pnpm`). Requires Node.js ≥ 24 and pnpm ≥ 10.
- **Submodule:** `vendor/yourlyrics` is a git submodule of **YourLyrics** by Nurislam Aibekuly (`https://github.com/nurislamaibekuly/yourLyrics/tree/b7a7e20d7f3ce0b37e7d1409d79c51770b6f6308`). Always clone with `--recurse-submodules` or run `git submodule update --init --recursive`.

```bash
pnpm install      # Install dependencies
pnpm dev          # Local dev server (port 3000)
pnpm typecheck    # Strict TypeScript check (tsc --noEmit)
pnpm test         # Run Vitest unit & invariant test suite
pnpm lint         # Run Biome lint & format check
pnpm build        # Typecheck + production bundle into dist/
```

Always run `pnpm typecheck` and `pnpm test` (or `pnpm build`) after editing TypeScript files.

---

## Architecture Map

- `index.html` — Composer shell, metadata/OG/Discord embed (`tool.trylyricsflow.com`), sidebar, workspace tabs (`Lyrics`, `Renderer`, `Output TTML`, `Source XML`), and modals (`wordModal`, `dictModal`, `agentsModal`).
- `public/` — Custom domain `CNAME` (`tool.trylyricsflow.com`), favicons, PWA icons, `og-image.png`, `manifest.webmanifest`, `sw.js`, `robots.txt`, and `sitemap.xml`.
- `src/main.ts` — App state, DOM controller, undo/redo stack, keyboard review shortcuts, local audio sync wiring, and modals.
- `src/lib/index.ts` — Standalone importable TypeScript/ESM library entry exporting transliteration, TTML parsing/serialization, and format conversion utilities.
- `src/types.ts` — Domain TypeScript interfaces.
- `src/vendor.d.ts` — Ambient TypeScript declarations for `vendor/yourlyrics`.
- `src/config/dialects.ts` — 6 Arabic dialect profiles (`khaleeji`, `egyptian`, `levantine`, `iraqi`, `maghrebi`, `fusha`) and Nahw constants.
- `src/data/lexicon.ts` — Curated dialect-aware Arabic lexicon (no duplicate keys).
- `src/engine/transliterator.ts` — Arabic morphological/Nahw pipeline + romanization styles (`apple`, `academic`, `clean`, `arabizi`).
- `src/engine/multilang.ts` — Script detection and romanization for Korean, Japanese, Chinese (`pinyin-pro`), Russian, Kazakh, Ukrainian, Greek, and Hindi.
- `src/engine/ttml.ts` — Resilient TTML parser, timestamp parser, syllable-span aligner, and XML serializer.
- `src/engine/formats.ts` — LRC / Enhanced LRC (`<mm:ss.xx>`) / SRT ↔ TTML converters and exporters.
- `src/engine/utils.ts` — Invisible Unicode/bidi sanitizer, punctuation/digit normalizers, and linguistic predicates.
- `src/ui/renderer-bridge.ts` — Typed controller bridging `vendor/yourlyrics` (`LyricsView` + `parseTtml`) with local `<audio>` (`.mp3`, `.m4a`, `.flac`, `.wav`, `.ogg`) or simulated playback clock.
- `src/styles/main.css` & `src/styles/yourlyrics-embed.css` — Tailwind entrypoint, platform font tokens, fluid modal transitions, embedded YourLyrics styling, and reduced-motion rules.

---

## Critical Invariants

### Arabic Transliteration & Lexicon
- **Never trigger `transliterateVocalized()` on a lone shadda (`\u0651`) or sukun (`\u0652`).** Arabic lyrics routinely place a single shadda on an otherwise unvocalized word (e.g., `ويّاه`, `بتمنّاه`, `إنّو`); `hasExplicitHarakat()` must require real short-vowel marks (`[\u064B-\u0650]`).
- **Keep dialect defaults clean in `src/data/lexicon.ts`.** Distinguish `ة` vs `ه` (e.g., `شايفه` → `shayfoh`/`shayfo`/`shayfah` vs `شايفة` → `shayfa`; `عارفه` → `'arfoh` vs `عارفة` → `'arfa`), and do not leak Egyptian-specific forms into Khaleeji/Levantine/Iraqi defaults.
- **Guard `واللي` / `باللي` / `فاللي` / `كاللي`** from being split by the clitic + definite article `الـ` matcher.
- **Prototype safety:** All dictionary, lexicon, vocative, and override lookups must use `Object.prototype.hasOwnProperty.call(...)` so words like `constructor` or `toString` never hit `Object.prototype`.

### Security & Privacy
- **Zero `innerHTML` in `src/`.** Build all dynamic UI with `document.createElement` and `textContent`.
- **Reject XML `<!DOCTYPE` and `<!ENTITY` declarations** in `parseTTML()`.
- **Validate imported dictionary JSON** (`sanitizeDictRecord`) and enforce upload size limits (`10 MB` lyrics, `2 MB` dictionary JSON).
- **Never commit copyrighted lyric files** or secrets to the repository.

### UI, Accessibility & Platform Typography
- **WCAG AA contrast:** Keep light-mode primary accent at `#b45309` (`amber-700`, 5.07:1 with white text) and dark-mode accent at `#f59e0b` (`amber-500`).
- **Platform fonts:**
  - Windows / non-Apple default: `Inter`, `IBM Plex Sans Arabic`, `Noto Sans JP` / `Noto Sans KR` / `Noto Sans SC`, `JetBrains Mono`.
  - Apple (`html.platform-apple`): native `SF Pro`, `SF Arabic`, `Hiragino Sans`, `Apple SD Gothic Neo`, `PingFang SC`, `SF Mono`.
- **Motion & accessibility:** Keep `role="dialog"` / `aria-modal` on modals, `role="tablist"` / `role="tab"` on tabs, `role="status"` on toast, and honor `@media (prefers-reduced-motion: reduce)`.
