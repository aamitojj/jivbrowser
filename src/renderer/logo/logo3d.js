// Jiv animated 3D logo (vector re-drawing of the user's logo: teal rounded square, browser window shaped as a 'J',
// three window dots and an atom/globe). window.JivLogo.mount(parent, { size, mode: 'full'|'mini'|'flat' }).
// No network, no eval: static markup only, built by this file.
(function () {
  'use strict';
  let n = 0;
  const NS = 'http://www.w3.org/2000/svg';
  // 'J' = window title bar + right stroke + bottom hook (viewBox 0 0 100 100)
  const J = 'M16 16 Q16 12.5 19.5 12.5 H73 Q79 12.5 79 18.5 V63 A25 25 0 0 1 54 88 H34 A10 10 0 0 1 34 68 H49 A13 13 0 0 0 62 55 V28 Q62 24 58 24 H16 Z';
  function svg(id, inner) { return `<svg xmlns="${NS}" viewBox="0 0 100 100" aria-hidden="true"><defs>${inner.defs || ''}</defs>${inner.body}</svg>`; }
  function build(size, mode) {
    const id = 'jl' + (++n);
    const root = document.createElement('div');
    root.className = 'jl' + (mode && mode !== 'full' ? ' ' + mode : '');
    root.style.setProperty('--s', size + 'px');
    root.setAttribute('role', 'img'); root.setAttribute('aria-label', 'Jiv Browser logo');
    const base = svg(id, {
      defs: `<linearGradient id="${id}b" x1="0" y1="0.15" x2="1" y2="0.85"><stop offset="0" stop-color="#055a6a"/><stop offset=".45" stop-color="#0a8a97"/><stop offset="1" stop-color="#14d9d8"/></linearGradient>
             <radialGradient id="${id}r" cx=".9" cy=".55" r=".55"><stop offset="0" stop-color="#2af0e8" stop-opacity=".75"/><stop offset="1" stop-color="#2af0e8" stop-opacity="0"/></radialGradient>
             <radialGradient id="${id}v" cx=".2" cy=".85" r=".6"><stop offset="0" stop-color="#003845" stop-opacity=".45"/><stop offset="1" stop-color="#003845" stop-opacity="0"/></radialGradient>`,
      body: `<rect width="100" height="100" rx="22" fill="url(#${id}b)"/><rect width="100" height="100" rx="22" fill="url(#${id}r)"/><rect width="100" height="100" rx="22" fill="url(#${id}v)"/>`,
    });
    const body = svg(id, {
      defs: `<linearGradient id="${id}w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#003c48" stop-opacity=".35"/><stop offset="1" stop-color="#003c48" stop-opacity="0"/></linearGradient>`,
      body: `<path d="M16 24 H62 V55 A13 13 0 0 1 49 68 H34 A10 10 0 0 0 24.6 74.5 L16 66 Z" fill="url(#${id}w)"/><path d="M16 24 V62" stroke="#5ff2ea" stroke-opacity=".25" stroke-width=".8"/>`,
    });
    const j = svg(id, {
      defs: `<linearGradient id="${id}j" x1="0.1" y1="0.9" x2="0.9" y2="0.1"><stop offset="0" stop-color="#0a9fba"/><stop offset=".55" stop-color="#14d3d9"/><stop offset="1" stop-color="#4ef3e6"/></linearGradient>
             <linearGradient id="${id}t" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0e9fa8"/><stop offset="1" stop-color="#22dcd6"/></linearGradient>
             <filter id="${id}s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.8" flood-color="#00313b" flood-opacity=".45"/></filter>`,
      body: `<path d="${J}" fill="url(#${id}j)" filter="url(#${id}s)"/><path d="M19.5 12.5 H73 Q79 12.5 79 18.5 V24 H16 V16 Q16 12.5 19.5 12.5 Z" fill="url(#${id}t)" opacity=".55"/><path d="M20 13.3 H75" stroke="#fff" stroke-opacity=".35" stroke-width=".7" stroke-linecap="round"/>`,
    });
    const ring = `<svg xmlns="${NS}" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9.3" fill="none" stroke="#fff" stroke-width="1"/></svg>`;
    const orb = (rot) => `<svg xmlns="${NS}" viewBox="0 0 20 20"><g transform="rotate(${rot} 10 10)"><ellipse cx="10" cy="10" rx="9.3" ry="4.6" fill="none" stroke="#fff" stroke-width=".85"/><circle cx="19.3" cy="10" r="1.25" fill="#fff"/><circle cx=".7" cy="10" r="1.25" fill="#fff"/></g></svg>`;
    root.innerHTML = `<div class="jl-rig">
      <div class="jl-l jl-base">${base}</div>
      <div class="jl-l jl-body">${body}</div>
      <div class="jl-l jl-j">${j}</div>
      <div class="jl-l jl-top"><i class="jl-dot d1"></i><i class="jl-dot d2"></i><i class="jl-dot d3"></i></div>
      <div class="jl-atom">${ring}<div class="jl-l jl-orb">${orb(45)}</div><div class="jl-l jl-orb o2">${orb(-45)}</div></div>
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
