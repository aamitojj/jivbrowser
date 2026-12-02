'use strict';

const validTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

function normalizeSchedule(current, patch) {
  const start = validTime(patch?.start) ? patch.start : validTime(current?.start) ? current.start : '23:00';
  const end = validTime(patch?.end) ? patch.end : validTime(current?.end) ? current.end : '07:00';
  const enabled = typeof patch?.enabled === 'boolean' ? patch.enabled : current?.enabled === true;
  return { enabled: enabled && start !== end, start, end };
}

function canStartDownload(schedule, now = new Date()) {
  if (!schedule?.enabled) return true;
  const { start, end } = schedule;
  if (!validTime(start) || !validTime(end) || start === end) return true;
  const time = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return start < end ? time >= start && time < end : time >= start || time < end;
}

module.exports = { normalizeSchedule, canStartDownload };
