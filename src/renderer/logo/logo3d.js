// Jiv animated 3D logo – v0.13 HUD mark (gunmetal shield, steel angular 'J', red visor eye + reticle; see theme/jiv-mark.js). window.JivLogo.mount(parent, { size, mode: 'full'|'mini'|'flat' }).
// No network, no eval: static markup only, built by this file.
(function () {
  'use strict';
  let n = 0;
  const NS = 'http://www.w3.org/2000/svg';
  function build(size, mode) {
    const id = 'jl' + (++n);
    const root = document.createElement('div');
    root.className = 'jl hudmark' + (mode && mode !== 'full' ? ' ' + mode : '');
    root.style.setProperty('--s', size + 'px');
    root.setAttribute('role', 'img'); root.setAttribute('aria-label', 'Jiv Browser logo');
    const M = window.JivMark; const small = size < 40;
    // targeting reticle around the visor eye (spins slowly; transform-only animation)
    const ret = (rot) => `<svg xmlns="${NS}" viewBox="0 0 20 20"><g transform="rotate(${rot} 10 10)" fill="none" stroke="#ff1a1a" stroke-width=".9"><path d="M10 .8 A9.2 9.2 0 0 1 19.2 10"/><path d="M10 19.2 A9.2 9.2 0 0 1 .8 10"/><path d="M10 0 V3 M20 10 H17 M10 20 V17 M0 10 H3" stroke-width=".7"/></g></svg>`;
    root.innerHTML = `<div class="jl-rig">
      <div class="jl-l jl-base">${M.shield(id)}</div>
      <div class="jl-l jl-body">${small ? '' : M.hudLines()}</div>
      <div class="jl-l jl-j">${M.jGlyph(id, small)}</div>
      <div class="jl-l jl-top">${M.visor(id + 'v', { small })}<i class="jl-dot d1"></i></div>
      <div class="jl-atom"><div class="jl-l jl-orb">${ret(0)}</div><div class="jl-l jl-orb o2">${ret(45)}</div></div>
      <div class="jl-l jl-gloss"><div class="jl-sweep"></div></div>
    </div>`;
    return root;
  }
  function mount(parent, opts) {
    const o = opts || {};
    const el = build(o.size || 96, o.mode || 'full');
    if (o.replace) parent.replaceChildren(el); else parent.appendChild(el);
    return el;
  }
  window.JivLogo = { mount, build };
})();
