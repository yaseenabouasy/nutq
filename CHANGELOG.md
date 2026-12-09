# Changelog

All notable changes to **LyricsFlow TTML Composer** are documented in this file.

## [3.0.0-alpha.1] - 2026-12-08

### Added
- Full rebrand to **LyricsFlow TTML Composer** hosted on GitHub Pages at `https://tool.trylyricsflow.com/`.
- Custom brand icons (`favicon.ico`, `favicon-32x32.png`, `apple-touch-icon.png`, `logo.png`, `icons/icon-192.png`, `icons/icon-512.png`), `og-image.png` banner, `public/CNAME`, PWA `manifest.webmanifest`, offline `sw.js`, `robots.txt`, and `sitemap.xml`.
- Open Graph, Twitter `summary_large_image`, `darkreader-lock`, and Discord Component Embed metadata.
- Standalone importable engine entry at `src/lib/index.ts`.
- Vitest unit & invariant test suite, Biome lint/format config, `.editorconfig`, GitHub Actions PR CI workflow, `CONTRIBUTING.md`, and `SECURITY.md`.

### Removed
- Removed Netlify deployment configuration (`netlify.toml`, `netlify/functions/v1.ts`) and `/v1/` REST API (`src/api/v1.ts`) in favor of pure client-side GitHub Pages hosting and the importable engine module.

### Fixed
- Corrected `vendor/yourlyrics` attribution to **YourLyrics** by Nurislam Aibekuly (`https://github.com/nurislamaibekuly/yourLyrics/tree/b7a7e20d7f3ce0b37e7d1409d79c51770b6f6308`).
