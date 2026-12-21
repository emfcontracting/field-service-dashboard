'use client';

// The dispatch board: technicians down, days across. Each cell holds that
// tech's events for that day; drop a work order from the backlog (or a plan
// chip from another cell) to plan it there.

import { useState } from 'react';
import EventChip from './EventChip';
import { summarize } from '@/lib/calendarEvents';
import { todayET as todayKey } from '@/lib/dates';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return { dow: DOW[dt.getUTCDay()], md: `${m}/${d}` };
}

const hrs = (n) => (Math.round(n * 4) / 4).toString();

export default function WeekBoard({ days, techIds, techName, model, availByTechDay, dragged, onDragStart, onDragEnd, onDrop, onSelectWorkOrder, onUnplan, onOpenDay }) {
  const [over, setOver] = useState(null);
  const today = todayKey();

  const cell = (techId, day) => model.byTechDay[techId]?.[day] || [];

  return (
    <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl overflow-x-auto">
      <div className="min-w-[900px]">
        {/* Header */}
        <div className="grid border-b border-[#1e1e2e] bg-[#0a0a0f]" style={{ gridTemplateColumns: '160px repeat(7, minmax(0, 1fr))' }}>
          <div className="px-3 py-2 text-[10px] uppercase tracking-wide text-slate-600">Technician</div>
          {days.map((day) => {
            const { dow, md } = dayLabel(day);
            const s = summarize(model.byDay[day] || []);
            const isToday = day === today;
            return (
              <button key={day} onClick={() => onOpenDay?.(day)}
                className={`px-2 py-2 text-left border-l border-[#1e1e2e] hover:bg-[#12121c] ${isToday ? 'bg-blue-500/10' : ''}`}>
                <div className={`text-xs font-bold ${isToday ? 'text-blue-300' : 'text-slate-300'}`}>{dow} <span className="text-slate-500 font-normal">{md}</span></div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {s.actualCount > 0 && <span className="text-emerald-400">{hrs(s.actual)} h worked</span>}
                  {s.actualCount > 0 && s.planCount > 0 && ' · '}
                  {s.planCount > 0 && <span className="text-blue-400">{s.planCount} planned</span>}
                  {s.dispatchCount > 0 && <span className="text-amber-400"> · {s.dispatchCount} dispatched</span>}
                  {s.deadlineCount > 0 && <span className="text-red-400"> · 🎯{s.deadlineCount}</span>}
                </div>
              </button>
            );
          })}
        </div>

        {/* Rows */}
        {techIds.map((techId) => {
          const rowEvents = days.flatMap((d) => cell(techId, d));
          const rs = summarize(rowEvents);
          return (
            <div key={techId} className="grid border-b border-[#1e1e2e] last:border-b-0" style={{ gridTemplateColumns: '160px repeat(7, minmax(0, 1fr))' }}>
              <div className="px-3 py-2 sticky left-0 bg-[#0d0d14]">
                <div className={`text-sm font-semibold ${techId === 'unassigned' ? 'text-slate-500 italic' : 'text-slate-200'}`}>{techName(techId)}</div>
                <div className="text-[10px] text-slate-500">
                  {rs.actual > 0 && <span className="text-emerald-400">{hrs(rs.actual)} h</span>}
                  {rs.actual > 0 && rs.planCount > 0 && ' · '}
                  {rs.planCount > 0 && <span className="text-blue-400">{rs.planCount} planned</span>}
                  {rs.actual === 0 && rs.planCount === 0 && '—'}
                </div>
              </div>
              {days.map((day) => {
                const evs = cell(techId, day);
                const av = availByTechDay[techId]?.[day];
                const off = !!av?.not_available;
                const key = `${techId}|${day}`;
                const isOver = over === key;
                const past = day < today;
                return (
                  <div key={day}
                    onDragOver={(e) => { if (!dragged) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); }}
                    onDragLeave={() => { if (over === key) setOver(null); }}
                    onDrop={(e) => { e.preventDefault(); setOver(null); if (dragged) onDrop?.(dragged, techId, day); }}
                    className={`min-h-[64px] p-1 border-l border-[#1e1e2e] flex flex-col gap-1 transition ${off ? 'bg-slate-800/40' : past ? 'bg-[#0b0b11]' : ''} ${day === today ? 'bg-blue-500/5' : ''} ${isOver ? 'ring-2 ring-inset ring-blue-400 bg-blue-500/10' : ''}`}
                    title={off ? `${techName(techId)}: not available` : av?.has_work === false && av?.scheduled_work ? `${techName(techId)}: available, no work yet` : ''}
                  >
                    {off && evs.length === 0 && <div className="text-[9px] text-slate-600 text-center mt-4">off</div>}
                    {evs.map((ev) => (
                      <EventChip key={ev.id} ev={ev} dense onDragStart={onDragStart} onDragEnd={onDragEnd}
                        onClick={onSelectWorkOrder} onUnplan={onUnplan} />
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
