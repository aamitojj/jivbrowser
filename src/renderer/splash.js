// Splash: animated logo + version (from the URL hash). No IPC, no network.
(function () {
  window.JivLogo.mount(document.getElementById('logo'), { size: 130 });
  const v = new URLSearchParams(location.hash.slice(1)).get('v');
  document.getElementById('ver').textContent = v ? `Version ${v} · starting…` : 'Starting…';
})();
