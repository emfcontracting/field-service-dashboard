'use client';

// "To plan": open work orders with no plan and nobody ever on site, grouped
// by site so a run of jobs at one center can go onto one day together.
// Sorted inside each group by priority → CBRE target → age; groups ordered
// by their most urgent item. Drag an item onto the board.

import { useState, useMemo } from 'react';
import { agingRisk, isAgingExposed, AGING_LEVELS } from '@/lib/agingRisk';
import { fmtDateShort } from '@/lib/dates';
import { priCode, isUrgent } from './EventChip';

export default function PlanBacklog({ groups, onDragStart, onDragEnd, onSelectWorkOrder, techName }) {
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const total = groups.reduce((n, g) => n + g.wos.length, 0);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return groups;
    return groups.map((g) => ({ ...g, wos: g.wos.filter((w) => `${w.wo_number} ${w.building} ${w.work_order_description || ''}`.toLowerCase().includes(term)) })).filter((g) => g.wos.length);
  }, [groups, q]);

  const urgent = groups.reduce((n, g) => n + g.wos.filter(isUrgent).length, 0);

  return (
    <div className="w-[260px] flex-shrink-0 bg-[#0d0d14] border border-[#1e1e2e] rounded-xl overflow-hidden flex flex-col max-h-[calc(100vh-220px)]">
      <div className="px-3 py-2.5 border-b border-[#1e1e2e] bg-[#0a0a0f]">
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold text-slate-200">To plan</span>
          <span className="text-xs text-slate-500">{total}{urgent > 0 && <span className="text-red-400"> · {urgent} P1/P2</span>}</span>
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="WO#, site, text…"
          className="mt-2 w-full bg-[#12121c] border border-[#1e1e2e] rounded px-2 py-1 text-xs text-slate-200" />
      </div>
      <div className="overflow-y-auto flex-1">
        {shown.length === 0 && <div className="p-4 text-xs text-slate-600 text-center">Nothing to plan 🎉</div>}
        {shown.map((g) => {
          const open = !collapsed[g.site];
          return (
            <div key={g.site} className="border-b border-[#1e1e2e] last:border-b-0">
              <button onClick={() => setCollapsed((c) => ({ ...c, [g.site]: open }))}
                className="w-full px-3 py-1.5 flex items-center justify-between text-xs font-semibold text-slate-300 bg-[#0f0f17] hover:bg-[#12121c]">
                <span>{open ? '▾' : '▸'} {g.site}</span>
                <span className="text-slate-500">{g.wos.length}{g.wos.some(isUrgent) ? <span className="text-red-400"> ●</span> : ''}</span>
              </button>
              {open && g.wos.map((wo) => {
                const risk = isAgingExposed(wo) ? agingRisk(wo) : null;
                const lvl = risk && risk.level !== 'ok' ? AGING_LEVELS[risk.level] : null;
                return (
                  <div key={wo.wo_id} draggable
                    onDragStart={(e) => onDragStart(e, wo)} onDragEnd={onDragEnd}
                    onClick={() => onSelectWorkOrder?.(wo)}
                    className="mx-2 my-1 px-2 py-1.5 rounded border border-[#1e1e2e] bg-[#12121c] hover:border-blue-500/50 cursor-grab active:cursor-grabbing"
                    title={(wo.work_order_description || '').replace(/&gt;/g, '>').slice(0, 200)}>
                    <div className="flex items-center gap-1.5 text-xs">
                      {isUrgent(wo) && <span className="w-1.5 h-1.5 rounded-full bg-red-500" />}
                      <span className="font-semibold text-slate-200">{wo.wo_number}</span>
                      <span className="text-[10px] text-slate-500">{priCode(wo)}</span>
                      {lvl && <span title={risk.note} className={`ml-auto text-[9px] px-1 rounded border ${lvl.badge}`}>{lvl.emoji} {risk.days}d</span>}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">{(wo.work_order_description || '').replace(/^.*?:&gt;\s*/, '').replace(/&gt;/g, '>').slice(0, 80)}</div>
                    <div className="text-[10px] text-slate-600 flex justify-between">
                      <span>{wo.lead_tech_id ? techName(wo.lead_tech_id) : 'no lead'}</span>
                      <span>{wo.target_completion_at ? `🎯 ${fmtDateShort(wo.target_completion_at)}` : `in ${fmtDateShort(wo.date_entered)}`}</span>
                    </div>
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
