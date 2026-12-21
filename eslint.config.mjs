import js from '@eslint/js'
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs'
import { defineConfig, globalIgnores } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// apps/web keeps its own Next.js config and is linted from its workspace.
export default defineConfig([
  globalIgnores([
    '**/dist/**',
    '**/dist-terminal/**',
    '**/out/**',
    '**/coverage/**',
    '**/.cache/**',
    '**/.expo/**',
    '**/.wrangler/**',
    '**/storybook-static/**',
    '**/playwright-report/**',
    '**/test-results/**',
    '**/e2e/.artifacts/**',
    '**/e2e/.report/**',
    'apps/web/**',
    'apps/desktop/build/generated/**',
    'apps/desktop/native/**/.build/**',
    'apps/desktop/native/**/build/**',
    'apps/mobile/android/**',
    'apps/mobile/ios/**',
    'apps/mobile/src/generated-*.ts',
    'packages/chat-view/src/generated-*.ts',
    // Gitignored scratch. Absent on CI, and local copies include third-party
    // types that fail the release lint gate.
    'docs/temp/**',
  ]),
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      comments.recommended,
    ],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // A disable must say why the rule does not apply.
      '@eslint-community/eslint-comments/require-description': ['error', { ignore: ['eslint-enable'] }],
      // Errors, not warnings, so CI fails on them.
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/incompatible-library': 'error',
      // `_name` marks a binding that must exist (callback position, rest omit) but is unused.
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
    },
  },
  {
    // CommonJS sources: Electron builder hooks and Expo/Metro configs.
    files: ['**/*.cjs', 'apps/mobile/*.js', 'apps/mobile/plugins/**/*.js'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['apps/chrome-extension/**'],
    languageOptions: { globals: globals.webextensions },
  },
  {
    files: ['apps/mobile/**'],
    languageOptions: { globals: { __DEV__: 'readonly' } },
  },
])
