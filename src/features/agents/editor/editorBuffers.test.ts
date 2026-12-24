import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';

import { EditorBufferRegistry, editorBufferKey } from './editorBuffers';

function openBuffer(registry: EditorBufferRegistry, content = 'one\ntwo\n') {
  const buffer = registry.open('/workspace', 'src/example.ts');
  registry.loadFromDisk(buffer.key, { content, mtimeMs: 10 });
  return registry.get(buffer.key);
}

describe('editor buffer registry', () => {
  it('keys buffers by both workspace and path and shares snapshots', () => {
    const registry = new EditorBufferRegistry();
    const first = registry.open('/workspace', 'a.ts');
    expect(registry.open('/workspace', 'a.ts')).toBe(first);
    expect(registry.open('/workspace', 'b.ts')).not.toBe(first);
    expect(registry.open('/other', 'a.ts')).not.toBe(first);
    expect(editorBufferKey('/a::b', 'c')).not.toBe(editorBufferKey('/a', 'b::c'));
  });

  it('publishes document transactions and complete selections to multiple views', () => {
    const registry = new EditorBufferRegistry();
    const buffer = openBuffer(registry);
    const listener = vi.fn();
    registry.subscribe(buffer.key, listener);

    const state = EditorState.create({ doc: buffer.text });
    const transaction = state.update({
      changes: { from: 4, to: 7, insert: 'changed' },
      selection: EditorSelection.create([
        EditorSelection.range(1, 3),
        EditorSelection.range(12, 12),
      ], 1),
    });
    registry.updateFromState(buffer.key, transaction.state);

    const next = registry.get(buffer.key);
    expect(next.text).toBe('one\nchanged\n');
    expect(next.selection).toBe(transaction.state.selection);
    expect(next.dirty).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('refreshes clean buffers from disk and clamps retained selections', () => {
    const registry = new EditorBufferRegistry();
    const buffer = openBuffer(registry, 'abc');
    registry.updateFromState(buffer.key, EditorState.create({
      doc: 'abc',
      selection: EditorSelection.single(3),
    }));

    registry.loadFromDisk(buffer.key, { content: 'x', mtimeMs: 11 });
    const next = registry.get(buffer.key);
    expect(next.text).toBe('x');
    expect(next.savedText).toBe('x');
    expect(next.selection.main.head).toBe(1);
    expect(next.diskMtimeMs).toBe(11);
    expect(next.conflict).toBeNull();
  });

  it('never overwrites a dirty draft during a disk refresh', () => {
    const registry = new EditorBufferRegistry();
    const buffer = openBuffer(registry, 'saved');
    const state = EditorState.create({ doc: 'saved' });
    registry.updateFromState(buffer.key, state.update({
      changes: { from: 5, insert: ' draft' },
    }).state);

    registry.loadFromDisk(buffer.key, { content: 'agent edit', mtimeMs: 20 });
    const conflicted = registry.get(buffer.key);
    expect(conflicted.text).toBe('saved draft');
    expect(conflicted.savedText).toBe('saved');
    expect(conflicted.diskMtimeMs).toBe(10);
    expect(conflicted.conflict).toEqual({ content: 'agent edit', mtimeMs: 20 });
    expect(conflicted.dirty).toBe(true);

    registry.reloadConflict(buffer.key);
    expect(registry.get(buffer.key).text).toBe('agent edit');
    expect(registry.get(buffer.key).dirty).toBe(false);
  });

  it('keeps edits made during an in-flight save dirty', () => {
    const registry = new EditorBufferRegistry();
    const buffer = openBuffer(registry, 'start');
    const firstState = EditorState.create({ doc: 'start' });
    const submitted = firstState.update({ changes: { from: 5, insert: ' submitted' } });
    registry.updateFromState(buffer.key, submitted.state);
    const editing = submitted.state.update({ changes: { from: submitted.state.doc.length, insert: ' later' } });
    registry.updateFromState(buffer.key, editing.state);

    registry.markSaved(buffer.key, submitted.state.doc.toString(), 30);
    const next = registry.get(buffer.key);
    expect(next.text).toBe('start submitted later');
    expect(next.savedText).toBe('start submitted');
    expect(next.diskMtimeMs).toBe(30);
    expect(next.dirty).toBe(true);

    registry.markSaved(buffer.key, next.text, 31);
    expect(registry.get(buffer.key).dirty).toBe(false);
  });
});
