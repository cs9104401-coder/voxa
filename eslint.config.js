'use strict';

// ESLint flat config for Voxa. The static checks in scripts/verify.cjs cover the
// project's own invariants (IPC pairing, sender validation, secrets); this covers
// the language rules those checks never look at.
//
// The renderer and the preload script see the DOM; main and lib see Node. Both
// are listed per directory so `no-undef` means something in each.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'build/**',
      '.git/**',
      '.fast/**',
      '.scratch/**',
      '.claude/**',
      '.opencode/**',
      '.venv*/**',
      '__pycache__/**',
      'reference/**',
      'assets/**',
      'whisper-server/**',
      'asr/**'
    ]
  },
  js.configs.recommended,
  {
    files: ['**/*.{cjs,js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node }
    },
    rules: {
      // A caught error that is deliberately ignored is a decision, not a bug;
      // an unused function argument is usually a signature this code must keep.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      // Empty catch blocks are how this code says "best effort, nothing to do";
      // an empty function body still needs a comment to say the same thing.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // `var` is load-bearing in the renderer: the pages load several classic
      // scripts that share top-level bindings through `window`. Converting to
      // `let` would stop those bindings reaching the other files.
      'no-var': 'off',
      // Rethrown errors here are rebuilt as user-facing messages; attaching the
      // original as `cause` would put stack text into the log and the UI.
      'preserve-caught-error': 'off',
      // `== null` is the idiomatic check for both null and undefined.
      eqeqeq: ['error', 'smart'],
      'prefer-const': ['error', { destructuring: 'all' }],
      'no-throw-literal': 'error',
      'no-return-await': 'error',
      'no-self-compare': 'error',
      'no-unmodified-loop-condition': 'error'
    }
  },
  {
    files: ['renderer/**/*.js', 'preload.cjs', 'scripts/prepare-companion/**/*.js'],
    languageOptions: {
      globals: { ...globals.browser }
    }
  }
];
