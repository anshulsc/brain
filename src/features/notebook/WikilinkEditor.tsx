import {
  addComposerChild$,
  createRootEditorSubscription$,
  type RealmPlugin,
} from '@mdxeditor/editor';
import { autocompletion } from '@codemirror/autocomplete';
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
} from 'lexical';

import { completeWikilink, filterWikilinkTargets, findWikilinkTrigger } from '@/core/domain/wikilinks';
import type { BrainNode } from '@/types/node';
import { WikilinkEditorPopover } from './WikilinkEditorPopover';

type NodesRef = () => readonly BrainNode[];

export interface MenuState {
  candidates: BrainNode[];
  activeIndex: number;
}

export interface MenuApi {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => MenuState | null;
  choose: (title: string) => void;
  move: (offset: number) => void;
  dismiss: () => void;
}

interface AttachedMenuApi extends MenuApi {
  attach: (editor: LexicalEditor) => () => void;
}

function createMenuApi(nodesRef: NodesRef): AttachedMenuApi {
  let editor: LexicalEditor | null = null;
  let state: MenuState | null = null;
  let listener: (() => void) | null = null;

  const publish = (next: MenuState | null) => {
    state = next;
    listener?.();
  };

  const dismiss = () => {
    publish(null);
  };

  const choose = (title: string) => {
    editor?.update(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
      const node = selection.anchor.getNode();
      if (!$isTextNode(node)) return;
      const completed = completeWikilink(node.getTextContent(), selection.anchor.offset, title);
      if (!completed) return;
      node.setTextContent(completed.markdown);
      node.select(completed.cursor, completed.cursor);
      dismiss();
    });
  };

  const move = (offset: number) => {
    if (!state || state.candidates.length === 0) return;
    const count = state.candidates.length;
    publish({ ...state, activeIndex: (state.activeIndex + offset + count) % count });
  };

  const refresh = () => {
    editor?.getEditorState().read(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
        dismiss();
        return;
      }
      const node = selection.anchor.getNode();
      if (!$isTextNode(node) || node.hasFormat('code')) {
        dismiss();
        return;
      }
      const trigger = findWikilinkTrigger(node.getTextContent(), selection.anchor.offset);
      if (!trigger) {
        dismiss();
        return;
      }
      const candidates = filterWikilinkTargets(nodesRef(), trigger.query);
      publish(
        candidates.length > 0
          ? { candidates, activeIndex: Math.min(state?.activeIndex ?? 0, candidates.length - 1) }
          : null,
      );
    });
  };

  return {
    subscribe(nextListener) {
      listener = nextListener;
      return () => {
        if (listener === nextListener) listener = null;
      };
    },
    getSnapshot: () => state,
    choose,
    move,
    dismiss,
    attach(nextEditor: LexicalEditor) {
      editor = nextEditor;
      const offUpdate = nextEditor.registerUpdateListener(refresh);
      const offKeyDown = nextEditor.registerCommand(
        KEY_DOWN_COMMAND,
        (event) => {
          if (!state) return false;
          if (event.key === 'ArrowDown') move(1);
          else if (event.key === 'ArrowUp') move(-1);
          else if (event.key === 'Escape') dismiss();
          else if (event.key === 'Enter' || event.key === 'Tab') {
            const target = state.candidates[state.activeIndex];
            if (target) choose(target.title);
          } else return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      );
      return () => {
        offUpdate();
        offKeyDown();
        if (editor === nextEditor) editor = null;
        dismiss();
      };
    },
  };
}

export function createWikilinkEditorPlugin(nodesRef: NodesRef): RealmPlugin {
  const api = createMenuApi(nodesRef);
  return {
    init(realm) {
      realm.pub(createRootEditorSubscription$, (editor) => api.attach(editor));
      realm.pub(addComposerChild$, () => <WikilinkEditorPopover api={api} />);
    },
  };
}

export function wikilinkSourceExtension(nodesRef: NodesRef) {
  return autocompletion({
    override: [
      (context) => {
        const trigger = findWikilinkTrigger(context.state.doc.toString(), context.pos);
        if (!trigger) return null;
        const options = filterWikilinkTargets(nodesRef(), trigger.query).map((node) => ({
          label: `[[${node.title}]]`,
          displayLabel: node.title,
          detail: node.type,
          type: 'text',
        }));
        return options.length > 0
          ? { from: trigger.start, to: trigger.end, options, filter: false }
          : null;
      },
    ],
  });
}
