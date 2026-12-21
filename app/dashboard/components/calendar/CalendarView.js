'use client';

// app/dashboard/components/calendar/CalendarView.js
// ─────────────────────────────────────────────────────────────────────────────
// The calendar: what happened, what is planned, what still has to be put on
// a day. Rebuilt 2026-12-21 on lib/calendarEvents.js — see that header for
// why (one hand-set field → events from the hours log, the check-ins, the
// dispatch stamp and the plan).
//
// Three views on the same events:
//   week  — the dispatch board: one row per technician, one column per day.
//           Default. Drop a work order on a cell to plan it for that tech on
//           that day.
//   month — a density view: counts per day, red dots for P1/P2, nothing to
//           drag. Click a day to open it.
//   day   — one day, every tech, with the time of day from the check-ins.
//
// Data is loaded PER VISIBLE RANGE, straight from the tables, so closed and
// invoiced work orders show up in the past exactly like open ones. The
// dashboard's own `workOrders` prop (open tickets only) feeds the backlog.
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useEffect, useMemo, useCallback } from 'react';
import { addDays, weekOf, monthGrid, buildCalendarEvents, summarize, planBacklog, pseudoName, UNASSIGNED } from '@/lib/calendarEvents';
import { todayET } from '@/lib/dates';
import { siteCode } from '@/lib/siteDistances';
import { apiFetch } from '@/lib/apiClient';
import WeekBoard from './WeekBoard';
import MonthGrid from './MonthGrid';
import DayPanel from './DayPanel';
import PlanBacklog from './PlanBacklog';
import CapacityPanel from './CapacityPanel';

// `comments` is here for the check-in lines of the time before
// work_order_time_log existed (lib/checkinLines.js).
const WO_SELECT = 'wo_id, wo_number, building, status, priority, nte, lead_tech_id, scheduled_date, assigned_to_field_at, target_completion_at, time_in, time_out, date_entered, work_order_description, comments, cbre_status, client_type, lead_tech:users!lead_tech_id(first_name, last_name)';

const TECH_ROLES = ['lead_tech', 'tech', 'helper'];

export default function CalendarView({ workOrders, users, supabase, refreshWorkOrders, onSelectWorkOrder, currentUser }) {
  const [viewMode, setViewMode] = useState('week');
  const [anchor, setAnchor] = useState(todayET());
  const [techFilter, setTechFilter] = useState('all');
  const [showCapacity, setShowCapacity] = useState(true);
  const [loading, setLoading] = useState(false);
  const [range, setRange] = useState({ hoursLogs: [], timeLogs: [], rangeWos: [], assignments: [], availability: [] });
  const [dragged, setDragged] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const check = () => setShowCapacity(window.innerWidth >= 1280);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  // ── visible range ───────────────────────────────────────────────────────
  const days = useMemo(() => {
    if (viewMode === 'day') return [anchor];
    if (viewMode === 'week') return weekOf(anchor);
    return monthGrid(anchor).flat();
  }, [viewMode, anchor]);
  const from = days[0];
  const to = days[days.length - 1];

  // ── techs ───────────────────────────────────────────────────────────────
  const techs = useMemo(() => {
    const list = (users || [])
      .filter((u) => TECH_ROLES.includes(u.role) || u.role === 'admin')
      .sort((a, b) => (a.role === 'lead_tech' ? 0 : 1) - (b.role === 'lead_tech' ? 0 : 1) || `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`));
    return list;
  }, [users]);
  const techById = useMemo(() => new Map(techs.map((t) => [t.user_id, t])), [techs]);
  const techName = useCallback((id) => {
    if (!id || id === UNASSIGNED) return 'Unassigned';
    const pn = pseudoName(id);
    if (pn) return `${pn} (name only)`;
    const t = techById.get(id) || (users || []).find((u) => u.user_id === id);
    return t ? `${t.first_name} ${t.last_name}` : 'Unknown';
  }, [techById, users]);

  // ── load the range ──────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const fromTs = `${from}T00:00:00-05:00`;
        const toTs = `${addDays(to, 1)}T05:00:00Z`;
        const [hours, logs, wos, avail] = await Promise.all([
          supabase.from('daily_hours_log')
            .select(`log_id, wo_id, user_id, work_date, hours_regular, hours_overtime, miles, work_order:work_orders(${WO_SELECT})`)
            .gte('work_date', from).lte('work_date', to),
          // No FK from the time log to work_orders, so no embed here — the
          // work orders it references are fetched below by id.
          supabase.from('work_order_time_log')
            .select('log_id, wo_id, user_id, event_type, created_at')
            .gte('created_at', fromTs).lt('created_at', toTs),
          supabase.from('work_orders')
            .select(WO_SELECT)
            .or(`and(scheduled_date.gte.${from},scheduled_date.lte.${to}),and(assigned_to_field_at.gte.${fromTs},assigned_to_field_at.lt.${toTs}),and(target_completion_at.gte.${fromTs},target_completion_at.lt.${toTs}),and(time_in.gte.${fromTs},time_in.lt.${toTs})`)
            .limit(2000),
          supabase.from('daily_availability')
            .select('user_id, availability_date, scheduled_work, emergency_work, not_available, has_work, work_status_reason')
            .gte('availability_date', from).lte('availability_date', to),
        ]);
        if (cancelled) return;
        const woMap = new Map();
        for (const w of wos.data || []) woMap.set(w.wo_id, w);
        for (const h of hours.data || []) if (h.work_order) woMap.set(h.wo_id, h.work_order);
        const missing = [...new Set((logs.data || []).map((l) => l.wo_id).filter((id) => id && !woMap.has(id)))];
        for (let i = 0; i < missing.length; i += 100) {
          const { data } = await supabase.from('work_orders').select(WO_SELECT).in('wo_id', missing.slice(i, i + 100));
          for (const w of data || []) woMap.set(w.wo_id, w);
        }
        if (cancelled) return;
        const rangeWos = [...woMap.values()];
        const planned = rangeWos.filter((w) => w.scheduled_date && w.scheduled_date >= from && w.scheduled_date <= to).map((w) => w.wo_id);
        let assignments = [];
        if (planned.length) {
          const { data } = await supabase.from('work_order_assignments').select('wo_id, user_id, role').in('wo_id', planned);
          assignments = data || [];
        }
        if (cancelled) return;
        setRange({
          hoursLogs: (hours.data || []).map(({ work_order, ...r }) => r),
          timeLogs: logs.data || [],
          rangeWos,
          assignments,
          availability: avail.data || [],
        });
      } catch (e) {
        console.error('calendar load failed', e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [supabase, from, to, reloadTick]);

  const reload = useCallback(async () => {
    setReloadTick((t) => t + 1);
    if (refreshWorkOrders) await refreshWorkOrders();
  }, [refreshWorkOrders]);

  // ── events ──────────────────────────────────────────────────────────────
  const model = useMemo(() => buildCalendarEvents({
    workOrders: range.rangeWos, hoursLogs: range.hoursLogs, timeLogs: range.timeLogs, assignments: range.assignments, users, from, to,
  }), [range, users, from, to]);

  const availByTechDay = useMemo(() => {
    const m = {};
    for (const a of range.availability) {
      (m[a.user_id] = m[a.user_id] || {})[String(a.availability_date).slice(0, 10)] = a;
    }
    return m;
  }, [range.availability]);

  // Backlog from the dashboard's open tickets: no plan, never on site.
  const backlog = useMemo(() => {
    const marks = {
      woHasActual: new Set((workOrders || []).filter((w) => w.time_in).map((w) => w.wo_id)),
      woHasPlan: new Set((workOrders || []).filter((w) => w.scheduled_date).map((w) => w.wo_id)),
    };
    const list = techFilter === 'all' ? workOrders : (workOrders || []).filter((w) => (w.lead_tech_id || UNASSIGNED) === techFilter);
    return planBacklog(list || [], marks, (wo) => siteCode(wo.building) || (wo.building || '').split('-')[0].trim() || 'Other');
  }, [workOrders, techFilter]);

  const visibleTechIds = useMemo(() => {
    if (techFilter !== 'all') return [techFilter];
    const ids = techs.map((t) => t.user_id);
    // Rows for anyone who has events in the range but is not in the tech list (e.g. an office user who logged hours).
    for (const id of Object.keys(model.byTechDay)) if (id !== UNASSIGNED && !ids.includes(id)) ids.push(id);
    ids.push(UNASSIGNED);
    return ids;
  }, [techs, techFilter, model.byTechDay]);

  // ── navigation ──────────────────────────────────────────────────────────
  const step = (dir) => {
    if (viewMode === 'day') setAnchor(addDays(anchor, dir));
    else if (viewMode === 'week') setAnchor(addDays(anchor, 7 * dir));
    else {
      const [y, m] = anchor.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchor(d.toISOString().slice(0, 10));
    }
  };
  const title = useMemo(() => {
    const [y, m, d] = anchor.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (viewMode === 'month') return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (viewMode === 'day') return dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const w = weekOf(anchor);
    const a = new Date(`${w[0]}T00:00:00Z`), b = new Date(`${w[6]}T00:00:00Z`);
    return `${a.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${b.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`;
  }, [anchor, viewMode]);

  // ── drag & drop = dispatch ──────────────────────────────────────────────
  const flash = (msg, tone = 'ok') => { setToast({ msg, tone }); setTimeout(() => setToast(null), 4500); };

  const onDragStart = (e, wo) => {
    setDragged(wo);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', wo.wo_id);
  };
  const onDragEnd = () => setDragged(null);

  /**
   * Plan `wo` for `techId` on `day`. One drop does the whole dispatch:
   * scheduled_date, the lead (if there is none yet) or a helper assignment
   * (if there is), assigned_to_field, status pending → assigned, and a push
   * to the technician. Hints — not blocks — when the tech said they are not
   * available that day or already carries a lot.
   */
  const planOnto = async (wo, techId, day) => {
    if (!wo || !day) return;
    setBusy(true);
    try {
      const patch = { scheduled_date: day };
      let notifyId = null;
      let note = '';
      if (techId && techId !== UNASSIGNED) {
        if (!wo.lead_tech_id) {
          patch.lead_tech_id = techId;
          notifyId = techId;
        } else if (wo.lead_tech_id !== techId) {
          const { data: existing } = await supabase.from('work_order_assignments').select('assignment_id').eq('wo_id', wo.wo_id).eq('user_id', techId).limit(1);
          if (!existing?.length) {
            const { error: aErr } = await supabase.from('work_order_assignments').insert({ wo_id: wo.wo_id, user_id: techId, role: 'helper', hours_regular: 0, hours_overtime: 0, miles: 0 });
            if (aErr) throw aErr;
          }
          notifyId = techId;
          note = ` · ${techName(techId)} added as helper (lead stays ${techName(wo.lead_tech_id)})`;
        } else {
          notifyId = techId;
        }
        if (!wo.assigned_to_field_at) {
          patch.assigned_to_field = true;
          patch.assigned_to_field_by = currentUser?.role || 'admin';
          patch.assigned_to_field_at = new Date().toISOString();
        }
        if (wo.status === 'pending') patch.status = 'assigned';
      }
      const { error } = await supabase.from('work_orders').update(patch).eq('wo_id', wo.wo_id);
      if (error) throw error;

      // Hints
      const hints = [];
      const av = availByTechDay[techId]?.[day];
      if (av?.not_available) hints.push(`${techName(techId)} marked NOT AVAILABLE on ${day}`);
      const dayEvents = (model.byTechDay[techId]?.[day] || []).filter((e) => e.kind === 'plan').length;
      if (dayEvents >= 4) hints.push(`${techName(techId)} already has ${dayEvents} jobs planned that day`);
      if (wo.target_completion_at && String(wo.target_completion_at).slice(0, 10) < day) hints.push(`planned after CBRE's target completion (${String(wo.target_completion_at).slice(0, 10)})`);

      if (notifyId) {
        try {
          await apiFetch('/api/push/notify-tech', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: notifyId, title: '📅 Scheduled', body: `${wo.wo_number} — ${wo.building || ''} on ${day}`, data: { woId: wo.wo_id, type: 'scheduled', day } }),
          });
        } catch (e) { /* push is best effort */ }
      }
      flash(`${wo.wo_number} → ${techName(techId)} on ${day}${note}${hints.length ? ' · ⚠ ' + hints.join('; ') : ''}`, hints.length ? 'warn' : 'ok');
      await reload();
    } catch (err) {
      flash(`Failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
      setDragged(null);
    }
  };

  const unplan = async (wo) => {
    setBusy(true);
    try {
      const { error } = await supabase.from('work_orders').update({ scheduled_date: null }).eq('wo_id', wo.wo_id);
      if (error) throw error;
      flash(`${wo.wo_number} back to the backlog`);
      await reload();
    } catch (err) { flash(`Failed: ${err.message}`, 'err'); }
    finally { setBusy(false); }
  };

  const openDay = (day) => { setAnchor(day); setViewMode('day'); };

  const weekDays = viewMode === 'week' ? days : weekOf(anchor);
  const weekSummary = useMemo(() => {
    const perTech = {};
    for (const id of visibleTechIds) {
      const evs = weekDays.flatMap((d) => model.byTechDay[id]?.[d] || []);
      const s = summarize(evs);
      const availDays = weekDays.filter((d) => { const a = availByTechDay[id]?.[d]; return a && !a.not_available; }).length;
      perTech[id] = { ...s, availDays };
    }
    return perTech;
  }, [visibleTechIds, weekDays, model, availByTechDay]);

  return (
    <div className="flex flex-col gap-4">
      {/* Toolbar */}
      <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl p-3 md:p-4 flex flex-wrap items-center gap-3">
        <button onClick={() => step(-1)} className="px-3 py-2 rounded-lg bg-[#12121c] border border-[#1e1e2e] text-slate-300 hover:text-white">←</button>
        <div className="text-base md:text-lg font-bold text-slate-100 min-w-[200px]">{title}</div>
        <button onClick={() => step(1)} className="px-3 py-2 rounded-lg bg-[#12121c] border border-[#1e1e2e] text-slate-300 hover:text-white">→</button>
        <div className="flex rounded-lg overflow-hidden border border-[#1e1e2e]">
          {['day', 'week', 'month'].map((m) => (
            <button key={m} onClick={() => setViewMode(m)}
              className={`px-3 py-2 text-sm font-semibold capitalize ${viewMode === m ? 'bg-blue-600 text-white' : 'bg-[#12121c] text-slate-400 hover:text-white'}`}>{m}</button>
          ))}
        </div>
        <select value={techFilter} onChange={(e) => setTechFilter(e.target.value)}
          className="bg-[#12121c] border border-[#1e1e2e] rounded-lg px-3 py-2 text-sm text-slate-200">
          <option value="all">All techs</option>
          {techs.map((t) => <option key={t.user_id} value={t.user_id}>{t.first_name} {t.last_name}</option>)}
          <option value={UNASSIGNED}>Unassigned</option>
        </select>
        <button onClick={() => setShowCapacity((v) => !v)}
          className={`px-3 py-2 rounded-lg text-sm font-semibold border ${showCapacity ? 'bg-purple-600/20 border-purple-500/40 text-purple-300' : 'bg-[#12121c] border-[#1e1e2e] text-slate-400'}`}>
          Capacity
        </button>
        <div className="ml-auto flex items-center gap-3">
          {loading && <span className="text-xs text-slate-500">loading…</span>}
          {busy && <span className="text-xs text-blue-400">saving…</span>}
          <button onClick={() => setAnchor(todayET())} className="px-3 py-2 rounded-lg bg-[#12121c] border border-[#1e1e2e] text-slate-300 hover:text-white text-sm">Today</button>
        </div>
        <div className="w-full flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
          <span><span className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-500/70 align-middle mr-1" />worked (hours log / check-in)</span>
          <span><span className="inline-block w-2.5 h-2.5 rounded-sm bg-blue-500/70 align-middle mr-1" />planned — drag to move</span>
          <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-amber-400/70 align-middle mr-1" />dispatched, not planned, not on site</span>
          <span>🎯 CBRE target completion</span>
          <span><span className="inline-block w-2.5 h-2.5 rounded-sm bg-slate-700 align-middle mr-1" />tech not available</span>
        </div>
      </div>

      {toast && (
        <div className={`rounded-lg px-4 py-2 text-sm border ${toast.tone === 'err' ? 'bg-red-500/10 border-red-500/30 text-red-300' : toast.tone === 'warn' ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'}`}>
          {toast.msg}
        </div>
      )}

      <div className="flex gap-4 items-start">
        {/* Backlog */}
        <PlanBacklog groups={backlog} onDragStart={onDragStart} onDragEnd={onDragEnd} onSelectWorkOrder={onSelectWorkOrder} techName={techName} />

        {/* Main */}
        <div className="flex-1 min-w-0">
          {viewMode === 'week' && (
            <WeekBoard days={days} techIds={visibleTechIds} techName={techName} model={model} availByTechDay={availByTechDay}
              dragged={dragged} onDragStart={onDragStart} onDragEnd={onDragEnd} onDrop={planOnto}
              onSelectWorkOrder={onSelectWorkOrder} onUnplan={unplan} onOpenDay={openDay} />
          )}
          {viewMode === 'month' && (
            <MonthGrid weeks={monthGrid(anchor)} anchor={anchor} model={model} techFilter={techFilter} onOpenDay={openDay}
              dragged={dragged} onDrop={(wo, day) => planOnto(wo, wo.lead_tech_id || UNASSIGNED, day)} />
          )}
          {viewMode === 'day' && (
            <DayPanel day={anchor} techIds={visibleTechIds} techName={techName} model={model} availByTechDay={availByTechDay}
              dragged={dragged} onDrop={planOnto} onSelectWorkOrder={onSelectWorkOrder} onUnplan={unplan} onDragStart={onDragStart} onDragEnd={onDragEnd} />
          )}
        </div>

        {/* Capacity */}
        {showCapacity && (
          <CapacityPanel weekDays={weekDays} techIds={visibleTechIds} techName={techName} summary={weekSummary} backlog={backlog} model={model} />
        )}
      </div>
    </div>
  );
}
