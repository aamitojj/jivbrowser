// Jiv v0.13 brand mark: an original angular robotic-visor "J" (gunmetal shield, steel J, red visor eye).
// Shared by the in-app logo (logo/logo3d.js), the splash and the icon generator (scripts/make-hud-icons.js).
// Static SVG strings only (no network, no eval). viewBox 0 0 100 100.
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const SHIELD = '14,4 86,4 96,14 96,70 80,96 20,96 4,70 4,14';
  const SHIELD_IN = '16.5,8 83.5,8 92,16.5 92,68.8 77.8,92 22.2,92 8,68.8 8,16.5';
  // J: top bar (the visor), right stem, chamfered hook, bottom bar, short left tip
  const J = 'M22 20 H78 V31 H68 V66 L55 80 H33 L22 69 V56 H34 V63.5 L38.5 68 H51 L56 63 V31 H22 Z';
  const J_SMALL = 'M18 17 H82 V33 H71 V67 L57 83 H31 L18 70 V54 H35 V63 L39 67 H51 L55 63 V33 H18 Z';
  const svg = (inner, defs) => `<svg xmlns="${NS}" viewBox="0 0 100 100" aria-hidden="true">${defs ? `<defs>${defs}</defs>` : ''}${inner}</svg>`;
  function shield(id) {
    return svg(`<polygon points="${SHIELD}" fill="url(#${id}g)"/><polygon points="${SHIELD}" fill="url(#${id}h)"/><polygon points="${SHIELD}" fill="none" stroke="url(#${id}e)" stroke-width="2.6" stroke-linejoin="miter"/>`,
      `<linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b4048"/><stop offset=".5" stop-color="#1c1f24"/><stop offset="1" stop-color="#0a0b0d"/></linearGradient>
       <radialGradient id="${id}h" cx=".72" cy=".24" r=".5"><stop offset="0" stop-color="#ff1a1a" stop-opacity=".22"/><stop offset="1" stop-color="#ff1a1a" stop-opacity="0"/></radialGradient>
       <linearGradient id="${id}e" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c9d0d8"/><stop offset=".35" stop-color="#6c747e"/><stop offset=".7" stop-color="#2b2f35"/><stop offset="1" stop-color="#8a929c"/></linearGradient>`);
  }
  function hudLines() {
    return svg(`<polygon points="${SHIELD_IN}" fill="none" stroke="#ff1a1a" stroke-opacity=".55" stroke-width=".7"/>
      <path d="M10 40 V30 M90 40 V30 M30 90 H40 M60 90 H70" stroke="#ff3b3b" stroke-width="1.2" stroke-opacity=".8"/>
      <path d="M8 50 H14 M86 50 H92" stroke="#ff1a1a" stroke-width=".8" stroke-opacity=".6"/>`);
  }
  function jGlyph(id, small) {
    const d = small ? J_SMALL : J;
    return svg(`<path d="${d}" fill="#050506" transform="translate(1.2 1.8)" opacity=".7"/><path d="${d}" fill="url(#${id}s)" stroke="#0b0c0e" stroke-width="${small ? 1.6 : 1}" stroke-linejoin="miter"/>
      <path d="M${small ? '18 17 H82' : '22 20 H78'}" stroke="#ffffff" stroke-opacity=".55" stroke-width=".9"/>`,
    `<linearGradient id="${id}s" x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stop-color="#eef1f4"/><stop offset=".42" stop-color="#a7afb8"/><stop offset=".5" stop-color="#6d7580"/><stop offset="1" stop-color="#c4cad1"/></linearGradient>`);
  }
  /** visor slit across the J's top bar + the red eye. glow 0..1 (taskbar frames pulse it). */
  function visor(id, { glow = 1, small = false } = {}) {
    const y = small ? 21.5 : 23.6; const h = small ? 7 : 4.2; const x0 = small ? 22 : 25; const x1 = small ? 78 : 75;
    const ex = small ? 54 : 57; const ew = small ? 22 : 16;
    const blur = small ? '' : `<filter id="${id}b" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="2.2"/></filter>`;
    return svg(`<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${h}" fill="#070708"/>
      ${small ? '' : `<rect x="${ex - 6}" y="${y - 3}" width="${ew + 12}" height="${h + 6}" fill="#ff1a1a" opacity="${(0.55 * glow).toFixed(3)}" filter="url(#${id}b)"/>`}
      <rect x="${ex}" y="${y + 0.5}" width="${ew}" height="${h - 1}" fill="#ff1a1a" opacity="${(0.55 + 0.45 * glow).toFixed(3)}"/>
      <rect x="${ex + ew * 0.18}" y="${y + h / 2 - (small ? 1 : 0.45)}" width="${ew * 0.64}" height="${small ? 2 : 0.9}" fill="#ffd0d0" opacity="${(0.4 + 0.6 * glow).toFixed(3)}"/>`, blur);
  }
  /** One flat SVG (icons, favicons, installer art). */
  function markSvg({ small = false, glow = 1, id = 'jm' } = {}) {
    const inner = (s) => s.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    return `<svg xmlns="${NS}" viewBox="0 0 100 100" width="100%" height="100%">${inner(shield(id))}${small ? '' : inner(hudLines())}${inner(jGlyph(id, small))}${inner(visor(id, { glow, small }))}</svg>`;
  }
  const api = { shield, hudLines, jGlyph, visor, markSvg, SHIELD, J };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.JivMark = api;
})(typeof window !== 'undefined' ? window : globalThis);
