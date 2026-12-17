// lib/billing.js
// -----------------------------------------------------------------------------
// THE billing arithmetic. One place for the rates and for "what does this work
// order cost", used by the invoice preview/generator, the work-order table,
// the detail modal, CBRE data entry, cash flow, profitability and exports.
// Before this file the same numbers lived in twelve copies that had drifted:
// some always billed 2 admin hours, some none, some ignored technician
// material or daily-log hours.
//
// Rules (decided 2026-09-06):
//   • Labor: RT $64/h, OT $96/h.
//   • Admin hours: lib/clientType.getEffectiveAdminHours — UPS and
//     unclassified WOs 2 h, CBRE 0 h, per-WO override work_orders.include_admin_hours.
//   • Mileage $1.00/mile, no markup.
//   • Materials (EMF material_cost + technician tech_material_cost from the
//     daily log), equipment, trailer, rental: +25 %.
//   • Hours/miles = work_orders.hours_* (legacy primary) + work_order_assignments
//     (legacy team) + daily_hours_log (where hours live today).
//   • A quote with billing_mode 'fixed' replaces the actual lines — see
//     quoteService.getFixedQuoteForInvoice / buildFixedQuoteLineItems.
//   • Extra / external costs (work_order_extra_costs, 2026-12-17): shop
//     fabrication, subcontractors, rentals paid outside the technician flow.
//     Each row carries its own markup_pct; non-billable rows count as cost
//     only (profitability) and never reach an invoice. PJ3363988 was the
//     case: $27k of fabrication/material/rental that FSM could not hold.
//
// Everything here is pure: pass the rows in, get numbers out. Rounding to
// cents happens once, in round2(), at the edges that display or store.
// -----------------------------------------------------------------------------
import { getEffectiveAdminHours } from './clientType';

export const RATES = Object.freeze({
  RT: 64,
  OT: 96,
  MILEAGE: 1.0,
  MARKUP: 1.25,        // 25 % on materials / equipment / trailer / rental
  ADMIN_HOURS: 2,      // default admin hours where the client policy grants them
});

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => parseFloat(v) || 0;

/** Categories of work_order_extra_costs: label, invoice line_type, default markup %. */
export const EXTRA_COST_CATEGORIES = Object.freeze({
  external_labor:   { label: 'External labor',     line_type: 'labor',     markup: 0 },
  subcontractor:    { label: 'Subcontractor',      line_type: 'labor',     markup: 0 },
  shop_fabrication: { label: 'Shop fabrication',   line_type: 'labor',     markup: 0 },
  material:         { label: 'Material (external)', line_type: 'material', markup: 25 },
  rental:           { label: 'Rental',             line_type: 'rental',    markup: 25 },
  equipment:        { label: 'Equipment',          line_type: 'equipment', markup: 25 },
  transport:        { label: 'Transport / freight', line_type: 'mileage',  markup: 0 },
  permit:           { label: 'Permit / fee',       line_type: 'other',     markup: 0 },
  other:            { label: 'Other',              line_type: 'other',     markup: 0 },
});

/**
 * Extra / external cost rows → { base, total, costAll, items }.
 *   base    = our cost of the BILLABLE rows
 *   total   = what we bill for them (each row with its own markup_pct)
 *   costAll = our cost of every row, billable or not (profitability)
 */
export function sumExtras(extras = []) {
  const out = { base: 0, total: 0, costAll: 0, items: [] };
  for (const e of extras || []) {
    const cost = num(e.cost);
    out.costAll += cost;
    if (e.billable === false) continue;
    const billed = cost * (1 + num(e.markup_pct) / 100);
    out.base += cost;
    out.total += billed;
    out.items.push({ ...e, base: cost, billed });
  }
  return out;
}

/**
 * Hours, miles and technician material for a work order from all three
 * sources. `assignments` = work_order_assignments rows, `dailyLogs` =
 * daily_hours_log rows (both optional, both may be partial selects).
 */
export function sumHours(workOrder = {}, assignments = [], dailyLogs = []) {
  const primary = { rt: num(workOrder.hours_regular), ot: num(workOrder.hours_overtime), miles: num(workOrder.miles) };
  const team = { rt: 0, ot: 0, miles: 0 };
  for (const m of assignments || []) { team.rt += num(m.hours_regular); team.ot += num(m.hours_overtime); team.miles += num(m.miles); }
  const daily = { rt: 0, ot: 0, miles: 0, techMaterial: 0 };
  for (const l of dailyLogs || []) { daily.rt += num(l.hours_regular); daily.ot += num(l.hours_overtime); daily.miles += num(l.miles); daily.techMaterial += num(l.tech_material_cost); }
  return {
    rt: primary.rt + team.rt + daily.rt,
    ot: primary.ot + team.ot + daily.ot,
    miles: primary.miles + team.miles + daily.miles,
    techMaterial: daily.techMaterial,
    primary, team, daily,
  };
}

/**
 * Full cost breakdown for a work order (T&M / "actual" billing).
 *
 *   const c = calcBillable(wo, { assignments, dailyLogs });
 *   c.total            // grand total before tax
 *   c.labor.admin      // admin fee actually applied (0 for CBRE by default)
 *
 * Pass `hours` (from sumHours or the table's total_hours_* columns) instead of
 * rows when the sums are already known.
 */
export function calcBillable(workOrder = {}, { assignments = [], dailyLogs = [], hours = null, techMaterial = null, extras = [] } = {}) {
  const h = hours || sumHours(workOrder, assignments, dailyLogs);
  const techMat = techMaterial != null ? num(techMaterial) : num(h.techMaterial);
  const adminHours = getEffectiveAdminHours(workOrder, RATES.ADMIN_HOURS);

  const labor = {
    rt: h.rt * RATES.RT,
    ot: h.ot * RATES.OT,
    admin: adminHours * RATES.RT,
  };
  labor.total = labor.rt + labor.ot + labor.admin;

  const mileage = h.miles * RATES.MILEAGE;
  const materials = { emf: num(workOrder.material_cost), tech: techMat };
  materials.base = materials.emf + materials.tech;
  materials.total = materials.base * RATES.MARKUP;
  const equipment = { base: num(workOrder.emf_equipment_cost) }; equipment.total = equipment.base * RATES.MARKUP;
  const trailer = { base: num(workOrder.trailer_cost) };       trailer.total = trailer.base * RATES.MARKUP;
  const rental = { base: num(workOrder.rental_cost) };         rental.total = rental.base * RATES.MARKUP;
  const extra = sumExtras(extras);

  const subtotal = labor.total + mileage + materials.total + equipment.total + trailer.total + rental.total + extra.total;
  return {
    hours: { rt: h.rt, ot: h.ot, miles: h.miles },
    adminHours,
    labor, mileage, materials, equipment, trailer, rental,
    extras: extra,
    subtotal,
    total: subtotal,          // tax is 0 today; kept separate so it can change in one place
    tax: 0,
  };
}

/** Grand total only — for tables and lists. */
export function calcTotal(workOrder, opts) {
  return calcBillable(workOrder, opts).total;
}

/**
 * Invoice line items for actual (T&M) billing — the exact wording the
 * invoice preview, generator and PDF have always used.
 */
export function buildActualLineItems(calc) {
  const items = [];
  const { hours, adminHours, labor, mileage, materials, equipment, trailer, rental } = calc;
  if (hours.rt > 0) items.push({ description: `Labor – Regular Time (${hours.rt} hrs @ $${RATES.RT}/hr)`, quantity: hours.rt, unit_price: RATES.RT, amount: labor.rt, line_type: 'labor' });
  if (hours.ot > 0) items.push({ description: `Labor – Overtime (${hours.ot} hrs @ $${RATES.OT}/hr)`, quantity: hours.ot, unit_price: RATES.OT, amount: labor.ot, line_type: 'labor' });
  if (adminHours > 0) items.push({ description: `Administrative Hours (${adminHours} hrs @ $${RATES.RT}/hr)`, quantity: adminHours, unit_price: RATES.RT, amount: labor.admin, line_type: 'labor' });
  if (hours.miles > 0) items.push({ description: `Mileage (${hours.miles} miles @ $${RATES.MILEAGE.toFixed(2)}/mile)`, quantity: hours.miles, unit_price: RATES.MILEAGE, amount: mileage, line_type: 'mileage' });
  if (materials.base > 0) items.push({ description: 'Materials', quantity: 1, unit_price: materials.total, amount: materials.total, line_type: 'material' });
  if (equipment.base > 0) items.push({ description: 'Equipment', quantity: 1, unit_price: equipment.total, amount: equipment.total, line_type: 'equipment' });
  if (trailer.base > 0) items.push({ description: 'Trailer', quantity: 1, unit_price: trailer.total, amount: trailer.total, line_type: 'equipment' });
  if (rental.base > 0) items.push({ description: 'Rental', quantity: 1, unit_price: rental.total, amount: rental.total, line_type: 'rental' });
  for (const e of calc.extras?.items || []) {
    const cat = EXTRA_COST_CATEGORIES[e.category] || EXTRA_COST_CATEGORIES.other;
    const amount = round2(e.billed);
    if (amount <= 0) continue;
    items.push({ description: e.description || cat.label, quantity: 1, unit_price: amount, amount, line_type: cat.line_type });
  }
  return items;
}

/**
 * Estimate for a written quote: N techs × hours, plus costs with markup, plus
 * the client's admin hours. Mirrors calcBillable so an estimate and the
 * eventual invoice agree line by line.
 */
export function calcEstimate(workOrder = {}, { techs = 1, rtHours = 0, otHours = 0, miles = 0, materials = 0, equipment = 0, rental = 0, trailer = 0, extraLines = [] } = {}) {
  const t = Math.max(1, parseInt(techs, 10) || 1);
  const hours = { rt: num(rtHours) * t, ot: num(otHours) * t, miles: num(miles) };
  const base = { ...workOrder, material_cost: num(materials), emf_equipment_cost: num(equipment), rental_cost: num(rental), trailer_cost: num(trailer) };
  // Quote extra lines are entered as the amount to bill (markup already inside)
  const extras = (extraLines || []).filter((l) => num(l.amount) > 0).map((l) => ({ description: l.description, category: l.category || 'other', cost: num(l.amount), markup_pct: 0, billable: true }));
  return calcBillable(base, { hours: { ...hours, techMaterial: 0 }, extras });
}

/** Quote extra lines ([{description, amount}]) → their sum. */
export function sumQuoteExtraLines(lines = []) {
  return (lines || []).reduce((s, l) => s + num(l.amount), 0);
}
