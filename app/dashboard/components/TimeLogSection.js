// app/dashboard/components/TimeLogSection.js
// ─────────────────────────────────────────────────────────────────────────────
// Admin editor for the technicians' check-in / check-out sessions.
//
// WHY: the technician app shows "Session History" from work_order_time_log
// (one row per check_in / check_out event, per tech). The office used to
// "correct" a check-in by editing the text line in the activity log
// (work_orders.comments) — which the app never reads — so the tech kept
// seeing the old times (C3418558, 17 Dec 2026). This section edits the
// events themselves and rewrites the matching activity-log line so both agree.
//
// It never touches daily_hours_log: hours are entered separately and are not
// derived from the sessions (Daniel, 17 Dec 2026).
// ─────────────────────────────────────────────────────────────────────────────
'use client';

import { useEffect, useMemo, useState } from 'react';
import { ET, tzParts, tzDate } from '@/lib/dates';

const IN = '✓ CHECKED IN';
const OUT = '⏸ CHECKED OUT';

// "2026-12-08T16:35" (Eastern) for <input type="datetime-local">
function toInput(iso) {
  const p = tzParts(iso);
  if (!p) return '';
  const z = (n) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.m)}-${z(p.d)}T${z(p.h)}:${z(p.min)}`;
}
// datetime-local value (Eastern) → ISO instant; seconds kept from `keepSecondsOf` when the minute is unchanged
function fromInput(v, keepSecondsOf) {
  if (!v) return null;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const d = tzDate(+m[1], +m[2], +m[3], +m[4], +m[5]);
  if (keepSecondsOf && toInput(keepSecondsOf) === v) return keepSecondsOf;   // untouched → keep the original instant
  return d.toISOString();
}
// The stamp the apps write into the activity log: "12/8/2026, 4:35:45 PM" (Eastern)
function logStamp(iso) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: ET, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit',
  }).format(new Date(iso));
}
// "12/8/2026, 4:35:45 PM" (Eastern, as the apps write it) → epoch ms, or NaN
function parseStamp(str) {
  const m = String(str).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!m) return NaN;
  let h = +m[4];
  if (m[7]) { const pm = m[7].toUpperCase() === 'PM'; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  return tzDate(+m[3], +m[1], +m[2], h, +m[5]).getTime() + (+(m[6] || 0)) * 1000;
}
function fmtRange(ms) {
  if (ms == null || ms < 0) return '';
  const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

// Replace the timestamp of the activity-log line for this tech + kind whose
// stamp is closest to `oldIso` (within 3 min). If none matches (someone edited
// the text by hand), the line is left alone — the event rows are the truth.
function rewriteLogLine(comments, name, kind, oldIso, newIso) {
  if (!comments) return comments;
  const lines = comments.split('\n');
  const target = new Date(oldIso).getTime();
  let best = -1, bestDiff = 3 * 60 * 1000;
  lines.forEach((l, i) => {
    const m = l.match(/^\[([^\]]+)\]\s+(.+?)\s+-\s+(✓ CHECKED IN|⏸ CHECKED OUT)/);
    if (!m || m[2] !== name || m[3] !== kind) return;
    const t = parseStamp(m[1]);
    const diff = Math.abs(t - target);
    if (!isNaN(t) && diff < bestDiff) { best = i; bestDiff = diff; }
  });
  if (best < 0) return comments;
  lines[best] = lines[best].replace(/^\[[^\]]+\]/, `[${logStamp(newIso)}]`);
  return lines.join('\n');
}

export default function TimeLogSection({ woId, supabase, users = [], canEdit, onChanged }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState({});        // key → { in, out }
  const [saving, setSaving] = useState(null);
  const [adding, setAdding] = useState(false);
  const [newSess, setNewSess] = useState({ user_id: '', in: '', out: '' });

  const nameOf = (uid) => {
    const u = users.find((x) => x.user_id === uid);
    return u ? `${u.first_name || ''} ${u.last_name || ''}`.trim() : 'Unknown';
  };

  async function load() {
    setLoading(true);
    const { data } = await supabase
      .from('work_order_time_log')
      .select('log_id, user_id, event_type, reason, created_at')
      .eq('wo_id', woId)
      .order('created_at', { ascending: true });
    setRows(data || []);
    setDrafts({});
    setLoading(false);
  }
  useEffect(() => { if (woId) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [woId]);

  // Pair check_in → next check_out per tech (breaks are ignored here)
  const sessions = useMemo(() => {
    const byUser = {};
    for (const r of rows) {
      if (r.event_type !== 'check_in' && r.event_type !== 'check_out') continue;
      (byUser[r.user_id] ||= []).push(r);
    }
    const out = [];
    for (const [uid, evs] of Object.entries(byUser)) {
      let open = null;
      for (const e of evs) {
        if (e.event_type === 'check_in') {
          if (open) out.push({ uid, inRow: open, outRow: null });
          open = e;
        } else if (open) {
          out.push({ uid, inRow: open, outRow: e });
          open = null;
        } else {
          out.push({ uid, inRow: null, outRow: e });   // orphan check-out
        }
      }
      if (open) out.push({ uid, inRow: open, outRow: null });
    }
    return out.sort((a, b) => new Date((a.inRow || a.outRow).created_at) - new Date((b.inRow || b.outRow).created_at));
  }, [rows]);

  // Keep the legacy single fields on the work order in step: first check-in, last check-out (null while someone is still in)
  async function syncWorkOrder(allRows, patchComments) {
    const ins = allRows.filter((r) => r.event_type === 'check_in').map((r) => r.created_at).sort();
    const outs = allRows.filter((r) => r.event_type === 'check_out').map((r) => r.created_at).sort();
    const openSession = sessions.some((s) => s.inRow && !s.outRow);
    const patch = { time_in: ins[0] || null, time_out: openSession ? null : (outs[outs.length - 1] || null) };
    if (patchComments != null) patch.comments = patchComments;
    await supabase.from('work_orders').update(patch).eq('wo_id', woId);
  }

  async function currentComments() {
    const { data } = await supabase.from('work_orders').select('comments').eq('wo_id', woId).single();
    return data?.comments || '';
  }

  async function saveSession(s) {
    const key = (s.inRow || s.outRow).log_id;
    const d = drafts[key];
    if (!d) return;
    setSaving(key);
    try {
      const name = nameOf(s.uid);
      let comments = await currentComments();
      const updated = [...rows];
      const apply = async (row, kind, val) => {
        if (!row) return;
        const iso = fromInput(val, row.created_at);
        if (!iso || iso === row.created_at) return;
        const { error } = await supabase.from('work_order_time_log').update({ created_at: iso }).eq('log_id', row.log_id);
        if (error) throw error;
        comments = rewriteLogLine(comments, name, kind, row.created_at, iso);
        const i = updated.findIndex((r) => r.log_id === row.log_id);
        if (i >= 0) updated[i] = { ...updated[i], created_at: iso };
      };
      await apply(s.inRow, IN, d.in);
      await apply(s.outRow, OUT, d.out);
      if (s.inRow && !s.outRow && d.out) {
        // closing an open session: new check_out row + log line
        const iso = fromInput(d.out);
        const { data: ins, error } = await supabase.from('work_order_time_log')
          .insert({ wo_id: woId, user_id: s.uid, event_type: 'check_out', reason: 'office', created_at: iso }).select().single();
        if (error) throw error;
        updated.push(ins);
        comments = `${comments}\n\n[${logStamp(iso)}] ${name} - ${OUT}`;
      }
      await syncWorkOrder(updated, comments);
      await load();
      onChanged?.();
    } catch (e) {
      alert('Could not save session: ' + e.message);
    } finally {
      setSaving(null);
    }
  }

  async function deleteSession(s) {
    const name = nameOf(s.uid);
    if (!confirm(`Delete this session for ${name}? The check-in/out lines in the activity log stay as text.`)) return;
    const ids = [s.inRow?.log_id, s.outRow?.log_id].filter(Boolean);
    setSaving(ids[0]);
    try {
      const { error } = await supabase.from('work_order_time_log').delete().in('log_id', ids);
      if (error) throw error;
      const remaining = rows.filter((r) => !ids.includes(r.log_id));
      await syncWorkOrder(remaining, null);
      await load();
      onChanged?.();
    } catch (e) {
      alert('Could not delete session: ' + e.message);
    } finally {
      setSaving(null);
    }
  }

  async function addSession() {
    if (!newSess.user_id || !newSess.in) { alert('Technician and check-in time are required.'); return; }
    const inIso = fromInput(newSess.in);
    const outIso = newSess.out ? fromInput(newSess.out) : null;
    if (outIso && outIso < inIso) { alert('Check-out must be after check-in.'); return; }
    setSaving('new');
    try {
      const name = nameOf(newSess.user_id);
      const inserts = [{ wo_id: woId, user_id: newSess.user_id, event_type: 'check_in', created_at: inIso }];
      if (outIso) inserts.push({ wo_id: woId, user_id: newSess.user_id, event_type: 'check_out', reason: 'office', created_at: outIso });
      const { data: ins, error } = await supabase.from('work_order_time_log').insert(inserts).select();
      if (error) throw error;
      let comments = await currentComments();
      comments = `${comments}${comments ? '\n\n' : ''}[${logStamp(inIso)}] ${name} - ${IN}`;
      if (outIso) comments += `\n\n[${logStamp(outIso)}] ${name} - ${OUT}`;
      await syncWorkOrder([...rows, ...(ins || [])], comments);
      setNewSess({ user_id: '', in: '', out: '' });
      setAdding(false);
      await load();
      onChanged?.();
    } catch (e) {
      alert('Could not add session: ' + e.message);
    } finally {
      setSaving(null);
    }
  }

  const techs = users.filter((u) => ['lead_tech', 'tech', 'helper', 'admin', 'office_staff'].includes(u.role));
  const inputCls = 'bg-[#1e1e2e] border border-[#2d2d44] rounded px-2 py-1 text-xs text-white';

  return (
    <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-3 md:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="font-bold text-sm text-slate-200">
          🕒 Check-in / Check-out Sessions{' '}
          <span className="text-xs text-slate-400 font-normal hidden md:inline">(what the technician app shows · Eastern time)</span>
        </h3>
        {canEdit && (
          <button onClick={() => setAdding((v) => !v)} className="bg-green-600 hover:bg-green-700 px-2 py-0.5 rounded text-xs font-semibold">
            + Add
          </button>
        )}
      </div>

      {adding && canEdit && (
        <div className="flex flex-wrap items-end gap-2 mb-3 p-2 rounded-lg bg-[#13131c] border border-[#2d2d44]">
          <label className="text-xs text-slate-400">Tech
            <select value={newSess.user_id} onChange={(e) => setNewSess({ ...newSess, user_id: e.target.value })} className={`${inputCls} block mt-0.5`}>
              <option value="">—</option>
              {techs.map((u) => <option key={u.user_id} value={u.user_id}>{u.first_name} {u.last_name}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-400">Check in
            <input type="datetime-local" value={newSess.in} onChange={(e) => setNewSess({ ...newSess, in: e.target.value })} className={`${inputCls} block mt-0.5`} />
          </label>
          <label className="text-xs text-slate-400">Check out
            <input type="datetime-local" value={newSess.out} onChange={(e) => setNewSess({ ...newSess, out: e.target.value })} className={`${inputCls} block mt-0.5`} />
          </label>
          <button onClick={addSession} disabled={saving === 'new'} className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1 rounded text-xs font-semibold">Save</button>
          <button onClick={() => setAdding(false)} className="text-xs text-slate-400 hover:text-white px-2 py-1">Cancel</button>
        </div>
      )}

      {loading ? (
        <p className="text-xs text-slate-500">Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="text-xs text-slate-500">No check-ins on this work order yet.</p>
      ) : (
        <div className="space-y-1.5">
          {sessions.map((s) => {
            const key = (s.inRow || s.outRow).log_id;
            const d = drafts[key] || { in: toInput(s.inRow?.created_at), out: toInput(s.outRow?.created_at) };
            const dirty = !!drafts[key];
            const dur = s.inRow && s.outRow ? new Date(s.outRow.created_at) - new Date(s.inRow.created_at) : null;
            return (
              <div key={key} className="flex flex-wrap items-center gap-2 text-xs bg-[#13131c] rounded-lg px-2 py-1.5">
                <span className="font-semibold text-slate-200 min-w-[120px]">{nameOf(s.uid)}</span>
                <span className="text-slate-500">in</span>
                <input type="datetime-local" value={d.in} disabled={!canEdit || !s.inRow}
                  onChange={(e) => setDrafts({ ...drafts, [key]: { ...d, in: e.target.value } })} className={inputCls} />
                <span className="text-slate-500">out</span>
                <input type="datetime-local" value={d.out} disabled={!canEdit}
                  onChange={(e) => setDrafts({ ...drafts, [key]: { ...d, out: e.target.value } })} className={inputCls} />
                <span className="text-slate-400 min-w-[56px]">{s.outRow ? fmtRange(dur) : <span className="text-green-400">open</span>}</span>
                {canEdit && (
                  <span className="ml-auto flex gap-1">
                    <button onClick={() => saveSession(s)} disabled={!dirty || saving === key}
                      className="bg-blue-600 hover:bg-blue-700 disabled:opacity-40 px-2 py-0.5 rounded font-semibold">Save</button>
                    <button onClick={() => deleteSession(s)} disabled={saving === key}
                      className="bg-red-700 hover:bg-red-800 disabled:opacity-40 px-2 py-0.5 rounded font-semibold">✕</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
