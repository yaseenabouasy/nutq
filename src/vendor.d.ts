/*
 * Nutq — Ambient Type Declarations for Vendor YourLyrics
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

declare module '*vendor/yourlyrics/src/renderer/lyrics/index.js' {
  export interface YourLyricsParsedLine {
    time: number;
    end?: number;
    leadEnd?: number;
    text: string;
    words?: unknown[];
    backgroundText?: string;
    backgroundWords?: unknown[];
    backgroundBefore?: boolean;
    isBackground?: boolean;
    isCredit?: boolean;
    voice?: string;
    ttmlPronunciation?: string;
    ttmlPronunciationWords?: unknown[];
    ttmlTranslation?: string;
  }

  export interface YourLyricsParsedResult extends Array<YourLyricsParsedLine> {
    credits?: { writers: string[]; syncers: string[] };
    ttmlMeta?: Record<string, unknown>;
  }

  export interface YourLyricsAnnotations {
    pronunciations?: string[];
    pronunciationWords?: unknown[][];
    wordPronunciations?: unknown[][];
    hasPronunciation?: boolean;
    fromTtmlPronunciation?: boolean;
  }

  export function parseTtml(text: string): YourLyricsParsedResult;

  export class LyricsView {
    constructor(
      element: HTMLElement,
      onSeek?: ((seconds: number) => void) | null,
      callbacks?: {
        onLineHold?: ((index: number) => void) | null;
        onCreditClick?: ((credit: unknown) => void) | null;
      },
    );
    setLyrics(
      lines: YourLyricsParsedLine[],
      position?: number,
      duration?: number,
      playing?: boolean,
      _internalSwap?: boolean,
    ): void;
    setAnnotations(
      annotations?: YourLyricsAnnotations | null,
      options?: {
        showPronunciation?: boolean;
        showTranslation?: boolean;
        swapPronunciation?: boolean;
      },
    ): void;
    update(position: number, duration?: number, playing?: boolean): void;
    clear(): void;
  }
}

declare module '*vendor/yourlyrics/src/renderer/vendor/amlbg/amlbg.js' {
  export class MeshBackdrop {
    constructor(
      canvas: HTMLCanvasElement,
      options?: {
        isBehindLyrics?: boolean;
        forcePortrait?: boolean;
        seed?: string;
        palette?: unknown;
      },
    );
    setCover(source: HTMLImageElement | HTMLCanvasElement | ImageBitmap | null, seed?: string): void;
    setPalette(value: unknown): void;
    setSeed(value: string): void;
    setBehindLyrics(value: boolean): void;
    setEnergy(value: number[]): void;
    play(): void;
    pause(): void;
    destroy(): void;
  }
  export default MeshBackdrop;
}
