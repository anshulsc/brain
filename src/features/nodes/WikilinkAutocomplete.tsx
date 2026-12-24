import {
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from 'react';

import { Textarea } from '@/components/ui/Field';
import {
  completeWikilink,
  filterWikilinkTargets,
  findWikilinkTrigger,
  type WikilinkTrigger,
} from '@/core/domain/wikilinks';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

interface WikilinkTextareaProps
  extends Omit<ComponentPropsWithoutRef<'textarea'>, 'value' | 'onChange'> {
  value: string;
  nodes: readonly BrainNode[];
  onChange: (value: string) => void;
  autoGrow?: boolean;
}

export function WikilinkTextarea({
  value,
  nodes,
  onChange,
  onKeyDown,
  onSelect,
  onBlur,
  className,
  id,
  ...rest
}: WikilinkTextareaProps) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const listId = `${inputId}-wikilinks`;
  const [trigger, setTrigger] = useState<WikilinkTrigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const suggestions = useMemo(
    () => (trigger ? filterWikilinkTargets(nodes, trigger.query) : []),
    [nodes, trigger],
  );
  const selectedIndex = Math.min(activeIndex, Math.max(0, suggestions.length - 1));
  const open = trigger !== null && suggestions.length > 0;

  const trackCursor = (element: HTMLTextAreaElement) => {
    setTrigger(findWikilinkTrigger(value, element.selectionStart));
    setActiveIndex(0);
  };

  const insert = (title: string) => {
    if (!trigger) return;
    const completed = completeWikilink(value, trigger.end, title);
    if (!completed) return;
    onChange(completed.markdown);
    setTrigger(null);
    setActiveIndex(0);
    window.requestAnimationFrame(() => {
      editorRef.current?.focus();
      editorRef.current?.setSelectionRange(completed.cursor, completed.cursor);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !open) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((selectedIndex + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((selectedIndex - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      const target = suggestions[selectedIndex];
      if (target) {
        event.preventDefault();
        insert(target.title);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setTrigger(null);
    }
  };

  return (
    <div className="relative">
      <Textarea
        {...rest}
        id={inputId}
        ref={editorRef}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && suggestions[selectedIndex]
            ? `${listId}-${suggestions[selectedIndex].id}`
            : undefined
        }
        value={value}
        className={className}
        onChange={(event) => {
          onChange(event.target.value);
          setTrigger(findWikilinkTrigger(event.target.value, event.target.selectionStart));
          setActiveIndex(0);
        }}
        onKeyDown={handleKeyDown}
        onSelect={(event) => {
          trackCursor(event.currentTarget);
          onSelect?.(event);
        }}
        onBlur={(event) => {
          setTrigger(null);
          onBlur?.(event);
        }}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Link to a Brain node"
          className="glass absolute inset-x-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-sm border border-soft bg-base p-1 shadow-(--shadow-overlay)"
        >
          {suggestions.map((target, index) => (
            <li
              id={`${listId}-${target.id}`}
              key={target.id}
              role="option"
              aria-selected={index === selectedIndex}
            >
              <button
                type="button"
                onMouseEnter={() => {
                  setActiveIndex(index);
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                  insert(target.title);
                }}
                className={cx(
                  'flex w-full items-center justify-between gap-3 rounded-xs px-2.5 py-2 text-left',
                  index === selectedIndex ? 'bg-raised text-ink-hi' : 'text-ink hover:bg-raised/60',
                )}
              >
                <span className="truncate text-xs">{target.title}</span>
                <span className="shrink-0 font-mono text-2xs uppercase text-ink-faint">
                  {target.type}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
