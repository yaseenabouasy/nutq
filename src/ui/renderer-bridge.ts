/*
 * Nutq — YourLyrics Renderer & Local Audio Sync Bridge (TypeScript)
 * Connects directly to vendor/yourlyrics (originally LyricsFlow by Nurislam Aibekuly — github.com/nurislamaibekuly)
 * Copyright (C) 2026 Yaseen Abou'asy
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import {
  LyricsView,
  parseTtml,
  type YourLyricsAnnotations,
  type YourLyricsParsedLine,
} from '../../vendor/yourlyrics/src/renderer/lyrics/index.js';
import type { RendererState } from '../types.ts';

export interface RendererControllerOptions {
  stageEl: HTMLElement | null;
  lyricsRootEl: HTMLElement | null;
  audioEl: HTMLAudioElement | null;
  onTimeUpdate?: ((position: number, duration: number, playing: boolean) => void) | null;
  onStateChange?: ((state: RendererState) => void) | null;
}

export class NutqRendererController {
  private stageEl: HTMLElement | null;
  private lyricsRootEl: HTMLElement | null;
  private audioEl: HTMLAudioElement | null;
  private onTimeUpdate: ((position: number, duration: number, playing: boolean) => void) | null;
  private onStateChange: ((state: RendererState) => void) | null;

  private lyricsView: LyricsView | null = null;
  private hasAudioFile = false;
  private audioObjectUrl: string | null = null;
  private audioFileName = '';

  private playing = false;
  private position = 0;
  private duration = 0;
  private lastFrameTs = 0;
  private rafId = 0;

  private showPronunciation = true;
  private swapPronunciation = false;
  private lastXml = '';
  private parsedLines: YourLyricsParsedLine[] = [];

  constructor({
    stageEl,
    lyricsRootEl,
    audioEl,
    onTimeUpdate = null,
    onStateChange = null,
  }: RendererControllerOptions) {
    this.stageEl = stageEl;
    this.lyricsRootEl = lyricsRootEl;
    this.audioEl = audioEl;
    this.onTimeUpdate = onTimeUpdate;
    this.onStateChange = onStateChange;

    this._initLyricsView();
    this._bindAudioEvents();
  }

  private _initLyricsView(): void {
    if (!this.lyricsRootEl) return;
    this.lyricsView = new LyricsView(this.lyricsRootEl, (seekSeconds: number) => {
      this.seek(seekSeconds);
    });
  }

  private _bindAudioEvents(): void {
    if (!this.audioEl) return;

    this.audioEl.addEventListener('loadedmetadata', () => {
      if (this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0) {
        this.duration = this.audioEl.duration;
        this._emitState();
      }
    });

    this.audioEl.addEventListener('play', () => {
      this.playing = true;
      this._startLoop();
      this._emitState();
    });

    this.audioEl.addEventListener('pause', () => {
      this.playing = false;
      this._stopLoop();
      this._syncFrame();
      this._emitState();
    });

    this.audioEl.addEventListener('ended', () => {
      this.playing = false;
      this._stopLoop();
      this._emitState();
    });

    this.audioEl.addEventListener('timeupdate', () => {
      if (this.hasAudioFile && this.audioEl) {
        this.position = this.audioEl.currentTime || 0;
        if (this.onTimeUpdate) this.onTimeUpdate(this.position, this.duration, this.playing);
      }
    });
  }

  loadAudioFile(file: File): void {
    if (!file || !this.audioEl) return;
    if (this.audioObjectUrl) {
      URL.revokeObjectURL(this.audioObjectUrl);
    }
    this.audioObjectUrl = URL.createObjectURL(file);
    this.audioFileName = file.name;
    this.hasAudioFile = true;
    this.audioEl.src = this.audioObjectUrl;
    this.audioEl.load();
    this.position = 0;
    this.playing = false;
    this._stopLoop();
    this._emitState();
  }

  clearAudioFile(): void {
    if (this.audioObjectUrl) {
      URL.revokeObjectURL(this.audioObjectUrl);
      this.audioObjectUrl = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl.load();
    }
    this.hasAudioFile = false;
    this.audioFileName = '';
    this.playing = false;
    this.position = 0;
    this._stopLoop();
    this._recomputeFallbackDuration();
    this._syncFrame();
    this._emitState();
  }

  reset(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.currentTime = 0;
    }
    this.playing = false;
    this.position = 0;
    this.duration =
      this.hasAudioFile && this.audioEl && Number.isFinite(this.audioEl.duration)
        ? this.audioEl.duration
        : 0;
    this.lastXml = '';
    this.parsedLines = [];
    this._stopLoop();
    if (this.lyricsView) {
      this.lyricsView.setLyrics([], 0, 0, false);
    }
    this._emitState();
  }

  private _buildAnnotations(): YourLyricsAnnotations {
    const pronunciations: string[] = [];
    const pronunciationWords: unknown[][] = [];
    for (const line of this.parsedLines) {
      if (!line || line.isCredit) continue;
      pronunciations.push(typeof line.ttmlPronunciation === 'string' ? line.ttmlPronunciation : '');
      pronunciationWords.push(Array.isArray(line.ttmlPronunciationWords) ? line.ttmlPronunciationWords : []);
    }
    return {
      pronunciations,
      pronunciationWords,
      hasPronunciation: pronunciations.some(Boolean),
      fromTtmlPronunciation: true,
    };
  }

  loadTTML(xmlString: string): void {
    this.lastXml = xmlString || '';
    if (!this.lyricsView || !this.lastXml.trim()) return;

    try {
      const parsed = parseTtml(this.lastXml);
      this.parsedLines = Array.isArray(parsed) ? parsed : [];
      this._recomputeFallbackDuration();
      this.lyricsView.setLyrics(this.parsedLines, this.position, this.duration, this.playing);
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: false,
        swapPronunciation: this.swapPronunciation,
      });
      this.lyricsView.update(this.position, this.duration, this.playing);
      this._emitState();
    } catch (err) {
      console.warn('[NutqRenderer] Failed to parse TTML for YourLyrics:', err);
    }
  }

  private _recomputeFallbackDuration(): void {
    if (this.hasAudioFile && this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0) {
      this.duration = this.audioEl.duration;
      return;
    }
    let maxEnd = 0;
    for (const line of this.parsedLines) {
      if (typeof line.end === 'number' && Number.isFinite(line.end) && line.end > maxEnd) maxEnd = line.end;
      else if (Number.isFinite(line.time) && line.time + 3 > maxEnd) maxEnd = line.time + 3;
    }
    this.duration = Math.max(maxEnd + 2, 10);
  }

  setShowPronunciation(enabled: boolean): void {
    this.showPronunciation = Boolean(enabled);
    if (!this.showPronunciation) {
      this.swapPronunciation = false;
    }
    if (this.lyricsView) {
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: false,
        swapPronunciation: this.swapPronunciation,
      });
    }
    this._emitState();
  }

  setSwapPronunciation(enabled: boolean): void {
    this.swapPronunciation = Boolean(enabled);
    if (this.swapPronunciation && !this.showPronunciation) {
      this.showPronunciation = true;
    }
    if (this.lyricsView) {
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: false,
        swapPronunciation: this.swapPronunciation,
      });
    }
    this._emitState();
  }

  togglePlay(): void {
    if (this.hasAudioFile && this.audioEl) {
      if (this.audioEl.paused) {
        this.audioEl.play().catch(() => {});
      } else {
        this.audioEl.pause();
      }
      return;
    }

    if (this.parsedLines.length === 0) return;

    this.playing = !this.playing;
    if (this.playing) {
      if (this.position >= this.duration - 0.1) this.position = 0;
      this.lastFrameTs = performance.now();
      this._startLoop();
    } else {
      this._stopLoop();
      this._syncFrame();
    }
    this._emitState();
  }

  seek(seconds: number): void {
    const clamped = Math.max(0, Math.min(this.duration || 0, Number(seconds) || 0));
    this.position = clamped;
    if (this.hasAudioFile && this.audioEl) {
      this.audioEl.currentTime = clamped;
    }
    this._syncFrame();
    this._emitState();
  }

  private _startLoop(): void {
    if (this.rafId) return;
    this.lastFrameTs = performance.now();
    const tick = (now: number): void => {
      if (!this.playing) {
        this.rafId = 0;
        return;
      }
      if (this.hasAudioFile && this.audioEl) {
        this.position = this.audioEl.currentTime || 0;
      } else {
        const dt = Math.min(0.1, (now - this.lastFrameTs) / 1000);
        this.lastFrameTs = now;
        this.position += dt;
        if (this.position >= this.duration) {
          this.position = this.duration;
          this.playing = false;
          this._syncFrame();
          this._emitState();
          this.rafId = 0;
          return;
        }
      }
      this._syncFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private _stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private _syncFrame(): void {
    if (this.lyricsView) {
      this.lyricsView.update(this.position, this.duration, this.playing);
    }
    if (this.onTimeUpdate) {
      this.onTimeUpdate(this.position, this.duration, this.playing);
    }
  }

  private _emitState(): void {
    if (this.onStateChange) {
      this.onStateChange({
        playing: this.playing,
        position: this.position,
        duration: this.duration,
        hasAudioFile: this.hasAudioFile,
        audioFileName: this.audioFileName,
        showPronunciation: this.showPronunciation,
        swapPronunciation: this.swapPronunciation,
      });
    }
  }
}
