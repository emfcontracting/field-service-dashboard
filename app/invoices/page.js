'use client';

import { useState, useEffect, useRef } from 'react';
import { getSupabase } from '@/lib/supabase';
import GlobalWOSearch from '../components/GlobalWOSearch';
import AppShell from '@/app/components/AppShell';
import MarkDisputedModal from '@/app/components/MarkDisputedModal';
import { ACTIVE_DISPUTE_STATUSES, isDisputeActive } from '@/lib/disputeStatus';
import StatusTrack from '@/app/dashboard/components/StatusTrack';
import { billableComments } from '@/lib/commentsSplit';
import { buildEffectiveMapping } from '@/lib/cbreStatusMapping';
import { DISPUTE_STATUS, disputeBadgeClasses } from '@/lib/disputeStatus';
import { postingBadgeConfig, computePostingPayoutDate, CBRE_POSTING_ORDER, CBRE_POSTING_STATUS } from '@/lib/cbrePostingStatus';
import { getFixedQuoteForInvoice, buildFixedQuoteLineItems } from '@/app/mobile/services/quoteService';
import { apiFetch } from '@/lib/apiClient';
import * as XLSX from 'xlsx';
import { BULK_ACTIONS, planSummary } from '@/lib/invoiceBulkActions';
import InvoiceBulkBar from './InvoiceBulkBar';
import InvoicesLegend from './InvoicesLegend';
import { statusConfigFor } from '@/lib/invoiceStatus';
import { fetchAll } from '@/lib/fetchAll';
import { calcBillable, calcTotal, buildActualLineItems } from '@/lib/billing';
import { loadExtraCosts } from '@/lib/extraCosts';
import { fmtDate } from '@/lib/dates';
import { invoiceBlocker, INVOICE_WO_SELECT } from '@/lib/invoiceReadiness';
import { subInvoiceCoverage } from '@/lib/subInvoiceCoverage';

// One shared browser client (lib/supabase) — a client per file meant ~20
// GoTrue instances fighting over the same session storage.
const supabase = getSupabase();

// ── Status helpers ──────────────────────────────────────────────────────────
// The config itself lives in lib/invoiceStatus so the legend can use it without
// importing this page (which imports the legend).
const statusBadge = (status) => {
  const cfg = statusConfigFor(status);
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${cfg.color}`}>{cfg.label}</span>;
};

// ── CBRE status badge ───────────────────────────────────────────────────────
const CBRE_BADGE_COLOR = {
  CMP: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  CIR: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  CA1: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
  CA2: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
  CIS: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30',
  CIC: 'bg-red-500/15 text-red-400 border-red-500/30',
  CPW: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
};
const cbreStatusBadge = (code, label) => {
  if (!code) return null;
  const color = CBRE_BADGE_COLOR[code] || 'bg-slate-500/15 text-slate-400 border-slate-500/30';
  return (
    <span title={label || code} className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold font-mono border ${color}`}>
      {code}
    </span>
  );
};

// ── Unacknowledged update check ─────────────────────────────────────────────
const isUnacknowledged = (item) => {
  if (!item?.cbre_status_updated_at) return false;
  if (!item.cbre_status_acknowledged_at) return true;
  return new Date(item.cbre_status_updated_at) > new Date(item.cbre_status_acknowledged_at);
};


// ── Obsidian UI primitives ───────────────────────────────────────────────────
const Card = ({ children, className = '' }) => (
  <div className={`bg-[#0d0d14] border border-[#1e1e2e] rounded-xl ${className}`}>{children}</div>
);
const CardHeader = ({ children, className = '' }) => (
  <div className={`px-6 py-4 border-b border-[#1e1e2e] ${className}`}>{children}</div>
);
const CardBody = ({ children, className = '' }) => (
  <div className={`px-6 py-4 ${className}`}>{children}</div>
);

const Btn = ({ children, onClick, disabled, variant = 'default', size = 'md', className = '' }) => {
  const variants = {
    default:   'bg-[#1e1e2e] border border-[#2d2d44] text-slate-300 hover:text-slate-100 hover:bg-[#2d2d44]',
    primary:   'bg-blue-600 hover:bg-blue-500 text-white',
    success:   'bg-emerald-600 hover:bg-emerald-500 text-white',
    warning:   'bg-yellow-600 hover:bg-yellow-500 text-white',
    danger:    'bg-red-600 hover:bg-red-500 text-white',
    orange:    'bg-orange-600 hover:bg-orange-500 text-white',
    ghost:     'text-slate-400 hover:text-slate-200 hover:bg-[#1e1e2e]',
  };
  const sizes = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
    lg: 'px-5 py-3 text-base',
    xl: 'px-6 py-4 text-lg',
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors duration-150
        disabled:opacity-40 disabled:cursor-not-allowed
        ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {children}
    </button>
  );
};

// ── Modal wrapper ────────────────────────────────────────────────────────────
const Modal = ({ children, onClose }) => (
  <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
    <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-2xl max-w-4xl w-full my-8 shadow-2xl">
      {children}
    </div>
  </div>
);
const ModalHeader = ({ title, subtitle, onClose }) => (
  <div className="sticky top-0 bg-[#0d0d14] border-b border-[#1e1e2e] px-6 py-5 flex justify-between items-start rounded-t-2xl z-10">
    <div>
      <h2 className="text-xl font-bold text-slate-100">{title}</h2>
      {subtitle && <p className="text-slate-500 text-sm mt-0.5">{subtitle}</p>}
    </div>
    <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition text-2xl leading-none mt-0.5">×</button>
  </div>
);
const ModalBody = ({ children }) => (
  <div className="p-6 space-y-5 max-h-[calc(100vh-180px)] overflow-y-auto">{children}</div>
);

// ── Input ────────────────────────────────────────────────────────────────────
const Input = ({ className = '', ...props }) => (
  <input
    className={`bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 placeholder-slate-600
      rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500/60 transition ${className}`}
    {...props}
  />
);
const Textarea = ({ className = '', ...props }) => (
  <textarea
    className={`bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 placeholder-slate-600
      rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500/60 transition resize-none ${className}`}
    {...props}
  />
);

// ── Label / value pair ───────────────────────────────────────────────────────
const Field = ({ label, children }) => (
  <div>
    <span className="text-slate-500 text-xs uppercase tracking-wider">{label}</span>
    <div className="text-slate-200 text-sm mt-0.5 font-medium">{children}</div>
  </div>
);

// ════════════════════════════════════════════════════════════════════════════
export default function InvoicingPage() {
  const [acknowledgedWOs, setAcknowledgedWOs]           = useState([]);
  const [filteredAcknowledgedWOs, setFilteredAcknowledgedWOs] = useState([]);
  const [woTotals, setWoTotals]                         = useState({});
  const [fixedQuoteMap, setFixedQuoteMap]               = useState({});
  const [subCoverage, setSubCoverage]                   = useState({});
  const [invoices, setInvoices]                         = useState([]);
  const [filteredInvoices, setFilteredInvoices]         = useState([]);
  const [selectedItem, setSelectedItem]                 = useState(null);
  const [lineItems, setLineItems]                       = useState([]);
  const [pushingToQB, setPushingToQB]                   = useState(false);
  const [loading, setLoading]                           = useState(true);
  const [activeTab, setActiveTab]                       = useState('ready');
  const [generatingInvoice, setGeneratingInvoice]       = useState(false);
  const [showInvoicePreview, setShowInvoicePreview]     = useState(false);
  const [previewWO, setPreviewWO]                       = useState(null);
  const [previewLineItems, setPreviewLineItems]         = useState([]);
  const [previewFixedQuote, setPreviewFixedQuote]       = useState(null);
  const [workPerformedText, setWorkPerformedText]       = useState('');
  const [customLineItem, setCustomLineItem]             = useState({ description: '', quantity: 1, unit_price: 0 });
  const [showGlobalSearch, setShowGlobalSearch]         = useState(false);
  const [readySearchTerm, setReadySearchTerm]           = useState('');
  const [invoiceSearchTerm, setInvoiceSearchTerm]       = useState('');
  const [disputeModalFor, setDisputeModalFor]           = useState(null); // { workOrder, invoice } when open

  // ── Status filter + bulk-select for the Invoices tab ────────────────────────────
  // 'awaiting' = not paid, not rejected (default for the daily workflow)
  // 'paid'     = historical record
  // 'all'      = everything (incl. rejected)
  const [statusFilter, setStatusFilter]                 = useState('awaiting');
  const [selectedInvoiceIds, setSelectedInvoiceIds]     = useState(new Set());
  const [lastSelectedIndex, setLastSelectedIndex]       = useState(null);
  const [bulkMarking, setBulkMarking]                   = useState(false);

  // Guard so the deep-link auto-open (from ?invoiceId=) only fires once
  const deepLinkDone = useRef(false);

  const AWAITING_STATUSES = ['draft', 'approved', 'accepted', 'synced'];

  // ── Filter effects ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!readySearchTerm.trim()) { setFilteredAcknowledgedWOs(acknowledgedWOs); return; }
    const s = readySearchTerm.toLowerCase();
    setFilteredAcknowledgedWOs(acknowledgedWOs.filter(wo =>
      wo.wo_number?.toLowerCase().includes(s) ||
      wo.building?.toLowerCase().includes(s) ||
      (wo.lead_tech && `${wo.lead_tech.first_name} ${wo.lead_tech.last_name}`.toLowerCase().includes(s))
    ));
  }, [readySearchTerm, acknowledgedWOs]);

  useEffect(() => {
    let list = invoices;

    // Status filter
    if (statusFilter === 'awaiting') {
      list = list.filter(inv => AWAITING_STATUSES.includes(inv.status) && !invoiceBlocker(inv).blocked);
    } else if (statusFilter === 'blocked') {
      list = list.filter(inv => invoiceBlocker(inv).blocked);
    } else if (statusFilter === 'paid') {
      list = list.filter(inv => inv.status === 'paid');
    } else if (statusFilter === 'rejected') {
      list = list.filter(inv => inv.status === 'rejected');
    } else if (statusFilter.startsWith('posting:')) {
      // CBRE posting-status filter (CPW/CIS/CIR/CA1/CA2/CMP) — lives on the work order
      const code = statusFilter.split(':')[1];
      list = list.filter(inv => inv.work_order?.cbre_posting_status === code);
    }
    // 'all' = no status filter

    // Search filter
    if (invoiceSearchTerm.trim()) {
      const s = invoiceSearchTerm.toLowerCase();
      list = list.filter(inv =>
        inv.invoice_number?.toLowerCase().includes(s) ||
        inv.qb_invoice_number?.toLowerCase().includes(s) ||
        inv.work_order?.wo_number?.toLowerCase().includes(s) ||
        inv.work_order?.building?.toLowerCase().includes(s)
      );
    }

    setFilteredInvoices(list);

    // Drop any selections that are no longer visible
    setSelectedInvoiceIds(prev => {
      if (prev.size === 0) return prev;
      const visibleIds = new Set(list.map(i => i.invoice_id));
      const next = new Set([...prev].filter(id => visibleIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [invoiceSearchTerm, invoices, statusFilter]);

  useEffect(() => { fetchData(); }, []);

  // Deep-link: when arriving from another view (e.g. Escalations) with
  // ?invoiceId=<uuid> (or ?invoiceNo=INV-...), jump to the Invoices tab and
  // open that invoice automatically — no manual search needed.
  useEffect(() => {
    if (deepLinkDone.current) return;
    if (loading || invoices.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const target = params.get('invoiceId') || params.get('invoiceNo') || params.get('invoice');
    if (!target) { deepLinkDone.current = true; return; }
    deepLinkDone.current = true;
    const t = target.toLowerCase();
    const match = invoices.find(
      inv => inv.invoice_id === target || inv.invoice_number?.toLowerCase() === t
    );
    if (match) {
      setActiveTab('invoiced');
      setStatusFilter('all');
      setInvoiceSearchTerm(match.invoice_number);
      selectInvoice(match);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, invoices]);

  // ── Data fetching ────────────────────────────────────────────────────────
  const fetchData = async () => {
    setLoading(true);
    await Promise.all([fetchAcknowledgedWorkOrders(), fetchInvoices()]);
    setLoading(false);
  };

  const fetchAcknowledgedWorkOrders = async () => {
    // Oldest first — work the backlog from the top down
    // An open escalation keeps the work order out of here as well: it is being
    // worked in the Escalations tab and must not be invoiced in the meantime.
    const { data, error } = await supabase.from('work_orders')
      .select('*, lead_tech:users!lead_tech_id(first_name, last_name, email)')
      .eq('acknowledged', true).eq('is_locked', false)
      .or(`dispute_status.is.null,dispute_status.not.in.(${ACTIVE_DISPUTE_STATUSES.join(',')})`)
      // Archived work orders are out of play (lib/workOrderArchive.js).
      .is('archived_at', null)
      .order('acknowledged_at', { ascending: true });
    if (!error) {
      setAcknowledgedWOs(data || []);
      if (data?.length) { calculateAllTotals(data); loadFixedQuoteMap(data); loadSubCoverage(data); }
    }
  };

  const calculateAllTotals = async (workOrders) => {
    // Two batched queries instead of two queries PER work order (N+1).
    const totals = {};
    const ids = (workOrders || []).map(w => w.wo_id);
    const teamByWo = {};
    const dailyByWo = {};
    try {
      const [teams, daily] = await Promise.all([
        ids.length ? fetchAll(() => supabase.from('work_order_assignments')
          .select('wo_id, hours_regular, hours_overtime, miles').in('wo_id', ids).order('assignment_id')) : [],
        ids.length ? fetchAll(() => supabase.from('daily_hours_log')
          .select('wo_id, hours_regular, hours_overtime, miles, tech_material_cost').in('wo_id', ids).order('log_id')) : [],
      ]);
      teams.forEach(m => { (teamByWo[m.wo_id] ||= []).push(m); });
      daily.forEach(l => { (dailyByWo[l.wo_id] ||= []).push(l); });
    } catch (e) {
      console.error('calculateAllTotals batch error:', e);
    }

    for (const wo of workOrders) {
      try {
        // lib/billing: hours from WO + team + daily log, tech material included,
        // admin hours per client policy (CBRE 0 unless include_admin_hours).
        totals[wo.wo_id] = calcTotal(wo, { assignments: teamByWo[wo.wo_id] || [], dailyLogs: dailyByWo[wo.wo_id] || [] });
      } catch { totals[wo.wo_id] = 0; }
    }
    setWoTotals(totals);
  };

  // Map wo_id -> { subs, invoiced, missing[] }: subcontractors with hours on
  // the WO and whether they invoiced EMF for it yet (lib/subInvoiceCoverage).
  // Warning only — nothing here blocks invoicing.
  const loadSubCoverage = async (workOrders) => {
    try {
      setSubCoverage(await subInvoiceCoverage(supabase, (workOrders || []).map(w => w.wo_id)));
    } catch (e) {
      console.error('sub invoice coverage failed:', e);
      setSubCoverage({});
    }
  };

  // Map wo_id -> { amount } for WOs whose newest non-rejected quote is billing_mode 'fixed'.
  // (null/absent means T&M). Drives the FIXED badge + accurate Est. Total in the Ready list.
  const loadFixedQuoteMap = async (workOrders) => {
    const ids = (workOrders || []).map(w => w.wo_id);
    if (!ids.length) { setFixedQuoteMap({}); return; }
    const { data } = await supabase.from('work_order_quotes')
      .select('wo_id, billing_mode, new_nte_amount, nte_status, created_at')
      .in('wo_id', ids)
      .neq('nte_status', 'rejected')
      .order('created_at', { ascending: false });
    const map = {};
    (data || []).forEach(q => {
      if (map[q.wo_id] !== undefined) return; // newest per wo already taken (desc order)
      map[q.wo_id] = (q.billing_mode === 'fixed' && (parseFloat(q.new_nte_amount) || 0) > 0)
        ? { amount: parseFloat(q.new_nte_amount) || 0 }
        : null;
    });
    setFixedQuoteMap(map);
  };

  const fetchInvoices = async () => {
    // Paged: a plain select stops at PostgREST's 1000-row cap (we are past 700).
    let rows = [];
    try {
      rows = await fetchAll(() => supabase.from('invoices')
        .select(`*, work_order:work_orders(wo_id, wo_number, building, work_order_description, comments, tech_comments, nte, dispute_status, dispute_reason, cbre_posting_status, cbre_posting_label, cbre_posting_updated_at, cmp_date, lead_tech:users!lead_tech_id(first_name, last_name), ${INVOICE_WO_SELECT})`)
        .order('created_at', { ascending: false })
        .order('invoice_id'));
    } catch (e) { console.error('fetchInvoices error:', e); }
    setInvoices(rows);
  };

  const acknowledgeCbreUpdate = async (invoiceId) => {
    const { error } = await supabase
      .from('invoices')
      .update({ cbre_status_acknowledged_at: new Date().toISOString() })
      .eq('invoice_id', invoiceId);
    if (!error) {
      // Optimistic update
      setInvoices(prev => prev.map(inv =>
        inv.invoice_id === invoiceId
          ? { ...inv, cbre_status_acknowledged_at: new Date().toISOString() }
          : inv
      ));
      if (selectedItem?.type === 'invoice' && selectedItem.data.invoice_id === invoiceId) {
        setSelectedItem({ ...selectedItem, data: { ...selectedItem.data, cbre_status_acknowledged_at: new Date().toISOString() } });
      }
    }
  };

  // ── Actions ──────────────────────────────────────────────────────────────
  const selectWorkOrder = (wo) => setSelectedItem({ type: 'work_order', data: wo });

  const selectInvoice = async (invoice) => {
    const { data } = await supabase.from('invoice_line_items')
      .select('*').eq('invoice_id', invoice.invoice_id).order('line_item_id', { ascending: true });
    setLineItems(data || []);
    setSelectedItem({ type: 'invoice', data: invoice });
  };

  const generateInvoicePreview = async (woId) => {
    const wo = acknowledgedWOs.find(w => w.wo_id === woId);
    if (!wo) return;
    setGeneratingInvoice(true);
    try {
      const [{ data: teams }, { data: daily }, extras] = await Promise.all([
        supabase.from('work_order_assignments').select('hours_regular, hours_overtime, miles').eq('wo_id', woId),
        supabase.from('daily_hours_log').select('hours_regular, hours_overtime, miles, tech_material_cost').eq('wo_id', woId),
        loadExtraCosts(supabase, woId),
      ]);

      // Billing mode: does a fixed-price quote drive this invoice?
      const fixedQuotePrev = await getFixedQuoteForInvoice(supabase, woId);

      // Same formula as the generator, the table and the detail modal (lib/billing).
      const items = fixedQuotePrev
        ? buildFixedQuoteLineItems(fixedQuotePrev).map(it => ({ ...it, editable: true }))
        : buildActualLineItems(calcBillable(wo, { assignments: teams || [], dailyLogs: daily || [], extras })).map(it => ({ ...it, editable: true }));

      // If an invoice for this work order (or for the original it replaces) was
      // withdrawn earlier, its "work performed" text was written by hand — bring
      // it back rather than making the office type it a second time.
      let wp = billableComments(wo) || wo.work_order_description || 'Work completed as requested.';
      try {
        // A sub work order also inherits the text of the original it replaces,
        // which is the work order pointing at this number via dispute_sub_wo.
        const { data: original } = await supabase
          .from('work_orders').select('wo_number').eq('dispute_sub_wo', wo.wo_number).maybeSingle();
        const numbers = [wo.wo_number, original?.wo_number].filter(Boolean);
        const { data: archived } = await supabase
          .from('wo_invoice_archive')
          .select('work_performed, invoice_number, wo_number')
          .in('wo_number', numbers)
          .not('work_performed', 'is', null)
          .order('withdrawn_at', { ascending: false })
          .limit(1);
        if (archived?.[0]?.work_performed) wp = archived[0].work_performed;
      } catch {
        // no archive table / nothing archived — the generated text stands
      }
      setWorkPerformedText(wp);
      setPreviewWO(wo);
      setPreviewLineItems(items);
      setPreviewFixedQuote(fixedQuotePrev);
      setShowInvoicePreview(true);
      setSelectedItem(null);
    } catch (err) { alert('❌ Failed to generate preview: ' + err.message); }
    finally { setGeneratingInvoice(false); }
  };

  const finalizeInvoice = async () => {
    if (!previewWO) return;
    // An escalation means the invoice must not exist at all — CBRE does not pay
    // against a disputed, cancelled or NTE-frozen work order. The money comes
    // back on a sub work order, which gets its own invoice once it has run
    // acknowledge → report completion → lock.
    if (isDisputeActive(previewWO)) {
      alert(`⚠️ ${previewWO.wo_number} has an open escalation (${previewWO.dispute_status}).\n\nIt is worked in the Escalations tab and cannot be invoiced. Close the escalation, or bill the sub work order instead.`);
      return;
    }
    if (!previewWO.acknowledged) {
      alert(`⚠️ ${previewWO.wo_number} has not been acknowledged yet.\n\nReport the completion to CBRE first — an invoice before that is one CBRE has no completed work order for.`);
      return;
    }
    if (!confirm('Finalize and generate this invoice?\n\nThis locks the work order.')) return;
    setGeneratingInvoice(true);
    try {
      const subtotal = previewLineItems.reduce((s,i) => s+i.amount, 0);
      const year = new Date().getFullYear();
      const { data: last } = await supabase.from('invoices').select('invoice_number')
        .like('invoice_number', `INV-${year}-%`).order('created_at', { ascending: false }).limit(1).single();
      const num = last ? parseInt(last.invoice_number.split('-')[2])+1 : 1;
      const invoiceNumber = `INV-${year}-${String(num).padStart(5,'0')}`;

      const { data: invoice, error: ie } = await supabase.from('invoices').insert({
        invoice_number: invoiceNumber, wo_id: previewWO.wo_id,
        invoice_date: new Date().toISOString(),
        due_date: new Date(Date.now()+30*24*60*60*1000).toISOString(),
        subtotal, tax:0, total:subtotal, status:'draft', notes:'Invoice generated from preview'
      }).select().single();
      if (ie) throw ie;

      const { error: lie } = await supabase.from('invoice_line_items').insert([
        ...previewLineItems.map(item => ({ invoice_id:invoice.invoice_id, description:item.description, quantity:item.quantity, unit_price:item.unit_price, amount:item.amount, line_type:item.line_type })),
        { invoice_id:invoice.invoice_id, description:workPerformedText, quantity:1, unit_price:0, amount:0, line_type:'description' }
      ]);
      if (lie) throw lie;

      // Acknowledged and free of escalations by the guards above, so the lock
      // is unconditional.
      const { error: we } = await supabase.from('work_orders').update({ is_locked:true, locked_at:new Date().toISOString(), locked_by:null }).eq('wo_id', previewWO.wo_id);
      if (we) throw we;

      alert(`✅ Invoice generated!\n\nTotal: $${subtotal.toFixed(2)}`);
      setShowInvoicePreview(false); setPreviewWO(null); setPreviewLineItems([]); setWorkPerformedText('');
      setAcknowledgedWOs(prev => prev.filter(w => w.wo_id !== previewWO.wo_id));
      await fetchData(); setActiveTab('invoiced');
    } catch (err) { alert('❌ ' + err.message); }
    finally { setGeneratingInvoice(false); }
  };

  // QB PDFs sit in a private bucket — ask the server for a short-lived signed link.
  async function openQbPdf(invoiceId) {
    try {
      const res = await apiFetch(`/api/invoices/qb-pdf?invoice_id=${encodeURIComponent(invoiceId)}`);
      const json = await res.json();
      if (!res.ok || !json.url) throw new Error(json.error || 'Could not get PDF link');
      window.open(json.url, '_blank', 'noopener');
    } catch (err) { alert('❌ ' + err.message); }
  }

  const pushToQuickBooks = async (invoice) => {
    // CBRE pays up to the approved NTE — sending an invoice while the increase
    // is still pending loses the difference. The server refuses this too.
    const blocker = invoiceBlocker(invoice);
    if (blocker.blocked && !confirm(
      `⏸️ ${blocker.label}\n\n${blocker.detail}\n\nSending this to QuickBooks now is almost certainly premature. Send anyway?`
    )) return;
    const force = blocker.blocked;   // the office just confirmed it knowingly
    if (!confirm(`Send invoice ${invoice.invoice_number} to QuickBooks?\n\nThis creates the invoice in QB (customer CBRE-UPS) and attaches the official QB PDF here for the CBRE upload.`)) return;
    setPushingToQB(true);
    try {
      const res = await apiFetch('/api/quickbooks/push-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoice_id: invoice.invoice_id, ...(force ? { force: true } : {}) }),
      });
      const json = await res.json();
      if (!json.success) {
        if (json.code === 'qb_needs_reconnect' || json.code === 'qb_not_connected') {
          if (confirm(`\u26a0\ufe0f ${json.error}\n\nOpen Settings \u2192 QuickBooks to reconnect now?`)) window.open('/settings/quickbooks', '_blank');
          return;
        }
        throw new Error(json.error || 'Push failed');
      }
      if (json.pdfUrl) window.open(json.pdfUrl, '_blank');
      alert(`\u2705 Created in QuickBooks as invoice #${json.qbInvoiceNumber}` +
        (json.emailSent ? '\n\u2709\ufe0f Invoice email sent via QuickBooks.' : '\n\u26a0\ufe0f Invoice email could NOT be sent \u2014 send it from QuickBooks.') +
        (json.pdfUrl ? '\n\ud83d\udcc4 QB PDF opened in a new tab (also attached via the "QB PDF" button).' : '\n\u26a0\ufe0f PDF could not be attached \u2014 check QuickBooks directly.'));
      setSelectedItem(prev => prev?.type === 'invoice'
        ? { ...prev, data: { ...prev.data, qb_invoice_number: json.qbInvoiceNumber, qb_pdf_url: json.pdfUrl ? 'stored' : prev.data.qb_pdf_url } }
        : prev);
      await fetchData();
    } catch (err) { alert('\u274c ' + err.message); }
    finally { setPushingToQB(false); }
  };

  const returnToTech = async (woId, invoiceId) => {
    const reason = prompt('Enter reason for returning to tech (REQUIRED):');
    if (!reason?.trim()) { alert('❌ A reason is required.'); return; }
    if (!confirm('Return this work order to tech for review?')) return;
    try {
      const { data: woData } = await supabase.from('work_orders').select('comments').eq('wo_id', woId).single();
      await supabase.from('invoice_line_items').delete().eq('invoice_id', invoiceId);
      await supabase.from('invoices').delete().eq('invoice_id', invoiceId);
      const ts = new Date().toLocaleString('en-US', { timeZone:'America/New_York', month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit', hour12:true });
      const note = `[${ts}] 🔄 RETURNED FROM INVOICING FOR TECH REVIEW:\n${reason}`;
      await supabase.from('work_orders').update({
        is_locked:false, locked_at:null, locked_by:null, acknowledged:false, acknowledged_at:null,
        status:'tech_review', comments: woData.comments ? `${woData.comments}\n\n${note}` : note
      }).eq('wo_id', woId);
      alert('✅ Work order returned to tech.'); setSelectedItem(null); await fetchData();
    } catch (err) { alert('❌ ' + err.message); }
  };

  const updateInvoiceStatus = async (invoiceId, newStatus) => {
    const update = { status: newStatus };
    if (newStatus === 'paid') {
      update.paid_at = new Date().toISOString();
    }
    const { error } = await supabase.from('invoices').update(update).eq('invoice_id', invoiceId);
    if (error) { alert('Error: ' + error.message); return; }
    alert(`✅ Invoice marked as ${newStatus}`); await fetchData(); setSelectedItem(null);
  };

  // ── Bulk mark-as-paid ─────────────────────────────────────────────────────────────
  // One runner for every bulk action. The plan decides which rows are touched —
  // see lib/invoiceBulkActions for why that matters more than the action itself.
  const runBulkAction = async (key, plan, inputs) => {
    const action = BULK_ACTIONS[key];
    if (!action || !plan?.apply.length) return;
    setBulkMarking(true);
    try {
      let changed = 0;
      const patched = new Map();

      if (action.patchPerRow) {
        // Appending a note depends on what each row already says, so it cannot
        // go out as one statement.
        for (const inv of plan.apply) {
          const patch = action.patchPerRow(inv, inputs);
          const { error } = await supabase.from('invoices').update(patch).eq('invoice_id', inv.invoice_id);
          if (error) throw error;
          patched.set(inv.invoice_id, patch);
          changed += 1;
        }
      } else {
        const patch = action.patch(inputs);
        const ids = plan.apply.map(i => i.invoice_id);
        for (let i = 0; i < ids.length; i += 200) {
          const slice = ids.slice(i, i + 200);
          const { error } = await supabase.from('invoices').update(patch).in('invoice_id', slice);
          if (error) throw error;
          slice.forEach(id => patched.set(id, patch));
          changed += slice.length;
        }
      }

      setInvoices(prev => prev.map(inv =>
        patched.has(inv.invoice_id) ? { ...inv, ...patched.get(inv.invoice_id) } : inv));
      setSelectedInvoiceIds(new Set());
      setLastSelectedIndex(null);
      alert(`✅ ${action.label} — ${changed} invoice${changed !== 1 ? 's' : ''} updated` +
        (plan.skip.length ? `\n${plan.skip.length} left untouched: ${planSummary(plan)}` : ''));
    } catch (err) {
      alert('❌ ' + err.message);
    } finally {
      setBulkMarking(false);
    }
  };

  // Real invoices get created in QuickBooks, one call each, so this asks first,
  // skips the ones on hold, and reports per invoice instead of pretending it is
  // a single operation that either worked or did not.
  const bulkPushToQuickBooks = async (selection) => {
    const todo = selection.filter(i => !i.qb_invoice_number);
    if (!todo.length) { alert('All selected invoices are already in QuickBooks.'); return; }
    const held = todo.filter(i => invoiceBlocker(i).blocked);
    const send = todo.filter(i => !invoiceBlocker(i).blocked);
    const lines = [
      `Create ${send.length} invoice${send.length !== 1 ? 's' : ''} in QuickBooks?`,
      '',
      'These become real invoices in QB (customer CBRE-UPS) and each is e-mailed from there.',
      selection.length - todo.length ? `${selection.length - todo.length} already in QuickBooks — skipped.` : '',
      held.length ? `⚠️ ${held.length} on hold (NTE pending, over NTE, dispute) — skipped. Send those one at a time if you mean it.` : '',
    ].filter(Boolean);
    if (!send.length) { alert(lines.join('\n') + '\n\nNothing left to send.'); return; }
    if (!confirm(lines.join('\n'))) return;

    setBulkMarking(true);
    const ok = [], failed = [];
    try {
      for (const inv of send) {
        try {
          const res = await apiFetch('/api/quickbooks/push-invoice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ invoice_id: inv.invoice_id }),
          });
          const json = await res.json();
          if (!json.success) throw new Error(json.error || 'push failed');
          ok.push(`${inv.invoice_number} → QB #${json.qbInvoiceNumber}`);
        } catch (e) {
          failed.push(`${inv.invoice_number}: ${e.message}`);
        }
      }
      alert(`QuickBooks: ${ok.length} created${failed.length ? `, ${failed.length} failed` : ''}` +
        (failed.length ? `\n\n${failed.slice(0, 8).join('\n')}` : ''));
      await fetchData();
    } finally {
      setBulkMarking(false);
    }
  };

  const exportSelection = (selection) => {
    const rows = selection.map(inv => ({
      'Invoice #': inv.invoice_number,
      'Work Order': inv.work_order?.wo_number || '',
      'Building': inv.work_order?.building || '',
      'Invoice Date': inv.invoice_date ? new Date(inv.invoice_date).toLocaleDateString('en-US') : '',
      'Total': parseFloat(inv.total) || 0,
      'Status': inv.status,
      'QuickBooks #': inv.qb_invoice_number || '',
      'CBRE Posting': inv.work_order?.cbre_posting_status || '',
      'Approved to Pay': inv.approved_to_pay_at ? new Date(inv.approved_to_pay_at).toLocaleDateString('en-US') : '',
      'Paid On': inv.paid_at ? new Date(inv.paid_at).toLocaleDateString('en-US') : '',
      'Paid Amount': inv.paid_amount != null ? parseFloat(inv.paid_amount) : '',
      'Cheque': inv.payment_reference || '',
      'On Hold': invoiceBlocker(inv).blocked ? invoiceBlocker(inv).label : '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Invoices');
    XLSX.writeFile(wb, `EMF-Invoices-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // ── Checkbox click handler with shift+click range select ─────────────────────────────────────────────
  const handleCheckboxClick = (invoiceId, index, e) => {
    e.stopPropagation();
    const newSelected = new Set(selectedInvoiceIds);

    if (e.shiftKey && lastSelectedIndex !== null && lastSelectedIndex !== index) {
      // Range select from last selected to current
      const start = Math.min(lastSelectedIndex, index);
      const end   = Math.max(lastSelectedIndex, index);
      const shouldSelect = !newSelected.has(invoiceId); // mirror the action of the clicked row
      for (let i = start; i <= end; i++) {
        const id = filteredInvoices[i]?.invoice_id;
        if (!id) continue;
        if (shouldSelect) newSelected.add(id);
        else              newSelected.delete(id);
      }
    } else {
      // Toggle single
      if (newSelected.has(invoiceId)) newSelected.delete(invoiceId);
      else                            newSelected.add(invoiceId);
    }
    setSelectedInvoiceIds(newSelected);
    setLastSelectedIndex(index);
  };

  const toggleSelectAll = () => {
    if (selectedInvoiceIds.size === filteredInvoices.length && filteredInvoices.length > 0) {
      setSelectedInvoiceIds(new Set());
    } else {
      setSelectedInvoiceIds(new Set(filteredInvoices.map(i => i.invoice_id)));
    }
    setLastSelectedIndex(null);
  };

  // ── Filter counts (for the filter pills) ──────────────────────────────────────────────────────
  // Blocked = complete but CBRE is not ready for it (NTE pending, WO closed,
  // open dispute). Kept out of "Awaiting Payment" so the list stays a list of
  // invoices that can actually be sent.
  const blockedCount  = invoices.filter(i => invoiceBlocker(i).blocked).length;
  const awaitingCount = invoices.filter(i => AWAITING_STATUSES.includes(i.status) && !invoiceBlocker(i).blocked).length;
  const paidCount     = invoices.filter(i => i.status === 'paid').length;
  const rejectedCount = invoices.filter(i => i.status === 'rejected').length;
  // Counts per CBRE posting code (CPW/CIS/CIR/CA1/CA2/CMP) for the filter pills
  const postingCounts = CBRE_POSTING_ORDER.reduce((acc, code) => {
    acc[code] = invoices.filter(i => i.work_order?.cbre_posting_status === code).length;
    return acc;
  }, {});
  // The bulk bar works on the invoice OBJECTS, not just their ids: every action
  // has to know each row's status before it decides whether it applies to it.
  const selectedInvoices = filteredInvoices.filter(i => selectedInvoiceIds.has(i.invoice_id));
  const selectedTotal = selectedInvoices.reduce((s, i) => s + (parseFloat(i.total) || 0), 0);

  const deleteInvoice = async (invoiceId, woId) => {
    if (prompt('Enter admin password:') !== 'EMF2024!') { alert('❌ Invalid password'); return; }
    if (!confirm('Delete this invoice? This CANNOT be undone.')) return;
    try {
      await supabase.from('invoice_line_items').delete().eq('invoice_id', invoiceId);
      await supabase.from('invoices').delete().eq('invoice_id', invoiceId);
      await supabase.from('work_orders').update({ is_locked:false, locked_at:null, locked_by:null, acknowledged:false, acknowledged_at:null }).eq('wo_id', woId);
      alert('✅ Invoice deleted.'); setSelectedItem(null); await fetchData();
    } catch (err) { alert('❌ ' + err.message); }
  };

  const printInvoice  = (inv) => window.open(`/invoices/${inv.invoice_id}/print`, '_blank');
  const shareInvoice  = async (inv) => {
    const url = `${window.location.origin}/invoices/${inv.invoice_id}/print`;
    if (navigator.share) { try { await navigator.share({ title:`Invoice ${inv.invoice_number}`, url }); } catch {} }
    else { navigator.clipboard.writeText(url); alert('📋 Link copied!'); }
  };

  // ── Loading ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <AppShell activeLink="/invoices">
        <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 rounded-full border-2 border-blue-500/30 border-t-blue-500 animate-spin" />
            <p className="text-slate-500 text-sm">Loading invoices…</p>
          </div>
        </div>
      </AppShell>
    );
  }

  const previewTotal = previewLineItems.reduce((s,i) => s+i.amount, 0);

  // ════════════════════════════════════════════════════════════════════════
  return (
    <AppShell activeLink="/invoices">
      <div className="min-h-screen bg-[#0a0a0f] text-slate-200">

        {/* ── Page Header ── */}
        <div className="border-b border-[#1e1e2e] bg-[#0d0d14] px-6 py-5">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <h1 className="text-2xl font-bold text-slate-100">Invoicing</h1>
              <p className="text-slate-500 text-sm mt-0.5">Generate and manage invoices for completed work orders</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Btn onClick={() => setShowGlobalSearch(true)} variant="default" size="sm">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                Search WOs
              </Btn>
              <Btn onClick={() => window.location.href='/invoices/cbre'} variant="primary" size="sm">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
                CBRE Workflow
              </Btn>
            </div>
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-6 py-6 space-y-5">

          {/* ── Tabs ── */}
          <div className="flex gap-1 bg-[#0d0d14] border border-[#1e1e2e] rounded-xl p-1 w-fit">
            {[
              { id:'ready',    label:`Ready to Invoice`, count: acknowledgedWOs.length },
              { id:'invoiced', label:'Invoices',         count: invoices.length },
            ].map(tab => (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition
                  ${activeTab === tab.id
                    ? 'bg-blue-600/20 text-blue-400 border border-blue-500/30'
                    : 'text-slate-500 hover:text-slate-300'}`}>
                {tab.label}
                <span className={`text-xs px-1.5 py-0.5 rounded-full font-bold
                  ${activeTab === tab.id ? 'bg-blue-500/20 text-blue-400' : 'bg-[#1e1e2e] text-slate-500'}`}>
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* ── Ready Tab ── */}
          {activeTab === 'ready' && (
            <Card>
              <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-slate-200">Acknowledged Work Orders</h2>
                <div className="flex items-center gap-2">
                  <Input value={readySearchTerm} onChange={e => setReadySearchTerm(e.target.value)}
                    placeholder="Search WO#, building, tech…" className="w-56" />
                  {readySearchTerm && (
                    <Btn onClick={() => setReadySearchTerm('')} variant="ghost" size="sm">Clear</Btn>
                  )}
                </div>
              </CardHeader>

              {filteredAcknowledgedWOs.length === 0 ? (
                <CardBody>
                  <div className="text-center py-12 text-slate-600">
                    {readySearchTerm
                      ? <><p>No work orders matching <span className="text-slate-400">"{readySearchTerm}"</span></p><Btn onClick={() => setReadySearchTerm('')} variant="ghost" size="sm" className="mt-3">Clear search</Btn></>
                      : <><p className="text-lg font-medium text-slate-500 mb-1">No work orders ready</p><p className="text-sm">Work orders must be completed and acknowledged first.</p></>
                    }
                  </div>
                </CardBody>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-[#1e1e2e]">
                        {['WO #', 'Building', 'Lead Tech', 'Acknowledged', 'Est. Total', ''].map(h => (
                          <th key={h} className={`px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider ${h === 'Est. Total' ? 'text-right' : h === '' ? 'text-center' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAcknowledgedWOs.map((wo, i) => (
                        <tr key={wo.wo_id}
                          className={`border-b border-[#1e1e2e]/60 hover:bg-[#1e1e2e]/40 transition ${i % 2 === 0 ? '' : 'bg-[#0a0a0f]/30'}`}>
                          <td className="px-4 py-3 font-mono font-semibold text-blue-400">
                            <div className="flex items-center gap-2">
                              <span>{wo.wo_number}</span>
                              {fixedQuoteMap[wo.wo_id] && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border bg-emerald-500/15 text-emerald-400 border-emerald-500/30" title="Fixed-price quote">💵 FIXED</span>
                              )}
                              {subCoverage[wo.wo_id] && (
                                subCoverage[wo.wo_id].missing.length === 0 ? (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border bg-sky-500/15 text-sky-300 border-sky-500/30"
                                    title="Every subcontractor with hours on this WO has invoiced EMF for it">🧾 SUB ✓</span>
                                ) : (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border bg-amber-500/15 text-amber-300 border-amber-500/30"
                                    title={`No sub invoice yet from: ${subCoverage[wo.wo_id].missing.join(', ')}`}>
                                    🧾 SUB {subCoverage[wo.wo_id].invoiced}/{subCoverage[wo.wo_id].subs}
                                  </span>
                                )
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-300">{wo.building}</td>
                          <td className="px-4 py-3 text-slate-400">{wo.lead_tech ? `${wo.lead_tech.first_name} ${wo.lead_tech.last_name}` : '—'}</td>
                          <td className="px-4 py-3 text-slate-500 text-xs">{wo.acknowledged_at ? new Date(wo.acknowledged_at).toLocaleString() : '—'}</td>
                          <td className="px-4 py-3 text-right font-bold font-mono text-emerald-400">
                            {fixedQuoteMap[wo.wo_id]
                              ? <span title="Fixed-price quote — bills the quote amount, not T&M">${fixedQuoteMap[wo.wo_id].amount.toFixed(2)}</span>
                              : woTotals[wo.wo_id] !== undefined
                                ? <span>${woTotals[wo.wo_id].toFixed(2)}</span>
                                : <span className="text-slate-600 text-xs animate-pulse">calculating…</span>}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <Btn onClick={() => selectWorkOrder(wo)} variant="success" size="sm">Generate</Btn>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {/* ── Invoiced Tab ── */}
          {activeTab === 'invoiced' && (
            <Card>
              <CardHeader className="flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base font-semibold text-slate-200">Generated Invoices</h2>
                    {filteredInvoices.length > 0 && (
                      <span className="text-xs text-slate-500">
                        {filteredInvoices.length} shown ·{' '}
                        <span className="font-mono font-bold text-emerald-400">
                          ${filteredInvoices.reduce((s, inv) => s + (inv.total || 0), 0).toFixed(2)}
                        </span>
                        {statusFilter === 'awaiting' && ' open'}
                      </span>
                    )}
                    {/* Invoice status filter pills */}
                    <div className="flex gap-1 bg-[#0a0a0f] border border-[#2d2d44] rounded-lg p-1 ml-2">
                      <button onClick={() => setStatusFilter('awaiting')}
                        className={`px-3 py-1 rounded text-xs font-semibold transition ${
                          statusFilter === 'awaiting' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}>
                        💰 Awaiting Payment <span className="opacity-70">({awaitingCount})</span>
                      </button>
                      <button onClick={() => setStatusFilter('blocked')}
                        title="Complete, but CBRE is not ready: NTE request pending, work order closed, or an open dispute"
                        className={`px-3 py-1 rounded text-xs font-semibold transition ${
                          statusFilter === 'blocked' ? 'bg-amber-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}>
                        ⏸️ On Hold <span className="opacity-70">({blockedCount})</span>
                      </button>
                      <button onClick={() => setStatusFilter('paid')}
                        className={`px-3 py-1 rounded text-xs font-semibold transition ${
                          statusFilter === 'paid' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}>
                        ✅ Paid <span className="opacity-70">({paidCount})</span>
                      </button>
                      <button onClick={() => setStatusFilter('rejected')}
                        className={`px-3 py-1 rounded text-xs font-semibold transition ${
                          statusFilter === 'rejected'
                            ? 'bg-red-600 text-white'
                            : rejectedCount > 0
                              ? 'text-red-400 hover:text-red-300 animate-pulse'
                              : 'text-slate-400 hover:text-slate-200'
                        }`}>
                        ❌ Rejected <span className="opacity-70">({rejectedCount})</span>
                      </button>
                      <button onClick={() => setStatusFilter('all')}
                        className={`px-3 py-1 rounded text-xs font-semibold transition ${
                          statusFilter === 'all' ? 'bg-slate-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}>
                        📋 All <span className="opacity-70">({invoices.length})</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input value={invoiceSearchTerm} onChange={e => setInvoiceSearchTerm(e.target.value)}
                      placeholder="Search Invoice#, WO#, building…" className="w-64" />
                    {invoiceSearchTerm && (
                      <Btn onClick={() => setInvoiceSearchTerm('')} variant="ghost" size="sm">Clear</Btn>
                    )}
                  </div>
                </div>

                {/* CBRE posting-status filter pills (CPW → CMP) */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] uppercase tracking-wider text-slate-600 font-semibold">🏢 CBRE Posting:</span>
                  <div className="flex gap-1 flex-wrap bg-[#0a0a0f] border border-[#2d2d44] rounded-lg p-1">
                    {CBRE_POSTING_ORDER.map(code => {
                      const cfg = CBRE_POSTING_STATUS[code];
                      const active = statusFilter === `posting:${code}`;
                      const count = postingCounts[code] || 0;
                      return (
                        <button key={code} onClick={() => setStatusFilter(active ? 'all' : `posting:${code}`)}
                          title={cfg.label}
                          className={`px-2.5 py-1 rounded text-xs font-bold font-mono transition border ${
                            active ? cfg.badge + ' ring-1 ring-current'
                              : count > 0 ? 'text-slate-300 border-transparent hover:bg-[#1e1e2e]'
                              : 'text-slate-600 border-transparent'
                          }`}>
                          {cfg.emoji} {code} <span className="opacity-60">({count})</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </CardHeader>

              {filteredInvoices.length === 0 ? (
                <CardBody>
                  <div className="text-center py-12 text-slate-600">
                    {invoiceSearchTerm
                      ? <><p>No invoices matching <span className="text-slate-400">"{invoiceSearchTerm}"</span></p><Btn onClick={() => setInvoiceSearchTerm('')} variant="ghost" size="sm" className="mt-3">Clear</Btn></>
                      : statusFilter === 'awaiting'
                        ? <p>🎉 No invoices awaiting payment — everything's collected!</p>
                        : statusFilter === 'paid'
                          ? <p>No paid invoices yet</p>
                          : statusFilter === 'rejected'
                            ? <p>✅ No rejected invoices — nothing to fix!</p>
                            : statusFilter.startsWith('posting:')
                              ? <p>No invoices with CBRE posting status <span className="font-mono text-slate-400">{statusFilter.split(':')[1]}</span></p>
                              : <p>No invoices generated yet.</p>}
                  </div>
                </CardBody>
              ) : (
                <>
                {/* Bulk action bar (only when items selected) */}
                <InvoiceBulkBar
                  selected={selectedInvoices}
                  total={selectedTotal}
                  busy={bulkMarking}
                  onClear={() => { setSelectedInvoiceIds(new Set()); setLastSelectedIndex(null); }}
                  onRun={runBulkAction}
                  onPushToQB={bulkPushToQuickBooks}
                  onExport={exportSelection}
                />
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-[#1e1e2e]">
                        <th className="px-3 py-3 w-10">
                          <input type="checkbox"
                            checked={selectedInvoiceIds.size === filteredInvoices.length && filteredInvoices.length > 0}
                            ref={el => {
                              if (el) el.indeterminate = selectedInvoiceIds.size > 0 && selectedInvoiceIds.size < filteredInvoices.length;
                            }}
                            onChange={toggleSelectAll}
                            onClick={e => e.stopPropagation()}
                            className="w-4 h-4 accent-blue-500 cursor-pointer" />
                        </th>
                        {['Invoice #', 'Work Order', 'Building', 'Date', 'Total', 'Status', ''].map(h => (
                          <th key={h} className={`px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider ${h === 'Total' ? 'text-right' : h === '' ? 'text-center' : 'text-left'}`}>{h}</th>
                        ))}
                        {statusFilter === 'paid' && (
                          <th className="px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider text-left">Paid On</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredInvoices.map((inv, i) => {
                        const unack = isUnacknowledged(inv);
                        const isSelected = selectedInvoiceIds.has(inv.invoice_id);
                        const isRejected = inv.status === 'rejected';
                        return (
                        <tr key={inv.invoice_id} onClick={() => selectInvoice(inv)}
                          className={`border-b border-[#1e1e2e]/60 hover:bg-[#1e1e2e]/40 transition cursor-pointer
                            ${i % 2 === 0 ? '' : 'bg-[#0a0a0f]/30'}
                            ${unack ? 'ring-1 ring-yellow-500/20' : ''}
                            ${isRejected ? 'bg-red-500/10 ring-1 ring-red-500/40' : ''}
                            ${isSelected ? 'bg-blue-500/10' : ''}`}
                          style={isRejected ? { animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' } : undefined}>
                          <td className="px-3 py-3 w-10" onClick={e => e.stopPropagation()}>
                            <input type="checkbox"
                              checked={isSelected}
                              onClick={e => handleCheckboxClick(inv.invoice_id, i, e)}
                              onChange={() => {}}
                              className="w-4 h-4 accent-blue-500 cursor-pointer" />
                          </td>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-200">
                            <div className="flex items-center gap-2">
                              {unack && <span title="New CBRE update — click to acknowledge" className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse flex-shrink-0" />}
                              {inv.invoice_number}
                              {inv.qb_invoice_number && (
                                <span title="QuickBooks invoice number"
                                  className="text-[10px] font-mono font-bold text-purple-300 bg-purple-500/10 border border-purple-500/30 rounded px-1.5 py-0.5">
                                  QB #{inv.qb_invoice_number}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-blue-400 text-xs">{inv.work_order?.wo_number}</td>
                          <td className="px-4 py-3 text-slate-400">{inv.work_order?.building}</td>
                          <td className="px-4 py-3 text-slate-500 text-xs">{fmtDate(inv.invoice_date)}</td>
                          <td className="px-4 py-3 text-right font-bold font-mono text-emerald-400">${inv.total.toFixed(2)}</td>
                          <td className="px-4 py-3">
                            <div className="flex flex-col gap-1">
                              {statusBadge(inv.status)}
                              {inv.approved_to_pay_at && inv.status !== 'paid' && (
                                <span title={`CBRE approved to pay on ${new Date(inv.approved_to_pay_at).toLocaleDateString()}`}
                                  className="inline-flex items-center w-fit px-1.5 py-0.5 rounded text-[10px] font-bold border bg-sky-500/15 text-sky-300 border-sky-500/30">
                                  💳 Approved to Pay · {new Date(inv.approved_to_pay_at).toLocaleDateString()}
                                </span>
                              )}
                              {/* The whole CPW → CMP chain rather than the single
                                  code: on an invoice line what matters is how far
                                  through CBRE's approval this money has come. */}
                              {inv.work_order?.cbre_posting_status && (() => {
                                const payout = computePostingPayoutDate(inv.work_order);
                                return (
                                  <span className="inline-flex items-center gap-1.5 w-fit">
                                    <StatusTrack track="posting" wo={inv.work_order} size="mini" />
                                    {payout && (
                                      <span
                                        title={`Payout ~${payout.date.toLocaleDateString()} (${payout.daysRemaining} days)`}
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                          payout.daysRemaining <= 0
                                            ? 'bg-red-500/15 text-red-300 border-red-500/30'
                                            : 'bg-emerald-500/10 text-emerald-400/90 border-emerald-500/25'}`}
                                      >
                                        💵 {payout.date.toLocaleDateString()}
                                      </span>
                                    )}
                                  </span>
                                );
                              })()}
                              {(() => {
                                const b = invoiceBlocker(inv);
                                return b.blocked ? (
                                  <span title={b.detail}
                                    className="inline-flex items-center w-fit px-1.5 py-0.5 rounded text-[10px] font-bold border bg-amber-500/15 text-amber-300 border-amber-500/30">
                                    ⏸️ {b.label}
                                  </span>
                                ) : null;
                              })()}
                              {inv.work_order?.dispute_status && (
                                <span title={`${DISPUTE_STATUS[inv.work_order.dispute_status]?.label} — see Escalations tab`}
                                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border ${disputeBadgeClasses(inv.work_order.dispute_status)}`}>
                                  {DISPUTE_STATUS[inv.work_order.dispute_status]?.emoji} DISPUTED
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-center text-slate-600">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline"><polyline points="9 18 15 12 9 6"/></svg>
                          </td>
                          {statusFilter === 'paid' && (
                            <td className="px-4 py-3 text-slate-500 text-xs">
                              {inv.paid_at ? new Date(inv.paid_at).toLocaleDateString() : '—'}
                            </td>
                          )}
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {/* Tip hint below the table */}
                {filteredInvoices.length > 1 && selectedInvoiceIds.size === 0 && statusFilter !== 'paid' && (
                  <div className="px-6 py-2 text-xs text-slate-600 border-t border-[#1e1e2e]">
                    💡 Tip: Click checkboxes to select. Hold <kbd className="px-1 py-0.5 bg-[#1e1e2e] border border-[#2d2d44] rounded text-[10px] font-mono">Shift</kbd> + click for range select.
                  </div>
                )}
                <InvoicesLegend />
                </>
              )}
            </Card>
          )}
        </div>

        {/* ══════════════════════════════════════════════════════════════════
            MODAL: Work Order detail
        ══════════════════════════════════════════════════════════════════ */}
        {selectedItem?.type === 'work_order' && (
          <Modal onClose={() => setSelectedItem(null)}>
            <ModalHeader
              title={`WO #${selectedItem.data.wo_number}`}
              subtitle={`${selectedItem.data.building} — Ready for Invoice`}
              onClose={() => setSelectedItem(null)} />
            <ModalBody>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Lead Tech">
                  {selectedItem.data.lead_tech
                    ? `${selectedItem.data.lead_tech.first_name} ${selectedItem.data.lead_tech.last_name}`
                    : '—'}
                </Field>
                <Field label="Acknowledged">{selectedItem.data.acknowledged_at ? new Date(selectedItem.data.acknowledged_at).toLocaleString() : '—'}</Field>
                <Field label="NTE Budget"><span className="text-yellow-400 font-mono">${(selectedItem.data.nte || 0).toFixed(2)}</span></Field>
                <Field label="Est. Invoice Total">
                  <span className="text-emerald-400 font-mono">
                    {woTotals[selectedItem.data.wo_id] !== undefined ? `$${woTotals[selectedItem.data.wo_id].toFixed(2)}` : '…'}
                  </span>
                </Field>
              </div>

              {selectedItem.data.work_order_description && (
                <Field label="Description">{selectedItem.data.work_order_description}</Field>
              )}

              {(selectedItem.data.tech_comments || selectedItem.data.comments) && (
                <div>
                  <p className="text-slate-500 text-xs uppercase tracking-wider mb-1.5">Tech's Work Notes</p>
                  <div className="bg-[#0a0a0f] border border-[#2d2d44] rounded-lg p-3 text-sm text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto font-mono leading-relaxed">
                    {billableComments(selectedItem.data)}
                  </div>
                </div>
              )}

              <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-4 text-sm text-blue-300">
                <p className="font-semibold mb-1">Ready to generate invoice</p>
                <p className="text-blue-400/70 text-xs leading-relaxed">Hours from daily_hours_log will be included. Materials, equipment, trailer and rental are marked up 25%. You can edit line items before finalizing.</p>
              </div>

              <Btn onClick={() => generateInvoicePreview(selectedItem.data.wo_id)}
                disabled={generatingInvoice} variant="success" size="xl" className="w-full">
                {generatingInvoice ? 'Loading Preview…' : 'Preview & Generate Invoice'}
              </Btn>
            </ModalBody>
          </Modal>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            MODAL: Invoice Preview
        ══════════════════════════════════════════════════════════════════ */}
        {showInvoicePreview && previewWO && (
          <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
            <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-2xl max-w-5xl w-full my-8 shadow-2xl">
              <div className="sticky top-0 bg-[#0d0d14] border-b border-[#1e1e2e] px-6 py-5 flex justify-between items-start rounded-t-2xl z-10">
                <div>
                  <h2 className="text-xl font-bold text-slate-100">Invoice Preview</h2>
                  <p className="text-slate-500 text-sm mt-0.5">WO #{previewWO.wo_number} — {previewWO.building}</p>
                  <div className="mt-2">
                    {previewFixedQuote ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold border bg-emerald-500/15 text-emerald-400 border-emerald-500/30" title="Fixed-price quote — line items come from the approved quote and the total is locked to the quote amount">
                        💵 FIXED QUOTE — billing ${Number(previewFixedQuote.new_nte_amount).toFixed(2)}
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold border bg-blue-500/15 text-blue-400 border-blue-500/30" title="Time & materials — billed from actual logged costs">
                        📊 T&M — actual costs
                      </span>
                    )}
                  </div>
                </div>
                <button onClick={() => { setShowInvoicePreview(false); setPreviewWO(null); setPreviewLineItems([]); setWorkPerformedText(''); }}
                  className="text-slate-500 hover:text-slate-300 text-2xl leading-none">×</button>
              </div>

              <div className="p-6 space-y-5 max-h-[calc(100vh-180px)] overflow-y-auto">
                <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-4 text-sm text-blue-300">
                  Review and edit line items below before finalizing. Changes won't be saved until you click Finalize.
                </div>

                {/* Line Items */}
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-semibold text-slate-300">Line Items</h3>
                    <p className="text-slate-600 text-xs mt-0.5">Edit description, quantity or price inline</p>
                  </CardHeader>
                  <CardBody className="space-y-2">
                    {/* Column headers */}
                    <div className="grid grid-cols-12 gap-2 text-xs text-slate-600 uppercase tracking-wider px-1 pb-1">
                      <div className="col-span-5">Description</div>
                      <div className="col-span-2 text-right">Qty</div>
                      <div className="col-span-2 text-right">Unit $</div>
                      <div className="col-span-2 text-right">Amount</div>
                      <div className="col-span-1" />
                    </div>
                    {previewLineItems.map((item, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-[#0a0a0f] border border-[#2d2d44]/60 rounded-lg p-2">
                        <div className="col-span-5">
                          <Input value={item.description}
                            onChange={e => { const u=[...previewLineItems]; u[idx].description=e.target.value; setPreviewLineItems(u); }}
                            className="w-full text-xs" />
                        </div>
                        <div className="col-span-2">
                          <Input type="number" step="0.01" value={item.quantity}
                            onChange={e => { const u=[...previewLineItems]; u[idx].quantity=parseFloat(e.target.value)||0; u[idx].amount=u[idx].quantity*u[idx].unit_price; setPreviewLineItems(u); }}
                            className="w-full text-right text-xs" />
                        </div>
                        <div className="col-span-2">
                          <Input type="number" step="0.01" value={item.unit_price}
                            onChange={e => { const u=[...previewLineItems]; u[idx].unit_price=parseFloat(e.target.value)||0; u[idx].amount=u[idx].quantity*u[idx].unit_price; setPreviewLineItems(u); }}
                            className="w-full text-right text-xs" />
                        </div>
                        <div className="col-span-2 text-right font-mono font-bold text-emerald-400 text-sm">${item.amount.toFixed(2)}</div>
                        <div className="col-span-1 text-center">
                          <button onClick={() => setPreviewLineItems(previewLineItems.filter((_,i)=>i!==idx))}
                            className="text-red-500/50 hover:text-red-400 transition text-lg leading-none">×</button>
                        </div>
                      </div>
                    ))}
                  </CardBody>
                </Card>

                {/* Add custom line item */}
                <Card>
                  <CardHeader><h3 className="text-sm font-semibold text-slate-300">Add Custom Line Item</h3></CardHeader>
                  <CardBody>
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-6">
                        <label className="block text-xs text-slate-500 mb-1">Description</label>
                        <Input value={customLineItem.description} onChange={e => setCustomLineItem({...customLineItem, description:e.target.value})}
                          placeholder="e.g., Additional Service" className="w-full" />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-slate-500 mb-1">Qty</label>
                        <Input type="number" step="0.01" value={customLineItem.quantity}
                          onChange={e => setCustomLineItem({...customLineItem, quantity:parseFloat(e.target.value)||0})}
                          className="w-full text-right" />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-slate-500 mb-1">Unit $</label>
                        <Input type="number" step="0.01" value={customLineItem.unit_price}
                          onChange={e => setCustomLineItem({...customLineItem, unit_price:parseFloat(e.target.value)||0})}
                          className="w-full text-right" />
                      </div>
                      <div className="col-span-2">
                        <Btn onClick={() => {
                          if (!customLineItem.description.trim()) { alert('Description required'); return; }
                          setPreviewLineItems([...previewLineItems, { description:customLineItem.description, quantity:customLineItem.quantity, unit_price:customLineItem.unit_price, amount:customLineItem.quantity*customLineItem.unit_price, line_type:'custom', editable:true }]);
                          setCustomLineItem({ description:'', quantity:1, unit_price:0 });
                        }} variant="success" size="sm" className="w-full">Add</Btn>
                      </div>
                    </div>
                  </CardBody>
                </Card>

                {/* Work Performed */}
                <Card>
                  <CardHeader>
                    <h3 className="text-sm font-semibold text-slate-300">Work Performed</h3>
                    <p className="text-slate-600 text-xs mt-0.5">This text appears on the invoice. Edit as needed.</p>
                  </CardHeader>
                  <CardBody>
                    <Textarea value={workPerformedText} onChange={e => setWorkPerformedText(e.target.value)}
                      rows={7} placeholder="Describe work performed…" className="w-full" />
                  </CardBody>
                </Card>

                {/* Totals */}
                <Card>
                  <CardBody>
                    <div className="flex justify-end">
                      <div className="w-72 space-y-2">
                        <div className="flex justify-between text-sm text-slate-400">
                          <span>Subtotal</span><span className="font-mono">${previewTotal.toFixed(2)}</span>
                        </div>
                        <div className="flex justify-between text-sm text-slate-600">
                          <span>Tax</span><span className="font-mono">$0.00</span>
                        </div>
                        <div className="flex justify-between items-center pt-2 border-t border-[#2d2d44] text-xl font-bold">
                          <span className="text-slate-200">Total</span>
                          <span className="text-emerald-400 font-mono">${previewTotal.toFixed(2)}</span>
                        </div>
                      </div>
                    </div>
                  </CardBody>
                </Card>

                {/* Actions */}
                <div className="flex gap-3 pt-2 border-t border-[#1e1e2e]">
                  <Btn onClick={finalizeInvoice} disabled={generatingInvoice} variant="success" size="xl" className="flex-1">
                    {generatingInvoice ? 'Generating…' : '✅ Finalize & Generate Invoice'}
                  </Btn>
                  <Btn onClick={() => { setShowInvoicePreview(false); setPreviewWO(null); setPreviewLineItems([]); setWorkPerformedText(''); }}
                    variant="default" size="xl">Cancel</Btn>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            MODAL: Invoice detail
        ══════════════════════════════════════════════════════════════════ */}
        {selectedItem?.type === 'invoice' && (
          <Modal onClose={() => setSelectedItem(null)}>
            <ModalHeader
              title={`Invoice #${selectedItem.data.invoice_number}${selectedItem.data.qb_invoice_number ? ` · QB #${selectedItem.data.qb_invoice_number}` : ''}`}
              subtitle={`WO #${selectedItem.data.work_order?.wo_number} — ${selectedItem.data.work_order?.building}`}
              onClose={() => setSelectedItem(null)} />
            <ModalBody>
              {/* Meta */}
              <div className="grid grid-cols-2 gap-4">
                <Field label="Status">{statusBadge(selectedItem.data.status)}</Field>
                <Field label="Lead Tech">
                  {selectedItem.data.work_order?.lead_tech
                    ? `${selectedItem.data.work_order.lead_tech.first_name} ${selectedItem.data.work_order.lead_tech.last_name}` : '—'}
                </Field>
                <Field label="Invoice Date">{new Date(selectedItem.data.invoice_date).toLocaleDateString()}</Field>
                <Field label="Due Date">{new Date(selectedItem.data.due_date).toLocaleDateString()}</Field>
              </div>

              {/* CBRE Status panel */}
              {selectedItem.data.cbre_status && (
                <div className={`rounded-xl p-4 border ${isUnacknowledged(selectedItem.data) ? 'bg-yellow-500/10 border-yellow-500/30' : 'bg-[#0a0a0f] border-[#1e1e2e]'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1">
                      <p className="text-xs uppercase tracking-wider mb-1.5 font-semibold flex items-center gap-2">
                        <span className="text-slate-500">CBRE Service Insight</span>
                        {isUnacknowledged(selectedItem.data) && (
                          <span className="inline-flex items-center gap-1 text-yellow-400">
                            <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse" />
                            New update
                          </span>
                        )}
                      </p>
                      <div className="flex items-center gap-2 flex-wrap">
                        {cbreStatusBadge(selectedItem.data.cbre_status, selectedItem.data.cbre_status_label)}
                        <span className="text-sm text-slate-300">{selectedItem.data.cbre_status_label}</span>
                      </div>
                      {selectedItem.data.cmp_date && (
                        <p className="text-xs text-emerald-400 mt-2">
                          ✓ Posted on <strong>{new Date(selectedItem.data.cmp_date).toLocaleDateString()}</strong> —
                          payment expected by <strong>{new Date(new Date(selectedItem.data.cmp_date).getTime() + 75*86400000).toLocaleDateString()}</strong>
                        </p>
                      )}
                      {selectedItem.data.cbre_status_updated_at && (
                        <p className="text-xs text-slate-600 mt-1">
                          Last synced: {new Date(selectedItem.data.cbre_status_updated_at).toLocaleString()}
                        </p>
                      )}
                    </div>
                    {isUnacknowledged(selectedItem.data) && (
                      <Btn onClick={() => acknowledgeCbreUpdate(selectedItem.data.invoice_id)}
                        variant="warning" size="sm">✓ Acknowledge</Btn>
                    )}
                  </div>
                </div>
              )}

              {/* Line Items */}
              <div>
                <p className="text-slate-500 text-xs uppercase tracking-wider mb-2">Line Items</p>
                <div className="space-y-1.5">
                  {lineItems.map(item => (
                    <div key={item.line_item_id}
                      className={`rounded-lg p-3 ${item.line_type === 'description' ? 'bg-[#0a0a0f] border border-[#1e1e2e]' : 'bg-[#1e1e2e]/50'}`}>
                      {item.line_type === 'description' ? (
                        <div>
                          <p className="text-xs text-slate-500 uppercase tracking-wider mb-1.5 font-semibold">Work Performed</p>
                          <p className="text-sm text-slate-300 whitespace-pre-wrap leading-relaxed">{item.description}</p>
                        </div>
                      ) : (
                        <div className="flex justify-between items-start">
                          <div>
                            <p className="text-sm text-slate-200 font-medium">{item.description}</p>
                            <p className="text-xs text-slate-600 mt-0.5">{item.line_type?.toUpperCase()}</p>
                          </div>
                          <div className="text-right ml-4 flex-shrink-0">
                            <p className="font-mono font-bold text-emerald-400">${item.amount.toFixed(2)}</p>
                            {item.quantity>0 && item.unit_price>0 && (
                              <p className="text-xs text-slate-600">{item.quantity} × ${item.unit_price.toFixed(2)}</p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Totals */}
              <div className="bg-[#0a0a0f] border border-[#1e1e2e] rounded-xl p-4">
                <div className="flex justify-end">
                  <div className="w-64 space-y-1.5 text-sm">
                    <div className="flex justify-between text-slate-400">
                      <span>Subtotal</span><span className="font-mono">${selectedItem.data.subtotal.toFixed(2)}</span>
                    </div>
                    {selectedItem.data.tax>0 && (
                      <div className="flex justify-between text-slate-400">
                        <span>Tax</span><span className="font-mono">${selectedItem.data.tax.toFixed(2)}</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center pt-1.5 border-t border-[#2d2d44] text-lg font-bold">
                      <span className="text-slate-200">Total</span>
                      <span className="text-emerald-400 font-mono">${selectedItem.data.total.toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="grid grid-cols-2 gap-2">
                <Btn onClick={() => printInvoice(selectedItem.data)} variant="default">🖨️ Print</Btn>
                <Btn onClick={() => shareInvoice(selectedItem.data)} variant="default">📤 Share</Btn>
              </div>

              {/* QuickBooks */}
              {selectedItem.data.qb_invoice_number ? (
                <div className="flex items-center justify-between bg-purple-500/10 border border-purple-500/25 rounded-xl px-4 py-3">
                  <div>
                    <p className="text-xs text-purple-300 uppercase tracking-wider font-semibold">QuickBooks</p>
                    <p className="text-sm text-slate-200 font-mono mt-0.5">QB #{selectedItem.data.qb_invoice_number}</p>
                  </div>
                  {selectedItem.data.qb_pdf_url && (
                    <button type="button" onClick={() => openQbPdf(selectedItem.data.invoice_id)}
                      className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-sm font-semibold">
                      ⬇ QB PDF
                    </button>
                  )}
                </div>
              ) : (
                <Btn onClick={() => pushToQuickBooks(selectedItem.data)} disabled={pushingToQB}
                  variant="primary" size="lg" className="w-full">
                  {pushingToQB ? '⏳ Sending to QuickBooks…' : '📗 Send to QuickBooks'}
                </Btn>
              )}

              <div className="space-y-2">
                {selectedItem.data.status === 'draft' && (<>
                  <Btn onClick={() => returnToTech(selectedItem.data.wo_id, selectedItem.data.invoice_id)} variant="orange" size="lg" className="w-full">🔄 Return to Tech for Review</Btn>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'approved')} variant="primary" size="lg" className="w-full">📤 Uploaded to CBRE</Btn>
                </>)}
                {selectedItem.data.status === 'approved' && (<>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'draft')} variant="warning" size="lg" className="w-full">↩️ Return to Draft</Btn>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'accepted')} variant="success" size="lg" className="w-full">✅ Accepted – Submitted to AP</Btn>
                </>)}
                {(selectedItem.data.status==='accepted'||selectedItem.data.status==='synced') && (<>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'draft')} variant="warning" size="lg" className="w-full">↩️ Return to Draft</Btn>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'paid')} variant="success" size="lg" className="w-full">💰 Mark as Paid</Btn>
                </>)}
                {selectedItem.data.status==='paid' && (
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'draft')} variant="warning" size="lg" className="w-full">↩️ Return to Draft</Btn>
                )}
                {selectedItem.data.status==='rejected' && (<>
                  <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-3 text-center">
                    <p className="text-red-400 font-semibold text-sm">❌ Invoice Rejected by CBRE</p>
                    <p className="text-red-400/60 text-xs mt-0.5">Return to draft to make changes and resubmit.</p>
                  </div>
                  <Btn onClick={() => updateInvoiceStatus(selectedItem.data.invoice_id, 'draft')} variant="warning" size="lg" className="w-full">↩️ Return to Draft</Btn>
                </>)}

                <div className="pt-2 border-t border-[#1e1e2e] space-y-1.5">
                  {!selectedItem.data.work_order?.dispute_status && (
                    <Btn onClick={() => {
                      setDisputeModalFor({
                        workOrder: selectedItem.data.work_order,
                        invoice: selectedItem.data,
                      });
                      setSelectedItem(null);
                    }} variant="orange" size="lg" className="w-full">
                      🔴 Mark as CBRE Disputed (Escalations)
                    </Btn>
                  )}
                  {selectedItem.data.work_order?.dispute_status && (
                    <div className={`rounded-xl p-3 border ${DISPUTE_STATUS[selectedItem.data.work_order.dispute_status]?.bg}`}>
                      <p className={`font-semibold text-sm ${DISPUTE_STATUS[selectedItem.data.work_order.dispute_status]?.color}`}>
                        {DISPUTE_STATUS[selectedItem.data.work_order.dispute_status]?.emoji} This WO is currently disputed
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Status: {DISPUTE_STATUS[selectedItem.data.work_order.dispute_status]?.label}
                      </p>
                      <a href="/dashboard?view=ups-escalation" className="text-xs text-blue-400 hover:underline mt-1 inline-block">
                        → Manage in Escalations tab
                      </a>
                    </div>
                  )}
                  <Btn onClick={() => deleteInvoice(selectedItem.data.invoice_id, selectedItem.data.wo_id)} variant="danger" size="lg" className="w-full">🗑️ Delete Invoice (Admin)</Btn>
                  <p className="text-xs text-slate-600 text-center">⚠️ Requires admin password. Cannot be undone.</p>
                </div>

                <Btn onClick={() => setSelectedItem(null)} variant="default" size="lg" className="w-full">Close</Btn>
              </div>
            </ModalBody>
          </Modal>
        )}

        {/* Global Search */}
        {showGlobalSearch && <GlobalWOSearch onClose={() => setShowGlobalSearch(false)} />}

        {/* Mark Disputed Modal */}
        {disputeModalFor && (
          <MarkDisputedModal
            workOrder={disputeModalFor.workOrder}
            invoice={disputeModalFor.invoice}
            onClose={() => setDisputeModalFor(null)}
            onSaved={() => { fetchInvoices(); }}
          />
        )}
      </div>
    </AppShell>
  );
}
