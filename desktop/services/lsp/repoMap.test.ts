import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computePersonalizedPageRank,
  extractFileStructure,
  RepoMapIndex,
  type RepoFileGraphNode,
} from './repoMap.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'brain-repomap-'));
  tempDirs.push(dir);
  return dir;
}

function write(root: string, relPath: string, content: string): void {
  const fullPath = join(root, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('repo structure extraction', () => {
  it('extracts symbols and imports from all supported languages', () => {
    const ts = extractFileStructure(
      'src/model.ts',
      "import { helper } from './helper';\nexport interface Model { id: string }\nexport class Store { load(id: string) { return id; } }\nexport const makeStore = () => new Store();",
    );
    expect(ts.imports).toEqual(['./helper']);
    expect(ts.symbols.map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: 'Model', kind: 'interface' },
      { name: 'Store', kind: 'class' },
      { name: 'makeStore', kind: 'function' },
    ]);

    const python = extractFileStructure(
      'pkg/model.py',
      'from .helper import parse\nimport json\nclass Store:\n    def load(self, key):\n        return key\n\ndef make_store():\n    return Store()\n',
    );
    expect(python.imports).toEqual(['.helper', 'json']);
    expect(python.symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ['Store', 'class'],
      ['load', 'method'],
      ['make_store', 'function'],
    ]);

    const go = extractFileStructure(
      'store.go',
      'package store\nimport (\n  "encoding/json"\n  "example.test/project/helper"\n)\ntype Store struct{}\nfunc NewStore() *Store { return &Store{} }\nfunc (s *Store) Load() {}\n',
    );
    expect(go.imports).toEqual(['encoding/json', 'example.test/project/helper']);
    expect(go.symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ['Store', 'struct'],
      ['NewStore', 'function'],
      ['Load', 'method'],
    ]);

    const rust = extractFileStructure(
      'store.rs',
      'use crate::helper::parse;\nmod worker;\npub struct Store;\npub async fn load() {}\nimpl Store {\n  pub fn run(&self) {}\n}\n',
    );
    expect(rust.imports).toEqual(['crate::helper::parse', 'mod::worker']);
    expect(rust.symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ['Store', 'struct'],
      ['load', 'function'],
      ['run', 'method'],
    ]);

    const swift = extractFileStructure(
      'Store.swift',
      'import Foundation\npublic actor Store {\n  public func load() {}\n}\npublic protocol Readable {}\n',
    );
    expect(swift.imports).toEqual(['Foundation']);
    expect(swift.symbols.map((symbol) => [symbol.name, symbol.kind])).toEqual([
      ['Store', 'class'],
      ['load', 'method'],
      ['Readable', 'protocol'],
    ]);

    const javascript = extractFileStructure(
      'src/index.js',
      "const fs = require('node:fs');\nexport function start() { return fs; }\n",
    );
    expect(javascript.imports).toEqual(['node:fs']);
    expect(javascript.symbols[0]).toMatchObject({ name: 'start', kind: 'function', exported: true });
  });

  it('uses the workspace TypeScript compiler for multiline declarations during indexing', async () => {
    const root = join(tempDir(), 'workspace');
    mkdirSync(root, { recursive: true });
    symlinkSync(resolve('node_modules'), join(root, 'node_modules'));
    write(
      root,
      'src/multiline.ts',
      'export const calculate = async (\n  value: number,\n): Promise<number> => value * 2;\n',
    );
    const index = new RepoMapIndex(root, { dbPath: ':memory:' });
    try {
      const map = await index.buildRepoMap();
      const file = map.rankedFiles.find((entry) => entry.path === 'src/multiline.ts');
      expect(file?.symbols).toContainEqual(
        expect.objectContaining({ name: 'calculate', kind: 'function', line: 1 }),
      );
    } finally {
      index.close();
    }
  });
});

describe('incremental SQLite Merkle index', () => {
  it('persists metadata, skips unchanged files, and rebuilds Merkle hashes only when content changes', async () => {
    const base = tempDir();
    const root = join(base, 'workspace');
    const dbPath = join(base, 'repo-index.sqlite');
    write(root, '.gitignore', 'ignored/\n*.log\n');
    write(root, 'src/a.ts', "import { value } from './b';\nexport const a = value;\n");
    write(root, 'src/b.ts', 'export const value = 1;\n');
    write(root, 'ignored/secret.ts', 'export const ignored = true;\n');
    write(root, 'debug.log', 'export const ignored = true;\n');

    let index = new RepoMapIndex(root, { dbPath });
    try {
      const first = await index.indexWorkspace();
      expect(first.indexedFiles).toBe(first.totalFiles);
      expect(first.totalFiles).toBeGreaterThanOrEqual(3);
      expect(first.skippedFiles).toBe(0);
      expect(index.getDirectoryHash('src')).not.toBeNull();

      const second = await index.indexWorkspace();
      expect(second.indexedFiles).toBe(0);
      expect(second.skippedFiles).toBe(first.totalFiles);
      expect(second.rootHash).toBe(first.rootHash);
      expect(second.dirCount).toBe(first.dirCount);
    } finally {
      index.close();
    }

    const db = new DatabaseSync(dbPath);
    try {
      const rows = db.prepare('SELECT rel_path FROM repo_files ORDER BY rel_path').all();
      expect(rows.map((row) => (row as { rel_path: string }).rel_path)).toEqual([
        '.gitignore',
        'src/a.ts',
        'src/b.ts',
      ]);
      const merkle = db.prepare('SELECT merkle_hash FROM merkle_dirs WHERE dir_path = ?').get('src');
      expect((merkle as { merkle_hash: string }).merkle_hash).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      db.close();
    }

    const touched = join(root, 'src/a.ts');
    writeFileSync(touched, "import { value } from './b';\nexport const a = value + 1;\n", 'utf8');
    utimesSync(touched, new Date(), new Date(Date.now() + 2_000));
    index = new RepoMapIndex(root, { dbPath });
    try {
      const before = await index.buildRepoMap({ refresh: false });
      const beforeDirHash = index.getDirectoryHash('src');
      const third = await index.indexWorkspace();
      expect(third.indexedFiles).toBe(1);
      expect(third.skippedFiles).toBe(third.totalFiles - 1);
      expect(third.rootHash).not.toBe(before.rootHash);
      expect(index.getDirectoryHash('src')).not.toBe(beforeDirHash);

      const fourth = await index.indexWorkspace();
      expect(fourth.indexedFiles).toBe(0);
      expect(fourth.skippedFiles).toBe(fourth.totalFiles);
    } finally {
      index.close();
    }
  });

  it('honors nested .gitignore rules and negated file patterns without a git installation', async () => {
    const root = tempDir();
    write(root, '.gitignore', 'dist/\n*.log\n!important.log\npackages/*/tmp/\n');
    write(root, 'nested/.gitignore', '*.generated.ts\n!keep.generated.ts\n');
    write(root, 'src/kept.ts', 'export const kept = true;\n');
    write(root, 'dist/ignored.ts', 'export const ignored = true;\n');
    write(root, 'important.log', 'kept by a negated rule\n');
    write(root, 'debug.log', 'ignored\n');
    write(root, 'nested/drop.generated.ts', 'export const ignored = true;\n');
    write(root, 'nested/keep.generated.ts', 'export const kept = true;\n');
    write(root, 'packages/p1/tmp/ignored.ts', 'export const ignored = true;\n');

    const index = new RepoMapIndex(root, { dbPath: ':memory:' });
    try {
      const map = await index.buildRepoMap();
      const paths = map.rankedFiles.map((file) => file.path);
      expect(paths).toContain('src/kept.ts');
      expect(paths).toContain('nested/keep.generated.ts');
      expect(paths).toContain('important.log');
      expect(paths).not.toContain('dist/ignored.ts');
      expect(paths).not.toContain('debug.log');
      expect(paths).not.toContain('nested/drop.generated.ts');
      expect(paths).not.toContain('packages/p1/tmp/ignored.ts');
    } finally {
      index.close();
    }
  });
});

describe('personalized PageRank and rendering', () => {
  const files: RepoFileGraphNode[] = [
    {
      relPath: 'src/active.ts',
      imports: ['./core'],
      symbols: [{ name: 'active', kind: 'function', line: 1, signature: 'active()', exported: true }],
    },
    {
      relPath: 'src/core.ts',
      imports: [],
      symbols: [{ name: 'core', kind: 'function', line: 1, signature: 'core()', exported: true }],
    },
    {
      relPath: 'src/unrelated.ts',
      imports: [],
      symbols: [{ name: 'other', kind: 'function', line: 1, signature: 'other()', exported: true }],
    },
  ];

  it('favors focused files and the modules they import through reference edges', () => {
    const scores = computePersonalizedPageRank(files, ['src/active.ts']);
    expect(scores.get('src/active.ts')).toBeGreaterThan(scores.get('src/core.ts') ?? 0);
    expect(scores.get('src/core.ts')).toBeGreaterThan(scores.get('src/unrelated.ts') ?? 0);

    const coreFocused = computePersonalizedPageRank(files, ['src/core.ts']);
    expect(coreFocused.get('src/core.ts')).toBeGreaterThan(coreFocused.get('src/active.ts') ?? 0);

    const baseFile = files[0];
    if (!baseFile) throw new Error('Missing PageRank fixture.');
    const pythonFiles: RepoFileGraphNode[] = [
      { ...baseFile, relPath: 'pkg/active.py', imports: ['.core'] },
      { ...baseFile, relPath: 'pkg/core.py', imports: [] },
      { ...baseFile, relPath: 'pkg/unrelated.py', imports: [] },
    ];
    const pythonScores = computePersonalizedPageRank(pythonFiles, ['pkg/active.py']);
    expect(pythonScores.get('pkg/core.py')).toBeGreaterThan(pythonScores.get('pkg/unrelated.py') ?? 0);
  });

  it('strictly respects tiny and normal token budgets with deterministic content', async () => {
    const root = tempDir();
    write(
      root,
      'src/large.ts',
      Array.from({ length: 60 }, (_, index) => `export function symbol${String(index)}() {}\n`).join(''),
    );
    const index = new RepoMapIndex(root, { dbPath: ':memory:' });
    try {
      for (const budget of [0, 1, 7, 32, 80]) {
        const map = await index.buildRepoMap({ maxTokens: budget });
        expect(map.tokenBudget).toBe(budget);
        expect(map.markdown.length).toBeLessThanOrEqual(budget * 4);
        expect(map.estimatedTokens).toBeLessThanOrEqual(budget);
        expect(map.estimatedTokens).toBe(Math.ceil(map.markdown.length / 4));
        expect(readFileSync(join(root, 'src/large.ts'), 'utf8')).toContain('symbol0');
      }
      const first = await index.buildRepoMap({ maxTokens: 32 });
      const second = await index.buildRepoMap({ maxTokens: 32 });
      expect(second.markdown).toBe(first.markdown);
      expect(first.markdown).toContain('src/large.ts');
    } finally {
      index.close();
    }
  });
});
