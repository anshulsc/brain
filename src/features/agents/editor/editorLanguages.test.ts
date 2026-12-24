import { describe, expect, it } from 'vitest';

import { loadLanguage } from './editorLanguages';
import type { CodeLanguage } from './syntaxHighlight';

const cases: readonly [CodeLanguage, string][] = [
  ['ts', 'component.tsx'],
  ['js', 'module.js'],
  ['json', 'package.json'],
  ['markdown', 'README.md'],
  ['css', 'styles.css'],
  ['html', 'index.html'],
  ['python', 'script.py'],
  ['rust', 'main.rs'],
  ['go', 'main.go'],
  ['swift', 'Native.swift'],
  ['shell', 'script.sh'],
  ['yaml', 'config.yaml'],
  ['sql', 'query.sql'],
  ['diff', 'changes.patch'],
  ['plain', 'notes.txt'],
];

describe('CodeMirror language loading', () => {
  it.each(cases)('loads %s support for %s', async (language, path) => {
    await expect(loadLanguage(language, path)).resolves.toBeDefined();
  });

  it('reuses the same lazy extension for identical language modes', async () => {
    const first = loadLanguage('ts', 'first.ts');
    const second = loadLanguage('ts', 'second.ts');
    expect(second).toBe(first);
    await first;
  });
});
