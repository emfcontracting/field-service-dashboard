// lib/extraCosts.js
// -----------------------------------------------------------------------------
// Loading work_order_extra_costs for the billing helpers. One row per external
// cost on a work order (shop fabrication, subcontractor, rental paid outside
// the technician flow). Pass the rows to calcBillable({ extras }).
// -----------------------------------------------------------------------------
export const EXTRA_COSTS_SELECT = 'cost_id, wo_id, category, description, vendor, reference, incurred_on, cost, markup_pct, billable, notes, created_by, created_at';

export async function loadExtraCosts(supabase, woId) {
  if (!woId) return [];
  const { data, error } = await supabase
    .from('work_order_extra_costs')
    .select(EXTRA_COSTS_SELECT)
    .eq('wo_id', woId)
    .order('incurred_on', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (error) {
    // Table missing (migration not run yet) must not break billing: bill without extras.
    if (/does not exist|relation|schema cache/i.test(error.message || '')) return [];
    throw error;
  }
  return data || [];
}

/** { wo_id → rows[] } for many work orders at once (lists, cash flow, profitability). */
export async function loadExtraCostsByWo(supabase, woIds = []) {
  const map = {};
  const ids = (woIds || []).filter(Boolean);
  if (!ids.length) return map;
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('work_order_extra_costs')
      .select(EXTRA_COSTS_SELECT)
      .in('wo_id', ids.slice(i, i + 200));
    if (error) {
      if (/does not exist|relation|schema cache/i.test(error.message || '')) return map;
      throw error;
    }
    for (const r of data || []) (map[r.wo_id] ||= []).push(r);
  }
  return map;
}
