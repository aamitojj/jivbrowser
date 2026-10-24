'use strict';
/**
 * Dev-only: copies the real widget libraries used by tests/fixtures/widgets.html into tests/fixtures/vendor
 * (jQuery 3.7.1, select2 4.0.13, jQuery UI 1.14.1 datepicker) and bundles a react-select 5.10.2 control with esbuild.
 * These are devDependencies; none of them ship in the app.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const V = path.join(ROOT, 'tests', 'fixtures', 'vendor');
const nm = (p) => path.join(ROOT, 'node_modules', p);
const copy = (from, to) => { fs.copyFileSync(nm(from), path.join(V, to)); console.log('copied', to); };
copy('jquery/dist/jquery.min.js', 'jquery.min.js');
copy('select2/dist/js/select2.min.js', 'select2.min.js');
copy('select2/dist/css/select2.min.css', 'select2.min.css');
copy('jquery-ui/dist/jquery-ui.min.js', 'jquery-ui.min.js');
copy('jquery-ui/dist/themes/base/jquery-ui.min.css', 'jquery-ui.min.css');
require('esbuild').buildSync({
  entryPoints: [path.join(ROOT, 'tests', 'fixtures', 'src', 'react-select-entry.jsx')],
  bundle: true, minify: true, format: 'iife', target: 'chrome120', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(V, 'react-select.bundle.js'), legalComments: 'none', logLevel: 'info',
});
fs.writeFileSync(path.join(V, 'NOTICE.txt'), 'Test fixtures only (not shipped in the app). All MIT licensed:\n- jQuery 3.7.1 (OpenJS Foundation)\n- select2 4.0.13\n- jQuery UI 1.14.1 (OpenJS Foundation)\n- react-select 5.10.2 + React 18 / react-dom 18 (Meta) + emotion, bundled with esbuild\n- react/react-dom production UMD (Meta)\n');
