// lib/coupaPosting.js
// ─────────────────────────────────────────────────────────────────────────────
// What a Coupa mail from CBRE means for the posting chain.
//
// CBRE's own invoice workflow (cbrePostingStatus.js) runs
//   CPW → CIS → CA1 → CA2 → CIR → CMP
// and the weekly sync sheet is how those codes used to reach FSM. The Coupa
// mails carry the same facts, days earlier and without anyone uploading a
// sheet:
//
//   "Invoice #<qb>_UPS is Approved to Pay by CBRE"   = CIR, Completed, Invoice
//       Approved — both approvers have signed, the invoice is in CBRE's payment
//       run. The 75-day payout clock starts here (Daniel, Sep 2026), so
//       cmp_date is anchored to the mail date when nothing anchored it yet.
//   "Invoice #<qb>_UPS marked as Paid by CBRE"       = paid; the chain is done,
//       so the work order is at least CMP.
//
// Until 2026-12-18 the payments cron stamped approved_to_pay_at and a comment
// and left the chain alone: the work order stayed without a posting status
// and the invoice on 'draft' until someone uploaded the sheet. These helpers
// produce the same writes the sheet sync (CBRESyncView) makes for CIR / CMP,
// forward-only: nothing here ever moves a status backwards.
// ─────────────────────────────────────────────────────────────────────────────

import { CBRE_POSTING_ORDER, CBRE_POSTING_STATUS } from './cbrePostingStatus';

// Same ladder the sheet sync uses — an invoice never moves down it.
export const INVOICE_STATUS_RANK = { draft: 0, sent: 1, submitted: 1, accepted: 2, rejected: 2, disputed: 2, paid: 3 };

export const COUPA_SENDER = 'cbre.coupahost.com';
export const COUPA_APPROVED_RE = /Invoice\s+#?(\d+)(?:_[A-Za-z]+)?\s+is\s+Approved\s+to\s+Pay/i;
export const COUPA_PAID_RE = /Invoice\s+#?(\d+)(?:_[A-Za-z]+)?\s+marked\s+as\s+Paid/i;

const postingRank = (code) => CBRE_POSTING_ORDER.indexOf(String(code || '').toUpperCase().trim());

/** 'YYYY-MM-DD' of the mail in Eastern time — the day CBRE acted. */
export function mailDay(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d)) return null;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).reduce((o, p) => (o[p.type] = p.value, o), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Work-order patch for a Coupa fact. `code` is the posting code the mail
 * proves (CIR for approved-to-pay, CMP for paid). Returns {} when the work
 * order is already there or further along — and still anchors cmp_date when
 * that is the only thing missing.
 */
export function postingPatchForCoupa(wo, code, mailDate) {
  const patch = {};
  const at = new Date(mailDate).toISOString();
  const day = mailDay(mailDate);
  const have = postingRank(wo?.cbre_posting_status);
  const want = postingRank(code);
  if (want >= 0 && want > have) {
    patch.cbre_posting_status = code;
    patch.cbre_posting_label = CBRE_POSTING_STATUS[code]?.label || code;
    patch.cbre_posting_updated_at = at;
  }
  if (!wo?.cmp_date && day) patch.cmp_date = day;
  if (Object.keys(patch).length) patch.cbre_last_synced_at = at;
  return patch;
}

/**
 * Invoice patch for a Coupa fact. CIR → 'accepted' (forward only), CMP/paid
 * is handled by the caller's existing paid write; both anchor cmp_date and
 * record the CBRE status the way the sheet sync does.
 */
export function invoicePatchForCoupa(inv, code, mailDate) {
  const patch = {};
  const at = new Date(mailDate).toISOString();
  const day = mailDay(mailDate);
  const target = code === 'CIR' ? 'accepted' : null;
  if (target && (INVOICE_STATUS_RANK[target] ?? 0) > (INVOICE_STATUS_RANK[inv?.status] ?? 0)) {
    patch.status = target;
  }
  const haveCode = postingRank(inv?.cbre_status);
  if (postingRank(code) > haveCode) {
    patch.cbre_status = code;
    patch.cbre_status_label = CBRE_POSTING_STATUS[code]?.label || code;
    patch.cbre_status_updated_at = at;
  }
  if (!inv?.cmp_date && day) patch.cmp_date = day;
  if (Object.keys(patch).length) patch.cbre_last_synced_at = at;
  return patch;
}
