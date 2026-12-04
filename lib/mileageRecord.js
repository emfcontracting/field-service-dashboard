// lib/mileageRecord.js
// -----------------------------------------------------------------------------
// Expenses in category 'Mileage' are kept in MILES — that is what the tax
// return asks for (Schedule C Part IV; Line 9 with the standard mileage rate).
// The dollar amount on the record is only miles × IRS business rate of the
// date, kept for the tax estimate; it is not added to the dollar totals.
// -----------------------------------------------------------------------------
import { irsRateOn } from './irsMileage';

export const MILEAGE = 'Mileage';
export const isMileage = (rOrCat) => (typeof rOrCat === 'string' ? rOrCat : rOrCat?.category_name) === MILEAGE;
export const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

/** miles + date → { miles, amount } (amount = value at the IRS rate, 0 if no rate on file) */
export function mileageFields(miles, day) {
  const m = round1(miles);
  return { miles: m, amount: Math.round(m * (irsRateOn(day) || 0) * 100) / 100 };
}

/** Miles of a record: the column, else (old rows) back from the amount. */
export function recordMiles(r) {
  if (r?.miles != null && r.miles !== '') return Number(r.miles) || 0;
  const rate = irsRateOn(r?.entry_date);
  return rate ? round1((parseFloat(r?.amount) || 0) / rate) : 0;
}

/** Dollar total of records WITHOUT Mileage (miles are counted separately). */
export const dollarTotal = (records) => (records || []).reduce((s, r) => s + (isMileage(r) ? 0 : parseFloat(r.amount) || 0), 0);
export const milesTotal = (records) => (records || []).reduce((s, r) => s + (isMileage(r) ? recordMiles(r) : 0), 0);
export const fmtMiles = (m) => (Number(m) || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' mi';
