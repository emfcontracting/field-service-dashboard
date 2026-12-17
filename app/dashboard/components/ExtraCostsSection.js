// app/dashboard/components/ExtraCostsSection.js
// ─────────────────────────────────────────────────────────────────────────────
// "Additional / External Costs" on a work order: shop fabrication,
// subcontractors, rentals, transport, permits — anything EMF paid outside the
// technician flow (hours, mileage, material on the daily log). Each row is
// our cost plus its own markup; billable rows become invoice lines through
// lib/billing (calcBillable → extras), non-billable rows count as cost only.
// Office/admin only. Case that needed it: PJ3363988 (17 Dec 2026).
// ─────────────────────────────────────────────────────────────────────────────
'use client';

import { useEffect, useState } from 'react';
import { EXTRA_COST_CATEGORIES, round2 } from '@/lib/billing';
import { loadExtraCosts } from '@/lib/extraCosts';
import { todayET } from '@/lib/dates';

const money = (n) => `$${round2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const blank = () => ({ category: 'shop_fabrication', description: '', vendor: '', reference: '', incurred_on: todayET(), cost: '', markup_pct: EXTRA_COST_CATEGORIES.shop_fabrication.markup, billable: true, notes: '' });

export default function ExtraCostsSection({ woId, supabase, currentUser, canEdit, onChanged }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null);       // null | blank() | {...row}
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const data = await loadExtraCosts(supabase, woId);
      setRows(data);
      onChanged?.(data);
    } catch (e) {
      console.error('extra costs load failed:', e.message);
    }
    setLoading(false);
  }
  useEffect(() => { if (woId) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [woId]);

  const billed = (r) => (r.billable === false ? 0 : (parseFloat(r.cost) || 0) * (1 + (parseFloat(r.markup_pct) || 0) / 100));
  const totals = rows.reduce((t, r) => ({ cost: t.cost + (parseFloat(r.cost) || 0), billed: t.billed + billed(r) }), { cost: 0, billed: 0 });

  async function save() {
    if (!form.description.trim()) { alert('Description is required.'); return; }
    const cost = parseFloat(form.cost);
    if (!(cost >= 0)) { alert('Cost must be a number.'); return; }
    setSaving(true);
    try {
      const payload = {
        wo_id: woId, category: form.category, description: form.description.trim(),
        vendor: form.vendor?.trim() || null, reference: form.reference?.trim() || null,
        incurred_on: form.incurred_on || null, cost, markup_pct: parseFloat(form.markup_pct) || 0,
        billable: form.billable !== false, notes: form.notes?.trim() || null,
      };
      let error;
      if (form.cost_id) {
        ({ error } = await supabase.from('work_order_extra_costs').update({ ...payload, updated_at: new Date().toISOString() }).eq('cost_id', form.cost_id));
      } else {
        ({ error } = await supabase.from('work_order_extra_costs').insert({ ...payload, created_by: currentUser?.user_id || null }));
      }
      if (error) throw error;
      setForm(null);
      await load();
    } catch (e) {
      alert('Could not save: ' + e.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(r) {
    if (!confirm(`Delete "${r.description}" (${money(r.cost)})?`)) return;
    const { error } = await supabase.from('work_order_extra_costs').delete().eq('cost_id', r.cost_id);
    if (error) { alert('Could not delete: ' + error.message); return; }
    await load();
  }

  const inputCls = 'bg-[#1e1e2e] border border-[#2d2d44] rounded px-2 py-1 text-xs text-white w-full';
  const onCategory = (c) => setForm({ ...form, category: c, markup_pct: form.cost_id ? form.markup_pct : (EXTRA_COST_CATEGORIES[c]?.markup ?? 0) });

  return (
    <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-3 md:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="font-bold text-sm text-slate-200">
          💵 Additional / External Costs{' '}
          <span className="text-xs text-slate-400 font-normal hidden md:inline">(shop, subcontractors, rentals — outside the tech flow)</span>
        </h3>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-400">cost <span className="text-slate-200 font-bold">{money(totals.cost)}</span></span>
          <span className="text-slate-500">|</span>
          <span className="text-slate-400">billed <span className="text-emerald-400 font-bold">{money(totals.billed)}</span></span>
          {canEdit && !form && (
            <button onClick={() => setForm(blank())} className="bg-green-600 hover:bg-green-700 px-2 py-0.5 rounded text-xs font-semibold">+ Add</button>
          )}
        </div>
      </div>

      {form && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 mb-3 p-2 rounded-lg bg-[#13131c] border border-[#2d2d44] text-xs">
          <label className="text-slate-400 md:col-span-2">Category
            <select value={form.category} onChange={(e) => onCategory(e.target.value)} className={`${inputCls} mt-0.5`}>
              {Object.entries(EXTRA_COST_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </label>
          <label className="text-slate-400 col-span-2 md:col-span-4">Description *
            <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={`${inputCls} mt-0.5`} placeholder="e.g. Fabrication of 2 x SOR-01 tables" />
          </label>
          <label className="text-slate-400 md:col-span-2">Vendor
            <input value={form.vendor || ''} onChange={(e) => setForm({ ...form, vendor: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="text-slate-400">Invoice / ref
            <input value={form.reference || ''} onChange={(e) => setForm({ ...form, reference: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="text-slate-400">Date
            <input type="date" value={form.incurred_on || ''} onChange={(e) => setForm({ ...form, incurred_on: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="text-slate-400">Our cost $ *
            <input type="number" step="0.01" min="0" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="text-slate-400">Markup %
            <input type="number" step="0.5" min="0" value={form.markup_pct} onChange={(e) => setForm({ ...form, markup_pct: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="text-slate-400 col-span-2 md:col-span-4">Notes
            <input value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${inputCls} mt-0.5`} />
          </label>
          <label className="flex items-center gap-2 text-slate-300 md:col-span-1 mt-4">
            <input type="checkbox" checked={form.billable !== false} onChange={(e) => setForm({ ...form, billable: e.target.checked })} /> Billable
          </label>
          <div className="flex items-end gap-2 md:col-span-1">
            <span className="text-slate-400 mr-auto">bills {money(form.billable === false ? 0 : (parseFloat(form.cost) || 0) * (1 + (parseFloat(form.markup_pct) || 0) / 100))}</span>
            <button onClick={save} disabled={saving} className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1 rounded font-semibold">Save</button>
            <button onClick={() => setForm(null)} className="text-slate-400 hover:text-white px-2 py-1">Cancel</button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-xs text-slate-500">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-slate-500">No external costs on this work order.</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => (
            <div key={r.cost_id} className="flex flex-wrap items-center gap-2 text-xs bg-[#13131c] rounded-lg px-2 py-1.5">
              <span className="px-1.5 py-0.5 rounded bg-[#2d2d44] text-slate-300">{EXTRA_COST_CATEGORIES[r.category]?.label || r.category}</span>
              <span className="font-semibold text-slate-200">{r.description}</span>
              {r.vendor && <span className="text-slate-400">· {r.vendor}</span>}
              {r.reference && <span className="text-slate-500">#{r.reference}</span>}
              {r.incurred_on && <span className="text-slate-500">{r.incurred_on}</span>}
              <span className="ml-auto text-slate-300">{money(r.cost)}</span>
              <span className="text-slate-500">+{parseFloat(r.markup_pct) || 0}%</span>
              <span className={`font-bold min-w-[80px] text-right ${r.billable === false ? 'text-slate-500 line-through' : 'text-emerald-400'}`}>{money(billed(r) || r.cost)}</span>
              {canEdit && (
                <span className="flex gap-1">
                  <button onClick={() => setForm({ ...r, cost: String(r.cost), markup_pct: String(r.markup_pct) })} className="bg-[#2d2d44] hover:bg-[#3d3d54] px-2 py-0.5 rounded">Edit</button>
                  <button onClick={() => remove(r)} className="bg-red-700 hover:bg-red-800 px-2 py-0.5 rounded font-semibold">✕</button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
