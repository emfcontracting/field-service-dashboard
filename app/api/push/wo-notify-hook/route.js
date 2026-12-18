// POST /api/push/wo-notify-hook
//
// Fired by Supabase Database Webhooks to push a native notification to the
// work order's LEAD TECH when something meaningful changes. Wire it as TWO
// webhooks (both pointing at this same URL), each on INSERT + UPDATE:
//   1) table `work_order_quotes` → quote submitted/approved/rejected (UPDATE)
//                                   and a new written NTE queued at once (INSERT)
//   2) table `work_orders`       → flagged / returned from invoice (UPDATE),
//                                   check-in → arrival queued, new WO → ack queued
//
// Supabase sends: { type, table, schema, record, old_record }.
//
// It does a second job: the moment a change makes something reportable to
// CBRE, the approval row is queued right here instead of waiting for the next
// 15-minute sweep — completions (lib/queueCompletionNow.js), NTE requests,
// site arrivals and acknowledgements (lib/cbreQueueNow.js). The webhook is
// the right place for it because it watches the TABLE, not the caller — the
// dashboard, the mobile app, the e-mail import, the grid import and SQL run
// by hand all pass through it. The sweeps stay as the net.

import { NextResponse } from 'next/server';
import { notifyTech } from '@/lib/expoPush';
import { getSupabase } from '@/lib/supabase';
import { requireHook } from '@/lib/serverAuth';
import { queueCompletionNow, completionTriggerChanged } from '@/lib/queueCompletionNow';
import { queueNow } from '@/lib/cbreQueueNow';

const QUOTE_MSG = {
  submitted: { title: '📤 Quote submitted to CBRE', body: (wo) => `${wo.wo_number} — waiting on CBRE approval` },
  approved:  { title: '✅ Quote approved',           body: (wo, r) => `${wo.wo_number} — NTE now $${Number(r.new_nte_amount || 0).toFixed(2)}` },
  rejected:  { title: '❌ Quote rejected',           body: (wo) => `${wo.wo_number} — needs revision` },
};

async function leadFor(supabase, woId) {
  const { data } = await supabase
    .from('work_orders')
    .select('wo_id, wo_number, building, lead_tech_id')
    .eq('wo_id', woId)
    .single();
  return data || null;
}

async function push(leadId, title, body, data, results) {
  if (!leadId) { results.push({ skipped: 'no lead tech' }); return; }
  try {
    results.push(await notifyTech(leadId, title, body, data));
  } catch (e) {
    results.push({ error: e.message });
  }
}

function len(v) {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'string') return v.trim() ? 1 : 0;
  return v ? 1 : 0;
}

export async function POST(request) {
  const auth = await requireHook(request);
  if (!auth.ok) return auth.response;
  try {
    const payload = await request.json();
    const table = payload.table;
    const rec = payload.record || {};
    const old = payload.old_record || {};
    const supabase = getSupabase();
    const results = [];

    if (table === 'work_order_quotes') {
      const s = rec.nte_status;
      if (s && s !== old.nte_status && QUOTE_MSG[s]) {
        const wo = await leadFor(supabase, rec.wo_id);
        if (wo) {
          const m = QUOTE_MSG[s];
          await push(wo.lead_tech_id, m.title, m.body(wo, rec), { type: 'quote_status', status: s, woId: wo.wo_id }, results);
        }
      }
    } else if (table === 'work_orders') {
      const label = rec.wo_number || 'Work order';
      const lead = rec.lead_tech_id;

      // Newly flagged — missing data
      if (len(rec.missing_data_items) > 0 && len(old.missing_data_items) === 0) {
        await push(lead, '🚩 Missing Data', `${label} — info needed before you can continue`, { type: 'flag', flag: 'missing_data', woId: rec.wo_id }, results);
      }
      // Newly flagged — update required
      if (rec.update_required_flagged_at && !old.update_required_flagged_at) {
        await push(lead, '🔵 Update Required', `${label} — an update is required`, { type: 'flag', flag: 'update_required', woId: rec.wo_id }, results);
      }
      // Returned from invoice — status flips back to tech_review
      if (rec.status === 'tech_review' && old.status !== 'tech_review') {
        await push(lead, '↩️ Back for review', `${label} — returned from invoice, needs your review`, { type: 'tech_review', woId: rec.wo_id }, results);
      }
    }

    // ── Queue a reportable completion immediately ──────────────────────────
    // Never allowed to break the notification above, so it runs last and
    // swallows its own errors. A quote change counts: approving one is exactly
    // what lifts the "NTE quote pending" block off a finished job.
    let queued = null;
    const woId = rec.wo_id;   // both tables carry it
    const relevant = table === 'work_order_quotes'
      ? rec.nte_status !== old.nte_status
      : completionTriggerChanged(rec, old);
    if (woId && relevant) {
      queued = await queueCompletionNow(woId);
    }

    // ── Queue NTE request / arrival / acknowledgement immediately ──────────
    // Each producer re-checks its own rules for this one work order; a row
    // that already exists costs nothing (unique index). Only the events that
    // can create new work are forwarded, so the webhook stays cheap.
    const now = [];
    const isInsert = payload.type === 'INSERT';
    if (woId && table === 'work_order_quotes') {
      // A written NTE just saved (INSERT) or re-opened to pending (UPDATE).
      const pendingNow = rec.nte_status === 'pending' && !rec.is_verbal_nte;
      if (pendingNow && (isInsert || old.nte_status !== 'pending')) now.push(await queueNow('nte', woId));
    } else if (woId && table === 'work_orders') {
      if (isInsert) now.push(await queueNow('acknowledge', woId));
      if (rec.time_in && rec.time_in !== old.time_in) now.push(await queueNow('arrival', woId));
    }

    return NextResponse.json({ ok: true, table, results, queued, now });
  } catch (err) {
    console.error('wo-notify-hook error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
