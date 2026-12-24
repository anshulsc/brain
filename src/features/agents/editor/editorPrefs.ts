export type EditorSurfaceMode = 'edit' | 'split' | 'preview' | 'changes';
export type PreviewWidth = 'compact' | 'reading' | 'wide' | 'full';
export type PreviewTheme = 'auto' | 'light' | 'dark';

export const MD_WIDTH_KEY = 'brain.ide.mdPreviewWidth.v1';
export const MD_THEME_KEY = 'brain.ide.mdPreviewTheme.v1';
export const MD_SPLIT_KEY = 'brain.ide.mdSplitRatio.v1';

export const PREVIEW_WIDTH_OPTIONS: readonly {
  id: PreviewWidth;
  short: string;
  label: string;
  cls: string;
}[] = [
  { id: 'compact', short: 'S', label: 'Narrow (68ch)', cls: 'max-w-[68ch]' },
  { id: 'reading', short: 'M', label: 'Reading (768px)', cls: 'max-w-3xl' },
  { id: 'wide', short: 'L', label: 'Wide (1024px)', cls: 'max-w-5xl' },
  { id: 'full', short: 'Full', label: 'Full width (100%)', cls: 'max-w-none' },
];

export function readStoredWidth(): PreviewWidth {
  try {
    const raw = window.localStorage.getItem(MD_WIDTH_KEY);
    if (raw === 'compact' || raw === 'reading' || raw === 'wide' || raw === 'full') return raw;
  } catch { /* ignore */ }
  return 'wide';
}

export function readStoredTheme(): PreviewTheme {
  try {
    const raw = window.localStorage.getItem(MD_THEME_KEY);
    if (raw === 'auto' || raw === 'light' || raw === 'dark') return raw;
  } catch { /* ignore */ }
  return 'auto';
}

export function readStoredSplitRatio(): number {
  try {
    const raw = Number(window.localStorage.getItem(MD_SPLIT_KEY));
    if (Number.isFinite(raw) && raw >= 20 && raw <= 80) return raw;
  } catch { /* ignore */ }
  return 46;
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${String(bytes)} B`;
}
