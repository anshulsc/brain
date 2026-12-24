import { assistantBridge, type AiNote, type AiNoteExportFormat } from '@/core/desktop/aiBridge';

export type NotebookNote = AiNote;

export interface NotebookVersion {
  content: string;
  updatedAt: number;
}

export interface NotebookWriteResult {
  notes: NotebookNote[];
  updatedAt: number;
}

export interface NotebookAdapter {
  list: () => Promise<NotebookNote[]>;
  read: (name: string) => Promise<NotebookVersion>;
  write: (
    name: string,
    content: string,
    expectedUpdatedAt: number | null,
  ) => Promise<NotebookWriteResult>;
  setDirty: (name: string, dirty: boolean) => Promise<void>;
  remove: (name: string, expectedUpdatedAt: number) => Promise<NotebookNote[]>;
  rename: (name: string, nextName: string, expectedUpdatedAt: number) => Promise<NotebookNote[]>;
  export: (name: string, format: AiNoteExportFormat, content: string) => Promise<string | null>;
  reveal: () => Promise<void>;
}

export const bridgeNotebookAdapter: NotebookAdapter = {
  async list() {
    return (await assistantBridge().notes({ op: 'list' })).notes;
  },
  async read(name) {
    const response = await assistantBridge().notes({ op: 'read', name });
    if (typeof response.text !== 'string' || typeof response.updatedAt !== 'number') {
      throw new Error(`The note ${name} returned an invalid version.`);
    }
    return { content: response.text, updatedAt: response.updatedAt };
  },
  async write(name, content, expectedUpdatedAt) {
    const response = await assistantBridge().notes({
      op: 'save',
      name,
      content,
      expectedUpdatedAt,
    });
    if (typeof response.updatedAt !== 'number')
      throw new Error(`The note ${name} returned no saved revision.`);
    return { notes: response.notes, updatedAt: response.updatedAt };
  },
  async setDirty(name, dirty) {
    await assistantBridge().notes({ op: 'dirty', name, dirty });
  },
  async remove(name, expectedUpdatedAt) {
    return (await assistantBridge().notes({ op: 'remove', name, expectedUpdatedAt })).notes;
  },
  async rename(name, nextName, expectedUpdatedAt) {
    return (await assistantBridge().notes({ op: 'rename', name, nextName, expectedUpdatedAt }))
      .notes;
  },
  async export(name, format, content) {
    const response = await assistantBridge().notes({ op: 'export', name, format, content });
    return response.exportedTo ?? null;
  },
  async reveal() {
    await assistantBridge().notes({ op: 'reveal' });
  },
};
