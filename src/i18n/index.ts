/*
 * LyricsFlow TTML Composer — UI Internationalization (en, ar, ja, ko, zh)
 * Supports RTL studio chrome for Arabic ('ar') while preserving monospace/code directions.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

export type UiLocaleId = 'en' | 'ar' | 'ja' | 'ko' | 'zh';

export interface UiLocaleStrings {
  label: string;
  nativeLabel: string;
  dir: 'ltr' | 'rtl';
  menuFile: string;
  menuEdit: string;
  menuTool: string;
  tabEdit: string;
  tabTime: string;
  tabTimeline: string;
  tabPreview: string;
  splitPreview: string;
  heroSubtitle: string;
  openInComposer: string;
  loadExample: string;
}

export const UI_LOCALES: Record<UiLocaleId, UiLocaleStrings> = {
  en: {
    label: 'English',
    nativeLabel: 'English',
    dir: 'ltr',
    menuFile: 'File',
    menuEdit: 'Edit',
    menuTool: 'Tool',
    tabEdit: 'Edit',
    tabTime: 'Time',
    tabTimeline: 'Timeline',
    tabPreview: 'Preview',
    splitPreview: 'Split Preview',
    heroSubtitle: 'Word-synced TTML authoring, Arabic & multi-language syllables, timeline & spectrogram editing, and live preview.',
    openInComposer: 'Open in Composer',
    loadExample: 'Load example TTML',
  },
  ar: {
    label: 'Arabic (RTL UI)',
    nativeLabel: 'العربية',
    dir: 'rtl',
    menuFile: 'ملف',
    menuEdit: 'تحرير',
    menuTool: 'أدوات',
    tabEdit: 'تعديل',
    tabTime: 'توقيت',
    tabTimeline: 'الخط الزمني',
    tabPreview: 'معاينة',
    splitPreview: 'معاينة جانبية',
    heroSubtitle: 'تأليف ملفات TTML متزامنة بالكلمة والمقطع، نقحرة عربية ومتعددة اللغات، ومحلل طيفي مباشر.',
    openInComposer: 'فتح في المحرر',
    loadExample: 'تحميل مثال TTML',
  },
  ja: {
    label: 'Japanese',
    nativeLabel: '日本語',
    dir: 'ltr',
    menuFile: 'ファイル',
    menuEdit: '編集',
    menuTool: 'ツール',
    tabEdit: '編集',
    tabTime: '同期',
    tabTimeline: 'タイムライン',
    tabPreview: 'プレビュー',
    splitPreview: '分割プレビュー',
    heroSubtitle: '単語・音節同期TTML作成、多言語ローマ字・フリガナ変換、タイムライン編集、ライブプレビュー。',
    openInComposer: 'エディタで開く',
    loadExample: 'サンプルTTMLを読み込む',
  },
  ko: {
    label: 'Korean',
    nativeLabel: '한국어',
    dir: 'ltr',
    menuFile: '파일',
    menuEdit: '편집',
    menuTool: '도구',
    tabEdit: '편집',
    tabTime: '싱크',
    tabTimeline: '타임라인',
    tabPreview: '미리보기',
    splitPreview: '분할 미리보기',
    heroSubtitle: '단어 및 음절 동기화 TTML 제작, 다국어 발음 표기, 타임라인 편집 및 실시간 미리보기.',
    openInComposer: '컴포저에서 열기',
    loadExample: '샘플 TTML 불러오기',
  },
  zh: {
    label: 'Chinese',
    nativeLabel: '简体中文',
    dir: 'ltr',
    menuFile: '文件',
    menuEdit: '编辑',
    menuTool: '工具',
    tabEdit: '编辑',
    tabTime: '打轴',
    tabTimeline: '时间轴',
    tabPreview: '预览',
    splitPreview: '分屏预览',
    heroSubtitle: '逐字逐音节 TTML 歌词制作、多语言音译注音、音轨频谱编辑与实时歌词预览。',
    openInComposer: '在编辑器中打开',
    loadExample: '加载示例 TTML',
  },
};

const LS_UI_LOCALE = 'lyricsflow_ui_lang_v1';

export function loadUiLocale(): UiLocaleId {
  try {
    const raw = localStorage.getItem(LS_UI_LOCALE);
    if (raw && Object.prototype.hasOwnProperty.call(UI_LOCALES, raw)) {
      return raw as UiLocaleId;
    }
  } catch {
    // Ignore storage access errors in SSR/Node tests
  }
  return 'en';
}

export function saveUiLocale(locale: UiLocaleId): void {
  try {
    localStorage.setItem(LS_UI_LOCALE, locale);
  } catch {
    // Ignore
  }
}

export function getUiStrings(locale: UiLocaleId): UiLocaleStrings {
  return Object.prototype.hasOwnProperty.call(UI_LOCALES, locale)
    ? UI_LOCALES[locale]
    : UI_LOCALES.en;
}

export function applyUiLocaleToDocument(locale: UiLocaleId): void {
  if (typeof document === 'undefined') return;
  const s = getUiStrings(locale);
  document.documentElement.lang = locale;
  document.documentElement.dir = s.dir;

  const setText = (id: string, txt: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setText('btnMenuFile', s.menuFile);
  setText('btnMenuEdit', s.menuEdit);
  setText('btnMenuTool', s.menuTool);
  setText('btnSplitPreview', s.splitPreview);
  setText('btnParsePaste', s.openInComposer);
  setText('btnLoadSample', s.loadExample);

  const tabMap: Record<string, string> = {
    edit: s.tabEdit,
    sync: s.tabTime,
    timeline: s.tabTimeline,
    renderer: s.tabPreview,
  };
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
    const k = btn.dataset.tab || '';
    if (Object.prototype.hasOwnProperty.call(tabMap, k)) {
      btn.textContent = tabMap[k]!;
    }
  });
}
