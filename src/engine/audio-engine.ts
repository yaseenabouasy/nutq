/*
 * LyricsFlow TTML Composer — Web Audio API Precision PCM Clock, Loop, EQ & Waveform/STFT Engine
 * Eliminates VBR MP3 seek drift via AudioBuffer decoding, supports 0.25x-2.0x speed,
 * A-B loop regions, 300Hz-3.5kHz vocal monitor bandpass EQ, and audition slicing.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

export interface WaveformPeaks {
  peaks: Float32Array;
  rms: Float32Array;
  duration: number;
  sampleRate: number;
}

export interface SpectrogramData {
  bins: number;
  frames: number;
  maxFreqHz: number;
  duration: number;
  magnitudes: Uint8Array; // frames * bins, normalized 0..255
}

export class PrecisionAudioEngine {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private vocalFilterLow: BiquadFilterNode | null = null;
  private vocalFilterHigh: BiquadFilterNode | null = null;

  private playing = false;
  private playbackRate = 1.0;
  private pitchSemitones = 0;
  private offsetSec = 0;
  private startedAtCtx = 0;
  private vocalEqEnabled = false;
  private vocalIsoEnabled = false;
  private latencyOffsetMs = 0;

  private loopStart: number | null = null;
  private loopEnd: number | null = null;
  private auditionEnd: number | null = null;

  // Cached viewport spectrogram ImageData (zero-cost playhead redraws)
  private specCacheKey = '';
  private specCacheImage: ImageData | null = null;

  public onStateChange: (() => void) | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.vocalFilterLow = this.ctx.createBiquadFilter();
      this.vocalFilterLow.type = 'highpass';
      this.vocalFilterLow.frequency.value = 280;
      this.vocalFilterHigh = this.ctx.createBiquadFilter();
      this.vocalFilterHigh.type = 'lowpass';
      this.vocalFilterHigh.frequency.value = 3600;
      this.gainNode.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async loadArrayBuffer(arrayBuffer: ArrayBuffer): Promise<{ duration: number; sampleRate: number }> {
    this.stop();
    const ctx = this.ensureContext();
    this.buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    this.offsetSec = 0;
    this.loopStart = null;
    this.loopEnd = null;
    this.specCacheKey = '';
    this.specCacheImage = null;
    this.onStateChange?.();
    return { duration: this.buffer.duration, sampleRate: this.buffer.sampleRate };
  }

  get hasBuffer(): boolean {
    return this.buffer !== null;
  }

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get rate(): number {
    return this.playbackRate;
  }

  get vocalEq(): boolean {
    return this.vocalEqEnabled;
  }

  get loopRegion(): { start: number | null; end: number | null } {
    return { start: this.loopStart, end: this.loopEnd };
  }

  setLatencyOffsetMs(ms: number): void {
    this.latencyOffsetMs = Math.max(-500, Math.min(500, ms));
  }

  setPitchSemitones(semitones: number): void {
    this.pitchSemitones = Math.max(-12, Math.min(12, semitones));
    if (this.source && 'detune' in this.source) {
      this.source.detune.value = this.pitchSemitones * 100;
    }
  }

  setVocalIsolation(enabled: boolean): void {
    this.vocalIsoEnabled = Boolean(enabled);
    if (this.vocalIsoEnabled) {
      this.vocalEqEnabled = true;
    }
  }

  get pitch(): number {
    return this.pitchSemitones;
  }

  get vocalIsolation(): boolean {
    return this.vocalIsoEnabled;
  }

  getCompensatedTime(): number {
    return Math.max(0, this.getCurrentTime() - this.latencyOffsetMs / 1000);
  }

  getCurrentTime(): number {
    if (!this.buffer) return 0;
    if (!this.playing || !this.ctx) return this.offsetSec;
    const elapsed = (this.ctx.currentTime - this.startedAtCtx) * this.playbackRate;
    let pos = this.offsetSec + elapsed;

    if (this.auditionEnd != null && pos >= this.auditionEnd) {
      this.pause();
      this.offsetSec = this.auditionEnd;
      this.auditionEnd = null;
      return this.offsetSec;
    }

    if (this.loopStart != null && this.loopEnd != null && this.loopEnd > this.loopStart && pos >= this.loopEnd) {
      pos = this.loopStart;
      this.seek(this.loopStart);
    }

    if (pos >= this.buffer.duration) {
      this.pause();
      this.offsetSec = this.buffer.duration;
      return this.buffer.duration;
    }
    return Math.max(0, pos);
  }

  private wireSource(src: AudioBufferSourceNode): void {
    if (!this.gainNode || !this.vocalFilterLow || !this.vocalFilterHigh) return;
    if (this.vocalEqEnabled) {
      src.connect(this.vocalFilterLow);
      this.vocalFilterLow.connect(this.vocalFilterHigh);
      this.vocalFilterHigh.connect(this.gainNode);
    } else {
      src.connect(this.gainNode);
    }
  }

  play(): void {
    if (!this.buffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.stopSourceNode();
    if (this.offsetSec >= this.buffer.duration - 0.02) {
      this.offsetSec = 0;
    }

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.playbackRate;
    if ('detune' in src) {
      src.detune.value = this.pitchSemitones * 100;
    }
    this.wireSource(src);
    src.start(0, this.offsetSec);
    this.source = src;
    this.startedAtCtx = ctx.currentTime;
    this.playing = true;
    this.onStateChange?.();
  }

  pause(): void {
    if (!this.playing) return;
    if (this.ctx) {
      this.offsetSec = Math.min(
        this.duration,
        this.offsetSec + (this.ctx.currentTime - this.startedAtCtx) * this.playbackRate,
      );
    }
    this.stopSourceNode();
    this.playing = false;
    this.auditionEnd = null;
    this.onStateChange?.();
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  stop(): void {
    this.stopSourceNode();
    this.playing = false;
    this.offsetSec = 0;
    this.auditionEnd = null;
    this.onStateChange?.();
  }

  seek(sec: number): void {
    const clamped = Math.max(0, Math.min(this.duration, sec));
    this.offsetSec = clamped;
    this.auditionEnd = null;
    if (this.playing) {
      this.play();
    } else {
      this.onStateChange?.();
    }
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(2.0, rate));
    if (this.playing) {
      this.offsetSec = this.getCurrentTime();
      this.playbackRate = clamped;
      this.play();
    } else {
      this.playbackRate = clamped;
      this.onStateChange?.();
    }
  }

  setVocalEq(enabled: boolean): void {
    this.vocalEqEnabled = enabled;
    if (this.playing) {
      this.offsetSec = this.getCurrentTime();
      this.play();
    } else {
      this.onStateChange?.();
    }
  }

  setLoopRegion(start: number | null, end: number | null): void {
    this.loopStart = start;
    this.loopEnd = end;
    this.onStateChange?.();
  }

  auditionSlice(startSec: number, endSec: number): void {
    if (!this.buffer || endSec <= startSec) return;
    this.offsetSec = Math.max(0, startSec);
    this.auditionEnd = Math.min(this.buffer.duration, endSec);
    this.play();
  }

  private stopSourceNode(): void {
    if (this.source) {
      try {
        this.source.stop();
        this.source.disconnect();
      } catch {
        // Already stopped
      }
      this.source = null;
    }
  }

  /**
   * Compute multi-resolution peak & RMS waveform envelopes for the DAW timeline.
   */
  computeWaveformPeaks(buckets = 2400): WaveformPeaks | null {
    if (!this.buffer) return null;
    const ch0 = this.buffer.getChannelData(0);
    const ch1 = this.buffer.numberOfChannels > 1 ? this.buffer.getChannelData(1) : null;
    const len = ch0.length;
    const block = Math.max(1, Math.floor(len / buckets));
    const count = Math.ceil(len / block);
    const peaks = new Float32Array(count);
    const rms = new Float32Array(count);

    for (let b = 0; b < count; b++) {
      const start = b * block;
      const end = Math.min(len, start + block);
      let maxVal = 0;
      let sumSq = 0;
      for (let i = start; i < end; i++) {
        const s = ch1 ? (ch0[i]! + ch1[i]!) * 0.5 : ch0[i]!;
        const abs = Math.abs(s);
        if (abs > maxVal) maxVal = abs;
        sumSq += s * s;
      }
      peaks[b] = maxVal;
      rms[b] = Math.sqrt(sumSq / Math.max(1, end - start));
    }

    return {
      peaks,
      rms,
      duration: this.buffer.duration,
      sampleRate: this.buffer.sampleRate,
    };
  }

  /**
   * Compute a fast vocal-band STFT spectrogram (80Hz..5000Hz) for timeline rendering.
   */
  computeSpectrogram(frames = 480, bins = 48): SpectrogramData | null {
    if (!this.buffer) return null;
    const ch = this.buffer.getChannelData(0);
    const sr = this.buffer.sampleRate;
    const fftSize = 256;
    const hop = Math.max(1, Math.floor((ch.length - fftSize) / Math.max(1, frames)));
    const magnitudes = new Uint8Array(frames * bins);
    const maxFreqHz = Math.min(5000, sr / 2);

    // Precompute Hann window
    const win = new Float32Array(fftSize);
    for (let n = 0; n < fftSize; n++) {
      win[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (fftSize - 1)));
    }

    for (let f = 0; f < frames; f++) {
      const start = Math.min(ch.length - fftSize, f * hop);
      if (start < 0) break;
      for (let b = 0; b < bins; b++) {
        // Log-spaced vocal frequency per bin (80Hz -> maxFreqHz)
        const freq = 80 * Math.pow(maxFreqHz / 80, b / Math.max(1, bins - 1));
        const omega = (2 * Math.PI * freq) / sr;
        const coeff = 2 * Math.cos(omega);
        let q1 = 0;
        let q2 = 0;
        // Goertzel algorithm for fast exact vocal-band energy
        for (let n = 0; n < fftSize; n++) {
          const q0 = coeff * q1 - q2 + ch[start + n]! * win[n]!;
          q2 = q1;
          q1 = q0;
        }
        const power = Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff)) / fftSize;
        const db = 20 * Math.log10(power + 1e-6);
        const norm = Math.max(0, Math.min(255, Math.round(((db + 72) / 56) * 255)));
        magnitudes[f * bins + b] = norm;
      }
    }

    return {
      bins,
      frames,
      maxFreqHz,
      duration: this.buffer.duration,
      magnitudes,
    };
  }

  /**
   * High-resolution Radix-2 1024-point FFT spectrogram renderer matching AMLL / TTML Tool quality.
   * Renders directly into a pixel-exact ImageData buffer with Mel-log frequency mapping
   * and perceptual Inferno / Silver / Viridis 256-step LUTs, cached per viewport.
   */
  renderSpectrogramViewport(
    startSec: number,
    endSec: number,
    width: number,
    height: number,
    palette: 'magma' | 'silver' | 'viridis' = 'magma',
    gain = 1.35,
  ): ImageData | null {
    if (!this.buffer || width <= 0 || height <= 0 || endSec <= startSec) return null;

    const key = `${startSec.toFixed(3)}|${endSec.toFixed(3)}|${width}|${height}|${palette}|${gain.toFixed(2)}`;
    if (this.specCacheKey === key && this.specCacheImage) {
      return this.specCacheImage;
    }

    const ch0 = this.buffer.getChannelData(0);
    const ch1 = this.buffer.numberOfChannels > 1 ? this.buffer.getChannelData(1) : null;
    const sr = this.buffer.sampleRate;
    const totalSamples = ch0.length;

    const fftSize = 1024;
    const halfBins = fftSize >> 1;
    const lut = getSpectrogramPaletteLut(palette);
    const win = getHannWindow(fftSize);

    // Precompute vertical y -> fractional FFT bin using logarithmic vocal scale (60 Hz -> 10 kHz)
    const minFreq = 60;
    const maxFreq = Math.min(10000, sr * 0.48);
    const logRatio = Math.log(maxFreq / minFreq);
    const binForY = new Float32Array(height);
    for (let y = 0; y < height; y++) {
      const normY = 1 - y / Math.max(1, height - 1); // bottom = low freq, top = high freq
      const freq = minFreq * Math.exp(normY * logRatio);
      binForY[y] = Math.max(1, Math.min(halfBins - 2, (freq * fftSize) / sr));
    }

    const img = new ImageData(width, height);
    const pixels = img.data;
    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const magDb = new Float32Array(halfBins);

    // Render every 2 horizontal pixels (sharp & ~2x faster, zero visible blockiness)
    const colStep = width > 700 ? 2 : 1;
    const dbFloor = -82;
    const dbRange = 64;
    const gainDb = 20 * Math.log10(Math.max(0.25, gain));

    for (let x = 0; x < width; x += colStep) {
      const t = startSec + ((x + 0.5) / width) * (endSec - startSec);
      const center = Math.floor(t * sr);
      const startSample = center - (fftSize >> 1);

      if (startSample < -fftSize || startSample >= totalSamples) {
        // Out of track bounds -> deep obsidian background
        for (let y = 0; y < height; y++) {
          for (let dx = 0; dx < colStep && x + dx < width; dx++) {
            const p = (y * width + (x + dx)) * 4;
            pixels[p] = 10;
            pixels[p + 1] = 10;
            pixels[p + 2] = 13;
            pixels[p + 3] = 255;
          }
        }
        continue;
      }

      for (let i = 0; i < fftSize; i++) {
        const idx = startSample + i;
        if (idx >= 0 && idx < totalSamples) {
          const s = ch1 ? (ch0[idx]! + ch1[idx]!) * 0.5 : ch0[idx]!;
          re[i] = s * win[i]!;
        } else {
          re[i] = 0;
        }
        im[i] = 0;
      }

      radix2FftInPlace(re, im);

      const invNorm = 2 / fftSize;
      for (let b = 0; b < halfBins; b++) {
        const r = re[b]!;
        const m = im[b]!;
        const amp = Math.sqrt(r * r + m * m) * invNorm;
        magDb[b] = 20 * Math.log10(amp + 1e-7) + gainDb;
      }

      for (let y = 0; y < height; y++) {
        const fb = binForY[y]!;
        const b0 = fb | 0;
        const frac = fb - b0;
        const db = magDb[b0]! * (1 - frac) + magDb[b0 + 1]! * frac;
        const norm = Math.max(0, Math.min(1, (db - dbFloor) / dbRange));
        const lutIdx = Math.min(255, Math.round(norm * 255)) * 4;
        const r = lut[lutIdx]!;
        const g = lut[lutIdx + 1]!;
        const b = lut[lutIdx + 2]!;
        for (let dx = 0; dx < colStep && x + dx < width; dx++) {
          const p = (y * width + (x + dx)) * 4;
          pixels[p] = r;
          pixels[p + 1] = g;
          pixels[p + 2] = b;
          pixels[p + 3] = 255;
        }
      }
    }

    this.specCacheKey = key;
    this.specCacheImage = img;
    return img;
  }
}

/* -------------------------------------------------------------------
 * Fast Radix-2 Cooley-Tukey FFT + Perceptual Spectrogram Palettes
 * ------------------------------------------------------------------- */
const hannCache = new Map<number, Float32Array>();
function getHannWindow(size: number): Float32Array {
  let w = hannCache.get(size);
  if (!w) {
    w = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }
    hannCache.set(size, w);
  }
  return w;
}

function radix2FftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  // Butterfly stages
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let j = 0; j < half; j++) {
        const uR = re[i + j]!;
        const uI = im[i + j]!;
        const vR = re[i + j + half]! * wr - im[i + j + half]! * wi;
        const vI = re[i + j + half]! * wi + im[i + j + half]! * wr;
        re[i + j] = uR + vR;
        im[i + j] = uI + vI;
        re[i + j + half] = uR - vR;
        im[i + j + half] = uI - vI;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

const INFERNO_STOPS = [
  0x000004, 0x1b0c41, 0x4a0c6b, 0x781c6d, 0xa52c60, 0xcf4446, 0xed6925, 0xfb9b06, 0xf7d13d,
  0xfcffa4,
];
const VIRIDIS_STOPS = [
  0x0a0a12, 0x2c115f, 0x3b528b, 0x2c728e, 0x21918c, 0x28ae80, 0x5ec962, 0xaadc32, 0xfde725,
];
const SILVER_STOPS = [0x09090b, 0x18181b, 0x3f3f46, 0x71717a, 0xa1a1aa, 0xd4d4d8, 0xfafafa];

const paletteLutCache = new Map<string, Uint8Array>();
function getSpectrogramPaletteLut(palette: 'magma' | 'silver' | 'viridis'): Uint8Array {
  const existing = paletteLutCache.get(palette);
  if (existing) return existing;
  const stops =
    palette === 'silver' ? SILVER_STOPS : palette === 'viridis' ? VIRIDIS_STOPS : INFERNO_STOPS;
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const pos = (i / 255) * (stops.length - 1);
    const idx = Math.min(Math.floor(pos), stops.length - 2);
    const t = pos - idx;
    const a = stops[idx]!;
    const b = stops[idx + 1]!;
    const r = Math.round(((a >> 16) & 0xff) * (1 - t) + ((b >> 16) & 0xff) * t);
    const g = Math.round(((a >> 8) & 0xff) * (1 - t) + ((b >> 8) & 0xff) * t);
    const bl = Math.round((a & 0xff) * (1 - t) + (b & 0xff) * t);
    lut[i * 4] = r;
    lut[i * 4 + 1] = g;
    lut[i * 4 + 2] = bl;
    lut[i * 4 + 3] = 255;
  }
  paletteLutCache.set(palette, lut);
  return lut;
}
