'use client';

// This week in numbers — per technician: days available (their own entry),
// hours worked, jobs planned; the open P1/P2 without a plan; the sites with
// the most waiting work and when we were last there.

import { useMemo } from 'react';
import { isUrgent } from './EventChip';
import { siteCode } from '@/lib/siteDistances';

const hrs = (n) => (Math.round(n * 4) / 4).toString();

function Section({ title, children }) {
  return (
    <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl overflow-hidden">
      <div className="px-3 py-2 border-b border-[#1e1e2e] bg-[#0a0a0f] text-xs font-bold text-slate-300">{title}</div>
      <div className="p-3">{children}</div>
    </div>
  );
}

export default function CapacityPanel({ weekDays, techIds, techName, summary, backlog, model }) {
  const urgentOpen = useMemo(() => backlog.flatMap((g) => g.wos).filter(isUrgent), [backlog]);

  // Last visit per site from the loaded actuals (the visible range only — a
  // longer memory would need a query of its own).
  const lastVisit = useMemo(() => {
    const m = {};
    for (const e of model.events) {
      if (e.kind !== 'actual') continue;
      const site = siteCode(e.wo.building) || (e.wo.building || '').split('-')[0].trim();
      if (!m[site] || m[site] < e.day) m[site] = e.day;
    }
    return m;
  }, [model.events]);

  const maxHours = Math.max(1, ...techIds.map((id) => summary[id]?.actual || 0));

  return (
    <div className="w-[280px] flex-shrink-0 flex flex-col gap-4">
      <Section title={`This week · ${weekDays[0].slice(5).replace('-', '/')} – ${weekDays[6].slice(5).replace('-', '/')}`}>
        <div className="flex flex-col gap-2">
          {techIds.map((id) => {
            const s = summary[id] || {};
            return (
              <div key={id}>
                <div className="flex items-center justify-between text-xs">
                  <span className={id === 'unassigned' ? 'text-slate-500 italic' : 'text-slate-300'}>{techName(id)}</span>
                  <span className="text-[10px] text-slate-500">
                    {id !== 'unassigned' && <span title="days marked available">{s.availDays ?? 0}/7 avail</span>}
                    {' · '}<span className="text-emerald-400">{hrs(s.actual || 0)} h</span>
                    {' · '}<span className="text-blue-400">{s.planCount || 0} plan</span>
                  </span>
                </div>
                <div className="h-1.5 rounded bg-[#12121c] mt-1 overflow-hidden">
                  <div className="h-full bg-emerald-500/70" style={{ width: `${((s.actual || 0) / maxHours) * 100}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title={`Open P1/P2 without a plan · ${urgentOpen.length}`}>
        {urgentOpen.length === 0 ? <div className="text-xs text-slate-600">none</div> : (
          <div className="flex flex-col gap-1">
            {urgentOpen.slice(0, 8).map((wo) => (
              <div key={wo.wo_id} className="text-xs flex justify-between">
                <span className="text-red-300 font-semibold">{wo.wo_number}</span>
                <span className="text-slate-500 truncate ml-2">{siteCode(wo.building) || wo.building}</span>
              </div>
            ))}
            {urgentOpen.length > 8 && <div className="text-[10px] text-slate-600">+{urgentOpen.length - 8} more</div>}
          </div>
        )}
      </Section>

      <Section title="Sites with waiting work">
        <div className="flex flex-col gap-1">
          {backlog.slice(0, 8).map((g) => (
            <div key={g.site} className="text-xs flex justify-between">
              <span className="text-slate-300">{g.site} <span className="text-slate-500">· {g.wos.length}</span></span>
              <span className="text-[10px] text-slate-500">{lastVisit[g.site] ? `last ${lastVisit[g.site].slice(5).replace('-', '/')}` : 'no visit in range'}</span>
            </div>
          ))}
          {backlog.length === 0 && <div className="text-xs text-slate-600">none</div>}
        </div>
      </Section>
    </div>
  );
}
