import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  {
    ignores: [
      'dist',
      'dist-electron',
      'release',
      'node_modules',
      '.venv',
      'data',
      'coverage',
      'backups',
    ],
  },
  {
    files: ['**/*.{ts,tsx,cts}'],
    extends: [js.configs.recommended, ...tseslint.configs.strictTypeChecked],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: {
        project: ['./tsconfig.app.json', './tsconfig.node.json', './tsconfig.desktop.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],

      // Strict code and architectural boundaries
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'zod',
              importNames: ['z'],
              message:
                'Named imports only — the `z` namespace defeats tree-shaking and costs ~20 kB gzipped.',
            },
          ],
          patterns: [
            {
              group: ['firebase/*'],
              message:
                'Only declared boundary modules under src/core/data may import Firebase.',
            },
            {
              group: ['../**/desktop/*', 'desktop/*'],
              message:
                'Renderer code must never import desktop/ internals directly; import contracts from @shared/ipc instead.',
            },
          ],
        },
      ],
    },
  },
  {
    // Shared IPC contracts are strictly pure TypeScript: no Electron, Node, Firebase, or renderer deps.
    files: ['shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['electron', 'node:*', 'firebase/*', '@/core/*', '@/features/*', '**/desktop/*', '**/src/*'] },
          ],
        },
      ],
    },
  },
  {
    // Explicit Firebase SDK boundary: only data-layer modules and domain type definitions may import firebase/*.
    files: [
      'src/core/data/**/*.ts',
      'src/types/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'zod',
              importNames: ['z'],
              message: 'Named imports only — avoid importing the full `z` namespace.',
            },
          ],
          patterns: [
            {
              group: ['../**/desktop/*', 'desktop/*'],
              message: 'Renderer code must never import desktop/ internals directly.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/core/utils/log.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['desktop/**/*.{ts,cts}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'zod',
              importNames: ['z'],
              message: 'Named imports only.',
            },
          ],
          patterns: [
            {
              group: ['firebase/*', '**/src/*'],
              message: 'Electron main modules must not import renderer code or Firebase.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.ts'],
    languageOptions: { globals: globals.node },
    rules: { 'no-console': 'off' },
  },
  {
    files: ['vite.config.ts', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
    rules: { '@typescript-eslint/no-unsafe-assignment': 'off' },
  },
);
