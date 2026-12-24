import type { RefObject } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code,
  Columns2,
  Eye,
  FolderOpen,
  GitCompareArrows,
  Hash,
  Loader2,
  Minus,
  Plus,
  Replace,
  Save,
  Search,
  WrapText,
  X,
} from 'lucide-react';

import { cx } from '@/core/utils/cx';
import { formatFileSize, type EditorSurfaceMode } from './editorPrefs';
import { languageBadgeDot, type LanguageInfo } from './syntaxHighlight';

export function EditorHeaderBar({
  segments,
  langInfo,
  copiedPath,
  savedFlash,
  truncated,
  mode,
  findOpen,
  gotoOpen,
  wordWrap,
  isDirty,
  saving,
  canSaveAsNode,
  onCopyRelPath,
  onSetMode,
  onToggleFind,
  onToggleGoto,
  onToggleWrap,
  onFontDelta,
  onSaveAsNode,
  onRevealPath,
  onSave,
}: {
  segments: readonly string[];
  langInfo: LanguageInfo;
  copiedPath: boolean;
  savedFlash: boolean;
  truncated: boolean;
  mode: EditorSurfaceMode;
  findOpen: boolean;
  gotoOpen: boolean;
  wordWrap: boolean;
  isDirty: boolean;
  saving: boolean;
  canSaveAsNode: boolean;
  onCopyRelPath: () => void;
  onSetMode: (next: EditorSurfaceMode) => void;
  onToggleFind: () => void;
  onToggleGoto: () => void;
  onToggleWrap: () => void;
  onFontDelta: (delta: number) => void;
  onSaveAsNode?: () => void;
  onRevealPath: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex h-8.5 shrink-0 items-center justify-between gap-2 border-b border-hair bg-base/80 px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={cx('size-2 shrink-0 rounded-full', languageBadgeDot(langInfo.id))} aria-hidden />
        <button
          type="button"
          title="Click to copy relative file path"
          onClick={onCopyRelPath}
          className="flex min-w-0 items-center gap-0.5 truncate rounded-xs px-1 py-0.5 font-mono text-2xs hover:bg-raised"
        >
          {segments.map((seg, i) => (
            <span key={`${seg}-${String(i)}`} className="inline-flex min-w-0 items-center gap-0.5">
              {i > 0 && <ChevronRight size={10} className="shrink-0 text-ink-faint/60" aria-hidden />}
              <span
                className={cx(
                  'truncate',
                  i === segments.length - 1 ? 'font-medium text-ink-hi' : 'text-ink-faint',
                )}
              >
                {seg}
              </span>
            </span>
          ))}
        </button>
        {copiedPath && (
          <span className="shrink-0 rounded-xs bg-raised px-1.5 py-0.5 text-[10px] text-positive">Copied</span>
        )}
        {savedFlash && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-positive/15 px-1.5 py-0.5 text-[10px] text-positive">
            <Check size={10} aria-hidden /> Saved
          </span>
        )}
        {truncated && (
          <span className="shrink-0 rounded-xs bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">
            Read-only (&gt;512 KB)
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <div
          role="tablist"
          aria-label="Editor view mode"
          className="flex items-center rounded-xs border border-hair bg-inset p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'edit'}
            onClick={() => { onSetMode('edit'); }}
            className={cx(
              'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] transition-colors',
              mode === 'edit' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
            )}
          >
            <Code size={10} aria-hidden /> Edit
          </button>
          {langInfo.isMarkdown && (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'split'}
                onClick={() => { onSetMode('split'); }}
                className={cx(
                  'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] transition-colors',
                  mode === 'split' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                )}
              >
                <Columns2 size={10} aria-hidden /> Split
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'preview'}
                onClick={() => { onSetMode('preview'); }}
                className={cx(
                  'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] transition-colors',
                  mode === 'preview' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                )}
              >
                <Eye size={10} aria-hidden /> Preview
              </button>
            </>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'changes'}
            onClick={() => { onSetMode('changes'); }}
            className={cx(
              'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] transition-colors',
              mode === 'changes' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
            )}
          >
            <GitCompareArrows size={10} aria-hidden /> Diff
          </button>
        </div>

        <button
          type="button"
          title="Find & Replace (⌘F)"
          aria-label="Find and replace"
          onClick={onToggleFind}
          className={cx(
            'grid size-6 place-items-center rounded-xs transition-colors',
            findOpen ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
          )}
        >
          <Search size={12} aria-hidden />
        </button>

        <button
          type="button"
          title="Go to line (⌘G)"
          aria-label="Go to line"
          onClick={onToggleGoto}
          className={cx(
            'grid size-6 place-items-center rounded-xs transition-colors',
            gotoOpen ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
          )}
        >
          <Hash size={12} aria-hidden />
        </button>

        <button
          type="button"
          title="Toggle word wrap (Alt+Z)"
          aria-label="Toggle word wrap"
          onClick={onToggleWrap}
          className={cx(
            'grid size-6 place-items-center rounded-xs transition-colors',
            wordWrap ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
          )}
        >
          <WrapText size={12} aria-hidden />
        </button>

        <div className="hidden items-center rounded-xs border border-hair bg-inset sm:flex">
          <button
            type="button"
            title="Decrease editor font size"
            aria-label="Decrease font size"
            onClick={() => { onFontDelta(-1); }}
            className="grid size-5 place-items-center text-ink-faint hover:text-ink-hi"
          >
            <Minus size={10} aria-hidden />
          </button>
          <button
            type="button"
            title="Increase editor font size"
            aria-label="Increase font size"
            onClick={() => { onFontDelta(1); }}
            className="grid size-5 place-items-center text-ink-faint hover:text-ink-hi"
          >
            <Plus size={10} aria-hidden />
          </button>
        </div>

        {canSaveAsNode && onSaveAsNode && (
          <button
            type="button"
            title="Save this file as a Brain Node"
            aria-label="Save file as Brain Node"
            onClick={onSaveAsNode}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-accent"
          >
            <BookmarkPlus size={12} aria-hidden />
          </button>
        )}

        <button
          type="button"
          title="Reveal in Finder"
          aria-label="Reveal in Finder"
          onClick={onRevealPath}
          className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
        >
          <FolderOpen size={12} aria-hidden />
        </button>

        <button
          type="button"
          title="Save file (⌘S)"
          disabled={!isDirty || saving}
          onClick={onSave}
          className={cx(
            'inline-flex h-6 items-center gap-1 rounded-xs px-2 text-2xs font-medium transition-colors',
            isDirty ? 'bg-accent text-void hover:bg-accent/90' : 'text-ink-faint disabled:opacity-45',
          )}
        >
          {saving ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Save size={11} aria-hidden />}
          <span>Save</span>
        </button>
      </div>
    </div>
  );
}

export function EditorGotoBar({
  gotoInputRef,
  gotoDraft,
  lineCount,
  onChange,
  onJump,
  onClose,
}: {
  gotoInputRef: RefObject<HTMLInputElement | null>;
  gotoDraft: string;
  lineCount: number;
  onChange: (value: string) => void;
  onJump: (line: number) => void;
  onClose: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number.parseInt(gotoDraft, 10);
        if (Number.isFinite(n) && n >= 1) onJump(n);
        onClose();
      }}
      className="flex shrink-0 items-center gap-2 border-b border-hair bg-base px-3 py-1.5"
    >
      <Hash size={12} className="shrink-0 text-accent" aria-hidden />
      <input
        ref={gotoInputRef}
        type="number"
        min={1}
        max={lineCount}
        value={gotoDraft}
        onChange={(e) => { onChange(e.target.value); }}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
        placeholder={`Go to line (1–${String(lineCount)})…`}
        className="w-44 bg-transparent font-mono text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
      />
      <span className="text-2xs text-ink-faint">of {String(lineCount)} lines</span>
      <button
        type="submit"
        className="rounded-xs bg-raised px-2 py-0.5 text-2xs text-ink-hi hover:bg-accent hover:text-void"
      >
        Jump
      </button>
      <button
        type="button"
        aria-label="Close go to line"
        onClick={onClose}
        className="ml-auto grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
      >
        <X size={12} aria-hidden />
      </button>
    </form>
  );
}

export function EditorFindBar({
  findInputRef,
  findQuery,
  replaceText,
  replaceOpen,
  caseSensitive,
  matchCount,
  findIndex,
  truncated,
  onQueryChange,
  onReplaceTextChange,
  onToggleReplace,
  onToggleCase,
  onPrev,
  onNext,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: {
  findInputRef: RefObject<HTMLInputElement | null>;
  findQuery: string;
  replaceText: string;
  replaceOpen: boolean;
  caseSensitive: boolean;
  matchCount: number;
  findIndex: number;
  truncated: boolean;
  onQueryChange: (value: string) => void;
  onReplaceTextChange: (value: string) => void;
  onToggleReplace: () => void;
  onToggleCase: () => void;
  onPrev: () => void;
  onNext: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-hair bg-base px-3 py-1.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          title="Toggle replace"
          aria-label="Toggle replace"
          onClick={onToggleReplace}
          className={cx(
            'grid size-5 shrink-0 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi',
            replaceOpen && 'bg-raised text-ink-hi',
          )}
        >
          <Replace size={11} aria-hidden />
        </button>
        <Search size={12} className="shrink-0 text-ink-faint" aria-hidden />
        <input
          ref={findInputRef}
          type="text"
          value={findQuery}
          onChange={(e) => { onQueryChange(e.target.value); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              onClose();
            }
          }}
          placeholder="Find in file…"
          className="min-w-0 flex-1 bg-transparent font-mono text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
        />
        <button
          type="button"
          title="Match case"
          onClick={onToggleCase}
          className={cx(
            'rounded-xs border px-1.5 py-0.5 font-mono text-[10px] transition-colors',
            caseSensitive ? 'border-accent/50 bg-accent/15 text-accent' : 'border-hair text-ink-faint hover:text-ink-hi',
          )}
        >
          Aa
        </button>
        <span className="font-mono text-2xs text-ink-faint tnum">
          {matchCount > 0 ? `${String((findIndex % matchCount) + 1)}/${String(matchCount)}` : '0/0'}
        </span>
        <button
          type="button"
          aria-label="Previous match"
          onClick={onPrev}
          className="grid size-5 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <ChevronUp size={12} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Next match"
          onClick={onNext}
          className="grid size-5 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <ChevronDown size={12} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Close find"
          onClick={onClose}
          className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
        >
          <X size={12} aria-hidden />
        </button>
      </div>
      {replaceOpen && !truncated && (
        <div className="flex items-center gap-1.5 pl-6">
          <input
            type="text"
            value={replaceText}
            onChange={(e) => { onReplaceTextChange(e.target.value); }}
            placeholder="Replace with…"
            className="min-w-0 flex-1 rounded-xs border border-hair bg-inset px-2 py-0.5 font-mono text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
          />
          <button
            type="button"
            disabled={matchCount === 0}
            onClick={onReplaceOne}
            className="rounded-xs border border-hair bg-raised px-2 py-0.5 text-2xs text-ink-hi hover:border-soft disabled:opacity-40"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={matchCount === 0}
            onClick={onReplaceAll}
            className="rounded-xs border border-hair bg-raised px-2 py-0.5 text-2xs text-ink-hi hover:border-soft disabled:opacity-40"
          >
            All ({String(matchCount)})
          </button>
        </div>
      )}
    </div>
  );
}

export function EditorFooterBar({
  cursorLine,
  cursorCol,
  lineCount,
  fileSize,
  langInfo,
}: {
  cursorLine: number;
  cursorCol: number;
  lineCount: number;
  fileSize: number;
  langInfo: LanguageInfo;
}) {
  return (
    <div className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-hair bg-base/65 px-3 font-mono text-[10px] text-ink-faint select-none tnum">
      <div className="flex items-center gap-3">
        <span>Ln {String(cursorLine)}, Col {String(cursorCol)}</span>
        <span>{String(lineCount)} lines</span>
        <span className="hidden sm:inline">{formatFileSize(fileSize)}</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="hidden sm:inline">Spaces: 2</span>
        <span className="hidden sm:inline">UTF-8</span>
        <span>LF</span>
        <span className="inline-flex items-center gap-1 text-ink-lo">
          <span className={cx('size-1.5 rounded-full', languageBadgeDot(langInfo.id))} aria-hidden />
          {langInfo.label}
        </span>
      </div>
    </div>
  );
}
