/*
 * Nutq — Tailwind CSS Configuration
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    './index.html',
    './src/**/*.{ts,js,css}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        serif: ['var(--font-brand-serif)'],
        arabic: ['var(--font-arabic)'],
        mono: ['var(--font-mono)'],
      },
    },
  },
  plugins: [],
};
