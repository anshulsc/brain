import { useEffect, useMemo, useState } from 'react';
import { BookMarked, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/Field';
import { useCreateNode } from '@/core/data/mutations';
import { orchestrationBridge } from '@/core/desktop/orchestrationBridge';
import { haptic, toastError } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';

export interface SkillMenuItem {
  id: string;
  name: string;
  description: string;
  source: 'workspace-brain' | 'workspace-claude' | 'global';
  relPath: string;
}

export interface SkillSlashPopoverProps {
  open: boolean;
  query: string;
  skills: readonly SkillMenuItem[];
  onSelect: (skill: SkillMenuItem) => void;
  onClose: () => void;
  className?: string;
}

const SOURCE_LABELS: Record<SkillMenuItem['source'], string> = {
  'workspace-brain': '.brain',
  'workspace-claude': '.claude',
  global: '~/.brain',
};

/**
 * Keyboard-navigable `/` skill autocomplete popover for agent composers.
 * Supports ArrowUp/ArrowDown, Enter/Tab to insert, and Escape to dismiss.
 */
export function SkillSlashPopover({
  open,
  query,
  skills,
  onSelect,
  onClose,
  className,
}: SkillSlashPopoverProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase().replace(/^\/+/, '');
    if (!needle) return skills.slice(0, 12);
    return skills
      .filter(
        (s) =>
          s.name.toLowerCase().includes(needle) ||
          s.description.toLowerCase().includes(needle),
      )
      .slice(0, 12);
  }, [query, skills]);

  const activeIndex = filtered.length > 0 ? Math.min(selectedIndex, filtered.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (filtered.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filtered.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        const picked = filtered[activeIndex];
        if (picked) {
          e.preventDefault();
          onSelect(picked);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => { window.removeEventListener('keydown', onKeyDown, true); };
  }, [open, filtered, activeIndex, onSelect, onClose]);

  if (!open) return null;

  return (
    <div
      role="listbox"
      aria-label="Workspace skills"
      className={cx(
        'z-40 w-full max-w-md overflow-hidden rounded-sm border border-soft bg-base shadow-(--shadow-overlay)',
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-hair bg-inset px-2.5 py-1.5 text-2xs text-ink-lo">
        <span className="inline-flex items-center gap-1 font-medium text-ink-hi">
          <Sparkles size={11} className="text-accent" aria-hidden /> Skills
        </span>
        <span className="font-mono text-[10px] text-ink-faint">↑↓ navigate · ↵ insert · esc</span>
      </div>

      {filtered.length === 0 ? (
        <div className="px-3 py-2.5 text-2xs text-ink-faint">
          No matching skills found in <code>.brain/skills/</code> or <code>.claude/skills/</code>.
        </div>
      ) : (
        <ul className="max-h-56 overflow-y-auto py-1">
          {filtered.map((skill, idx) => {
            const active = idx === activeIndex;
            return (
              <li key={skill.id} role="option" aria-selected={active}>
                <button
                  type="button"
                  onMouseEnter={() => { setSelectedIndex(idx); }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelect(skill);
                  }}
                  className={cx(
                    'flex w-full items-start justify-between gap-2 px-2.5 py-1.5 text-left transition-colors',
                    active ? 'bg-raised text-ink-hi' : 'text-ink hover:bg-raised/60',
                  )}
                >
                  <div className="min-w-0">
                    <div className="font-mono text-xs font-medium text-accent">/{skill.name}</div>
                    {skill.description && (
                      <div className="truncate text-2xs text-ink-lo">{skill.description}</div>
                    )}
                  </div>
                  <span className="shrink-0 rounded-xs border border-hair bg-inset px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
                    {SOURCE_LABELS[skill.source]}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface RememberRulePayload {
  slug: string;
  description: string;
  globs: string[];
  body: string;
}

export interface RememberRuleModalProps {
  open: boolean;
  workspacePath: string | null;
  initialBody: string;
  initialName?: string;
  initialGlob?: string;
  onClose: () => void;
  onSaveRule?: (payload: RememberRulePayload) => Promise<void> | void;
}

function toRuleSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Compact 2-field "Remember as Rule" modal (Rule Name + Optional Glob) writing
 * `.brain/rules/<slug>.md` and optionally creating a linked Brain Graph note tagged `rule`.
 */
export function RememberRuleModal({
  open,
  workspacePath,
  initialBody,
  initialName = '',
  initialGlob = '',
  onClose,
  onSaveRule,
}: RememberRuleModalProps) {
  if (!open) return null;
  return (
    <Dialog open onClose={onClose} title="Remember as Workspace Rule">
      <RememberRuleForm
        key={`${initialName}::${initialGlob}::${String(initialBody.length)}`}
        workspacePath={workspacePath}
        initialBody={initialBody}
        initialName={initialName}
        initialGlob={initialGlob}
        onClose={onClose}
        {...(onSaveRule !== undefined ? { onSaveRule } : {})}
      />
    </Dialog>
  );
}

function RememberRuleForm({
  workspacePath,
  initialBody,
  initialName,
  initialGlob,
  onClose,
  onSaveRule,
}: Omit<RememberRuleModalProps, 'open'> & { initialName: string; initialGlob: string }) {
  const [name, setName] = useState(initialName);
  const [globInput, setGlobInput] = useState(initialGlob);
  const [body, setBody] = useState(initialBody);
  const [saveToGraph, setSaveToGraph] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const createNode = useCreateNode();

  const slug = toRuleSlug(name);

  const handleSubmit = async (e: React.SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (!slug) {
      setError('Give this rule a short name (letters, numbers, hyphens).');
      return;
    }
    const cleanBody = body.trim();
    if (!cleanBody) {
      setError('Rule instruction cannot be empty.');
      return;
    }
    const globs = globInput
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    const payload: RememberRulePayload = {
      slug,
      description: name.trim(),
      globs,
      body: cleanBody,
    };

    setError(null);
    setSaving(true);
    try {
      if (onSaveRule) {
        await onSaveRule(payload);
      } else {
        if (!workspacePath) throw new Error('No active workspace selected.');
        await orchestrationBridge().saveWorkspaceRule(workspacePath, payload);
      }

      if (saveToGraph) {
        await createNode.mutateAsync({
          type: 'note',
          title: `Rule: ${name.trim()}`,
          areas: ['craft'],
          tags: ['rule', 'agent-memory'],
          summary: globs.length > 0 ? `Scoped to ${globs.join(', ')}` : 'Always-applied workspace rule',
          body: cleanBody,
        });
      }

      haptic();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save rule.';
      setError(msg);
      toastError(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="flex flex-col gap-3.5" onSubmit={(e) => { void handleSubmit(e); }}>
      <Field
        label="Rule Name"
        hint={slug ? `Writes .brain/rules/${slug}.md` : 'e.g. Named Zod Imports'}
        error={error ?? undefined}
      >
        {(field) => (
          <Input
            {...field}
            autoFocus
            value={name}
            placeholder="e.g. Use CSS Design Tokens"
            onChange={(e) => { setName(e.target.value); }}
          />
        )}
      </Field>

      <Field
        label="Optional File Glob Scope"
        hint="Comma-separated globs (e.g. src/**/*.tsx). Leave blank to always apply."
      >
        {(field) => (
          <Input
            {...field}
            value={globInput}
            placeholder="src/**/*.tsx, shared/ipc/*.ts"
            className="font-mono text-xs"
            onChange={(e) => { setGlobInput(e.target.value); }}
          />
        )}
      </Field>

      <Field label="Correction Instruction">
        {(field) => (
          <Textarea
            {...field}
            rows={4}
            value={body}
            placeholder="Describe the rule future agents must follow…"
            className="font-mono text-xs"
            onChange={(e) => { setBody(e.target.value); }}
          />
        )}
      </Field>

      <Checkbox
        checked={saveToGraph}
        onChange={setSaveToGraph}
        label="Also save to Brain Knowledge Graph (tagged #rule)"
      />

      <div className="flex items-center justify-end gap-2 border-t border-hair pt-3">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" disabled={saving}>
          <BookMarked size={13} aria-hidden />
          {saving ? 'Saving…' : 'Save Rule'}
        </Button>
      </div>
    </form>
  );
}
