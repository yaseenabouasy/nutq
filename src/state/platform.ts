/*
 * LyricsFlow TTML Composer — Platform File & Runtime Abstraction
 * Ready for Web (GitHub Pages), File System Access API, and optional Tauri v2 Desktop.
 * Copyright (C) 2026 Yaseen Abou'asy — AGPL-3.0
 */

export interface SaveFileResult {
  saved: boolean;
  fileName: string;
  mode: 'fs-access' | 'download' | 'tauri';
}

interface FileSystemWritable {
  write(data: string | Blob): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemHandleLike {
  name: string;
  createWritable(): Promise<FileSystemWritable>;
}

let activeFileHandle: FileSystemHandleLike | null = null;

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export function supportsFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && 'showSaveFilePicker' in window;
}

export function clearActiveFileHandle(): void {
  activeFileHandle = null;
}

export function getActiveFileName(): string | null {
  return activeFileHandle?.name ?? null;
}

/**
 * Save text directly to the active File System Access handle (Ctrl+S),
 * falling back to Save Picker or browser download.
 */
export async function saveTextFile(
  content: string,
  suggestedName: string,
  mimeType = 'application/xml;charset=utf-8',
  promptPicker = false,
): Promise<SaveFileResult> {
  if (typeof window === 'undefined') {
    return { saved: false, fileName: suggestedName, mode: 'download' };
  }

  try {
    if (activeFileHandle && !promptPicker) {
      const writable = await activeFileHandle.createWritable();
      await writable.write(content);
      await writable.close();
      return { saved: true, fileName: activeFileHandle.name, mode: 'fs-access' };
    }

    if (promptPicker && supportsFileSystemAccess()) {
      const picker = (
        window as unknown as {
          showSaveFilePicker: (opts: unknown) => Promise<FileSystemHandleLike>;
        }
      ).showSaveFilePicker;
      const ext = suggestedName.includes('.')
        ? `.${suggestedName.split('.').pop()}`
        : '.ttml';
      const handle = await picker({
        suggestedName,
        types: [
          {
            description: 'Lyrics / TTML File',
            accept: { [mimeType.split(';')[0] || 'text/plain']: [ext] },
          },
        ],
      });
      activeFileHandle = handle;
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return { saved: true, fileName: handle.name, mode: 'fs-access' };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { saved: false, fileName: suggestedName, mode: 'fs-access' };
    }
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true, fileName: suggestedName, mode: 'download' };
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return '';
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
