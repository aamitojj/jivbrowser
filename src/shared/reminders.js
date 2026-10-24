'use strict';
/**
 * Local reminders (appointments, deadlines) + automatic alerts derived from the profile
 * (passport expiry, upcoming trip). Everything stays on this PC (encrypted with the profile key).
 */
const DAY = 864e5;

function newReminder({ title, date, note }) {
  const d = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.exec(String(date || ''));
  if (!d || !String(title || '').trim()) throw new Error('A reminder needs a title and a date (YYYY-MM-DD or YYYY-MM-DDTHH:MM).');
  return { id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, title: String(title).slice(0, 200), date: d[0], note: String(note || '').slice(0, 500), done: false };
}

/** Alerts to show now. Each: {id, level, text, date}. `notified` = set of ids already shown today. */
function computeAlerts(profile = {}, reminders = [], now = Date.now()) {
  const out = [];
  for (const r of reminders) {
    if (r.done) continue;
    const t = Date.parse(r.date.length === 10 ? r.date + 'T09:00' : r.date);
    const days = (t - now) / DAY;
    if (days < -1) out.push({ id: r.id, level: 'warn', text: `Overdue: ${r.title} (${r.date})`, date: r.date });
    else if (days <= 3) out.push({ id: r.id, level: 'info', text: `${days < 1 ? 'Today/soon' : `In ${Math.ceil(days)} days`}: ${r.title} (${r.date})`, date: r.date });
  }
  if (profile.passportExpiryDate) {
    const exp = Date.parse(profile.passportExpiryDate);
    const ref = profile.intendedDepartureDate ? Date.parse(profile.intendedDepartureDate) : now;
    const m = (exp - Math.max(ref, now)) / (30.44 * DAY);
    if (exp < now) out.push({ id: 'passport-expired', level: 'danger', text: `Your passport expired on ${profile.passportExpiryDate}.` });
    else if (m < 6) out.push({ id: 'passport-6m', level: 'warn', text: `Passport expires ${profile.passportExpiryDate}: under 6 months ${profile.intendedDepartureDate ? 'after your trip' : 'from now'}. Many countries refuse entry or visas.` });
  }
  if (profile.intendedArrivalDate) {
    const days = (Date.parse(profile.intendedArrivalDate) - now) / DAY;
    if (days > 0 && days < 21) out.push({ id: 'trip-soon', level: 'info', text: `Your trip starts in ${Math.ceil(days)} days (${profile.intendedArrivalDate}). Check your visa status and documents.` });
  }
  return out;
}

/** Very small natural-language parser for "remind me ... on 2026-11-05". Returns {title,date}|null. */
function parseReminderText(text) {
  const m = /remind(?: me)?(?: to| about)?\s+(.+?)\s+(?:on|at|by)\s+(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?)/i.exec(String(text));
  return m ? { title: m[1].trim(), date: m[2].replace(' ', 'T') } : null;
}

module.exports = { newReminder, computeAlerts, parseReminderText };
