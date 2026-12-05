'use strict';
const js = require('@eslint/js');
const globals = require('globals');
module.exports = [
  { ignores: ['dist/**', 'node_modules/**', 'tests/fixtures/vendor/**', 'kb/**', 'src/renderer/trading/vendor/**', 'src/preload/page-preload.bundle.js'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }], 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
  { files: ['src/renderer/raster.js'], languageOptions: { sourceType: 'module' } },
  { files: ['src/renderer/**', 'src/preload/page-preload.js', 'tests/fixtures/**'], languageOptions: { globals: { ...globals.browser, React: 'readonly', ReactDOM: 'readonly' } } },
];
