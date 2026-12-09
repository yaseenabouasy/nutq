# Security Policy

## Reporting a Vulnerability

LyricsFlow TTML Composer is a 100% client-side static web application with no backend servers or telemetry.

If you discover a security issue (such as XSS, DOM injection, XML/XXE parsing flaws, prototype pollution, or unsafe file handling), please report it privately via GitHub Security Advisories or by contacting the maintainer directly instead of opening a public issue.

## Security Invariants

- All dynamic DOM construction uses `document.createElement` and `textContent` (zero `innerHTML` in `src/`).
- `parseTTML()` rejects XML `<!DOCTYPE` and `<!ENTITY` declarations.
- Imported dictionary JSON is sanitized against prototype pollution (`__proto__`, `constructor`, `prototype`) and capped at 2 MB (lyrics capped at 10 MB).
- User audio files, lyrics, and personal API tokens never leave the local browser unless explicitly triggered by an opt-in user action.
