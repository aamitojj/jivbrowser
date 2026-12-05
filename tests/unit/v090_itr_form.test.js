'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const F = require('../../src/renderer/internal/itr-form');

test('itr form: edits are collected; an empty secret box keeps the stored value', () => {
  assert.deepEqual(F.collectEdits([{ name: 'salary171', kind: 'input', value: '100' }, { name: 'pan', kind: 'secret', value: '' }, { name: 'aadhaar', kind: 'secret', value: '123412341234' }]), { salary171: '100', aadhaar: '123412341234' });
});
test('itr form: secrets show the masked value from main after save', () => {
  assert.deepEqual(F.secretStatus({ pan: '••••••234F', has_pan: true }, 'pan'), { text: 'Saved: ••••••234F', placeholder: 'Type to replace' });
  assert.equal(F.secretStatus({}, 'pan').text, 'Not saved');
});
function clock() { let id = 0; const q = []; return { schedule: (fn, ms) => { q.push({ h: ++id, fn, ms }); return id; }, unschedule: (h) => { const i = q.findIndex((x) => x.h === h); if (i >= 0) q.splice(i, 1); }, tick: () => { const x = q.shift(); if (x) x.fn(); }, q }; }
test('itr form: autosave on change (debounced), flush before section change/compare, no overlap, retry after failure', async () => {
  const c = clock(); let val = { salary171: '1' }; const saves = []; let fail = false;
  const a = F.createAutosaver({ collect: () => ({ ...val }), save: async (e) => { if (fail) throw new Error('x'); saves.push(e); return e; }, schedule: c.schedule, unschedule: c.unschedule });
  a.touch(); val = { salary171: '12' }; a.touch(); val = { salary171: '123' }; a.touch();
  assert.equal(c.q.length, 1, 'debounced'); c.tick(); await a.flush();
  assert.deepEqual(saves[0], { salary171: '123' });
  // section change without pressing Save: typing, then immediately navigating → flushed
  val = { salary171: '123', d80C: '150000' }; a.touch(); const ok = await a.flush();
  assert.equal(ok, true); assert.deepEqual(saves.at(-1), { salary171: '123', d80C: '150000' }); assert.equal(c.q.length, 0);
  fail = true; a.touch(); assert.equal(await a.flush(), false); assert.equal(a.pending, true, 'failed save stays pending');
  fail = false; assert.equal(await a.flush(), true); assert.equal(a.pending, false);
});
test('itr page: autosave is wired to input/change/blur, step buttons, Back, Recalculate and Save & compare', () => {
  const js = fs.readFileSync(path.join(__dirname, '../../src/renderer/internal/itr.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../../src/renderer/internal/itr.html'), 'utf8');
  assert.match(html, /<script src="itr-form\.js"><\/script><script src="itr\.js">/);
  for (const ev of ['input', 'change', 'focusout']) assert.ok(js.includes(`$('#form').addEventListener('${ev}'`), ev);
  assert.match(js, /onclick: async \(\) => \{ await saveNow\(\); cur = i; renderForm\(\); \}/);
  assert.match(js, /\$\('#prevBtn'\)\.addEventListener\('click', async \(\) => \{ await saveNow\(\);/);
  assert.match(js, /\$\('#calcBtn'\)\.addEventListener\('click', async \(\) => \{ await saveNow\(\); calc\(\); \}\)/);
  assert.match(js, /\$\('#nextBtn'\)[^\n]*await saveNow\(\)[^\n]*calc\(\)/);
  assert.match(js, /F\.secretStatus\(saved, q\.key\)/);
});
