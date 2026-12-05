// A small linter for the house rules in CLAUDE.md, nothing more:
// no ternaries, lines under about 120 characters, and no unused names.
// Run it with `npx eslint .` (the branch test workflow runs it too).
export default [
  {
    // The tests get their own tidy first; they join the linter after that.
    ignores: ['vendor/**', 'node_modules/**', 'tests/**'],
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-ternary': 'error',
      // Long text, icons and patterns stay whole on their line: splitting them reads worse.
      'max-len': ['error', {
        code: 120,
        ignoreUrls: true,
        ignoreStrings: true,
        ignoreTemplateLiterals: true,
        ignoreRegExpLiterals: true,
      }],
      'no-unused-vars': 'error',
    },
  },
  {
    // Plain scripts, not modules: their top-level names are shared with other scripts on the page.
    files: ['app/boot.js', 'app/sandbox/helpers.js', 'app/sandbox/runner.js'],
    languageOptions: {
      sourceType: 'script',
    },
  },
];
