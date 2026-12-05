self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => {
  fetch('/echo', { cache: 'no-store' }).then((r) => r.json()).then((j) => e.source.postMessage({ ua: navigator.userAgent, brands: navigator.userAgentData && navigator.userAgentData.brands, hdr: j.headers['user-agent'] }));
});
