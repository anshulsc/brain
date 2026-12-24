import { useEffect, useState } from 'react';

import { assistantBridge } from '@/core/desktop/aiBridge';
import { orchestrationBridge, type OrchVaultEntry } from '@/core/desktop/orchestrationBridge';
import { searchLocalNotebooks, type LocalNotebookHit } from './searchSources';

interface SourceState<T> {
  key: string;
  hits: T[];
  error: string | null;
}

const EMPTY_NOTEBOOKS: SourceState<LocalNotebookHit> = { key: '', hits: [], error: null };
const EMPTY_VAULT: SourceState<OrchVaultEntry> = { key: '', hits: [], error: null };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useLocalSearchSources({
  query,
  notebookKey,
  notebookLimit,
  vaultKey,
  vaultLimit,
}: {
  query: string;
  notebookKey: string;
  notebookLimit: number;
  vaultKey: string;
  vaultLimit: number;
}) {
  const [notebookState, setNotebookState] = useState(EMPTY_NOTEBOOKS);
  const [vaultState, setVaultState] = useState(EMPTY_VAULT);

  useEffect(() => {
    if (!notebookKey) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void searchLocalNotebooks(assistantBridge(), query, notebookLimit).then(
        (hits) => {
          if (active) setNotebookState({ key: notebookKey, hits, error: null });
        },
        (error: unknown) => {
          if (active) setNotebookState({ key: notebookKey, hits: [], error: errorMessage(error) });
        },
      );
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [notebookKey, notebookLimit, query]);

  useEffect(() => {
    if (!vaultKey) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void orchestrationBridge()
        .searchSessionVault({ query, limit: vaultLimit })
        .then(
          (hits) => {
            if (active) setVaultState({ key: vaultKey, hits, error: null });
          },
          (error: unknown) => {
            if (active) setVaultState({ key: vaultKey, hits: [], error: errorMessage(error) });
          },
        );
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, vaultKey, vaultLimit]);

  return { notebookState, vaultState };
}
