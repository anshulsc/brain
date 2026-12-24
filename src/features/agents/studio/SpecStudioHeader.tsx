import { FolderKanban, Link2, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { TYPE_META } from '@/core/domain/nodeMeta';
import type { BrainNode } from '@/types/node';
import { slugifySpecTitle } from './specStudioModel';

interface SpecStudioHeaderProps {
  slugs: readonly string[];
  activeSlug: string;
  specSelectionDisabled: boolean;
  onSelectSpec: (slug: string) => void;
  creating: boolean;
  newTitle: string;
  saving: boolean;
  loading: boolean;
  onToggleCreating: () => void;
  onNewTitleChange: (title: string) => void;
  onCreate: () => void;
  onRefresh: () => void;
  importableNodes: readonly BrainNode[];
  selectedNodeId: string;
  onSelectNode: (nodeId: string) => void;
  onImportNode: () => void;
}

export function SpecStudioHeader({
  slugs,
  activeSlug,
  specSelectionDisabled,
  onSelectSpec,
  creating,
  newTitle,
  saving,
  loading,
  onToggleCreating,
  onNewTitleChange,
  onCreate,
  onRefresh,
  importableNodes,
  selectedNodeId,
  onSelectNode,
  onImportNode,
}: SpecStudioHeaderProps) {
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hair px-3 py-2">
        <div className="flex items-center gap-2">
          <FolderKanban size={14} className="text-accent" aria-hidden />
          <span className="font-medium text-ink-hi">Spec Studio</span>
          <select
            aria-label="Active spec"
            value={activeSlug}
            disabled={specSelectionDisabled}
            title={specSelectionDisabled ? 'Save all edited stages before switching specs.' : undefined}
            onChange={(event) => { onSelectSpec(event.target.value); }}
            className="h-7 rounded-xs border border-hair bg-inset px-2 font-mono text-2xs text-ink-hi focus:border-accent focus:outline-none disabled:opacity-50"
          >
            {slugs.length === 0 && <option value="">No specs yet</option>}
            {slugs.map((slug) => (
              <option key={slug} value={slug} className="bg-base text-ink-hi">
                .brain/specs/{slug}
              </option>
            ))}
          </select>
          <Button size="sm" variant="ghost" onClick={onToggleCreating}>
            <Plus size={12} aria-hidden /> New Spec
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} aria-label="Refresh specs">
            <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} aria-hidden />
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <Link2 size={12} className="text-ink-faint" aria-hidden />
          <select
            aria-label="Import from Brain Node"
            value={selectedNodeId}
            onChange={(event) => { onSelectNode(event.target.value); }}
            className="h-7 max-w-[180px] rounded-xs border border-hair bg-inset px-2 text-2xs text-ink-hi focus:border-accent focus:outline-none"
          >
            <option value="">Import Brain Node…</option>
            {importableNodes.map((node) => (
              <option key={node.id} value={node.id} className="bg-base text-ink-hi">
                [{TYPE_META[node.type].label}] {node.title}
              </option>
            ))}
          </select>
          <Button size="sm" variant="quiet" disabled={!selectedNodeId || !activeSlug} onClick={onImportNode}>
            Import
          </Button>
        </div>
      </header>

      {creating && (
        <div className="flex items-center gap-2 border-b border-hair bg-inset px-3 py-2">
          <input
            type="text"
            autoFocus
            value={newTitle}
            onChange={(event) => { onNewTitleChange(event.target.value); }}
            onKeyDown={(event) => { if (event.key === 'Enter') onCreate(); }}
            placeholder="Feature title (e.g. OAuth2 PKCE Flow)"
            className="h-7 grow rounded-xs border border-hair bg-base px-2 text-xs text-ink-hi placeholder:text-ink-faint focus:border-accent focus:outline-none"
          />
          <span className="font-mono text-2xs text-ink-faint">
            {newTitle.trim() ? `.brain/specs/${slugifySpecTitle(newTitle)}` : ''}
          </span>
          <Button size="sm" variant="accent" disabled={!newTitle.trim() || saving} onClick={onCreate}>
            Create
          </Button>
        </div>
      )}
    </>
  );
}
