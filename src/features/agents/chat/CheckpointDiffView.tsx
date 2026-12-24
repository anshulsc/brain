import { FileCode2 } from 'lucide-react';

import { cx } from '@/core/utils/cx';
import { parseUnifiedDiff } from '../studio/diffComments';
import type { OrchCheckpointDiff } from './checkpointDiff';

export function CheckpointDiffView({ result }: { result: OrchCheckpointDiff }) {
  const files = parseUnifiedDiff(result.diff);
  if (files.length === 0) {
    return <p className="py-12 text-center text-xs text-ink-faint">No changes since this checkpoint.</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      {files.map((file) => (
        <article key={file.filePath} className="overflow-hidden rounded-sm border border-hair bg-inset">
          <header className="flex items-center gap-2 border-b border-hair bg-base/70 px-3 py-2 font-mono text-2xs">
            <FileCode2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-ink-hi">{file.filePath}</span>
            <span className="text-positive">+{String(file.added)}</span>
            <span className="text-negative">-{String(file.removed)}</span>
          </header>
          <div className="overflow-x-auto">
            {file.lines.map((line) => (
              <div
                key={line.key}
                className={cx(
                  'flex min-w-max font-mono text-[11px] leading-5',
                  line.kind === 'add' && 'bg-positive/10 text-positive',
                  line.kind === 'del' && 'bg-negative/10 text-negative',
                  line.kind === 'hunk' && 'bg-accent/10 text-accent',
                  (line.kind === 'context' || line.kind === 'meta') && 'text-ink-lo',
                )}
              >
                <span className="w-10 shrink-0 border-r border-hair/50 pr-1.5 text-right text-[10px] text-ink-faint tnum">{line.oldLine ?? ''}</span>
                <span className="w-10 shrink-0 border-r border-hair/50 pr-1.5 text-right text-[10px] text-ink-faint tnum">{line.newLine ?? ''}</span>
                <span className="px-2.5 whitespace-pre">{line.text || ' '}</span>
              </div>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}
