import { realpathSync, watch, type FSWatcher } from 'node:fs';
import { resolve } from 'node:path';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.DS_Store',
  'dist',
  'dist-electron',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'build',
  'target',
  '.venv',
  '__pycache__',
  '.cache',
  '.turbo',
]);

export function shouldIgnoreWatchPath(filename: string | null | undefined): boolean {
  if (!filename) return false;
  const normalized = filename.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return false;
  const parts = normalized.split('/');
  if (parts.some((seg) => IGNORED_SEGMENTS.has(seg))) return true;
  if (parts[0] === '.git') {
    const second = parts[1] ?? '';
    // Keep HEAD, index, and refs so branch switches & git status updates refresh live,
    // while ignoring noisy internal pack/object/log writes.
    if (second === 'HEAD' || second === 'index' || second === 'refs' || second === 'packed-refs') {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Recursive debounced filesystem watcher for the active IDE workspace folder.
 * Uses macOS native FSEvents via `fs.watch(..., { recursive: true })` so file
 * creations, renames, edits, deletions, and git status changes reflect live in
 * Brain's Folder Explorer without polling.
 */
export class WorkspaceWatcher {
  private readonly onChange: (workspacePath: string) => void;
  private readonly debounceMs: number;
  private currentPath: string | null = null;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(onChange: (workspacePath: string) => void, debounceMs = 220) {
    this.onChange = onChange;
    this.debounceMs = debounceMs;
  }

  watchedPath(): string | null {
    return this.currentPath;
  }

  watch(dirPath: string | null): boolean {
    if (!dirPath) {
      this.close();
      return false;
    }
    let real: string;
    try {
      real = realpathSync(resolve(dirPath));
    } catch {
      this.close();
      return false;
    }
    if (this.currentPath === real && this.watcher) return true;

    this.close();
    const handleEvent = (_eventType: string, filename: string | Buffer | null): void => {
      const name = typeof filename === 'string' ? filename : filename?.toString('utf8') ?? null;
      if (shouldIgnoreWatchPath(name)) return;
      this.schedule(real);
    };

    try {
      this.watcher = watch(real, { recursive: true }, handleEvent);
    } catch {
      try {
        this.watcher = watch(real, handleEvent);
      } catch {
        this.watcher = null;
        this.currentPath = null;
        return false;
      }
    }

    this.currentPath = real;
    this.watcher.on('error', () => {
      // Directory deleted/unmounted or transient OS watcher error: tear down cleanly.
      if (this.currentPath === real) this.close();
    });
    return true;
  }

  close(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close errors.
      }
      this.watcher = null;
    }
    this.currentPath = null;
  }

  private schedule(workspacePath: string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.currentPath === workspacePath) {
        this.onChange(workspacePath);
      }
    }, this.debounceMs);
  }
}
