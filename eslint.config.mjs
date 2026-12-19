// ESLint flat config for every workspace package. Each package's
// `lint` script runs `eslint .`, which finds this file by walking up.
//
// Formatting is Prettier's job (`pnpm fmt:check`); only rules that catch
// bugs or enforce a project decision belong here.

import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { tsImport } from 'tsx/esm/api';
import tseslint from 'typescript-eslint';

// The wit-clean rules are TypeScript source, so load them through tsx.
const { rules: witCleanRules } = await tsImport(
  './tools/codegen/eslint-rules/wit-clean/index.ts',
  import.meta.url,
);

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/generated/**',
      '**/test-results/**',
      '**/playwright-report/**',
      'shell/src-tauri/**',
      'target/**',
      'wasm-bindings/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // tsc resolves identifiers; no-undef only adds false positives on types.
      'no-undef': 'off',
      'no-console': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['shell/public/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['shell/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // D-036: warnings only. The codegen walker is what hard-fails.
    files: ['tools/codegen/contracts/**/*.ts'],
    plugins: { 'wit-clean': { rules: witCleanRules } },
    rules: Object.fromEntries(
      Object.keys(witCleanRules).map((name) => [`wit-clean/${name}`, 'warn']),
    ),
  },
);
