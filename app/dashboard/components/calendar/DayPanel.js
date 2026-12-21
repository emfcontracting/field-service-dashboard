'use client';

// One day, every technician, in time order. Actuals carry the check-in /
// check-out window from the time log; plans and dispatch markers sit under
// them. A simple timeline strip (6:00–24:00) shows where the day's work fell.

import { useState } from 'react';
import EventChip from './EventChip';
import { summarize } from '@/lib/calendarEvents';
import { tzParts, todayET } from '@/lib/dates';

const DAY_START = 5, DAY_END = 24;   // hours shown on the strip
const hrs = (n) => (Math.round(n * 4) / 4).toString();

function pct(iso) {
  const p = tzParts(iso);
  if (!p) return null;
  const h = p.h + p.min / 60;
  return Math.max(0, Math.min(100, ((h - DAY_START) / (DAY_END - DAY_START)) * 100));
}

export default function DayPanel({ day, techIds, techName, model, availByTechDay, dragged, onDrop, onSelectWorkOrder, onUnplan, onDragStart, onDragEnd }) {
  const [over, setOver] = useState(null);
  const s = summarize(model.byDay[day] || []);
  const ticks = [6, 9, 12, 15, 18, 21];

  return (
    <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-[#1e1e2e] bg-[#0a0a0f] flex flex-wrap gap-4 text-xs">
        <span className="text-emerald-400">{s.actualCount} worked · {hrs(s.actual)} h</span>
        <span className="text-blue-400">{s.planCount} planned</span>
        {s.dispatchCount > 0 && <span className="text-amber-400">{s.dispatchCount} dispatched</span>}
        {s.deadlineCount > 0 && <span className="text-red-400">🎯 {s.deadlineCount} target{s.deadlineCount === 1 ? '' : 's'}</span>}
        {day === todayET() && <span className="text-slate-500">today</span>}
      </div>

      {techIds.map((techId) => {
        const evs = model.byTechDay[techId]?.[day] || [];
        const av = availByTechDay[techId]?.[day];
        const off = !!av?.not_available;
        const isOver = over === techId;
        const actuals = evs.filter((e) => e.kind === 'actual' && e.start);
        return (
          <div key={techId}
            onDragOver={(e) => { if (!dragged) return; e.preventDefault(); if (over !== techId) setOver(techId); }}
            onDragLeave={() => { if (over === techId) setOver(null); }}
            onDrop={(e) => { e.preventDefault(); setOver(null); if (dragged) onDrop?.(dragged, techId, day); }}
            className={`grid border-b border-[#1e1e2e] last:border-b-0 ${off ? 'bg-slate-800/30' : ''} ${isOver ? 'ring-2 ring-inset ring-blue-400 bg-blue-500/10' : ''}`}
            style={{ gridTemplateColumns: '180px 1fr' }}
          >
            <div className="px-4 py-3">
              <div className={`text-sm font-semibold ${techId === 'unassigned' ? 'text-slate-500 italic' : 'text-slate-200'}`}>{techName(techId)}</div>
              <div className="text-[10px] text-slate-500">
                {off ? 'not available' : av ? (av.has_work === false && av.scheduled_work ? 'available, no work yet' : av.emergency_work && !av.scheduled_work ? 'emergency only' : 'available') : 'no availability entry'}
              </div>
              {evs.length > 0 && <div className="text-[10px] text-slate-500 mt-1">{hrs(summarize(evs).actual)} h worked</div>}
            </div>
            <div className="px-3 py-2 border-l border-[#1e1e2e] min-h-[56px]">
              {/* time strip */}
              <div className="relative h-4 mb-2 rounded bg-[#12121c] overflow-hidden">
                {ticks.map((t) => (
                  <span key={t} className="absolute top-0 text-[8px] text-slate-600" style={{ left: `${((t - DAY_START) / (DAY_END - DAY_START)) * 100}%` }}>{t}</span>
                ))}
                {actuals.map((e) => {
                  const a = pct(e.start);
                  const b = e.end ? pct(e.end) : (e.onSite && day === todayET() ? pct(new Date().toISOString()) : a + 2);
                  if (a == null) return null;
                  return <span key={e.id} title={e.wo.wo_number} className={`absolute top-0 h-4 rounded ${e.onSite ? 'bg-emerald-400/70 animate-pulse' : 'bg-emerald-500/60'}`} style={{ left: `${a}%`, width: `${Math.max(1.5, (b ?? a) - a)}%` }} />;
                })}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {evs.map((ev) => (
                  <div key={ev.id} className="min-w-[180px] max-w-[260px] flex-1">
                    <EventChip ev={ev} onDragStart={onDragStart} onDragEnd={onDragEnd} onClick={onSelectWorkOrder} onUnplan={onUnplan} />
                  </div>
                ))}
                {evs.length === 0 && <span className="text-[11px] text-slate-600">{off ? 'off' : 'nothing on this day — drop a work order here'}</span>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
