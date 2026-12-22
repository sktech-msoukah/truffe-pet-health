// Root ESLint 9 flat config (plan D1). Each workspace runs `eslint .`; ESLint
// resolves this file from the workspace directory. Type information comes from
// the nearest tsconfig.json through the typescript-eslint project service.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import i18next from 'eslint-plugin-i18next';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const TS_FILES = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'];
const JS_FILES = ['**/*.js', '**/*.mjs', '**/*.cjs'];
const WEB_FILES = ['apps/web/**/*.ts', 'apps/web/**/*.tsx'];

// Amplify calls that need the admin scope or bypass the server (CL-09, CL-20, A6): use the API endpoints.
const BANNED_AMPLIFY_AUTH = [
  'fetchUserAttributes',
  'updateUserAttributes',
  'updateUserAttribute',
  'setUpTOTP',
  'verifyTOTPSetup',
  'updateMFAPreference',
  'fetchMFAPreference',
  'updatePassword',
  'deleteUser',
];
const NO_GLOBAL_SIGN_OUT = {
  selector:
    "CallExpression[callee.name=/^(signOut|amplifySignOut)$/] > ObjectExpression > Property[key.name='global']",
  message: 'signOut({ global: true }) needs the admin scope: use POST /v1/me/sign-out-all (CL-17).',
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/cdk.out/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/.tmp/**',
      '.specify/**',
      '.claude/**',
    ],
  },

  // Plain JavaScript (config files, scripts): no type information.
  {
    files: JS_FILES,
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  // TypeScript everywhere: type-checked rules.
  {
    files: TS_FILES,
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  // React web app only: hooks and accessibility rules, browser globals.
  {
    files: WEB_FILES,
    extends: [reactHooks.configs.flat.recommended, jsxA11y.flatConfigs.recommended],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'aws-amplify/auth',
              importNames: BANNED_AMPLIFY_AUTH,
              message:
                'Use the server endpoints (/v1/me/*): these Amplify calls need the admin scope (CL-09, CL-20).',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', NO_GLOBAL_SIGN_OUT],
    },
  },

  // User-facing strings must go through i18n (FR-032, NFR-023): no literal JSX
  // text or text attributes in the web app (tests excluded). File inputs are
  // only allowed inside the shared FilePicker (FR-040, CL-16).
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['**/*.test.tsx'],
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          framework: 'react',
          mode: 'jsx-only',
          'jsx-attributes': {
            // Only these attributes carry user-facing text.
            include: ['aria-label', 'title', 'alt', 'placeholder'],
            exclude: ['^(?!(aria-label|title|alt|placeholder)$).*$'],
          },
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'][value.value='file']",
          message: 'Use components/ui/FilePicker (CL-16): raw <input type="file"> is forbidden.',
        },
        NO_GLOBAL_SIGN_OUT,
      ],
    },
  },
  // Dates, times and numbers go through useUserFormat (FR-019, D16): no ad hoc locale formatting.
  {
    files: [
      'apps/web/src/pages/**/*.{ts,tsx}',
      'apps/web/src/admin/**/*.{ts,tsx}',
      'apps/web/src/account/**/*.{ts,tsx}',
    ],
    ignores: ['**/*.test.ts', '**/*.test.tsx', 'apps/web/src/account/useUserFormat.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].map((property) => ({
          property,
          message: 'Use useUserFormat() (FR-019): it applies the account zone and language.',
        })),
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']",
          message: 'Use useUserFormat() (FR-019): it applies the account zone and language.',
        },
        {
          selector:
            "JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'][value.value='file']",
          message: 'Use components/ui/FilePicker (CL-16): raw <input type="file"> is forbidden.',
        },
        NO_GLOBAL_SIGN_OUT,
      ],
    },
  },
  {
    files: ['apps/web/src/components/ui/FilePicker.tsx'],
    rules: { 'no-restricted-syntax': 'off' },
  },

  // Tests: allow console output and non-null assertions on fixtures.
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/test/**/*.ts', 'tests/**/*.ts'],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Must stay last: turns off stylistic rules that conflict with Prettier.
  prettier,
);
