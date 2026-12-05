'use strict';
/* Jiv Trade – keyboard/focus guard (v0.13.0 desktop QA round 2). Plain script in the renderer (window.JGuard) and a CommonJS
   module for the unit tests. Pure functions over "element-like" objects, so it needs no DOM library to test.
   Why: a view rebuilt (or a field detached) between two keystrokes drops focus to <body>; the next letter then reached the
   global B / S / X hotkeys and opened an order ticket while the user was typing a symbol. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api; else root.JGuard = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const NON_TEXT = /^(button|checkbox|radio|file|submit|reset|range|color|hidden|image)$/i;
  const EDITABLE_SEL = 'input, textarea, select, [role="textbox"], [role="combobox"], [role="searchbox"]';
  /** True when el is (inside) a field the user types into. Buttons, checkboxes etc. do not count. */
  function isTypingTarget(el) {
    if (!el) return false;
    const n = el.nodeType === 3 ? el.parentElement : el;
    if (!n) return false;
    if (n.isContentEditable) return true;
    const ce = typeof n.closest === 'function' && n.closest('[contenteditable=""],[contenteditable="true"],[contenteditable=true]');
    if (ce) return true;
    const f = typeof n.closest === 'function' ? n.closest(EDITABLE_SEL) : null;
    if (!f) return false;
    if (f.tagName === 'INPUT' && NON_TEXT.test(f.type || '')) return false;
    return true;
  }
  const ownsHotkeys = (el) => !!el?.closest?.('[data-local-hotkeys]');
  const printable = (e) => !!e && typeof e.key === 'string' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
  /** Hotkey gate. Feed it every keydown (capture phase) with note(); ask allow() before acting on a hotkey.
      allow() is false when the key target OR the focused element is editable, while composing (IME), and for `quietMs`
      after the user last typed into a field with no pointer click since (focus lost mid-typing ⇒ keys land on <body>). */
  function createHotkeyGuard({ now = () => Date.now(), quietMs = 1500 } = {}) {
    let typedAt = 0;
    return {
      note(e) {
        if (!e) return;
        if (isTypingTarget(e.target)) { if (printable(e) || e.key === 'Backspace' || e.key === 'Delete') typedAt = now(); else if (['Escape', 'Enter', 'Tab'].includes(e.key)) typedAt = 0; }
      },
      pointer() { typedAt = 0; }, // a deliberate click/tap elsewhere ends the typing session
      allow(e, active) {
        if (!e) return false;
        if (e.isComposing || e.keyCode === 229) return false;
        if (isTypingTarget(e.target) || isTypingTarget(active) || ownsHotkeys(e.target) || ownsHotkeys(active)) return false;
        if (typedAt && now() - typedAt < quietMs) { if (printable(e)) typedAt = now(); return false; } // keep swallowing while the burst continues
        return true;
      },
      get typedAt() { return typedAt; },
    };
  }
  /** Remember the focused typing field inside `container` (and its selection) before a view is rebuilt. */
  function captureFocus(container, doc) {
    const a = doc && doc.activeElement; if (!a || !container || !container.contains || !container.contains(a) || !isTypingTarget(a)) return null;
    let start = null; let end = null; try { start = a.selectionStart; end = a.selectionEnd; } catch { /* not a text field */ }
    return { el: a, start, end };
  }
  /** After the rebuild: give focus back to the same field if it is still in the page and focus fell to <body>. */
  function restoreFocus(snap, doc) {
    if (!snap || !snap.el || !snap.el.isConnected) return false;
    const a = doc.activeElement; if (a === snap.el) return true; if (a && a !== doc.body && a !== doc.documentElement) return false; // the user moved on – do not steal
    try { snap.el.focus({ preventScroll: true }); if (snap.start != null && typeof snap.el.setSelectionRange === 'function') snap.el.setSelectionRange(snap.start, snap.end); } catch { /* ignore */ }
    return doc.activeElement === snap.el;
  }
  return { isTypingTarget, createHotkeyGuard, captureFocus, restoreFocus, printable };
});
