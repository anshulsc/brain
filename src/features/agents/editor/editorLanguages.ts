import { StreamLanguage } from '@codemirror/language';
import type { Extension } from '@codemirror/state';

import type { CodeLanguage } from './syntaxHighlight';

const languageCache = new Map<string, Promise<Extension>>();

async function importLanguage(language: CodeLanguage, relPath: string): Promise<Extension> {
  switch (language) {
    case 'ts':
    case 'js': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript({
        typescript: language === 'ts',
        jsx: /\.[jt]sx$/i.test(relPath),
      });
    }
    case 'json':
      return (await import('@codemirror/lang-json')).json();
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'html':
      return (await import('@codemirror/lang-html')).html();
    case 'python':
      return (await import('@codemirror/lang-python')).python();
    case 'rust':
      return (await import('@codemirror/lang-rust')).rust();
    case 'go':
      return (await import('@codemirror/lang-go')).go();
    case 'swift':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/swift')).swift);
    case 'shell':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell);
    case 'yaml':
      return (await import('@codemirror/lang-yaml')).yaml();
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql();
    case 'diff':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/diff')).diff);
    case 'plain':
      return [];
  }
}

export function loadLanguage(language: CodeLanguage, relPath: string): Promise<Extension> {
  const cacheKey = `${language}:${/\.[jt]sx$/i.test(relPath) ? 'jsx' : 'plain'}`;
  const cached = languageCache.get(cacheKey);
  if (cached) return cached;
  const loading = importLanguage(language, relPath).catch((error: unknown) => {
    languageCache.delete(cacheKey);
    throw error;
  });
  languageCache.set(cacheKey, loading);
  return loading;
}
