// A small linter for the house rules in CLAUDE.md, nothing more:
// no ternaries, lines under about 120 characters, and no unused names.
// Run it with `npx eslint .` (the branch test workflow runs it too).
export default [
  {
    ignores: [
      'vendor/**',
      'node_modules/**',
      'app/scad/engine/**', // scad: OpenSCAD's own build, copied as it is
    ],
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
    files: ['app/boot.js'],
    languageOptions: {
      sourceType: 'script',
    },
  },
];
