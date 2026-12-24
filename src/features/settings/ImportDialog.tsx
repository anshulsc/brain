import { useRef, useState } from 'react';
import { FileJson, FileText, FolderOpen, Upload, X } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorState } from '@/components/ui/Feedback';
import { applyImport, parseBibtex, parseBrainBackup, parseObsidianMarkdown, type ImportConflictStrategy, type ImportPreview, type MarkdownSource } from '@/core/data/import';
import { useNodes } from '@/core/data/queries';

const MAX_MARKDOWN_FILES = 500;
const MAX_MARKDOWN_BYTES = 2_000_000;

export default function ImportDialog({ onClose }: { onClose: () => void }) {
  const nodes = useNodes({ includeArchived: true });
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [strategy, setStrategy] = useState<ImportConflictStrategy>('skip');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ written: number; total: number } | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const parse = async (selected: File[]) => {
    setError(null);
    setResult(null);
    setPreview(null);
    setProgress(null);
    if (selected.length === 0) return;
    const extensions = new Set(selected.map((file) => file.name.split('.').pop()?.toLowerCase() ?? ''));
    if (extensions.size !== 1 || !['json', 'md', 'markdown', 'bib'].some((extension) => extensions.has(extension))) {
      setError('Choose Brain JSON, Markdown files, or BibTeX — one format at a time.');
      return;
    }
    const extension = [...extensions][0];
    if (selected.some((file) => file.size > MAX_MARKDOWN_BYTES) && extension !== 'json') {
      setError('Markdown and BibTeX files must be smaller than 2 MB each.');
      return;
    }
    if ((extension === 'md' || extension === 'markdown') && selected.length > MAX_MARKDOWN_FILES) {
      setError(`Choose at most ${String(MAX_MARKDOWN_FILES)} Markdown files at once.`);
      return;
    }

    setBusy(true);
    try {
      const existingIds = new Set(nodes.data.map((node) => node.id));
      if (extension === 'json') {
        if (selected.length !== 1 || !selected[0]) throw new Error('Choose one Brain JSON backup.');
        setPreview(parseBrainBackup(JSON.parse(await selected[0].text()), existingIds));
      } else if (extension === 'bib') {
        const contents = await Promise.all(selected.map((file) => file.text()));
        setPreview(parseBibtex(contents.join('\n'), existingIds));
      } else {
        const sources: MarkdownSource[] = await Promise.all(selected.map(async (file) => ({
          path: file.webkitRelativePath || file.name,
          content: await file.text(),
        })));
        setPreview(parseObsidianMarkdown(sources, nodes.data));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read that import.');
    } finally {
      setBusy(false);
    }
  };

  const choose = (selected: File[]) => {
    setFiles(selected);
    void parse(selected);
  };

  const runImport = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const total = preview.nodes.length + preview.edges.length + preview.events.length + preview.captures.length;
      const written = await applyImport(preview, strategy, (count) => { setProgress({ written: count, total }); });
      setResult(`Imported ${String(written.written)} documents in ${String(written.batches)} batches${written.skipped > 0 ? `; skipped ${String(written.skipped)} existing documents` : ''}.`);
      setPreview(null);
      setFiles([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The import failed. No further batches were sent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      wide
      title="Import into Brain"
      onClose={onClose}
      headerExtra={<IconButton label="Close import" size="sm" onClick={onClose}><X size={15} /></IconButton>}
    >
      <div className="flex flex-col gap-5">
        <p className="text-xs leading-5 text-ink-faint">
          Restore a Brain backup, bring in an Obsidian folder with frontmatter and wikilinks, or add papers and books from BibTeX. Nothing is written until you review the preview.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => { fileInput.current?.click(); }} disabled={busy}><Upload size={13} /> Choose files</Button>
          <Button size="sm" onClick={() => { folderInput.current?.click(); }} disabled={busy}><FolderOpen size={13} /> Choose Markdown folder</Button>
          <input ref={fileInput} type="file" className="hidden" multiple accept=".json,.md,.markdown,.bib,application/json,text/markdown,.bib" onChange={(event) => { choose(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
          <input
            ref={(element) => {
              folderInput.current = element;
              element?.setAttribute('webkitdirectory', '');
              element?.setAttribute('directory', '');
            }}
            type="file"
            className="hidden"
            multiple
            accept=".md,.markdown,text/markdown"
            onChange={(event) => { choose(Array.from(event.target.files ?? [])); event.target.value = ''; }}
          />
          {files.length > 0 && <span className="self-center text-2xs text-ink-faint">{files.length} file{files.length === 1 ? '' : 's'} selected</span>}
        </div>

        {busy && !preview && <p className="text-xs text-ink-faint">Reading and validating files…</p>}
        {error && <ErrorState message={error} />}
        {nodes.error && <ErrorState message={`Existing nodes could not be checked: ${nodes.error.message}`} />}
        {result && <p role="status" className="border border-positive/30 bg-positive/5 p-3 text-xs text-positive">{result}</p>}

        {preview && (
          <section className="flex flex-col gap-4 border border-hair bg-raised/30 p-4" aria-label="Import preview">
            <div className="flex items-start gap-3">
              {preview.format === 'brain-json' ? <FileJson size={20} className="text-ink-faint" /> : <FileText size={20} className="text-ink-faint" />}
              <div>
                <h3 className="text-sm text-ink-hi">Preview · {preview.format.replace('-', ' ')}</h3>
                <p className="mt-1 text-xs text-ink-faint">
                  {preview.nodes.length} valid nodes ({preview.newNodes} new, {preview.updatedNodes} conflicts) · {preview.edges.length} edges · {preview.events.length} events · {preview.captures.length} captures
                </p>
              </div>
            </div>

            {preview.nodes.length > 0 && (
              <ul className="max-h-36 overflow-y-auto border-y border-hair py-2 text-xs text-ink">
                {preview.nodes.slice(0, 12).map((node) => <li key={node.id} className="truncate py-0.5">{node.title}<span className="text-ink-faint"> · {node.type}</span></li>)}
                {preview.nodes.length > 12 && <li className="py-0.5 text-ink-faint">…and {preview.nodes.length - 12} more</li>}
              </ul>
            )}

            {preview.warnings.length > 0 && (
              <details className="text-xs text-ink-faint">
                <summary className="cursor-pointer text-warning">{preview.warnings.length} warning{preview.warnings.length === 1 ? '' : 's'} — malformed entries are skipped</summary>
                <ul className="mt-2 flex max-h-36 flex-col gap-1 overflow-y-auto">
                  {preview.warnings.map((warning, index) => <li key={`${String(index)}-${warning}`}>{warning}</li>)}
                </ul>
              </details>
            )}

            <fieldset className="flex flex-wrap gap-4">
              <legend className="mb-1 text-2xs uppercase tracking-[0.14em] text-ink-lo">When an id already exists</legend>
              <label className="flex items-center gap-2 text-xs text-ink"><input type="radio" name="conflict" checked={strategy === 'skip'} onChange={() => { setStrategy('skip'); }} /> Skip existing</label>
              <label className="flex items-center gap-2 text-xs text-ink"><input type="radio" name="conflict" checked={strategy === 'merge'} onChange={() => { setStrategy('merge'); }} /> Merge imported data</label>
            </fieldset>
            <p className="text-2xs text-ink-faint">Sharing and access lists are never imported. Ownership stays with your signed-in Brain space.</p>
            {progress && <p role="status" className="text-xs text-ink">Wrote {progress.written} of {progress.total} documents…</p>}
            <div className="flex gap-2">
              <Button variant="accent" onClick={() => { void runImport(); }} disabled={busy || preview.nodes.length + preview.edges.length + preview.events.length + preview.captures.length === 0 || Boolean(nodes.error)}>
                {busy ? 'Importing…' : strategy === 'merge' ? 'Merge import' : 'Import new documents'}
              </Button>
              <Button variant="ghost" onClick={() => { setPreview(null); setFiles([]); }} disabled={busy}>Discard preview</Button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
