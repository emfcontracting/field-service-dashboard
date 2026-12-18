// app/api/invoice-payments/cron/route.js
// ─────────────────────────────────────────────────────────────────────────────
// QuickBooks ↔ FSM invoice linking + CBRE payment tracking, both driven by
// email (no QuickBooks API needed):
//
// Phase A — QB invoice emails (Gmail label "invoice-sent", sender
//   quickbooks@notification.intuit.com, subject "Invoice <n> from EMF
//   Contracting LLC"). The mail BODY carries no WO number — it lives in the
//   attached invoice PDF. We extract the PDF text (zlib inflate + Tj/TJ
//   harvesting, no external dependency) and link the QB invoice number to
//   every WO found in it: work_orders.qb_invoice_number + the WO's latest
//   FSM invoice row. Combined invoices (several WOs on one QB invoice) get
//   the same number on each WO.
//
// Phase B — Coupa mails (sender do_not_reply@cbre.coupahost.com), matched
//   via the QB number from Phase A:
//     "Invoice #<n>_UPS is Approved to Pay by CBRE" = CIR. invoices →
//       accepted (forward only) + approved_to_pay_at + cbre_status CIR;
//       work_orders → cbre_posting_status CIR; cmp_date anchored to the mail
//       date on both where empty (the 75-day payout clock). Same writes the
//       sheet sync makes for CIR — lib/coupaPosting.js.
//     "Invoice #<n>_UPS marked as Paid by CBRE" = paid. invoices.status='paid'
//       + paid_at; work_orders → at least CMP.
//   Both leave a comment marker on the WO. Reads the Gmail label
//   "invoice-paid" when it exists (filter recommended), otherwise searches
//   INBOX by sender.
//
// Params: ?days=35 (search window), ?beforeDays=0 (window end, for chunked
// backfills), ?phase=qb|paid (default both), ?dryRun=true, ?manual=true
// (same CRON_SECRET guard as email-sync).
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@supabase/supabase-js';
import { fetchMessages, sinceDays, beforeDays } from '@/lib/imap';
import zlib from 'zlib';
import { requireCronOrStaff } from '@/lib/serverAuth';
import { withCronRun } from '@/lib/cronRun';
import { postingPatchForCoupa, invoicePatchForCoupa, COUPA_APPROVED_RE, COUPA_PAID_RE } from '@/lib/coupaPosting';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

// IMAP lives in lib/imap.js. This route reads the MAIN mailbox
// (emfcontractingsc@gmail.com — account 'main': INVOICE_EMAIL_* with fallback
// to the import credentials): the QB invoice mails and the Coupa paid mails
// only arrive there. NOTE: this route never marks anything as read.
// Fetch from an IMAP folder (or INBOX filtered by sender when the folder does
// not exist). withAttachments keeps PDF buffers.
async function fetchEmails({ folder, fromFilter, searchDays, beforeDays: before, withAttachments }) {
  const criteria = [sinceDays(searchDays)];
  if (before > 0) criteria.push(beforeDays(before));
  if (folder === 'INBOX' && fromFilter) criteria.push(['FROM', fromFilter]);
  const fallback = folder !== 'INBOX' && fromFilter ? { box: 'INBOX', criteria: [...criteria, ['FROM', fromFilter]] } : null;
  const { messages, box } = await fetchMessages({
    account: 'main', box: folder, criteria, fallback, withAttachments, bodyPreference: 'text',
  });
  return { emails: messages, usedFolder: box };
}

// Minimal PDF text extraction: inflate every stream, harvest (..)Tj / [..]TJ
// text-showing strings. Good enough for machine-generated QuickBooks PDFs.
function extractPdfText(buf) {
  let raw = '';
  let idx = 0;
  while (true) {
    const s = buf.indexOf('stream', idx);
    if (s === -1) break;
    let start = s + 6;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const e = buf.indexOf('endstream', start);
    if (e === -1) break;
    try { raw += zlib.inflateSync(buf.slice(start, e)).toString('latin1'); } catch { /* not a text stream */ }
    idx = e + 9;
  }
  const lines = [];
  const re = /\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[^\]]*)\]\s*TJ/g;
  let m;
  while ((m = re.exec(raw))) {
    const strs = m[0].match(/\((?:\\.|[^\\)])*\)/g) || [];
    lines.push(strs.map((x) => x.slice(1, -1).replace(/\\([()\\])/g, '$1')).join(''));
  }
  return lines.join('\n');
}

const extractWoNumbers = (text) => [...new Set((text.match(/\b(?:[A-Z]{1,2})?\d{7,}\b/g) || [])
  .filter((n) => /^[A-Z]/.test(n) || n.length >= 7))]
  .filter((n) => /^(?:[A-Z]{1,2})\d{7,}$/.test(n));

// Parse a UPS Oracle "Remittance Advice" mail (oasisnotify@ups.com): a payment
// batch listing QB invoice numbers with amount paid. Returns
// { paymentDate, lines: [{ qbNumber, amount }] } or null.
function parseRemittance(body) {
  const text = (body || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const MONTHS = { JAN:0, FEB:1, MAR:2, APR:3, MAY:4, JUN:5, JUL:6, AUG:7, SEP:8, OCT:9, NOV:10, DEC:11 };
  const toISO = (d) => {
    const m = d.match(/(\d{2})-([A-Z]{3})-(\d{4})/);
    if (!m || MONTHS[m[2]] === undefined) return null;
    return new Date(Date.UTC(parseInt(m[3]), MONTHS[m[2]], parseInt(m[1]))).toISOString();
  };
  const pd = text.match(/Payment Date\s*:?\s*\|?\s*(\d{2}-[A-Z]{3}-\d{4})/i);
  const paymentDate = pd ? toISO(pd[1]) : null;
  if (!paymentDate) return null;
  // Row shape after tag stripping: "<invoice#> <dd-MMM-yyyy> <discount> <amount>"
  const lines = [];
  const re = /(?:^|[\s|])(\d{3,6})\s*\|?\s*(\d{2}-[A-Z]{3}-\d{4})\s*\|?\s*[\d,.]+\s*\|?\s*([\d,]+(?:\.\d+)?)(?=[\s|]|$)/g;
  let m;
  while ((m = re.exec(text))) {
    lines.push({ qbNumber: m[1], amount: parseFloat(m[3].replace(/,/g, '')) });
  }
  return lines.length ? { paymentDate, lines } : null;
}

async function GET_impl(request) {
  try {
    const { searchParams } = new URL(request.url);
    const auth = await requireCronOrStaff(request);
    if (!auth.ok) return auth.response;

    const searchDays = parseInt(searchParams.get('days')) || 35;
    const beforeDays = parseInt(searchParams.get('beforeDays')) || 0;
    const phase = searchParams.get('phase') || 'both';
    const dryRun = searchParams.get('dryRun') === 'true';

    const results = {
      qb: { processed: 0, linkedWOs: 0, linkedInvoices: 0, skipped: 0, notFound: [], noWoInPdf: [], errors: [] },
      paid: { processed: 0, invoicesPaid: 0, wosAnnotated: 0, alreadyPaid: 0, unmatched: [], errors: [], source: null },
      dryRun, searchDays, beforeDays,
    };

    // ── Phase A: QB invoice mails → link QB number to WOs + invoices ────────
    if (phase === 'both' || phase === 'qb') {
      try {
        const { emails } = await fetchEmails({
          folder: 'invoice-sent',
          fromFilter: 'quickbooks@notification.intuit.com',
          searchDays, beforeDays, withAttachments: true,
        });
        // Oldest first so a WO re-invoiced later ends up with the newest number.
        emails.sort((a, b) => new Date(a.date) - new Date(b.date));

        for (const mail of emails) {
          const subjMatch = (mail.subject || '').match(/Invoice\s+(\d+)\s+from\s+EMF/i);
          if (!subjMatch) continue;
          results.qb.processed++;
          const qbNumber = subjMatch[1];

          const pdf = (mail.attachments || []).find((a) =>
            (a.contentType || '').includes('pdf') || /\.pdf$/i.test(a.filename || ''));
          if (!pdf || !pdf.content) { results.qb.noWoInPdf.push(`${qbNumber} (no PDF)`); continue; }

          let woNumbers = [];
          try { woNumbers = extractWoNumbers(extractPdfText(pdf.content)); }
          catch (e) { results.qb.errors.push(`PDF parse failed for QB #${qbNumber}: ${e.message}`); continue; }
          if (woNumbers.length === 0) { results.qb.noWoInPdf.push(qbNumber); continue; }

          for (const woNumber of woNumbers) {
            const { data: wo } = await supabase
              .from('work_orders')
              .select('wo_id, wo_number, qb_invoice_number')
              .eq('wo_number', woNumber)
              .single();
            if (!wo) { results.qb.notFound.push(`${woNumber} (QB #${qbNumber})`); continue; }

            if (wo.qb_invoice_number === qbNumber) { results.qb.skipped++; }
            else if (!dryRun) {
              const { error } = await supabase
                .from('work_orders')
                .update({ qb_invoice_number: qbNumber })
                .eq('wo_id', wo.wo_id);
              if (error) { results.qb.errors.push(`WO ${woNumber}: ${error.message}`); continue; }
              results.qb.linkedWOs++;
            } else { results.qb.linkedWOs++; }

            // Latest FSM invoice for this WO carries the QB number too.
            const { data: inv } = await supabase
              .from('invoices')
              .select('invoice_id, qb_invoice_number')
              .eq('wo_id', wo.wo_id)
              .order('created_at', { ascending: false })
              .limit(1)
              .single();
            if (inv && inv.qb_invoice_number !== qbNumber && !dryRun) {
              const { error } = await supabase
                .from('invoices')
                .update({ qb_invoice_number: qbNumber })
                .eq('invoice_id', inv.invoice_id);
              if (!error) results.qb.linkedInvoices++;
            } else if (inv && inv.qb_invoice_number !== qbNumber) {
              results.qb.linkedInvoices++;
            }
          }
        }
      } catch (e) {
        results.qb.errors.push(e.message);
      }
    }

    // ── Phase B: Coupa "marked as Paid" mails → paid_at ─────────────────────
    if (phase === 'both' || phase === 'paid') {
      try {
        const { emails, usedFolder } = await fetchEmails({
          folder: 'invoice-paid',
          fromFilter: 'cbre.coupahost.com',
          searchDays, beforeDays, withAttachments: false,
        });
        results.paid.source = usedFolder;

        // Newest mail per QB number wins. Two Coupa mail types:
        // "marked as Paid" (final) and "is Approved to Pay" (intermediate).
        const paidMap = {};
        const approvedMap = {};
        for (const mail of emails) {
          const subj = mail.subject || '';
          const paidM = subj.match(COUPA_PAID_RE);
          const apprM = subj.match(COUPA_APPROVED_RE);
          if (paidM) {
            results.paid.processed++;
            const qbNumber = paidM[1];
            if (!paidMap[qbNumber] || new Date(mail.date) > new Date(paidMap[qbNumber].date)) {
              paidMap[qbNumber] = mail;
            }
          } else if (apprM) {
            results.paid.approvedToPayProcessed = (results.paid.approvedToPayProcessed || 0) + 1;
            const qbNumber = apprM[1];
            if (!approvedMap[qbNumber] || new Date(mail.date) > new Date(approvedMap[qbNumber].date)) {
              approvedMap[qbNumber] = mail;
            }
          }
        }

        // Approved-to-Pay = CIR. Timestamp, status forward to 'accepted',
        // posting chain to CIR, payout clock anchored; idempotent WO note.
        for (const [qbNumber, mail] of Object.entries(approvedMap)) {
          const approvedAt = new Date(mail.date).toISOString();
          const { data: invs } = await supabase
            .from('invoices')
            .select('invoice_id, status, approved_to_pay_at, cbre_status, cmp_date')
            .eq('qb_invoice_number', qbNumber);
          for (const inv of invs || []) {
            const patch = invoicePatchForCoupa(inv, 'CIR', mail.date);
            if (!inv.approved_to_pay_at) patch.approved_to_pay_at = approvedAt;
            if (!Object.keys(patch).length) continue;
            if (!dryRun) {
              const { error } = await supabase.from('invoices').update(patch).eq('invoice_id', inv.invoice_id);
              if (error) { results.paid.errors.push(`Invoice ${inv.invoice_id} (CIR): ${error.message}`); continue; }
            }
            results.paid.approvedToPay = (results.paid.approvedToPay || 0) + 1;
            if (patch.status) results.paid.invoicesAccepted = (results.paid.invoicesAccepted || 0) + 1;
          }
          const { data: wos } = await supabase
            .from('work_orders')
            .select('wo_id, wo_number, comments, cbre_posting_status, cmp_date')
            .eq('qb_invoice_number', qbNumber);
          for (const wo of wos || []) {
            const patch = postingPatchForCoupa(wo, 'CIR', mail.date);
            const marker = `[QB Invoice #${qbNumber} APPROVED TO PAY by CBRE`;
            if (!(wo.comments || '').includes(marker)) {
              const ts = new Date(mail.date).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
              const note = `${marker} — ${ts}]`;
              patch.comments = wo.comments ? `${wo.comments}\n\n${note}` : note;
            }
            if (!Object.keys(patch).length) continue;
            if (!dryRun) {
              const { error } = await supabase.from('work_orders').update(patch).eq('wo_id', wo.wo_id);
              if (error) { results.paid.errors.push(`WO ${wo.wo_number} (CIR): ${error.message}`); continue; }
            }
            if (patch.cbre_posting_status) results.paid.wosToCIR = (results.paid.wosToCIR || 0) + 1;
          }
        }

        for (const [qbNumber, mail] of Object.entries(paidMap)) {
          const paidAt = new Date(mail.date).toISOString();

          const { data: invs } = await supabase
            .from('invoices')
            .select('invoice_id, status, paid_at, cbre_status, cmp_date')
            .eq('qb_invoice_number', qbNumber);
          const { data: wos } = await supabase
            .from('work_orders')
            .select('wo_id, wo_number, comments, cbre_posting_status, cmp_date')
            .eq('qb_invoice_number', qbNumber);

          if ((!invs || invs.length === 0) && (!wos || wos.length === 0)) {
            // Not linked (yet) — Phase A hasn't seen this QB number. The mail
            // stays in the window, so the next run retries automatically.
            results.paid.unmatched.push(qbNumber);
            continue;
          }

          for (const inv of invs || []) {
            // Paid is the end of the chain: the CBRE status on the invoice
            // reads CMP from here, and the payout clock gets an anchor if it
            // never had one (late, but better than an estimate from the
            // invoice date).
            const patch = invoicePatchForCoupa(inv, 'CMP', mail.date);
            if (inv.status === 'paid' && inv.paid_at) {
              results.paid.alreadyPaid++;
              if (!Object.keys(patch).length) continue;
            } else {
              patch.status = 'paid';
              patch.paid_at = paidAt;
            }
            if (!dryRun) {
              const { error } = await supabase
                .from('invoices')
                .update(patch)
                .eq('invoice_id', inv.invoice_id);
              if (error) { results.paid.errors.push(`Invoice ${inv.invoice_id}: ${error.message}`); continue; }
            }
            if (patch.paid_at) results.paid.invoicesPaid++;
          }

          for (const wo of wos || []) {
            const patch = postingPatchForCoupa(wo, 'CMP', mail.date);
            const marker = `[QB Invoice #${qbNumber} marked PAID by CBRE`;
            if (!(wo.comments || '').includes(marker)) {
              const ts = new Date(mail.date).toLocaleDateString('en-US', { timeZone: 'America/New_York' });
              const note = `${marker} — ${ts}]`;
              patch.comments = wo.comments ? `${wo.comments}\n\n${note}` : note;
            }
            if (!Object.keys(patch).length) continue;
            if (!dryRun) {
              const { error } = await supabase
                .from('work_orders')
                .update(patch)
                .eq('wo_id', wo.wo_id);
              if (error) { results.paid.errors.push(`WO ${wo.wo_number}: ${error.message}`); continue; }
            }
            if (patch.comments) results.paid.wosAnnotated++;
            if (patch.cbre_posting_status) results.paid.wosToCMP = (results.paid.wosToCMP || 0) + 1;
          }
        }
      } catch (e) {
        results.paid.errors.push(e.message);
      }
    }

    // ── Phase C: UPS Oracle "Remittance Advice" (rare, but each mail lists a
    // whole payment batch per QB invoice number — real payment data) ─────────
    if (phase === 'both' || phase === 'paid') {
      try {
        const { emails } = await fetchEmails({
          folder: 'INBOX',
          fromFilter: 'oasisnotify@ups.com',
          searchDays, beforeDays, withAttachments: false,
        });
        for (const mail of emails) {
          if (!/Remittance Advice/i.test(mail.subject || '')) continue;
          const remit = parseRemittance(mail.body);
          if (!remit) continue;
          results.paid.remittanceProcessed = (results.paid.remittanceProcessed || 0) + 1;
          for (const line of remit.lines) {
            const { data: invs } = await supabase
              .from('invoices')
              .select('invoice_id, status, paid_at')
              .eq('qb_invoice_number', line.qbNumber);
            for (const inv of invs || []) {
              if (inv.status === 'paid' && inv.paid_at) continue;
              if (!dryRun) {
                const { error } = await supabase
                  .from('invoices')
                  .update({ status: 'paid', paid_at: remit.paymentDate })
                  .eq('invoice_id', inv.invoice_id);
                if (error) { results.paid.errors.push(`Remit ${line.qbNumber}: ${error.message}`); continue; }
              }
              results.paid.remittancePaid = (results.paid.remittancePaid || 0) + 1;
            }
          }
        }
      } catch (e) {
        results.paid.errors.push(`Remittance: ${e.message}`);
      }
    }

    return Response.json({
      success: true,
      message: `QB: ${results.qb.processed} mails, ${results.qb.linkedWOs} WOs + ${results.qb.linkedInvoices} invoices linked. Paid: ${results.paid.processed} mails, ${results.paid.invoicesPaid} invoices marked paid, ${results.paid.unmatched.length} unmatched.`,
      ...results,
    });
  } catch (error) {
    return Response.json({ success: false, error: error.message }, { status: 500 });
  }
}

// Run log (cron_runs) — see lib/cronRun.js. Response is passed through unchanged.
export const GET = (request) => withCronRun('invoice-payments/cron', request, () => GET_impl(request));
