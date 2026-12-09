/*
 * LyricsFlow TTML Composer — YourLyrics Renderer & Local Audio Sync Bridge (TypeScript)
 * Connects directly to vendor/yourlyrics (YourLyrics by Nurislam Aibekuly — https://github.com/nurislamaibekuly/yourLyrics/tree/b7a7e20d7f3ce0b37e7d1409d79c51770b6f6308)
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
import { MeshBackdrop } from '../../vendor/yourlyrics/src/renderer/vendor/amlbg/amlbg.js';
import type { RendererState } from '../types.ts';

export interface RendererControllerOptions {
  stageEl: HTMLElement | null;
  lyricsRootEl: HTMLElement | null;
  audioEl: HTMLAudioElement | null;
  onTimeUpdate?: ((position: number, duration: number, playing: boolean) => void) | null;
  onStateChange?: ((state: RendererState) => void) | null;
}

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_LETTER_RE = /[\u0621-\u064A\u0671-\u06D3]/;
const ARABIC_NON_LEFT_JOIN_RE = /[ءاأإآؤدذرزوةى\u0671]/;

/**
 * Inject Zero-Width Joiners (ZWJ \u200D) across adjacent same-word Arabic <span> syllables
 * so YourLyrics / LyricsFlow renders connected cursive Arabic calligraphy while still
 * animating every syllable span independently.
 */
function preserveArabicSyllableJoining(xmlString: string): string {
  if (!xmlString || !/[\u0600-\u06FF]/.test(xmlString)) return xmlString;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlString, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return xmlString;

    const pEls = Array.from(doc.getElementsByTagName('p'));
    for (const p of pEls) {
      const nodes = Array.from(p.childNodes);
      for (let i = 0; i < nodes.length - 1; i++) {
        const cur = nodes[i]!;
        const next = nodes[i + 1]!;
        // Adjacent <span> elements with NO intervening whitespace text node = same word syllables
        if (
          cur.nodeType === 1 &&
          next.nodeType === 1 &&
          (cur as Element).localName === 'span' &&
          (next as Element).localName === 'span'
        ) {
          const leftText = cur.textContent ?? '';
          const rightText = next.textContent ?? '';
          const leftBase = leftText.replace(ARABIC_DIACRITICS_RE, '').trimEnd();
          const rightBase = rightText.replace(ARABIC_DIACRITICS_RE, '').trimStart();
          const lastChar = leftBase.slice(-1);
          const firstChar = rightBase.slice(0, 1);

          if (
            lastChar &&
            firstChar &&
            ARABIC_LETTER_RE.test(lastChar) &&
            ARABIC_LETTER_RE.test(firstChar) &&
            !ARABIC_NON_LEFT_JOIN_RE.test(lastChar)
          ) {
            if (!leftText.endsWith('\u200D')) cur.textContent = `${leftText}\u200D`;
            if (!rightText.startsWith('\u200D')) next.textContent = `\u200D${rightText}`;
          }
        }
      }
    }
    return new XMLSerializer().serializeToString(doc);
  } catch {
    return xmlString;
  }
}

export class LyricsFlowRendererController {
  private stageEl: HTMLElement | null;
  private lyricsRootEl: HTMLElement | null;
  private audioEl: HTMLAudioElement | null;
  private onTimeUpdate: ((position: number, duration: number, playing: boolean) => void) | null;
  private onStateChange: ((state: RendererState) => void) | null;

  private lyricsView: LyricsView | null = null;
  private amlbg: MeshBackdrop | null = null;
  private amlbgCanvas: HTMLCanvasElement | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaSrcNode: MediaElementAudioSourceNode | null = null;
  private dryGain: GainNode | null = null;
  private vocalIsoGain: GainNode | null = null;
  private preservePitch = true;
  private pitchSemitones = 0;
  private vocalIsoEnabled = false;
  private hasAudioFile = false;
  private audioObjectUrl: string | null = null;
  private audioFileName = '';

  private playing = false;
  private position = 0;
  private duration = 0;
  private lastFrameTs = 0;
  private rafId = 0;

  private showPronunciation = true;
  private showTranslation = true;
  private swapPronunciation = false;
  private lastXml = '';
  private parsedLines: YourLyricsParsedLine[] = [];
  private coverImageUrl = '';
  private playbackRate = 1.0;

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

    this._initAmlbg();
    this._initLyricsView();
    this._bindAudioEvents();
  }

  private _initAmlbg(): void {
    if (!this.stageEl || this.amlbg) return;
    try {
      this.stageEl.style.position = 'relative';
      this.stageEl.style.overflow = 'hidden';
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.position = 'absolute';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.pointerEvents = 'none';
      canvas.style.zIndex = '0';
      this.stageEl.insertBefore(canvas, this.stageEl.firstChild);
      if (this.lyricsRootEl) {
        this.lyricsRootEl.style.position = 'relative';
        this.lyricsRootEl.style.zIndex = '1';
      }
      this.amlbgCanvas = canvas;
      this.amlbg = new MeshBackdrop(canvas, { isBehindLyrics: true, seed: 'lyricsflow' });
      this.amlbg.play();
    } catch (err) {
      console.warn('[LyricsFlowRenderer] AMLBG WebGL2 backdrop unavailable:', err);
      this.amlbgCanvas?.remove();
      this.amlbgCanvas = null;
      this.amlbg = null;
    }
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
    const translations: string[] = [];
    for (const line of this.parsedLines) {
      if (!line || line.isCredit) continue;
      pronunciations.push(typeof line.ttmlPronunciation === 'string' ? line.ttmlPronunciation : '');
      pronunciationWords.push(Array.isArray(line.ttmlPronunciationWords) ? line.ttmlPronunciationWords : []);
      const tr = (line as unknown as { ttmlTranslation?: string }).ttmlTranslation;
      translations.push(typeof tr === 'string' ? tr : '');
    }
    return {
      pronunciations,
      pronunciationWords,
      translations,
      hasPronunciation: pronunciations.some(Boolean),
      hasTranslation: translations.some(Boolean),
      fromTtmlPronunciation: true,
    } as YourLyricsAnnotations;
  }

  loadTTML(xmlString: string): void {
    this.lastXml = xmlString || '';
    if (!this.lyricsView || !this.lastXml.trim()) return;

    try {
      const shapedXml = preserveArabicSyllableJoining(this.lastXml);
      const parsed = parseTtml(shapedXml);
      this.parsedLines = Array.isArray(parsed) ? parsed : [];
      this._recomputeFallbackDuration();
      this.lyricsView.setLyrics(this.parsedLines, this.position, this.duration, this.playing);
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: this.showTranslation,
        swapPronunciation: this.swapPronunciation,
      });
      this.lyricsView.update(this.position, this.duration, this.playing);
      this._emitState();
    } catch (err) {
      console.warn('[LyricsFlowRenderer] Failed to parse TTML for YourLyrics:', err);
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

  setShowTranslation(enabled: boolean): void {
    this.showTranslation = Boolean(enabled);
    if (this.lyricsView) {
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: this.showTranslation,
        swapPronunciation: this.swapPronunciation,
      });
    }
    this._emitState();
  }

  setCoverBackdrop(dataUrl: string, seed = 'lyricsflow'): void {
    this.coverImageUrl = dataUrl || '';
    if (this.amlbg) {
      if (this.coverImageUrl) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            this.amlbg?.setCover(img, seed);
          } catch {
            // Fallback to CSS gradient if texture upload fails
          }
        };
        img.src = this.coverImageUrl;
      } else {
        try {
          this.amlbg.setCover(null, seed);
        } catch {
          // Ignore
        }
      }
      return;
    }
    if (!this.stageEl) return;
    if (this.coverImageUrl) {
      this.stageEl.style.backgroundImage = `radial-gradient(circle at 20% 20%, rgba(180,83,9,0.28), transparent 60%), linear-gradient(180deg, rgba(14,14,18,0.72), rgba(10,10,14,0.88)), url("${this.coverImageUrl}")`;
      this.stageEl.style.backgroundSize = 'cover';
      this.stageEl.style.backgroundPosition = 'center';
    } else {
      this.stageEl.style.backgroundImage = '';
    }
  }

  private ensureAudioDspGraph(): void {
    if (!this.audioEl || this.audioCtx || this.mediaSrcNode) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const src = ctx.createMediaElementSource(this.audioEl);
      const dry = ctx.createGain();
      const isoGain = ctx.createGain();

      // Mid-Side Center Vocal Isolator + Formant Presence Filter (180Hz - 4.6kHz)
      const splitter = ctx.createChannelSplitter(2);
      const midSum = ctx.createGain();
      midSum.gain.value = 0.5;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 180;
      const presence = ctx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 2300;
      presence.Q.value = 1.1;
      presence.gain.value = 4.5;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4600;

      src.connect(dry);
      dry.connect(ctx.destination);

      src.connect(splitter);
      splitter.connect(midSum, 0);
      splitter.connect(midSum, 1);
      midSum.connect(hp);
      hp.connect(presence);
      presence.connect(lp);
      lp.connect(isoGain);
      isoGain.connect(ctx.destination);

      dry.gain.value = this.vocalIsoEnabled ? 0 : 1;
      isoGain.gain.value = this.vocalIsoEnabled ? 1.25 : 0;

      this.audioCtx = ctx;
      this.mediaSrcNode = src;
      this.dryGain = dry;
      this.vocalIsoGain = isoGain;
    } catch {
      // Fallback safely if AudioContext or MediaElementAudioSourceNode cannot attach
    }
  }

  private applyAudioPitchAndRate(): void {
    if (!this.audioEl) return;
    const el = this.audioEl as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
      mozPreservesPitch?: boolean;
    };
    const pitchFactor = Math.pow(2, this.pitchSemitones / 12);
    if (this.pitchSemitones === 0) {
      el.preservesPitch = this.preservePitch;
      el.webkitPreservesPitch = this.preservePitch;
      el.mozPreservesPitch = this.preservePitch;
      el.playbackRate = this.playbackRate;
    } else {
      el.preservesPitch = false;
      el.webkitPreservesPitch = false;
      el.mozPreservesPitch = false;
      el.playbackRate = Math.max(0.25, Math.min(2.5, this.playbackRate * pitchFactor));
    }
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = Math.max(0.25, Math.min(2.0, rate));
    this.applyAudioPitchAndRate();
  }

  setPreservePitch(enabled: boolean): void {
    this.preservePitch = Boolean(enabled);
    this.applyAudioPitchAndRate();
  }

  setPitchSemitones(semitones: number): void {
    this.pitchSemitones = Math.max(-6, Math.min(6, Number(semitones) || 0));
    this.applyAudioPitchAndRate();
  }

  setVocalIsolation(enabled: boolean): void {
    this.vocalIsoEnabled = Boolean(enabled);
    this.ensureAudioDspGraph();
    if (this.audioCtx?.state === 'suspended') {
      void this.audioCtx.resume();
    }
    if (this.dryGain && this.vocalIsoGain) {
      this.dryGain.gain.value = this.vocalIsoEnabled ? 0 : 1;
      this.vocalIsoGain.gain.value = this.vocalIsoEnabled ? 1.25 : 0;
    }
  }

  setShowPronunciation(enabled: boolean): void {
    this.showPronunciation = Boolean(enabled);
    if (!this.showPronunciation) {
      this.swapPronunciation = false;
    }
    if (this.lyricsView) {
      this.lyricsView.setAnnotations(this._buildAnnotations(), {
        showPronunciation: this.showPronunciation,
        showTranslation: this.showTranslation,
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
        showTranslation: this.showTranslation,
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

    if (this.duration <= 0) this.duration = 180;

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
        this.position += dt * this.playbackRate;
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
