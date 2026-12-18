// lib/cbreQueueNow.js
// ─────────────────────────────────────────────────────────────────────────────
// Run one CBRE queue producer for ONE work order, right now.
//
// The producers (queue-nte-requests, queue-arrivals, queue-acknowledgements)
// sweep every 15 minutes. That is fine as a net and useless as a workflow:
// the office writes an NTE increase and wants to forward it to CBRE in the
// same sitting, not in a quarter of an hour. Each producer takes ?wo_id= for
// exactly this — same guards, same row, same unique index — and this helper
// calls it from the server (the database webhook) with the cron secret.
//
// Completions already have their own immediate path (lib/queueCompletionNow)
// because that producer's rules were extracted into a shared module. These
// three are run through their own routes instead, so there is one copy of
// each producer's rules, not two.
//
// Never throws: a failure here must not break the webhook that carried it,
// and the sweep tries again in 15 minutes regardless.
// ─────────────────────────────────────────────────────────────────────────────

import { cronHeaders } from './serverAuth';

export const PRODUCERS = {
  nte:          '/api/cbre/queue-nte-requests',
  arrival:      '/api/cbre/queue-arrivals',
  acknowledge:  '/api/cbre/queue-acknowledgements',
};

/** The deployment's own origin, for a server-side call to its own route. */
export function selfBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_BASE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null) ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
  );
}

/**
 * @param {'nte'|'arrival'|'acknowledge'} kind
 * @param {string} woId
 * @returns {Promise<{ok: boolean, kind: string, queued?: number, skipped?: number, reason?: string}>}
 */
export async function queueNow(kind, woId) {
  const path = PRODUCERS[kind];
  if (!path) return { ok: false, kind, reason: `unknown producer ${kind}` };
  if (!woId) return { ok: false, kind, reason: 'no wo_id' };
  const base = selfBaseUrl();
  if (!base) return { ok: false, kind, reason: 'no base url' };
  try {
    const res = await fetch(`${base}${path}?wo_id=${encodeURIComponent(woId)}&limit=1&notify=false`, {
      method: 'POST',
      headers: cronHeaders(),
      cache: 'no-store',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, kind, reason: body?.error || `HTTP ${res.status}` };
    return { ok: true, kind, queued: body.queued ?? 0, skipped: body.skipped ?? 0 };
  } catch (e) {
    return { ok: false, kind, reason: e.message };
  }
}
