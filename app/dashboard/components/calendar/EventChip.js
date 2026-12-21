'use client';

// One event on the board. Colour says the KIND (worked / planned / dispatched /
// deadline), the text says the work order and the site; priority P1/P2 gets
// a red dot. Actuals are never draggable — they are facts.

import { fmtTime } from '@/lib/dates';
import { siteCode } from '@/lib/siteDistances';

const PRI_RE = /^P([0-9]+)/i;
export const priCode = (wo) => { const m = String(wo?.priority || '').match(PRI_RE); return m ? `P${m[1]}` : ''; };
export const isUrgent = (wo) => /^P[12]$/.test(priCode(wo));

const KIND_STYLE = {
  actual:   'bg-emerald-500/15 border-emerald-500/40 text-emerald-100',
  plan:     'bg-blue-500/15 border-blue-500/40 text-blue-100 cursor-grab active:cursor-grabbing',
  dispatch: 'bg-transparent border-amber-400/60 border-dashed text-amber-200',
  deadline: 'bg-red-500/10 border-red-500/30 text-red-200',
};

const hrs = (n) => (Math.round(n * 4) / 4).toString().replace(/\.0+$/, '');

export default function EventChip({ ev, onDragStart, onDragEnd, onClick, onUnplan, showTech, techName, dense = false }) {
  const wo = ev.wo;
  const site = siteCode(wo.building) || (wo.building || '').split('-')[0].trim();
  const draggable = ev.kind === 'plan';
  const style = KIND_STYLE[ev.kind] || KIND_STYLE.plan;

  let meta = '';
  if (ev.kind === 'actual') {
    const h = ev.rt + ev.ot;
    const t = ev.start ? `${fmtTime(ev.start)}${ev.end ? `–${fmtTime(ev.end)}` : ev.onSite ? ' · on site' : ''}` : '';
    meta = [h > 0 ? `${hrs(h)} h${ev.ot > 0 ? ` (${hrs(ev.ot)} OT)` : ''}` : (ev.onSite ? 'checked in' : 'no hours yet'), t].filter(Boolean).join(' · ');
  } else if (ev.kind === 'plan') {
    meta = ev.crew > 1 ? `crew of ${ev.crew}${ev.isLead ? '' : ' · helper'}` : (ev.isLead ? '' : 'helper');
  } else if (ev.kind === 'dispatch') {
    meta = 'dispatched';
  } else if (ev.kind === 'deadline') {
    meta = `target ${fmtTime(ev.at)}`;
  }

  return (
    <div
      draggable={draggable}
      onDragStart={draggable ? (e) => onDragStart?.(e, wo) : undefined}
      onDragEnd={draggable ? onDragEnd : undefined}
      onClick={(e) => { e.stopPropagation(); onClick?.(wo); }}
      title={`${wo.wo_number} · ${wo.building || ''}\n${(wo.work_order_description || '').replace(/&gt;/g, '>').slice(0, 160)}`}
      className={`group relative rounded border px-1.5 ${dense ? 'py-0.5' : 'py-1'} text-[11px] leading-tight hover:ring-1 hover:ring-slate-300/40 ${style}`}
    >
      <div className="flex items-center gap-1 min-w-0">
        {ev.kind === 'deadline' ? <span className="text-[10px]">🎯</span> : isUrgent(wo) ? <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" /> : null}
        <span className="font-semibold truncate">{wo.wo_number}</span>
        {priCode(wo) && <span className="text-[9px] text-slate-400 flex-shrink-0">{priCode(wo)}</span>}
        <span className="text-slate-400 truncate ml-auto">{site}</span>
      </div>
      {!dense && (meta || showTech) && (
        <div className="text-[10px] text-slate-400 truncate">
          {showTech ? `${techName?.(ev.techId) || ''}${meta ? ' · ' : ''}` : ''}{meta}
        </div>
      )}
      {ev.kind === 'plan' && onUnplan && (
        <button onClick={(e) => { e.stopPropagation(); onUnplan(wo); }} title="Back to backlog"
          className="absolute -top-1 -right-1 hidden group-hover:flex w-4 h-4 rounded-full bg-slate-700 text-white text-[9px] items-center justify-center">×</button>
      )}
    </div>
  );
}
