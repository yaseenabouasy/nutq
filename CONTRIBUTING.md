# Contributing to LyricsFlow TTML Composer

Thank you for your interest in contributing to **LyricsFlow TTML Composer** (`https://tool.trylyricsflow.com/`)!

## Prerequisites

- **Node.js ≥ 24**
- **pnpm ≥ 10** (`pnpm` is enforced via `preinstall`)
- Git with submodules (`git clone --recurse-submodules ...` or `git submodule update --init --recursive`)

## Local Development

```bash
pnpm install
pnpm dev
```

## Before Opening a Pull Request

Run all checks locally:

```bash
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

## Engineering Invariants

Please review [AGENTS.md](./AGENTS.md) before submitting changes. In particular:

- **Zero `innerHTML`** in `src/` — construct all dynamic UI with `document.createElement` and `textContent`.
- **Prototype safety** — use `Object.prototype.hasOwnProperty.call(...)` on all lexicon/dictionary lookups.
- **XXE protection** — reject `<!DOCTYPE` and `<!ENTITY` in XML/TTML input.
- **No copyrighted lyrics** — never commit real song lyrics or personal tokens/secrets.

## License

By contributing, you agree that your contributions will be licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE).
