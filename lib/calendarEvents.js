// lib/calendarEvents.js
// ─────────────────────────────────────────────────────────────────────────────
// What the calendar shows: EVENTS derived from the data we already keep, not
// a single hand-set field.
//
// Until 2026-12-21 the calendar read exactly one column, work_orders.
// scheduled_date, which drag-and-drop sets and nothing else does. 22 of ~1,200
// work orders had one. The calendar was empty and the capacity panel showed 0
// everywhere, while the real timeline sat in other tables: 2,840 daily-hours
// rows (who worked which job on which day, for how long), 1,369 check-in/out
// events with the time of day, 1,069 dispatch stamps (assigned_to_field_at),
// and the technicians' own availability per day.
//
// Three kinds of event per work order, all read from those sources:
//
//   actual   — a technician worked this job on this day. From daily_hours_log
//              (the day, the hours), with the time window from
//              work_order_time_log (first check-in → last check-out that day),
//              or from the check-in lines in the activity log for the time
//              before that table existed (lib/checkinLines.js), or, failing
//              both, work_orders.time_in/time_out. EVERY tech who checked in
//              on the job that day gets their own event — a check-in with no
//              hours row yet is still an actual ("on site, hours to come").
//              Facts. Never draggable.
//   plan     — scheduled_date, with the lead tech and the assigned helpers.
//              The one thing dispatch sets. Draggable.
//   dispatch — assigned_to_field_at, the day the office sent it to the field.
//              Shown as a hollow marker only while the work order has neither
//              an actual nor a plan, so the question "what did I dispatch on
//              Tuesday that nobody has touched" has an answer.
//
// Plus a deadline marker from target_completion_at on open work orders —
// the same date lib/agingRisk reckons from, so the two never disagree.
//
// Day keys are Eastern dates ('YYYY-MM-DD'), like everything else in FSM.
// ─────────────────────────────────────────────────────────────────────────────

import { dateKeyET, parseDate } from './dates';
import { parseCheckinLines, resolveUserByName } from './checkinLines';

export const UNASSIGNED = 'unassigned';

export const ACTIVE_STATUSES = [
  'pending', 'assigned', 'in_progress', 'needs_return', 'return_trip',
  'tech_review', 'missing_data', 'update_required',
];

export const isActiveWo = (wo) => ACTIVE_STATUSES.includes(wo?.status);

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const dayOf = (v) => (v ? dateKeyET(v) : null);

/** Add n days to a 'YYYY-MM-DD' key (calendar arithmetic, no timezone drift). */
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** Every day key from `from` to `to` inclusive. */
export function dayRange(from, to) {
  const out = [];
  for (let k = from; k <= to; k = addDays(k, 1)) out.push(k);
  return out;
}

/** Sunday-based week containing `key`: ['YYYY-MM-DD' × 7]. */
export function weekOf(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const start = addDays(key, -dow);
  return dayRange(start, addDays(start, 6));
}

/** Month grid (6 rows max) containing `key`: array of week arrays. */
export function monthGrid(key) {
  const [y, m] = key.split('-').map(Number);
  const first = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const start = weekOf(first)[0];
  const end = weekOf(last)[6];
  const days = dayRange(start, end);
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

/**
 * Build the calendar's events.
 *
 * @param {object} p
 * @param {Array} p.workOrders   work orders touching the range (any status)
 * @param {Array} p.hoursLogs    daily_hours_log rows in the range
 * @param {Array} p.timeLogs     work_order_time_log rows in the range
 * @param {Array} p.assignments  work_order_assignments for the work orders
 * @param {string} p.from        first day key shown
 * @param {string} p.to          last day key shown
 * @returns {{ events: Array, byDay: Object, byTechDay: Object, woHasActual: Set, woHasPlan: Set }}
 *   byDay[day]            → events on that day (all techs)
 *   byTechDay[techId][day] → events on that day for that tech ('unassigned' included)
 */
export function buildCalendarEvents({ workOrders = [], hoursLogs = [], timeLogs = [], assignments = [], users = [], from, to }) {
  const woById = new Map(workOrders.map((w) => [w.wo_id, w]));
  const events = [];

  // ── time windows per (wo, tech, day) ────────────────────────────────────
  // From the check-in table first; then from the activity-log lines for any
  // (wo, tech, day) the table does not cover — that is the whole history
  // before 2026-07-21 and the odd check-in that only made it into the text.
  const windows = new Map();   // key → { start, end, open, legacy }
  const winKey = (woId, userId, day) => `${woId}|${userId}|${day}`;
  const apply = (k, kind, at, legacy) => {
    const w = windows.get(k) || { start: null, end: null, open: false, legacy };
    if (kind === 'check_in') { if (!w.start) w.start = at; w.open = true; }
    else if (kind === 'check_out') { w.end = at; w.open = false; }
    windows.set(k, w);
  };
  const sortedLogs = [...timeLogs].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const l of sortedLogs) {
    const day = dayOf(l.created_at);
    if (!day || !['check_in', 'check_out'].includes(l.event_type)) continue;
    apply(winKey(l.wo_id, l.user_id, day), l.event_type, l.created_at, false);
  }
  const tableKeys = new Set(windows.keys());
  const nameIds = new Map();   // "name:Ariel Discua" pseudo-ids for unmatched names
  for (const wo of workOrders) {
    if (!wo.comments) continue;
    for (const c of parseCheckinLines(wo.comments)) {
      const day = dayOf(c.at);
      if (!day || day < from || day > to) continue;
      let userId = resolveUserByName(c.name, users);
      if (!userId) { userId = `name:${c.name}`; nameIds.set(userId, c.name); }
      const k = winKey(wo.wo_id, userId, day);
      if (tableKeys.has(k)) continue;           // the table knows this one
      apply(k, c.kind, c.at, true);
    }
  }

  // ── actuals from the hours log ──────────────────────────────────────────
  const actualKeys = new Set();
  const woHasActual = new Set();
  for (const h of hoursLogs) {
    const wo = woById.get(h.wo_id);
    if (!wo) continue;
    const day = String(h.work_date).slice(0, 10);
    const techId = h.user_id || UNASSIGNED;
    const w = windows.get(winKey(h.wo_id, h.user_id, day));
    actualKeys.add(winKey(h.wo_id, h.user_id, day));
    woHasActual.add(h.wo_id);
    events.push({
      id: `a:${h.log_id}`,
      kind: 'actual',
      day,
      techId,
      wo,
      rt: num(h.hours_regular),
      ot: num(h.hours_overtime),
      miles: num(h.miles),
      start: w?.start || null,
      end: w?.end || null,
      onSite: !!w?.open,
      source: 'hours',
    });
  }

  // ── check-ins with no hours row (yet) are actuals too ───────────────────
  for (const [k, w] of windows) {
    if (actualKeys.has(k)) continue;
    const [woId, userId, day] = k.split('|');
    const wo = woById.get(woId);
    if (!wo) continue;
    woHasActual.add(woId);
    events.push({
      id: `c:${k}`,
      kind: 'actual',
      day,
      techId: userId || UNASSIGNED,
      wo,
      rt: 0, ot: 0, miles: 0,
      start: w.start, end: w.end, onSite: w.open,
      source: 'checkin',
    });
  }

  // Legacy single time_in with no log rows and no log lines at all: one
  // actual for the lead.
  for (const wo of workOrders) {
    if (woHasActual.has(wo.wo_id) || !wo.time_in) continue;
    const day = dayOf(wo.time_in);
    if (!day || day < from || day > to) continue;
    woHasActual.add(wo.wo_id);
    events.push({
      id: `t:${wo.wo_id}`,
      kind: 'actual',
      day,
      techId: wo.lead_tech_id || UNASSIGNED,
      wo,
      rt: 0, ot: 0, miles: 0,
      start: wo.time_in, end: wo.time_out || null, onSite: !wo.time_out,
      source: 'time_in',
    });
  }

  // ── plans ───────────────────────────────────────────────────────────────
  const helpersByWo = new Map();
  for (const a of assignments) {
    if (!helpersByWo.has(a.wo_id)) helpersByWo.set(a.wo_id, []);
    helpersByWo.get(a.wo_id).push(a.user_id);
  }
  const woHasPlan = new Set();
  for (const wo of workOrders) {
    if (!wo.scheduled_date) continue;
    const day = String(wo.scheduled_date).slice(0, 10);
    if (day < from || day > to) { woHasPlan.add(wo.wo_id); continue; }
    woHasPlan.add(wo.wo_id);
    const techs = [wo.lead_tech_id, ...(helpersByWo.get(wo.wo_id) || [])].filter(Boolean);
    const uniq = [...new Set(techs)];
    if (!uniq.length) uniq.push(UNASSIGNED);
    uniq.forEach((techId, i) => events.push({
      id: `p:${wo.wo_id}:${techId}`,
      kind: 'plan',
      day,
      techId,
      wo,
      isLead: techId === wo.lead_tech_id || (i === 0 && !wo.lead_tech_id),
      crew: uniq.length,
    }));
  }

  // ── dispatch markers (only while nothing else exists for the WO) ────────
  for (const wo of workOrders) {
    if (!wo.assigned_to_field_at || woHasActual.has(wo.wo_id) || woHasPlan.has(wo.wo_id)) continue;
    const day = dayOf(wo.assigned_to_field_at);
    if (!day || day < from || day > to) continue;
    events.push({
      id: `d:${wo.wo_id}`,
      kind: 'dispatch',
      day,
      techId: wo.lead_tech_id || UNASSIGNED,
      wo,
    });
  }

  // ── deadlines on open work orders ───────────────────────────────────────
  for (const wo of workOrders) {
    if (!isActiveWo(wo) || !wo.target_completion_at) continue;
    const day = dayOf(wo.target_completion_at);
    if (!day || day < from || day > to) continue;
    events.push({
      id: `g:${wo.wo_id}`,
      kind: 'deadline',
      day,
      techId: wo.lead_tech_id || UNASSIGNED,
      wo,
      at: wo.target_completion_at,
    });
  }

  // ── index ───────────────────────────────────────────────────────────────
  const byDay = {};
  const byTechDay = {};
  for (const e of events) {
    (byDay[e.day] = byDay[e.day] || []).push(e);
    const t = (byTechDay[e.techId] = byTechDay[e.techId] || {});
    (t[e.day] = t[e.day] || []).push(e);
  }
  const order = { actual: 0, plan: 1, dispatch: 2, deadline: 3 };
  const sortEv = (a, b) => (order[a.kind] - order[b.kind]) || ((a.start || '') < (b.start || '') ? -1 : 1);
  for (const k of Object.keys(byDay)) byDay[k].sort(sortEv);
  for (const t of Object.values(byTechDay)) for (const k of Object.keys(t)) t[k].sort(sortEv);

  return { events, byDay, byTechDay, woHasActual, woHasPlan, nameIds };
}

/** Display name for a pseudo tech id ("name:Ariel Discua") or null. */
export const pseudoName = (id) => (String(id || '').startsWith('name:') ? String(id).slice(5) : null);

/** Hours summary for a list of events: { actual, plan, actualCount, planCount, dispatchCount, deadlineCount }. */
export function summarize(list = []) {
  const s = { actual: 0, plan: 0, actualCount: 0, planCount: 0, dispatchCount: 0, deadlineCount: 0, urgent: 0 };
  for (const e of list) {
    if (e.kind === 'actual') { s.actual += e.rt + e.ot; s.actualCount++; }
    else if (e.kind === 'plan') { s.planCount++; }
    else if (e.kind === 'dispatch') s.dispatchCount++;
    else if (e.kind === 'deadline') s.deadlineCount++;
    if (e.kind !== 'actual' && /^P[12]\b/i.test(String(e.wo?.priority || ''))) s.urgent++;
  }
  return s;
}

/**
 * The backlog: open work orders with no plan and no actual — what still has
 * to be put on somebody's day. Sorted priority → target completion → age,
 * grouped by site so a run of jobs at one center reads as one trip.
 */
export function planBacklog(workOrders, { woHasActual, woHasPlan }, siteOf) {
  const pri = (wo) => {
    const m = String(wo.priority || '').match(/^P(\d+)/i);
    return m ? parseInt(m[1], 10) : 99;
  };
  const ts = (v) => { const d = parseDate(v); return d ? d.getTime() : Infinity; };
  // In flight (someone has been on site and the status says the job is being
  // worked) is not backlog. A return trip IS: the first visit is done, the
  // next one has no day yet.
  const IN_FLIGHT = ['in_progress', 'tech_review', 'missing_data', 'update_required'];
  const list = workOrders.filter((wo) =>
    isActiveWo(wo) && !woHasPlan.has(wo.wo_id) && !(woHasActual.has(wo.wo_id) && IN_FLIGHT.includes(wo.status)));
  list.sort((a, b) =>
    (pri(a) - pri(b)) ||
    (ts(a.target_completion_at) - ts(b.target_completion_at)) ||
    ((ts(a.date_entered) === Infinity ? 0 : ts(a.date_entered)) - (ts(b.date_entered) === Infinity ? 0 : ts(b.date_entered))));
  const groups = new Map();
  for (const wo of list) {
    const site = siteOf(wo) || 'Other';
    if (!groups.has(site)) groups.set(site, []);
    groups.get(site).push(wo);
  }
  // Group order follows the most urgent item in each group.
  return [...groups.entries()]
    .map(([site, wos]) => ({ site, wos }))
    .sort((a, b) => list.indexOf(a.wos[0]) - list.indexOf(b.wos[0]));
}
