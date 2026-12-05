'use strict';

// Review and AI use the same immutable read result. Keys are scoped to the active session.
function createReadSnapshots(now, { max = 32, ttlMs = 10 * 60 * 1000 } = {}) {
  const items = new Map();
  let next = 0;
  return {
    save(kind, context, data) {
      const id = ++next;
      if (items.size >= max) items.delete(items.keys().next().value);
      items.set(id, { kind, context, data, at: now() });
      return id;
    },
    get(id, kind, context) {
      const item = items.get(id);
      if (!item || item.kind !== kind) return null;
      if (now() - item.at > ttlMs) { items.delete(id); return null; }
      return Object.keys(item.context).every((key) => item.context[key] === context[key]) ? item.data : null;
    },
  };
}
module.exports = { createReadSnapshots };
