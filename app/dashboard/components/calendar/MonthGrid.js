'use client';

// Month = density. Per day only the counts (worked / planned / dispatched),
// red dots for open P1/P2, a 🎯 count for targets. No card stacks: a month
// of 150 jobs is not readable as cards, and the week board is where the
// cards live. Dropping a backlog item on a day plans it for its lead (or
// leaves it unassigned) — the week board is the place to pick the tech.

import { useState } from 'react';
import { summarize } from '@/lib/calendarEvents';
import { todayET } from '@/lib/dates';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hrs = (n) => (Math.round(n * 4) / 4).toString();

export default function MonthGrid({ weeks, anchor, model, techFilter, onOpenDay, dragged, onDrop }) {
  const [over, setOver] = useState(null);
  const today = todayET();
  const month = anchor.slice(0, 7);

  const eventsFor = (day) => {
    const all = model.byDay[day] || [];
    return techFilter === 'all' ? all : all.filter((e) => e.techId === techFilter);
  };

  return (
    <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl overflow-hidden">
      <div className="grid grid-cols-7 bg-[#0a0a0f] border-b border-[#1e1e2e]">
        {DOW.map((d) => <div key={d} className="py-2 text-center text-[10px] uppercase tracking-wide font-semibold text-slate-600">{d}</div>)}
      </div>
      {weeks.map((week, wi) => (
        <div key={wi} className="grid grid-cols-7 border-b border-[#1e1e2e] last:border-b-0">
          {week.map((day) => {
            const evs = eventsFor(day);
            const s = summarize(evs);
            const inMonth = day.slice(0, 7) === month;
            const isToday = day === today;
            const dnum = parseInt(day.slice(8, 10), 10);
            const isOver = over === day;
            const past = day < today;
            return (
              <div key={day}
                onClick={() => onOpenDay?.(day)}
                onDragOver={(e) => { if (!dragged) return; e.preventDefault(); if (over !== day) setOver(day); }}
                onDragLeave={() => { if (over === day) setOver(null); }}
                onDrop={(e) => { e.preventDefault(); setOver(null); if (dragged) onDrop?.(dragged, day); }}
                className={`min-h-[84px] p-2 border-l first:border-l-0 border-[#1e1e2e] cursor-pointer hover:bg-[#12121c] transition ${!inMonth ? 'opacity-40' : ''} ${isToday ? 'bg-blue-500/10' : past ? 'bg-[#0b0b11]' : ''} ${isOver ? 'ring-2 ring-inset ring-blue-400' : ''}`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-bold ${isToday ? 'bg-blue-600 text-white rounded px-1.5' : 'text-slate-400'}`}>{dnum}</span>
                  {s.urgent > 0 && (
                    <span className="flex gap-0.5">{Array.from({ length: Math.min(s.urgent, 4) }).map((_, i) => <span key={i} className="w-1.5 h-1.5 rounded-full bg-red-500" />)}</span>
                  )}
                </div>
                <div className="mt-1.5 flex flex-col gap-1">
                  {s.actualCount > 0 && (
                    <div className="text-[10px] rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 px-1.5 py-0.5">
                      {s.actualCount} worked · {hrs(s.actual)} h
                    </div>
                  )}
                  {s.planCount > 0 && (
                    <div className="text-[10px] rounded bg-blue-500/15 border border-blue-500/30 text-blue-300 px-1.5 py-0.5">{s.planCount} planned</div>
                  )}
                  {s.dispatchCount > 0 && (
                    <div className="text-[10px] rounded border border-dashed border-amber-400/50 text-amber-300 px-1.5 py-0.5">{s.dispatchCount} dispatched</div>
                  )}
                  {s.deadlineCount > 0 && (
                    <div className="text-[10px] text-red-300 px-1">🎯 {s.deadlineCount} target{s.deadlineCount === 1 ? '' : 's'}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
