'use strict';
const { api, $ } = window.jiv;
const p = new URLSearchParams(location.search);
const type = p.get('type') === 'https' ? 'https' : 'danger';
const url = p.get('url') || '';
let host = ''; try { host = new URL(url).hostname; } catch { host = ''; }
document.body.classList.add(type);
if (type === 'danger') {
  document.title = 'Deceptive site ahead';
  $('#title').textContent = 'Deceptive site ahead';
  $('#text').textContent = `${host} looks like an imitation of an official or well-known site. Attackers use look-alike sites to trick you into paying fees, entering passwords, or sharing personal details. Jiv Browser checked this on your PC; nothing was sent anywhere.`;
  $('#more-text').textContent = p.get('reason') || 'The address closely resembles a known official domain but is not it. Use the official site instead (for visas and government services, go through the government\'s own .gov / .gc.ca / .gov.uk domain).';
  $('#proceed').textContent = 'Visit this unsafe site (not recommended)';
} else {
  document.title = 'Connection is not secure';
  $('#title').textContent = 'Connection is not secure';
  $('#text').textContent = `Jiv Browser tried to connect to ${host} using HTTPS, but the site doesn't support it. Attackers on your network could see or change what you send to this site.`;
  $('#more-text').textContent = 'You can turn off "Always use secure connections" in Settings > Privacy and security.';
  $('#proceed').textContent = `Continue to ${host} (not secure)`;
  $('#always-wrap').classList.remove('hidden');
}
$('#url').textContent = url;
$('#back').addEventListener('click', () => api('warning:back'));
$('#details').addEventListener('click', () => $('#more').classList.toggle('hidden'));
$('#proceed').addEventListener('click', (e) => { e.preventDefault(); api('warning:proceed', { type, url, always: $('#always').checked }); });
document.body.dataset.ready = '1';
