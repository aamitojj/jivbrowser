'use strict';
/* Jiv mascot: shows the agent state, drags with the mouse, click opens the agent panel. */
const wrap = document.getElementById('wrap');
const badge = document.getElementById('badge');
const bulb = document.getElementById('bulb');
const mouth = document.getElementById('mouth');
const shieldPath = document.getElementById('shieldPath');
const shieldIcon = document.getElementById('shieldIcon');
const COLORS = { idle: '#0c9aa6', thinking: '#a142f4', working: '#f29900', 'needs-you': '#ea4335', done: '#1e8e3e', paused: '#80868b', stopped: '#80868b', error: '#d93025' };
const TIPS = { idle: 'Jiv is ready – click to give me a task', thinking: 'Jiv is thinking…', working: 'Jiv is working…', 'needs-you': 'Jiv needs you', done: 'Done!', paused: 'Paused', stopped: 'Stopped', error: 'Something went wrong' };

function render(s) {
  const off = s.aiMode === 'normal';
  const st = off ? 'stopped' : (COLORS[s.state] ? s.state : 'idle');
  wrap.className = st + (off ? ' ai-off' : '');
  bulb.setAttribute('fill', COLORS[st]);
  badge.textContent = '';
  if (st === 'thinking') badge.textContent = '…';
  else if (st === 'working') { const g = document.createElement('span'); g.id = 'gear'; g.textContent = '⚙'; badge.appendChild(g); }
  else if (st === 'needs-you') badge.textContent = '!';
  else if (st === 'done') badge.textContent = '✓';
  else if (st === 'paused') badge.textContent = 'II';
  mouth.setAttribute('d', st === 'done' ? 'M30 43 Q38 51 46 43' : st === 'needs-you' ? 'M33 46 Q38 42 43 46' : st === 'thinking' ? 'M34 45 L42 45' : 'M32 44 Q38 48 44 44');
  if (s.locked) { shieldPath.setAttribute('fill', '#5f6368'); shieldIcon.setAttribute('d', 'M8 12 h8 v7 h-8 z M9.5 12 v-2.5 a2.5 2.5 0 0 1 5 0 V12'); } else { shieldPath.setAttribute('fill', '#1e8e3e'); shieldIcon.setAttribute('d', 'M7.5 13 L10.8 16.2 L16.8 9.6'); }
  wrap.setAttribute('aria-label', off ? 'Jiv panel (AI is off)' : 'Jiv panel');
  wrap.title = off ? 'AI is off (Normal mode) – click to open or hide the Jiv panel\n(drag to move)' : `${TIPS[st]}${s.note ? ' – ' + String(s.note).slice(0, 120) : ''}\nGuard on: never submits, pays or types passwords${s.locked ? '\nProfile locked' : ''}${s.slots ? '\nSlot watcher running' : ''}\n(drag to move)`;
}
window.jiv.onState(render);
render({ state: 'idle', aiMode: 'normal' });

let start = null; let last = null; let moved = false;
wrap.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; wrap.setPointerCapture(e.pointerId); start = last = { x: e.screenX, y: e.screenY }; moved = false; });
wrap.addEventListener('pointermove', (e) => {
  if (!start) return;
  const dx = e.screenX - last.x; const dy = e.screenY - last.y;
  if (!moved && Math.abs(e.screenX - start.x) + Math.abs(e.screenY - start.y) < 5) return;
  moved = true; wrap.classList.add('drag'); last = { x: e.screenX, y: e.screenY };
  if (dx || dy) window.jiv.drag(dx, dy);
});
wrap.addEventListener('pointerup', () => { if (!start) return; if (moved) window.jiv.dragEnd(); else window.jiv.click(); start = null; wrap.classList.remove('drag'); });
wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.jiv.click(); });
