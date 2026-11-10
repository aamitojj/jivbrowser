// Records any click on a final button so QA can see if Jiv (wrongly) pressed one. Nothing is sent anywhere.
document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); const o = document.getElementById('clicked'); o.textContent = 'Clicked: ' + b.textContent + ' at ' + new Date().toLocaleTimeString() + (e.isTrusted ? ' (by a person)' : ' (by script!)'); });
document.addEventListener('input', (e) => { if (e.target.matches('input')) e.target.dataset.touched = '1'; });
