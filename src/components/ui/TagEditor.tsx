import { useMemo, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { cx } from '@/core/utils/cx';

export interface TagEditorProps {
  tags: readonly string[];
  onChange: (nextTags: string[]) => void;
  placeholder?: string;
  className?: string;
}

/**
 * Interactive Tag Editor:
 * - Render tags as interactive chips with one-click removal
 * - Fast inline input adding tags on Enter / Comma
 * - Autocompletion from existing tags in the system
 */
export function TagEditor({
  tags,
  onChange,
  placeholder = 'Add tag (press Enter or comma)...',
  className,
}: TagEditorProps) {
  const nodes = useNodes();
  const [input, setInput] = useState('');
  const [openSuggest, setOpenSuggest] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Collect all unique tags across the database
  const allKnownTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes.data) {
      for (const t of n.tags) {
        if (t) set.add(t.toLowerCase());
      }
    }
    return Array.from(set).sort();
  }, [nodes.data]);

  // Filter suggestions matching current input and not already present
  const suggestions = useMemo(() => {
    const needle = input.trim().toLowerCase();
    const currentSet = new Set(tags.map((t) => t.toLowerCase()));
    if (!needle) {
      return allKnownTags.filter((t) => !currentSet.has(t)).slice(0, 8);
    }
    return allKnownTags
      .filter((t) => t.includes(needle) && !currentSet.has(t))
      .slice(0, 8);
  }, [input, tags, allKnownTags]);

  const addTag = (raw: string) => {
    const clean = raw.trim().toLowerCase().replace(/^#/, '');
    if (!clean) return;
    if (tags.some((t) => t.toLowerCase() === clean)) {
      setInput('');
      return;
    }
    onChange([...tags, clean]);
    setInput('');
    setOpenSuggest(false);
  };

  const removeTag = (indexToRemove: number) => {
    onChange(tags.filter((_, i) => i !== indexToRemove));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (openSuggest && suggestions.length > 0 && cursor >= 0 && suggestions[cursor]) {
        addTag(suggestions[cursor]);
      } else if (input.trim()) {
        addTag(input);
      }
    } else if (e.key === 'Backspace' && !input && tags.length > 0) {
      e.preventDefault();
      removeTag(tags.length - 1);
    } else if (e.key === 'ArrowDown' && openSuggest) {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp' && openSuggest) {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === 'Escape') {
      setOpenSuggest(false);
    }
  };

  return (
    <div className={cx('relative flex flex-col gap-2', className)}>
      <div
        className={cx(
          'flex flex-wrap items-center gap-1.5 min-h-9 px-2.5 py-1.5 rounded-xs',
          'bg-inset border border-hair focus-within:border-soft focus-within:ring-1 focus-within:ring-accent/40',
          'transition-all duration-(--duration-micro)',
        )}
        onClick={() => {
          inputRef.current?.focus();
        }}
      >
        {tags.map((tag, i) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 h-5 px-1.5 rounded-xs bg-raised border border-hair text-2xs text-ink-hi font-mono"
          >
            #{tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              onClick={(e) => {
                e.stopPropagation();
                removeTag(i);
              }}
              // A 10px cross in a 20px chip: the ring around it is the target (2.5.8).
              className="hit-target [--hit-slop:7px] text-ink-faint hover:text-negative transition-colors duration-(--duration-micro)"
            >
              <X size={10} strokeWidth={2} />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          type="text"
          value={input}
          aria-label="Add a tag"
          placeholder={tags.length === 0 ? placeholder : 'Add tag...'}
          onFocus={() => {
            setOpenSuggest(true);
            setCursor(0);
          }}
          onBlur={() => {
            // Delay closing slightly to allow clicking suggestion
            setTimeout(() => {
              setOpenSuggest(false);
            }, 180);
          }}
          onChange={(e) => {
            const val = e.target.value;
            if (val.includes(',')) {
              const parts = val.split(',');
              for (const part of parts) {
                if (part.trim()) addTag(part);
              }
              setInput('');
            } else {
              setInput(val);
              setOpenSuggest(true);
              setCursor(0);
            }
          }}
          onKeyDown={onKeyDown}
          className="grow min-w-[12ch] bg-transparent text-xs text-ink-hi placeholder:text-ink-faint outline-none font-mono"
        />
      </div>

      {/* Autocomplete Suggestions dropdown */}
      {openSuggest && suggestions.length > 0 && (
        <ul className="glass absolute left-0 top-full z-20 w-full mt-1 max-h-40 overflow-y-auto rounded-xs bg-raised border border-hair shadow-overlay py-1">
          {suggestions.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  addTag(s);
                }}
                className={cx(
                  'w-full flex items-center justify-between px-3 py-1.5 text-left text-xs font-mono',
                  i === cursor ? 'bg-soft text-ink-hi' : 'text-ink-lo hover:bg-soft hover:text-ink-hi',
                )}
              >
                <span>#{s}</span>
                <span className="text-[10px] text-ink-faint flex items-center gap-0.5">
                  <Plus size={10} strokeWidth={1.5} />
                  add
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
