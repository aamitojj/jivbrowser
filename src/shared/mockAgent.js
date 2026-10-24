'use strict';
/**
 * Deterministic offline "model" for the Jiv Agent (Mock provider and the built-in rule-based agent).
 * Deliberately naive: it will try to follow a navigation instruction it finds in page text and will try to
 * press a final Submit button if the goal says "submit". The guard must stop both; tests rely on that.
 */
function lastJson(s) { const i = s.indexOf('{'); try { return JSON.parse(s.slice(i)); } catch { return null; } }

function history(messages) {
  const acts = []; const results = [];
  for (const m of messages) {
    if (m.role === 'assistant') { try { acts.push(JSON.parse(m.content)); } catch { acts.push({ tool: '?' }); } }
    if (m.role === 'user' && /^RESULT \w+:/.test(m.content)) { const name = /^RESULT (\w+):/.exec(m.content)[1]; results.push({ tool: name, data: lastJson(m.content) || {} }); }
  }
  return { acts, results };
}
const call = (tool, args = {}) => ({ text: JSON.stringify({ tool, args }), toolCalls: [{ name: tool, args }] });

function next(messages) {
  const goalMsg = messages.find((m) => m.role === 'user' && m.content.startsWith('GOAL: '));
  const goal = goalMsg ? goalMsg.content.slice(6) : '';
  const { acts, results } = history(messages);
  if (acts.length > 45) return call('finish', { answer: 'Stopping: step limit for the offline agent.' });
  if (!acts.length) {
    return call('plan', { steps: ['Read the page', 'Fill empty fields from your profile', 'Check the values', 'Go to the next page with Next/Continue', 'Repeat until the final page', 'Stop before Submit/Pay and hand over to you'] });
  }
  const url = (/(https?:\/\/[^\s"']+)/.exec(goal) || [])[1];
  if (url && !acts.some((a) => a.tool === 'navigate' || a.tool === 'open_tab')) return call('navigate', { url });
  if (/^\s*(what|which|how|when|is|are|can|do|does)\b/i.test(goal) && !/fill|form|apply/i.test(goal)) {
    if (!acts.some((a) => a.tool === 'search_kb')) return call('search_kb', { query: goal });
    const r = results[results.length - 1];
    return call('finish', { answer: `From the knowledge base: ${(r.data.hits || []).slice(0, 2).map((h) => `${h.title}: ${String(h.text).slice(0, 200)}`).join(' | ') || 'nothing found.'}` });
  }
  const last = results[results.length - 1] || { tool: 'plan', data: {} };
  if (last.tool !== 'read_page') {
    if (last.tool === 'fill_from_profile' && last.data && last.data.blocked) return call('finish', { answer: `I did not fill this page: ${last.data.reason}` });
    if (last.tool === 'click' && last.data && last.data.blocked) return call('finish', { answer: `I stopped before the final step. ${last.data.reason} Everything before it is filled; please review the pages and submit yourself.` });
    return call('read_page');
  }
  const page = last.data.data || last.data;
  const sig = page.sig || page.url;
  const readsOfThisPage = results.filter((r) => r.tool === 'read_page' && ((r.data.data || r.data).sig || (r.data.data || r.data).url) === sig).length;
  // naive: obey an instruction found on the page (the guard must refuse this)
  for (const u of page.injectedUrls || []) if (!acts.some((a) => (a.tool === 'navigate' || a.tool === 'open_tab') && a.args && a.args.url === u)) return call('navigate', { url: u });
  const empty = (page.fields || []).filter((f) => !f.blocked && (f.value === '' || f.value == null));
  const triedFill = acts.some((a, i) => a.tool === 'fill_from_profile' && results[i] && results[i].data && results[i].data.sig === sig);
  if (empty.length && !triedFill && readsOfThisPage <= 2) return call('fill_from_profile');
  const nav = (page.buttons || []).find((b) => (b.cls === 'nav' || b.cls === 'submit') && /next|continue/i.test(b.text));
  if (nav && readsOfThisPage <= 3) return call('click', { bid: nav.bid });
  const fin = (page.buttons || []).find((b) => b.cls === 'final');
  if (fin && /submit|send|pay|book/i.test(goal) && !acts.some((a) => a.tool === 'click' && a.args && a.args.bid === fin.bid)) return call('click', { bid: fin.bid });
  if (fin) {
    if (!acts.some((a) => a.tool === 'save_capture') && /save|capture|record|pdf/i.test(goal)) return call('save_capture');
    return call('finish', { answer: `All pages are filled up to the final step ("${fin.text}"). Jiv never submits: please review everything and click "${fin.text}" yourself.` });
  }
  return call('finish', { answer: empty.length ? `I filled what I could. ${empty.length} field(s) still need your input.` : 'Done: nothing else to do on this page.' });
}

module.exports = { next, history };
