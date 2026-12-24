import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  availableNotebookName,
  forgetNotebookLink,
  notebookLinkForCloud,
  notebookLinkForName,
  rememberNotebookLink,
  type NotebookLink,
} from '@/core/data/notebookSync';

const values = new Map<string, string>();
const link: NotebookLink = {
  accountUid: 'al',
  cloudId: 'cloud-1',
  ownerUid: 'bo',
  localName: 'research',
  revision: 2,
};

beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

describe('notebook sync index', () => {
  it('finds a link by local name and cloud identity only for its account', () => {
    rememberNotebookLink(link);
    expect(notebookLinkForName('al', 'research')).toEqual(link);
    expect(notebookLinkForCloud('al', 'cloud-1')).toEqual(link);
    expect(notebookLinkForCloud('bo', 'cloud-1')).toBeNull();
  });

  it('updates a revision without duplicating identity mappings', () => {
    rememberNotebookLink(link);
    rememberNotebookLink({ ...link, revision: 3 });
    expect(notebookLinkForCloud('al', 'cloud-1')?.revision).toBe(3);
  });

  it('renaming cannot steal another cloud note’s local mapping', () => {
    rememberNotebookLink(link);
    rememberNotebookLink({ ...link, cloudId: 'cloud-2', localName: 'research', revision: 1 });
    rememberNotebookLink({ ...link, cloudId: 'cloud-1', localName: 'research-copy' });
    expect(notebookLinkForName('al', 'research')?.cloudId).toBe('cloud-2');
    expect(notebookLinkForName('al', 'research-copy')?.cloudId).toBe('cloud-1');
  });

  it('delete forgets the local link without touching another account', () => {
    rememberNotebookLink(link);
    rememberNotebookLink({ ...link, accountUid: 'bo' });
    forgetNotebookLink('al', 'research');
    expect(notebookLinkForName('al', 'research')).toBeNull();
    expect(notebookLinkForName('bo', 'research')).not.toBeNull();
  });
});

describe('availableNotebookName', () => {
  it('keeps an available name', () => {
    expect(availableNotebookName('research', ['other'])).toBe('research');
  });

  it('adds the first free suffix within the filename limit', () => {
    expect(availableNotebookName('research', ['research', 'research-2'])).toBe('research-3');
    expect(availableNotebookName('a'.repeat(48), ['a'.repeat(48)])).toHaveLength(48);
  });
});
