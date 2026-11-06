'use strict';
/**
 * Chrome-style "click selects the whole address" for a plain <input>. Without it, the focus handler's select() is
 * undone by the mouseup that follows the first click, the caret lands at the end and new typing is APPENDED to the
 * old text (e.g. a leftover "h" + "https://example.com/" → "hhttps://example.com/", which then goes to search).
 * Pure DOM wiring; window.JivOmniboxFocus in the UI, module.exports in tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.JivOmniboxFocus = api;
}(typeof self !== 'undefined' ? self : this, () => {
  function attach(input, doc) {
    let down = null;
    // DOM focus can stay on the input while another view (the page) has keyboard focus, so check hasFocus() too
    input.addEventListener('mousedown', (e) => { down = (doc.activeElement !== input || (typeof doc.hasFocus === 'function' && !doc.hasFocus())) ? { x: e.clientX || 0, y: e.clientY || 0 } : null; });
    input.addEventListener('mouseup', (e) => {
      if (!down) return;
      const moved = Math.abs((e.clientX || 0) - down.x) + Math.abs((e.clientY || 0) - down.y);
      down = null;
      // a plain first click selects everything like Chrome; a drag on the first click keeps the user's selection
      if (moved < 4) { e.preventDefault(); input.select(); }
    });
    input.addEventListener('focus', () => input.select());
  }
  return { attach };
}));
