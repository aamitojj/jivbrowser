// Render-only page used by scripts/render-logo.js (frames, GIF/MP4, taskbar frames). Reads options from the URL hash.
(function () {
  const q = new URLSearchParams(location.hash.slice(1));
  const size = Number(q.get('size') || 256);
  if (q.get('bg') === 'light') document.body.classList.add('light');
  const stage = document.getElementById('stage');
  if (q.get('compare')) { const img = document.createElement('img'); img.src = '../assets/logo.png'; img.width = size; img.height = size; stage.appendChild(img); }
  window.JivLogo.mount(stage, { size, mode: q.get('mode') || 'full' });
  // deterministic frame stepping: pause every animation and seek to t (ms)
  window.__seek = (t) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = t; } return document.getAnimations().length; };
})();
