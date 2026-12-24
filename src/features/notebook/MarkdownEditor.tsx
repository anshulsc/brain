import { useEffect, useMemo, useState } from 'react';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  CodeToggle,
  CreateLink,
  DiffSourceToggleWrapper,
  InsertCodeBlock,
  InsertTable,
  InsertThematicBreak,
  ListsToggle,
  MDXEditor,
  Separator,
  StrikeThroughSupSubToggles,
  UndoRedo,
  codeBlockPlugin,
  codeMirrorPlugin,
  diffSourcePlugin,
  headingsPlugin,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';

import { isSafeNoteLink } from './markdown';
import { createWikilinkEditorPlugin, wikilinkSourceExtension } from './WikilinkEditor';
import type { BrainNode } from '@/types/node';

interface MarkdownEditorProps {
  name: string;
  markdown: string;
  isNew: boolean;
  nodes: readonly BrainNode[];
  readOnly?: boolean;
  onChange: (markdown: string) => void;
  onError: (message: string | null) => void;
}

function EditorToolbar() {
  return (
    <DiffSourceToggleWrapper options={['rich-text', 'source', 'diff']}>
      <UndoRedo />
      <Separator />
      <BlockTypeSelect />
      <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
      <StrikeThroughSupSubToggles options={['Strikethrough']} />
      <CodeToggle />
      <Separator />
      <ListsToggle options={['bullet', 'number', 'check']} />
      <CreateLink />
      <InsertTable />
      <InsertCodeBlock />
      <InsertThematicBreak />
    </DiffSourceToggleWrapper>
  );
}

function ConfiguredMarkdownEditor({
  markdown,
  isNew,
  nodes,
  readOnly = false,
  onChange,
  onError,
}: Omit<MarkdownEditorProps, 'name'>) {
  const [overlayRoot, setOverlayRoot] = useState<HTMLDivElement | null>(null);
  const [initialDiffMarkdown] = useState(markdown);
  const [nodeStore] = useState(() => {
    let current = nodes;
    return {
      get: () => current,
      set: (next: readonly BrainNode[]) => { current = next; },
    };
  });
  useEffect(() => { nodeStore.set(nodes); }, [nodeStore, nodes]);
  const plugins = useMemo(() => [
    headingsPlugin(),
    listsPlugin(),
    quotePlugin(),
    linkPlugin({ validateUrl: isSafeNoteLink }),
    linkDialogPlugin({
      onClickLinkCallback: (url) => {
        if (isSafeNoteLink(url)) window.open(url, '_blank', 'noopener,noreferrer');
      },
    }),
    tablePlugin(),
    codeBlockPlugin({ defaultCodeBlockLanguage: 'text' }),
    codeMirrorPlugin({
      autoLoadLanguageSupport: false,
      codeBlockLanguages: {
        text: 'Plain text', javascript: 'JavaScript', typescript: 'TypeScript', json: 'JSON',
        css: 'CSS', html: 'HTML', python: 'Python', bash: 'Shell', sql: 'SQL',
      },
    }),
    thematicBreakPlugin(),
    markdownShortcutPlugin(),
    createWikilinkEditorPlugin(nodeStore.get),
    diffSourcePlugin({
      diffMarkdown: initialDiffMarkdown,
      viewMode: 'rich-text',
      codeMirrorExtensions: [wikilinkSourceExtension(nodeStore.get)],
    }),
    toolbarPlugin({ toolbarClassName: 'notebook-toolbar', toolbarContents: EditorToolbar }),
  ], [initialDiffMarkdown, nodeStore]);
  return (
    <div className="notebook-editor" ref={setOverlayRoot}>
      {overlayRoot && (
        <MDXEditor
          markdown={markdown}
          readOnly={readOnly}
          onChange={onChange}
          onError={({ error }) => {
            onError(error);
          }}
          className="notebook-mdx"
          contentEditableClassName="notebook-prose"
          overlayContainer={overlayRoot}
          autoFocus={isNew ? { defaultSelection: 'rootEnd', preventScroll: true } : false}
          placeholder={<span>Write in Markdown…</span>}
          trim={false}
          suppressHtmlProcessing
          plugins={plugins}
        />
      )}
    </div>
  );
}


export default function MarkdownEditor({ name, ...props }: MarkdownEditorProps) {
  return <ConfiguredMarkdownEditor key={name} {...props} />;
}
