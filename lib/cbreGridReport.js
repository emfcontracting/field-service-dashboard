// lib/cbreGridReport.js
// ─────────────────────────────────────────────────────────────────────────────
// The CBRE "grid" export: every work order CBRE still has OPEN on their side.
//
// This is the only list that says what CBRE believes is still running. Two
// things fall out of comparing it with FSM, and both have cost real money:
//
//   • a work order in the grid that FSM has never seen — the dispatch e-mail
//     was missed. 13 of those turned up in the 2026-08-27 reconciliation, done
//     by hand.
//   • a work order FSM still has open that has quietly LEFT the grid. That is
//     how "cancelled due to aging past 60 days" happens without anyone
//     noticing, and it is what the sub work orders are now cleaning up.
//
// One caveat the reconciliation has to respect: a work order sitting in a
// quote status is in NEITHER the open nor the closed CBRE list. Its absence
// from this export means nothing, so those are counted separately instead of
// being reported as gone.
//
// Grid status codes are the dispatch lifecycle (D, DAK, DAR, DEA, EBO, QUA,
// OVD…) — a different family from the posting codes in cbreStatusMapping
// (CIS/CA1/CA2/CIR/CMP). They are kept in cbre_grid_status and, with exactly
// one exception, never mapped onto cbre_status.
//
// The exception is QUA. "Quote Approved" is not a dispatch state, it is the
// same fact our own cbre_status carries as 'quote_approved' — CBRE decided our
// NTE request. Nine work orders on the first real file sat at 'quote_submitted'
// here while CBRE had already approved them, six of them the new B-prefix sub
// work orders, $8,244.86 that was billable and looked like it was still
// waiting. That is worth taking over automatically, because it only ever moves
// forward from the same source.
//
// It moves forward or not at all: a work order already past the quote stage
// (posted, or invoice rejected) keeps what it has, and 'cancelled' against an
// open grid row is a contradiction that a person has to look at.
// ─────────────────────────────────────────────────────────────────────────────

import { CBRE_GRID_STATUS, GRID_CLOSEOUT_CODE } from './cbreGridStatus';
import { AGING_GRACE_DAYS } from './agingRisk';

// Two different CBRE exports land here and they spell the same facts
// differently, so every header either report uses is mapped onto one internal
// field name:
//
//   'grid'     — the open-orders export: EVERY work order CBRE still has open.
//                22 columns, status as a labelled code ("QUA - Quote Aproved"),
//                carries Past Target (Days).
//   'past_due' — "OPEN PAST DUE": only the work orders already past their
//                target date. 11 columns, status as a bare code ("QUA", "QA1"),
//                no Past Target column, but it adds Vendor Name and Order Type.
//
// Telling them apart matters for far more than parsing — see detectReportKind.
export const GRID_COLUMNS = {
  // ── identity ──
  'wo number':             'wo_number',
  'work order number':     'wo_number',
  'status':                'grid_status',
  // ── where ──
  'building description':  'building',
  'building':              'building',
  'address of location':   'address',
  'city':                  'city',
  'state':                 'state',
  'zip':                   'zip',
  'location in room':      'location_in_room',
  // ── what ──
  'problem description':   'description',
  'problem code descr':    'description',
  'priority':              'priority',
  'project number':        'project_number',
  'order type':            'order_type',
  // ── who ──
  'caller name':           'caller_name',
  'caller phone':          'caller_phone',
  'fm':                    'fm',
  'facility manager':      'fm',
  'contact name':          'contact_name',
  'contact phone':         'contact_phone',
  'vendor name':           'vendor_name',
  // ── when ──
  'date entered':          'date_entered',
  'entered':               'date_entered',
  'target response':       'target_response',
  'target completion':     'target_completion',
  'target':                'target_completion',
  'completion date':       'completion_date',
  'past target (days)':    'past_target_days',
};

// Checked on the MAPPED fields, not on header spelling — "WO Number" and
// "Work Order Number" both satisfy this, which is the whole point.
export const REQUIRED_GRID_FIELDS = ['wo_number', 'grid_status'];

export const REPORT_KIND = { grid: 'grid', past_due: 'past_due' };

/**
 * Which export is this? Decided by the columns, never by the file name.
 *
 * Past Target (Days) is the hallmark of the full open list, so its presence
 * means 'grid' and everything else is treated as a PARTIAL list. That default
 * is the safe one: a partial list mistaken for the full one makes every work
 * order absent from it look like it left the grid. On the past-due file of
 * 2026-10-21 that would have been 55 work orders, every one of them fine.
 */
export function detectReportKind(fields) {
  return fields.includes('past_target_days') ? REPORT_KIND.grid : REPORT_KIND.past_due;
}

/** A partial list says nothing at all about what is NOT in it. */
export const isPartialReport = (kind) => kind !== REPORT_KIND.grid;

const KNOWN_GRID_CODES = Object.keys(CBRE_GRID_STATUS);

/** Is this a dispatch code we have a meaning for? QA1, as of 2026-10-21, is not. */
export const isKnownGridCode = (code) => KNOWN_GRID_CODES.includes(String(code || '').toUpperCase());

// A work order in one of these is invisible in BOTH CBRE lists, so it being
// absent from the open export says nothing at all.
export const QUOTE_LIMBO = ['quote_submitted', 'quote_approved'];

const asText = (v) => (v == null ? '' : String(v).trim());

function asDate(v) {
  if (!v) return null;
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

const asInt = (v) => {
  const n = parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
};

/** "DAK - Dispatched, Acknowledged" → "DAK" */
export const gridStatusCode = (s) => (asText(s).split(/[\s-]/)[0] || '').toUpperCase();

/** Whole days between a target date and the moment we looked. Never negative:
 *  a row in the past-due report is by definition at or past its target. */
function daysPastTarget(targetDate, asOf) {
  if (!targetDate) return null;
  const t = Date.parse(`${targetDate}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const now = Date.parse(`${(asOf instanceof Date ? asOf : new Date(asOf)).toISOString().slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(now)) return null;
  return Math.max(0, Math.round((now - t) / 86400000));
}

/**
 * rows: array-of-arrays with the header first.
 *
 * Returns the orders plus `kind` and `partial`. The caller MUST respect
 * `partial`: on a partial list the reverse direction (open here, absent there)
 * is meaningless and must not be computed.
 *
 * `asOf` only matters for the past-due report, which has no day count of its
 * own and gets one derived from its target column.
 */
export function parseGridExport(rows, asOf = new Date()) {
  if (!rows?.length) return { orders: [], problems: ['The file is empty'], kind: null, partial: true };

  const header = (rows[0] || []).map((h) => asText(h).toLowerCase());
  const idx = {};
  // First column wins, so a file carrying both spellings of one field is fine.
  header.forEach((h, i) => {
    const field = GRID_COLUMNS[h];
    if (field !== undefined && idx[field] === undefined) idx[field] = i;
  });

  const missing = REQUIRED_GRID_FIELDS.filter((f) => idx[f] === undefined);
  if (missing.length) {
    return { orders: [], kind: null, partial: true,
             problems: [`This does not look like a CBRE open-orders or past-due export — no column found for: ${missing.join(', ')}`] };
  }

  const kind = detectReportKind(Object.keys(idx));
  const orders = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const wo_number = asText(row[idx.wo_number]).toUpperCase();
    if (!wo_number) continue;
    const grid_status = asText(row[idx.grid_status]);
    const grid_code = gridStatusCode(grid_status);
    const target_completion = asDate(row[idx.target_completion]);
    orders.push({
      row: r + 1,
      wo_number,
      grid_status,
      grid_code,
      // A code we have no meaning for. Reported, never acted on.
      code_unknown: !!grid_code && !isKnownGridCode(grid_code),
      building: asText(row[idx.building]),
      priority: asText(row[idx.priority]),
      description: asText(row[idx.description]),
      caller_name: asText(row[idx.caller_name]),
      caller_phone: asText(row[idx.caller_phone]),
      contact_name: asText(row[idx.contact_name]),
      contact_phone: asText(row[idx.contact_phone]),
      address: asText(row[idx.address]),
      city: asText(row[idx.city]),
      state: asText(row[idx.state]),
      zip: asText(row[idx.zip]),
      project_number: asText(row[idx.project_number]),
      fm: asText(row[idx.fm]),
      location_in_room: asText(row[idx.location_in_room]),
      order_type: asText(row[idx.order_type]),
      vendor_name: asText(row[idx.vendor_name]),
      date_entered: asDate(row[idx.date_entered]),
      target_response: asDate(row[idx.target_response]),
      target_completion,
      completion_date: asDate(row[idx.completion_date]),
      // The past-due report has no Past Target column, so the number is
      // derived from the target it does carry. It must not come out null
      // there: null would erase what the last full grid export recorded.
      past_target_days: idx.past_target_days !== undefined
        ? asInt(row[idx.past_target_days])
        : daysPastTarget(target_completion, asOf),
    });
  }
  return { orders, problems: [], kind, partial: isPartialReport(kind) };
}

// cbre_status values that are already further along than "the quote was
// approved" — the grid must never pull them back.
export const BEYOND_QUOTE = ['CPW', 'CIS', 'CA1', 'CA2', 'CIR', 'CMP', 'invoice_rejected'];
// …and the ones QUA may legitimately move forward from.
export const BEFORE_APPROVAL = [null, undefined, '', 'pending_quote', 'quote_submitted', 'reassigned'];

export const GRID_OUTCOME = {
  nte_approved: { label: 'NTE approved at CBRE', tone: 'emerald', hint: 'CBRE says the quote is approved and FSM still shows it waiting — this one is billable' },
  status_conflict: { label: 'Status disagrees',  tone: 'amber',  hint: 'CBRE and FSM say different things and neither is obviously right — nothing is written' },
  open_both:    { label: 'Open on both sides', tone: 'slate',   hint: 'CBRE and FSM agree — the grid detail is refreshed' },
  missing_fsm:  { label: 'Not in FSM',         tone: 'red',     hint: 'CBRE dispatched it and we never received it' },
  billed_ours:  { label: 'We already billed',  tone: 'amber',   hint: 'invoiced here, still open at CBRE' },
  closed_ours:  { label: 'Closed here',        tone: 'amber',   hint: 'acknowledged or escalated here, still open at CBRE' },
  gone_cbre:    { label: 'Gone from the grid', tone: 'red',     hint: 'open in FSM, CBRE no longer lists it — the aging pattern' },
  quote_limbo:  { label: 'In quote at CBRE',   tone: 'slate',   hint: 'invisible in both CBRE lists — absence means nothing' },
};

/**
 * woByNumber: { [wo_number]: workOrder } for every number in the grid, plus
 * fsmOpen: the work orders FSM currently has open, so the reverse direction
 * can be reported.
 */
// Does this grid row say the NTE was approved, and is that news to FSM?
// Deliberately independent of whether we have already invoiced or acknowledged
// the work order: "CBRE approved the quote" is a fact about the quote
// conversation and stays true either way. An earlier version asked this only
// after the billed/acknowledged checks, so a work order that happened to carry
// an invoice had its approval silently dropped — seven of the first nine.
function quoteApproval(gridCode, wo) {
  if (gridCode !== 'QUA') return { applies: false };
  const cs = wo.cbre_status;
  if (cs === 'quote_approved') return { applies: false, note: 'quote approved on both sides' };
  if (BEYOND_QUOTE.includes(cs) || BEYOND_QUOTE.includes(wo.cbre_posting_status)) {
    return { applies: false, note: `FSM is further along (${cs || wo.cbre_posting_status}) — left alone` };
  }
  if (BEFORE_APPROVAL.includes(cs)) {
    return { applies: true, note: `${cs ? String(cs).replace(/_/g, ' ') : 'nothing recorded'} → quote approved` };
  }
  return { applies: false, conflict: true,
           note: `FSM says ${String(cs).replace(/_/g, ' ')}, CBRE says quote approved and still open` };
}

export function reconcileGrid(orders, woByNumber, fsmOpen = [], { partial = false } = {}) {
  const gridNumbers = new Set(orders.map((o) => o.wo_number));
  const rows = orders.map((o) => {
    const wo = woByNumber[o.wo_number];
    if (!wo) return { ...o, outcome: 'missing_fsm', detail: 'no work order in FSM' };

    // Asked first, so it survives whatever bucket the work order lands in.
    const approval = quoteApproval(o.grid_code, wo);
    // DRC — CBRE has flagged it for close-out. Also independent of the bucket:
    // a work order can be acknowledged or billed here and still be seven days
    // from being closed at CBRE.
    const closeout = String(o.grid_code || '').toUpperCase() === GRID_CLOSEOUT_CODE;
    const base = { ...o, wo, approves_nte: approval.applies, closeout };

    const hasInvoice = (wo.invoices || []).length > 0;
    if (wo.is_locked || hasInvoice) {
      const inv = (wo.invoices || [])[0]?.invoice_number || 'locked here';
      return { ...base, outcome: 'billed_ours',
               detail: approval.applies ? `${inv} — and CBRE approved the quote` : inv };
    }
    if (wo.acknowledged || ['open', 'escalated', 'sub_wo_requested', 'superseded'].includes(wo.dispute_status)) {
      const where = wo.dispute_status ? `escalated (${wo.dispute_status})` : 'acknowledged here';
      return { ...base, outcome: 'closed_ours',
               detail: approval.applies ? `${where} — and CBRE approved the quote` : where };
    }

    if (approval.applies)  return { ...base, outcome: 'nte_approved',    detail: approval.note };
    if (approval.conflict) return { ...base, outcome: 'status_conflict', detail: approval.note };
    if (approval.note)     return { ...base, outcome: 'open_both',       detail: approval.note };

    return { ...base, outcome: 'open_both', detail: wo.status };
  });

  // The other direction: open here, absent there. Only ever valid against the
  // FULL open list: in a partial report (past-due only) a work order's absence
  // carries no information at all, so the question is not asked.
  for (const wo of (partial ? [] : fsmOpen)) {
    if (gridNumbers.has(String(wo.wo_number || '').toUpperCase())) continue;
    const limbo = QUOTE_LIMBO.includes(wo.cbre_status);
    rows.push({
      row: null,
      wo_number: wo.wo_number,
      wo,
      grid_status: '',
      grid_code: '',
      building: wo.building || '',
      date_entered: wo.date_entered || null,
      past_target_days: null,
      outcome: limbo ? 'quote_limbo' : 'gone_cbre',
      detail: limbo
        ? `${String(wo.cbre_status).replace(/_/g, ' ')} — not listed in either CBRE view`
        : `open here since ${String(wo.date_entered || '').slice(0, 10)}, not in this export`,
    });
  }
  return rows;
}

export function gridSummary(rows) {
  const by = {};
  for (const r of rows) (by[r.outcome] = by[r.outcome] || { count: 0 }).count += 1;
  return by;
}

// Only two things are written, and both are additive: the grid detail on work
// orders we already have, and new work orders for what CBRE dispatched and we
// never received. Everything else is reported for a human to decide.
export const GRID_REFRESHABLE = ['open_both', 'billed_ours', 'closed_ours', 'nte_approved', 'status_conflict'];
export const GRID_CREATABLE   = ['missing_fsm'];
// Rows that also move cbre_status forward. Only ever quote_approved, only ever
// from a state before it.
export const GRID_APPROVES = ['nte_approved'];
/** Every row that moves cbre_status to quote_approved, whatever bucket it sits in. */
export const approvingRows = (rows) => (rows || []).filter((r) => r.approves_nte);

/**
 * Rows carrying a dispatch code we have no meaning for. QA1 arrived on the
 * past-due report of 2026-10-21 — it is in no CBRE list we hold and did not
 * appear in the full grid export of 2026-09-09. Some of those work orders are
 * approved at CBRE and some are not, so the code cannot be read as QUA: these
 * are listed for a person and nothing is derived from them.
 */
export const unknownCodeRows = (rows) => (rows || []).filter((r) => r.code_unknown);

/** Rows CBRE's open list shows as DRC — flagged, seven days from being closed. */
export const closeoutRows = (rows) => (rows || []).filter((r) => r.closeout);

/**
 * One state, one spelling. The grid export writes a labelled code
 * ("QUA - Quote Aproved", CBRE's own typo included) while the past-due report
 * writes the bare code ("QUA"), and both end up in the same column — so every
 * code we know is stored in one canonical form, whichever report it came from.
 * A code we do NOT know (QA1) is stored exactly as CBRE wrote it.
 */
export function gridStatusLabel(row) {
  const raw = String(row?.grid_status || '').trim();
  const code = String(row?.grid_code || '').toUpperCase();
  const known = CBRE_GRID_STATUS[code];
  // A code we know always takes our wording, whichever report it came from.
  // That drops CBRE's own "Quote Aproved" typo, which is no loss: the badge and
  // every filter read the code, never the prose after it.
  return known ? `${code} - ${known.label}` : (raw || null);
}

/** The patch that records where CBRE last had this work order. */
export function gridStampPatch(row, seenAt) {
  const patch = {
    cbre_grid_status:  gridStatusLabel(row),
    cbre_grid_seen_at: seenAt,
  };
  // Only when the file actually gave a number. The past-due report has no Past
  // Target column; writing null from it would erase what the last full grid
  // export recorded.
  if (Number.isFinite(row.past_target_days)) {
    patch.cbre_past_target_days = row.past_target_days;
  }
  // approves_nte, not the outcome bucket: a work order can be billed or
  // acknowledged here and still have just been approved at CBRE.
  if (row.approves_nte) {
    patch.cbre_status = 'quote_approved';
    patch.cbre_status_label = gridStatusLabel(row) || 'QUA - Quote Approved';
    patch.cbre_status_updated_at = seenAt;
  }
  Object.assign(patch, closeoutPatch(row, seenAt));
  return patch;
}

/**
 * DRC on the open list is the same fact the close-out warning e-mail carries:
 * CBRE has flagged the work order and closes it after its grace period. The
 * e-mail names the exact date; the grid only says "flagged, as of today". So:
 *
 *   DRC, no deadline on file  → flagged now, deadline = seen + grace days.
 *                               The e-mail importer overwrites this with
 *                               CBRE's own date when the notice is read
 *                               (it only ever moves the deadline later).
 *   DRC, deadline on file     → left alone; whatever is there is at least as
 *                               good as our reckoning.
 *   not DRC, deadline passed  → CBRE still lists it open under another code,
 *                               so it was NOT closed — the target was moved
 *                               or the status updated. The stale deadline
 *                               comes off, or the badge would say "past
 *                               CBRE cut-off" on a job CBRE kept open.
 *                               cbre_closeout_flagged_at stays as history.
 */
export function closeoutPatch(row, seenAt) {
  const wo = row?.wo;
  if (!wo) return {};
  const code = String(row.grid_code || '').toUpperCase();
  const seen = new Date(seenAt);
  const onFile = wo.cbre_closeout_deadline ? new Date(wo.cbre_closeout_deadline) : null;
  if (code === GRID_CLOSEOUT_CODE) {
    if (onFile && !isNaN(onFile)) return {};
    const patch = {
      cbre_closeout_flagged_at: wo.cbre_closeout_flagged_at || seenAt,
      cbre_closeout_deadline: new Date(seen.getTime() + AGING_GRACE_DAYS * 86400000).toISOString(),
    };
    if (Number.isFinite(row.past_target_days)) patch.cbre_closeout_days_past_target = row.past_target_days;
    return patch;
  }
  if (onFile && !isNaN(onFile) && onFile.getTime() < seen.getTime()) {
    return { cbre_closeout_deadline: null };
  }
  return {};
}

/** A new work order built from a grid row — same shape the 2026-08-27 backfill used. */
export function gridNewWorkOrder(row, fileName) {
  const stamp = new Date().toLocaleDateString('en-US');
  const comments = [
    row.address ? `Address: ${row.address}${row.city ? `, ${row.city}` : ''}${row.state ? `, ${row.state}` : ''}${row.zip ? ` ${row.zip}` : ''}` : '',
    row.location_in_room ? `Location: ${row.location_in_room}` : '',
    row.grid_status ? `CBRE grid status: ${row.grid_status}` : '',
    row.project_number ? `Project Number: ${row.project_number}` : '',
    row.fm ? `FM: ${row.fm}` : '',
    row.contact_name ? `Contact: ${row.contact_name}${row.contact_phone ? ` (${row.contact_phone})` : ''}` : '',
    row.target_response ? `Target Response: ${row.target_response}` : '',
    row.target_completion ? `Target Completion: ${row.target_completion}` : '',
    `[Imported from CBRE open-orders export (${fileName}) on ${stamp} — missing-in-FSM backfill. No NTE: the grid export does not carry one; take it from the dispatch e-mail or VAWS.]`,
  ].filter(Boolean).join('\n');

  return {
    wo_number: row.wo_number,
    building: row.building || null,
    date_entered: row.date_entered,
    work_order_description: row.description || null,
    requestor: row.caller_name || null,
    requestor_phone: row.caller_phone || null,
    priority: row.priority || null,
    status: 'pending',
    comments,
    cbre_grid_status: gridStatusLabel(row),
    cbre_past_target_days: row.past_target_days,
  };
}
