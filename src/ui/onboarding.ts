/*
 * LyricsFlow TTML Composer — 60-Second Interactive Onboarding Tour
 * Strict Zero-innerHTML DOM construction.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

const LS_ONBOARDING_DONE = 'lyricsflow_onboarding_done_v1';

interface TourStep {
  badge: string;
  title: string;
  body: string;
  tips: string[];
}

const TOUR_STEPS: TourStep[] = [
  {
    badge: '1 / 4 · Import & Audio',
    title: 'Bring Lyrics & Audio Together',
    body: 'Drop a .ttml, .lrc, .srt, .qrc, or audio file anywhere, search Genius/LRCLIB, or paste an Apple Music / Spotify link to autofill metadata and pull AAC audio.',
    tips: [
      'Audio popover supports Pitch-Preserving Time-Stretch (0.5×–1.5×), Semitone Pitch Shift, and Mid-Side Vocal Isolation.',
      'Your work autosaves locally and warns you natively before closing unsaved edits.',
    ],
  },
  {
    badge: '2 / 4 · Edit & Transliterate',
    title: 'Word Tiles, Arabic Syllables & Rules',
    body: 'Inspect any word or line from the top ribbon. Double-click a word for the Syllable Splitter, click space-pills to insert words, or open Romanize for Arabic dialect & Nahw controls.',
    tips: [
      'Click Auto-Syl to syllabify the entire TTML in one step (preserves Arabic letter joining inside YourLyrics).',
      'Right-click any line in Edit for Snap to Playhead, Duet/BG roles, sections, and line actions.',
    ],
  },
  {
    badge: '3 / 4 · Precision Time Sync',
    title: 'Sync Directly in the Time Grid with F · G · H',
    body: 'Play your audio and time words directly in the Time grid without leaving context (or enable Teleprompter in the ribbon whenever you prefer close-up focus).',
    tips: [
      'F marks the start of the active word.',
      'G ends the current word AND immediately starts the next word.',
      'H ends the current word for a pause/breath without starting the next word yet.',
    ],
  },
  {
    badge: '4 / 4 · Split Preview & QA Export',
    title: 'Live Split Preview & Strict QA Linters',
    body: 'Toggle Split Preview in the header to watch YourLyrics (amlbg) react live while editing. Run the QA Validator (Ctrl+Shift+V) against Apple Music, AMLL, or Arabic Hygiene rules.',
    tips: [
      'Export to Pure Apple Music TTML, AMLL, LyricsFlow Rich (xmlns:lf), LRC, SRT, VTT, ASS, or JSON.',
      'Switch UI Language (English / العربية RTL / 日本語 / 한국어 / 中文) anytime in Settings.',
    ],
  },
];

export function hasCompletedOnboarding(): boolean {
  try {
    return localStorage.getItem(LS_ONBOARDING_DONE) === '1';
  } catch {
    return true;
  }
}

export function markOnboardingDone(): void {
  try {
    localStorage.setItem(LS_ONBOARDING_DONE, '1');
  } catch {
    // Ignore
  }
}

export function openOnboardingTour(onFinish?: () => void): void {
  let stepIdx = 0;

  const overlay = document.createElement('div');
  overlay.className =
    'fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/55 dark:bg-black/75 backdrop-blur-sm';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'LyricsFlow Walkthrough');

  const panel = document.createElement('div');
  panel.className = 'studio-dialog-panel w-full max-w-lg rounded-2xl p-6 space-y-4';

  const close = () => {
    markOnboardingDone();
    overlay.remove();
    onFinish?.();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  const renderStep = (): void => {
    panel.replaceChildren();
    const step = TOUR_STEPS[stepIdx]!;

    const head = document.createElement('div');
    head.className = 'flex items-center justify-between gap-2';
    const badge = document.createElement('span');
    badge.className = 'studio-badge px-2 py-0.5 rounded-full text-[11px] font-mono';
    badge.textContent = step.badge;

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'studio-btn-ghost px-2 py-1 rounded-md text-xs';
    skipBtn.textContent = 'Skip tour';
    skipBtn.addEventListener('click', close);
    head.append(badge, skipBtn);

    const title = document.createElement('h2');
    title.className = 'text-base font-semibold text-zinc-900 dark:text-zinc-100';
    title.textContent = step.title;

    const desc = document.createElement('p');
    desc.className = 'text-xs leading-relaxed text-zinc-600 dark:text-zinc-300';
    desc.textContent = step.body;

    const ul = document.createElement('ul');
    ul.className = 'space-y-1.5 rounded-xl bg-zinc-100/70 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800 p-3';
    for (const tip of step.tips) {
      const li = document.createElement('li');
      li.className = 'text-[11px] text-zinc-700 dark:text-zinc-300 flex items-start gap-2';
      const dot = document.createElement('span');
      dot.className = 'text-amber-500 font-bold';
      dot.textContent = '•';
      const txt = document.createElement('span');
      txt.textContent = tip;
      li.append(dot, txt);
      ul.appendChild(li);
    }

    const foot = document.createElement('div');
    foot.className = 'flex items-center justify-between pt-2';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'studio-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40';
    backBtn.textContent = '← Back';
    backBtn.disabled = stepIdx === 0;
    backBtn.addEventListener('click', () => {
      if (stepIdx > 0) {
        stepIdx--;
        renderStep();
      }
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'studio-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold';
    nextBtn.textContent = stepIdx === TOUR_STEPS.length - 1 ? 'Start Composing' : 'Next →';
    nextBtn.addEventListener('click', () => {
      if (stepIdx < TOUR_STEPS.length - 1) {
        stepIdx++;
        renderStep();
      } else {
        close();
      }
    });

    foot.append(backBtn, nextBtn);
    panel.append(head, title, desc, ul, foot);
  };

  renderStep();
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}
