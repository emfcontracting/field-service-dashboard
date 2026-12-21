// lib/checkinLines.js
// ─────────────────────────────────────────────────────────────────────────────
// The activity log's check-in lines, read back as events.
//
//   [7/1/2026, 1:01:15 AM] Ariel Discua - ✓ CHECKED IN
//   [7/1/2026, 1:05:12 p.m.] Federik Alameda - ✓ CHECKED IN
//   [7/1/2026, 6:20:17 PM] Ariel Discua - ⏸ CHECKED OUT
//
// work_order_time_log (one row per tech per event) only exists since
// 2026-07-21. Before that — 987 work orders — the only record of who was on
// site when is this text in work_orders.comments, written by the technician
// app in Eastern time. The calendar reads both, the table first.
//
// Stamps come in two spellings: "1:01:15 AM" from Chrome and "1:05:12 p.m."
// from Android's Spanish locale. Both are handled.
// ─────────────────────────────────────────────────────────────────────────────

import { tzDate } from './dates';

const LINE_RE = /^\[([^\]]+)\]\s+(.+?)\s+-\s+(✓ CHECKED IN|⏸ CHECKED OUT)/;
const STAMP_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i;

/** "M/D/YYYY, h:mm:ss AM" (Eastern) → epoch ms, or NaN. */
export function parseStamp(str) {
  const m = String(str || '').match(STAMP_RE);
  if (!m) return NaN;
  let h = +m[4];
  if (m[7]) {
    const pm = m[7].toLowerCase().startsWith('p');
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  const d = tzDate(+m[3], +m[1], +m[2], h, +m[5]);
  return d ? d.getTime() + (+(m[6] || 0)) * 1000 : NaN;
}

/**
 * Every check-in / check-out line in `comments`, in order.
 * @returns {Array<{ name: string, kind: 'check_in'|'check_out', at: string }>}
 */
export function parseCheckinLines(comments) {
  if (!comments) return [];
  const out = [];
  for (const raw of String(comments).split('\n')) {
    const m = raw.trim().match(LINE_RE);
    if (!m) continue;
    const ms = parseStamp(m[1]);
    if (!Number.isFinite(ms)) continue;
    out.push({ name: m[2].trim(), kind: m[3].startsWith('✓') ? 'check_in' : 'check_out', at: new Date(ms).toISOString() });
  }
  return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Map a technician's name as written in the log to a user_id. Exact
 * "first last" first, then first name alone when it is unique in the list.
 * Returns null when nobody matches — the caller keeps the name.
 */
export function resolveUserByName(name, users = []) {
  const n = norm(name);
  if (!n) return null;
  const full = users.find((u) => norm(`${u.first_name} ${u.last_name}`) === n);
  if (full) return full.user_id;
  const [first] = n.split(' ');
  const byFirst = users.filter((u) => norm(u.first_name) === first);
  return byFirst.length === 1 ? byFirst[0].user_id : null;
}
