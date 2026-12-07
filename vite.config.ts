/*
 * Nutq — Vite Configuration
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 3000,
    open: false,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
