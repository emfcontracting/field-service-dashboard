// app/dashboard/components/WorkOrderDetailModal.js
'use client';

import { useState, useEffect } from 'react';
import TeamMemberModal from './TeamMemberModal';
import NTEIncreaseModal from './NTEIncreaseModal';
import MissingDataModal from './MissingDataModal';
import UpdateRequiredModal from './UpdateRequiredModal';
import { 
  updateWorkOrder, 
  deleteWorkOrder, 
  acknowledgeWorkOrder,
  assignToField,
  unassignFromField,
  removeTeamMember,
  updateTeamMember
} from '../utils/dataFetchers';
import { calculateInvoiceTotal } from '../utils/calculations';
import { calcBillable, RATES } from '@/lib/billing';
import ProfitabilityTab from './ProfitabilityTab';
import { exportSingleWOCostDetail } from '../utils/exportHelpers';
import { applyQuoteApproval } from '@/lib/quoteApproval';
import { getStatusColor, getPriorityColor, formatDate } from '../utils/styleHelpers';
import { postingBadgeConfig, computePostingPayoutDate, CBRE_POSTING_ORDER, CBRE_POSTING_STATUS } from '@/lib/cbrePostingStatus';
import { PAUSE_REASONS } from '@/lib/clockPause';
import { gridBadgeConfig, daysSinceGridSeen } from '@/lib/cbreGridStatus';
import StatusTrack from './StatusTrack';
import SubmissionStatusSection from './SubmissionStatusSection';
import FlagsSection from './FlagsSection';
import ActivityLogExportModal from './ActivityLogExportModal';
import SendToCbreModal from './SendToCbreModal';
import CbreConfirmations from './CbreConfirmations';
import MessageTechModal from './MessageTechModal';
import TimeLogSection from './TimeLogSection';
import ExtraCostsSection from './ExtraCostsSection';
import { loadExtraCosts } from '@/lib/extraCosts';
import MarkDisputedModal from '@/app/components/MarkDisputedModal';
import { DISPUTE_STATUS, isDisputeActive } from '@/lib/disputeStatus';
import { canEditField, whyBlocked, ADMIN_ONLY_FIELDS } from '@/lib/woFieldPermissions';
import { 
  getLocalDateString, 
  parseLocalDate, 
  getNowEST, 
  formatDateEST, 
  formatDateTimeEST,
  getTodayEST
} from '../../mobile/utils/dateUtils';
import { getClientType, getEffectiveAdminHours, CLIENT_STYLES } from '@/lib/clientType';
import { apiFetch } from '@/lib/apiClient';
import { fmtDate } from '@/lib/dates';

// ─────────────────────────────────────────────────────────────────────────────
// Client type marker + per-WO admin-hours override.
// Prominent CBRE/UPS banner at the top of the ticket (spec: CBRE green,
// UPS brown/gold) plus the billing controls:
//   - client_type select (CBRE / UPS) — fixes unclassified WOs (e.g. EMF-*)
//   - include_admin_hours override: NULL = client default (UPS 2h / CBRE 0h),
//     TRUE = force on, FALSE = force off. Policy lives in lib/clientType.js
//     and is consumed by calculateCostSummaryWithDailyHours, the dashboard
//     calculations util and quoteService, so it propagates to invoicing.
// Controls are visible to admins only; everyone else just sees the banner.
// ─────────────────────────────────────────────────────────────────────────────
function ClientBillingStrip({ wo, supabase, canEdit, onUpdated }) {
  const [saving, setSaving] = useState(false);
  const clientType = getClientType(wo);
  const style = clientType ? CLIENT_STYLES[clientType] : null;
  const effectiveAdmin = getEffectiveAdminHours(wo);
  const override = wo.include_admin_hours; // true | false | null/undefined

  const save = async (fields) => {
    try {
      setSaving(true);
      const { error } = await supabase
        .from('work_orders')
        .update(fields)
        .eq('wo_id', wo.wo_id);
      if (error) throw error;
      if (onUpdated) onUpdated(fields);
    } catch (err) {
      alert('Failed to update: ' + err.message +
        '\n\nIf this mentions a missing column, run migrations/cbre_ups_differentiation.sql in Supabase.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="rounded-xl overflow-hidden border"
      style={{ borderColor: style ? style.bgHex : '#b45309' }}
    >
      {/* Centered brand banner */}
      <div
        className="py-2.5 px-4 text-center"
        style={{ backgroundColor: style ? style.bgHex : '#78350f' }}
      >
        <span
          className="text-xl font-black tracking-[0.3em]"
          style={{ color: style ? style.textHex : '#fcd34d' }}
        >
          {clientType || 'CLIENT TYPE NOT SET'}
        </span>
      </div>

      {/* Billing controls (admin only) */}
      {canEdit && (
        <div className="bg-[#0d0d14] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-500 uppercase tracking-wider">Client</span>
            <select
              value={clientType || ''}
              disabled={saving}
              onChange={(e) => save({ client_type: e.target.value || null })}
              className="bg-[#1e1e2e] border border-[#2d2d44] text-slate-200 rounded px-2 py-1 focus:outline-none focus:border-blue-500/60"
            >
              <option value="">— not set —</option>
              <option value="CBRE">CBRE</option>
              <option value="UPS">UPS</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-500 uppercase tracking-wider">Admin Hours</span>
            <select
              value={override === true ? 'on' : override === false ? 'off' : ''}
              disabled={saving}
              onChange={(e) =>
                save({
                  include_admin_hours:
                    e.target.value === 'on' ? true : e.target.value === 'off' ? false : null,
                })
              }
              className="bg-[#1e1e2e] border border-[#2d2d44] text-slate-200 rounded px-2 py-1 focus:outline-none focus:border-blue-500/60"
            >
              <option value="">Client default (UPS 2h / CBRE 0h)</option>
              <option value="on">Force ON (2h)</option>
              <option value="off">Force OFF (0h)</option>
            </select>
            <span className={effectiveAdmin > 0 ? 'text-emerald-400 font-bold' : 'text-slate-500 font-bold'}>
              billed: {effectiveAdmin}h ({"$"}{effectiveAdmin * RATES.RT})
            </span>
            {saving && <span className="text-slate-500 animate-pulse">saving…</span>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function WorkOrderDetailModal({ 
  workOrder, 
  users, 
  supabase,
  currentUser,
  onClose, 
  refreshWorkOrders 
}) {
  const [selectedWO, setSelectedWO] = useState(workOrder);
  const [showTeamModal, setShowTeamModal] = useState(false);

  // 🛡️ Safety net: callers may pass a partial WO object (e.g. ReviewQueueView
  // sends flag.work_order which only has wo_id/wo_number/building/status/cbre_status).
  // If we don't have the full row, fetch it from the DB so the Modal always shows
  // — and saves — the complete WO. Without this, partial WOs could cause comments
  // and work_order_description to appear blank in the UI.
  useEffect(() => {
    // A truly-full WO comes from the main dashboard fetch (SELECT '*').
    // Partial callers (CBRE Data Entry, Review Queue) hand-pick a few columns —
    // and some of them DO include work_order_description/comments/nte, which used
    // to fool this check (e.g. CBRE Data Entry), leaving date/requestor/priority/
    // lead tech/CBRE status blank. Also require columns that ONLY the full '*'
    // fetch provides (date_entered, lead_tech_id) so those partials get
    // re-hydrated from the DB.
    const hasFullWO = workOrder && (
      'work_order_description' in workOrder &&
      'comments' in workOrder &&
      'nte' in workOrder &&
      'date_entered' in workOrder &&
      'lead_tech_id' in workOrder
    );
    if (hasFullWO) {
      setSelectedWO(workOrder);
      return;
    }
    if (!workOrder?.wo_id) return;
    // Partial WO — fetch the full row
    (async () => {
      const { data, error } = await supabase
        .from('work_orders')
        .select(`
          *,
          lead_tech:users!lead_tech_id(first_name, last_name, email),
          locked_by_user:users!locked_by(first_name, last_name)
        `)
        .eq('wo_id', workOrder.wo_id)
        .single();
      if (!error && data) setSelectedWO(data);
      else console.error('Failed to hydrate WO:', error);
    })();
  }, [workOrder?.wo_id]);

  const [showInvoiceButton, setShowInvoiceButton] = useState(false);
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [dailyHoursLog, setDailyHoursLog] = useState([]);
  const [extraCosts, setExtraCosts] = useState([]);   // work_order_extra_costs rows (lib/extraCosts)
  const [loadingHours, setLoadingHours] = useState(true);
  const [dailyTotals, setDailyTotals] = useState({ totalRT: 0, totalOT: 0, totalMiles: 0, totalTechMaterial: 0 });
  const [editingHours, setEditingHours] = useState({}); // Track editing state for each entry
  const [savingHours, setSavingHours] = useState(false);
  const [showAddHoursForm, setShowAddHoursForm] = useState(false);
  
  const [newHoursEntry, setNewHoursEntry] = useState({
    user_id: '',
    work_date: getTodayEST(),
    hours_regular: 0,
    hours_overtime: 0,
    miles: 0,
    notes: ''
  });
  // NTE Increases state
  const [nteIncreases, setNteIncreases] = useState([]);
  const [loadingNteIncreases, setLoadingNteIncreases] = useState(true);
  const [editingNTE, setEditingNTE] = useState(null); // Track which NTE is being edited
  const [savingNTE, setSavingNTE] = useState(false);
  const [showNTEModal, setShowNTEModal] = useState(false);
  const [showActivityLog, setShowActivityLog] = useState(false);
  const [showCbreModal, setShowCbreModal] = useState(false);
  const [showMsgTech, setShowMsgTech] = useState(false);
  const [showDisputeModal, setShowDisputeModal] = useState(false);
  // Both ends of a sub work order: the original this one replaces, or the sub
  // that replaces this one. { role: 'sub'|'parent', wo } or null.
  const [subLink, setSubLink] = useState(null);
  // The open stop-the-clock pause, if the technician set one in the field app.
  // The work order row carries the reason; the note and who set it live on the
  // pause row, so it is loaded here rather than passed in.
  const [openPause, setOpenPause] = useState(null);
  const [endingPause, setEndingPause] = useState(false);
  const [showMissingDataModal, setShowMissingDataModal] = useState(false);
  const [missingDataModalMode, setMissingDataModalMode] = useState('create'); // 'create' | 'edit'
  const [resolvingMissingData, setResolvingMissingData] = useState(false);
  const [showUpdateRequiredModal, setShowUpdateRequiredModal] = useState(false);
  const [updateRequiredModalMode, setUpdateRequiredModalMode] = useState('create'); // 'create' | 'edit'
  const [resolvingUpdateRequired, setResolvingUpdateRequired] = useState(false);
  const [activeTab, setActiveTab] = useState('details'); // 'details' | 'profitability'
  const isAdmin = currentUser?.role === 'admin';
  // Field-level permission for the controls below (admin overrides the freeze).
  const lockField = (f) => !canEditField(f, currentUser, selectedWO);

  // Reload the per-WO data when the WO (or the two flags the invoice button
  // depends on) changes — NOT on every keystroke in a text field. Before, the
  // dependency was the whole selectedWO object, so typing a character fired
  // three round-trips to Supabase.
  useEffect(() => {
    checkCanGenerateInvoice();
    loadDailyHoursLog();
    loadNteIncreases();
    loadExtraCosts(supabase, selectedWO?.wo_id).then(setExtraCosts).catch((e) => console.error('extra costs:', e.message));
  }, [selectedWO?.wo_id, selectedWO?.acknowledged, selectedWO?.is_locked, selectedWO?.status]);

  const loadDailyHoursLog = async () => {
    try {
      setLoadingHours(true);
      const { data, error } = await supabase
        .from('daily_hours_log')
        .select(`
          *,
          user:users!daily_hours_log_user_id_fkey(first_name, last_name)
        `)
        .eq('wo_id', selectedWO.wo_id)
        .order('work_date', { ascending: false });

      if (error) throw error;

      setDailyHoursLog(data || []);
      calculateTotals(data || []);

    } catch (err) {
      console.error('Error loading daily hours:', err);
    } finally {
      setLoadingHours(false);
    }
  };

  const calculateTotals = (data) => {
    let totalRT = 0, totalOT = 0, totalMiles = 0, totalTechMaterial = 0;
    (data || []).forEach(entry => {
      totalRT += parseFloat(entry.hours_regular) || 0;
      totalOT += parseFloat(entry.hours_overtime) || 0;
      totalMiles += parseFloat(entry.miles) || 0;
      totalTechMaterial += parseFloat(entry.tech_material_cost) || 0;
    });
    setDailyTotals({ totalRT, totalOT, totalMiles, totalTechMaterial });
  };

  const loadNteIncreases = async () => {
    try {
      setLoadingNteIncreases(true);
      const { data, error } = await supabase
        .from('work_order_quotes')
        .select(`
          *,
          creator:users!work_order_quotes_created_by_fkey(first_name, last_name)
        `)
        .eq('wo_id', selectedWO.wo_id)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setNteIncreases(data || []);
    } catch (err) {
      console.error('Error loading NTE increases:', err);
    } finally {
      setLoadingNteIncreases(false);
    }
  };

  // Handle updating an NTE increase (EMF internal tracking only - does NOT auto-update work order NTE)
  // Work order NTE is updated via Gmail sync when CBRE sends quote approval email
  const handleUpdateNTEIncrease = async (quoteId, updates) => {
    try {
      setSavingNTE(true);
      
      const quote = nteIncreases.find(q => q.quote_id === quoteId);
      const updatedQuote = { ...quote, ...updates };
      
      // Calculate grand total from all components: labor + materials + equipment + rental + trailer + mileage
      const laborTotal = parseFloat(updatedQuote.labor_total) || 0;
      const materialsWithMarkup = parseFloat(updatedQuote.materials_with_markup) || 0;
      const equipmentWithMarkup = parseFloat(updatedQuote.equipment_with_markup) || 0;
      const rentalWithMarkup = parseFloat(updatedQuote.rental_with_markup) || 0;
      const trailerWithMarkup = parseFloat(updatedQuote.trailer_with_markup) || 0;
      const mileageTotal = parseFloat(updatedQuote.mileage_total) || 0;
      const extraLinesTotal = parseFloat(updatedQuote.extra_costs_total) || 0;
      const lineItemsTotal = laborTotal + materialsWithMarkup + equipmentWithMarkup + rentalWithMarkup + trailerWithMarkup + mileageTotal + extraLinesTotal;

      // For estimate mode: new_nte = snapshot + line items total
      // For reconciliation mode: grand_total IS the overage, new_nte stays as actual_final_total
      const isReconciliation = updatedQuote.request_type === 'reconciliation';
      const currentCostsSnapshot = parseFloat(updatedQuote.current_costs_snapshot) || 0;

      // Cumulative chain: a follow-up increase builds on the PREVIOUS CEILING
      // (original_nte), NOT the accrued snapshot. Mirrors the create modal, the
      // NTE card and the printed PDF so an admin line-item edit keeps the stored
      // ceiling (and thus the WO NTE applied on approval) correct.
      const isChainFollowUp = !!updatedQuote.supersedes_quote_id || (parseInt(updatedQuote.sequence_number) || 1) > 1;
      const estimateBase = isChainFollowUp
        ? (parseFloat(updatedQuote.original_nte) || 0)
        : currentCostsSnapshot;

      let finalUpdates;
      if (isReconciliation) {
        // In reconciliation: line items represent the actual final breakdown,
        // so lineItemsTotal IS the actual final total. grand_total = overage.
        const originalNTE = parseFloat(updatedQuote.original_nte) || 0;
        const overage = Math.max(0, lineItemsTotal - originalNTE);
        finalUpdates = {
          ...updates,
          grand_total: overage,
          new_nte_amount: lineItemsTotal,
          actual_final_total: lineItemsTotal,
        };
      } else {
        // In estimate: grand_total = additional work total,
        // new_nte = base (previous ceiling for a follow-up / accrued snapshot for
        // a first increase) + additional work
        finalUpdates = {
          ...updates,
          grand_total: lineItemsTotal,
          new_nte_amount: estimateBase + lineItemsTotal,
        };
      }
      
      const { error } = await supabase
        .from('work_order_quotes')
        .update(finalUpdates)
        .eq('quote_id', quoteId);

      if (error) throw error;

      // Update local state for quotes
      setNteIncreases(nteIncreases.map(q => 
        q.quote_id === quoteId ? { ...q, ...finalUpdates } : q
      ));
      
    } catch (err) {
      alert('Error updating NTE: ' + err.message);
    } finally {
      setSavingNTE(false);
    }
  };

  // Handle deleting an NTE increase
  const handleDeleteNTEIncrease = async (quoteId) => {
    if (!confirm('Delete this NTE increase request? This cannot be undone.')) return;

    try {
      setSavingNTE(true);
      
      const { error } = await supabase
        .from('work_order_quotes')
        .delete()
        .eq('quote_id', quoteId);

      if (error) throw error;

      setNteIncreases(nteIncreases.filter(q => q.quote_id !== quoteId));
      alert('✅ NTE increase deleted');
    } catch (err) {
      alert('Error deleting NTE: ' + err.message);
    } finally {
      setSavingNTE(false);
    }
  };

  // Print NTE Increase - USES SNAPSHOT VALUES
  // Handles BOTH request types:
  //  - 'estimate' (default): forward-looking, shows Current + Additional + Projected
  //  - 'reconciliation': after-the-fact, shows Original NTE vs Final Actual = Overage
  const printNTEIncrease = async (quote) => {
    const isReconciliation = quote.request_type === 'reconciliation';
    const hasSnapshot = quote.current_costs_snapshot !== null && quote.current_costs_snapshot !== undefined;
    
    // Additional work estimate from the quote fields
    const laborTotal = parseFloat(quote.labor_total) || 0;
    const materialsWithMarkup = parseFloat(quote.materials_with_markup) || 0;
    const equipmentWithMarkup = parseFloat(quote.equipment_with_markup) || 0;
    const rentalWithMarkup = parseFloat(quote.rental_with_markup) || 0;
    const trailerWithMarkup = parseFloat(quote.trailer_with_markup) || 0;
    const mileageTotal = parseFloat(quote.mileage_total) || 0;
    const extraLinesTotal = parseFloat(quote.extra_costs_total) || 0;
    let additionalTotal = laborTotal + materialsWithMarkup + equipmentWithMarkup + rentalWithMarkup + trailerWithMarkup + mileageTotal + extraLinesTotal;
    
    let existingCostsTotal = 0;
    let existingBreakdown = { labor: 0, materials: 0, equipment: 0, rental: 0, trailer: 0, mileage: 0, admin: getEffectiveAdminHours(selectedWO) * RATES.RT };
    
    if (hasSnapshot) {
      // USE SAVED SNAPSHOT - matches what the NTE card shows
      existingCostsTotal = parseFloat(quote.current_costs_snapshot) || 0;
      // We don't have individual breakdown saved, so show total only
      existingBreakdown = null; // Signal to use total-only display
    } else {
      // LEGACY FALLBACK: Recalculate using the CORRECT combined method
      // (matches calculateCostSummaryWithDailyHours exactly)
      try {
        const { data: dailyLogs } = await supabase
          .from('daily_hours_log')
          .select('*')
          .eq('wo_id', selectedWO.wo_id);
        
        const { data: teamMembers } = await supabase
          .from('work_order_assignments')
          .select('*')
          .eq('wo_id', selectedWO.wo_id);
        
        // lib/billing — same formula as the invoice preview/generator.
        const c = calcBillable(selectedWO, { assignments: teamMembers || [], dailyLogs: dailyLogs || [], extras: extraCosts });
        existingBreakdown.labor = c.labor.rt + c.labor.ot;
        existingBreakdown.materials = c.materials.total;
        existingBreakdown.equipment = c.equipment.total;
        existingBreakdown.rental = c.rental.total;
        existingBreakdown.trailer = c.trailer.total;
        existingBreakdown.mileage = c.mileage;
        existingBreakdown.admin = c.labor.admin;
        existingCostsTotal = c.total;
      } catch (err) {
        console.error('Error calculating existing costs:', err);
      }
    }
    
    // Original NTE - use saved original_nte from snapshot if available
    const originalNTE = hasSnapshot && quote.original_nte 
      ? parseFloat(quote.original_nte) 
      : (parseFloat(selectedWO.nte) || 0);

    // Cumulative chain: a follow-up increase builds on the PREVIOUS CEILING
    // (stored original_nte, which already includes prior labor/costs), NOT the
    // accrued snapshot. Detected via supersedes/sequence — mirrors the NTE card
    // logic so the printed PDF matches what the dashboard shows.
    const isChainFollowUp = !!quote.supersedes_quote_id || (parseInt(quote.sequence_number) || 1) > 1;

    // Fixed-amount request (sub work orders, reconciliation scripts): no line
    // items, the requested NTE IS the number — same rule as the NTE card. The
    // accrued-cost breakdown above still prints as backup.
    const fixedAmount = !isReconciliation && additionalTotal === 0 && (parseFloat(quote.new_nte_amount) || 0) > 0;
    if (fixedAmount) {
      additionalTotal = (parseFloat(quote.grand_total) || 0) || Math.max(0, (parseFloat(quote.new_nte_amount) || 0) - (parseFloat(quote.original_nte) || 0));
    }

    // Base for the NEW NTE: previous ceiling for a follow-up, accrued costs for
    // a first increase, the NTE at request for a fixed amount.
    const summaryBase = fixedAmount ? (parseFloat(quote.original_nte) || originalNTE) : isChainFollowUp ? originalNTE : existingCostsTotal;

    // Reconciliation-specific values
    const finalActualTotal = isReconciliation
      ? (parseFloat(quote.actual_final_total) || parseFloat(quote.new_nte_amount) || existingCostsTotal)
      : 0;
    const overageAmount = isReconciliation
      ? Math.max(0, finalActualTotal - originalNTE)
      : 0;

    // For estimate mode: always recompute fresh from base + line items
    // (don't trust stored new_nte_amount — it may be stale after line item edits)
    const projectedTotal = fixedAmount ? (parseFloat(quote.new_nte_amount) || 0) : summaryBase + additionalTotal;
    
    const newNTENeeded = isReconciliation ? finalActualTotal : projectedTotal;
    
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>NTE Increase Request - ${selectedWO.wo_number}</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { font-family: Arial, sans-serif; padding: 30px; background: white; color: #333; font-size: 12px; }
          .header { text-align: center; border-bottom: 3px solid #1e40af; padding-bottom: 15px; margin-bottom: 20px; }
          .header h1 { color: #1e40af; font-size: 22px; margin-bottom: 5px; }
          .header .company { font-size: 14px; color: #666; }
          .badge { display: inline-block; padding: 5px 15px; border-radius: 15px; font-weight: bold; font-size: 11px; margin-top: 10px; }
          .badge-written { background: #3b82f6; color: white; }
          .badge-verbal { background: #f59e0b; color: white; }
          .section { margin-bottom: 20px; }
          .section-title { font-size: 13px; font-weight: bold; color: #1e40af; border-bottom: 1px solid #e5e7eb; padding-bottom: 5px; margin-bottom: 10px; text-transform: uppercase; }
          .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
          .info-item { padding: 8px; background: #f9fafb; border-radius: 5px; }
          .info-label { font-size: 9px; color: #666; text-transform: uppercase; }
          .info-value { font-size: 12px; font-weight: 600; }
          .cost-box { border: 2px solid #e5e7eb; border-radius: 8px; padding: 15px; margin: 15px 0; }
          .cost-box-blue { border-color: #3b82f6; background: #eff6ff; }
          .cost-box-yellow { border-color: #f59e0b; background: #fffbeb; }
          .cost-box-green { border-color: #10b981; background: #d1fae5; }
          .cost-box-title { font-weight: bold; font-size: 12px; margin-bottom: 10px; color: #1e40af; }
          .summary-row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #e5e7eb; }
          .summary-row:last-child { border-bottom: none; }
          .summary-total { font-size: 14px; font-weight: bold; padding-top: 10px; border-top: 2px solid #333; margin-top: 10px; }
          .new-nte-box { background: #065f46; color: white; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center; }
          .new-nte-value { font-size: 28px; font-weight: bold; }
          .new-nte-label { font-size: 12px; margin-bottom: 5px; }
          .footer { margin-top: 30px; text-align: center; color: #666; font-size: 10px; border-top: 1px solid #e5e7eb; padding-top: 15px; }
          @media print { body { padding: 20px; } .no-print { display: none; } }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>NTE INCREASE REQUEST</h1>
          <div class="company">EMF Contracting LLC</div>
          <div class="badge ${quote.is_verbal_nte ? 'badge-verbal' : 'badge-written'}">
            ${quote.is_verbal_nte ? '📞 VERBAL NTE' : '📄 WRITTEN NTE'}
          </div>
        </div>

        <div class="section">
          <div class="section-title">Work Order Information</div>
          <div class="info-grid">
            <div class="info-item">
              <div class="info-label">Work Order #</div>
              <div class="info-value">${selectedWO.wo_number}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Building</div>
              <div class="info-value">${selectedWO.building || 'N/A'}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Original NTE Budget</div>
              <div class="info-value">${originalNTE.toFixed(2)}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Date Submitted</div>
              <div class="info-value">${new Date(quote.created_at).toLocaleDateString()}</div>
            </div>
          </div>
        </div>

        ${quote.is_verbal_nte && quote.verbal_approved_by ? `
        <div class="section">
          <div class="section-title">Verbal Approval</div>
          <div class="info-item">
            <div class="info-label">Approved By</div>
            <div class="info-value">${quote.verbal_approved_by}</div>
          </div>
        </div>
        ` : ''}

        ${quote.troubleshooting_findings ? `
        <div class="section">
          <div class="section-title">Troubleshooting / Findings</div>
          <p style="padding: 10px; background: #f9fafb; border-radius: 5px; white-space: pre-wrap;">${quote.troubleshooting_findings}</p>
        </div>
        ` : ''}

        ${quote.work_required ? `
        <div class="section">
          <div class="section-title">Work Required</div>
          <p style="padding: 10px; background: #f9fafb; border-radius: 5px; white-space: pre-wrap;">${quote.work_required}</p>
        </div>
        ` : ''}

        ${quote.parts_materials ? `
        <div class="section">
          <div class="section-title">Parts / Materials</div>
          <p style="padding: 10px; background: #f9fafb; border-radius: 5px; white-space: pre-wrap;">${quote.parts_materials}</p>
        </div>
        ` : ''}

        ${quote.description ? `
        <div class="section">
          <div class="section-title">${isReconciliation ? 'Description of Work Performed' : 'Description of Additional Work'}</div>
          <p style="padding: 10px; background: #f9fafb; border-radius: 5px; white-space: pre-wrap;">${quote.description}</p>
        </div>
        ` : ''}

        ${isReconciliation ? `
        <!-- ============================================= -->
        <!-- RECONCILIATION MODE LAYOUT                    -->
        <!-- ============================================= -->
        <div class="section" style="background:#f3e8ff;border:2px solid #a855f7;border-radius:8px;padding:12px;margin-bottom:20px;text-align:center;">
          <strong style="color:#6b21a8;font-size:13px;">🔄 RECONCILIATION REQUEST — Work Already Completed</strong>
          <p style="color:#7e22ce;font-size:11px;margin-top:4px;">Final actual costs reconciled against original NTE budget.</p>
        </div>

        <!-- Final Actual Costs (Purple box) - itemized like the estimate mode, WITHOUT markup labels -->
        <div class="cost-box" style="border-color:#a855f7;background:#faf5ff;">
          <div class="cost-box-title" style="color:#6b21a8;">FINAL ACTUAL COSTS (Work Completed)</div>
          <div class="summary-row">
            <span>Labor</span>
            <span>${(parseFloat(quote.labor_total) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Materials</span>
            <span>${(parseFloat(quote.materials_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Equipment</span>
            <span>${(parseFloat(quote.equipment_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Rental</span>
            <span>${(parseFloat(quote.rental_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Trailer</span>
            <span>${(parseFloat(quote.trailer_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Mileage</span>
            <span>${(parseFloat(quote.mileage_total) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-total">
            <div class="summary-row" style="border: none; color:#6b21a8;">
              <span>FINAL ACTUAL TOTAL</span>
              <span>${finalActualTotal.toFixed(2)}</span>
            </div>
          </div>
        </div>

        <!-- Reconciliation Summary -->
        <div class="cost-box cost-box-green">
          <div class="cost-box-title" style="color: #065f46;">NTE RECONCILIATION SUMMARY</div>
          <div class="summary-row">
            <span>Original NTE Budget</span>
            <span>${originalNTE.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Final Actual Total</span>
            <span>${finalActualTotal.toFixed(2)}</span>
          </div>
          <div class="summary-total">
            <div class="summary-row" style="border: none; font-size: 14px; color:${overageAmount > 0 ? '#b91c1c' : '#065f46'};">
              <span>${overageAmount > 0 ? 'ADDITIONAL COST NEEDED' : 'WITHIN BUDGET'}</span>
              <span>${overageAmount > 0 ? overageAmount.toFixed(2) : (originalNTE - finalActualTotal).toFixed(2)}</span>
            </div>
          </div>
        </div>

        <!-- New NTE Needed -->
        <div class="new-nte-box">
          <div class="new-nte-label">Original NTE Budget: ${originalNTE.toFixed(2)}</div>
          <div class="new-nte-label" style="font-size: 14px; margin-top: 10px;">NEW NTE BUDGET NEEDED:</div>
          <div class="new-nte-value">${newNTENeeded.toFixed(2)}</div>
          ${overageAmount > 0 ? `<div class="new-nte-label" style="font-size: 11px; margin-top: 8px; opacity:0.85;">(Increase of ${overageAmount.toFixed(2)} over original NTE)</div>` : ''}
        </div>
        ` : `
        <!-- ============================================= -->
        <!-- ESTIMATE MODE LAYOUT (default, forward-looking) -->
        <!-- ============================================= -->

        <!-- Current Costs Accrued -->
        <div class="cost-box cost-box-blue">
          <div class="cost-box-title">CURRENT COSTS ACCRUED (Work Completed So Far)</div>
          ${existingBreakdown ? `
          <div class="summary-row">
            <span>Labor</span>
            <span>${existingBreakdown.labor.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Materials</span>
            <span>${existingBreakdown.materials.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Equipment</span>
            <span>${existingBreakdown.equipment.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Rental</span>
            <span>${existingBreakdown.rental.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Trailer</span>
            <span>${existingBreakdown.trailer.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Mileage</span>
            <span>${existingBreakdown.mileage.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Admin Fee</span>
            <span>${existingBreakdown.admin.toFixed(2)}</span>
          </div>
          ` : `
          <div style="text-align: center; color: #666; font-size: 10px; margin-bottom: 8px;">📸 Snapshot from ${new Date(quote.created_at).toLocaleDateString()}</div>
          `}
          <div class="summary-total">
            <div class="summary-row" style="border: none;">
              <span>CURRENT TOTAL</span>
              <span>${existingCostsTotal.toFixed(2)}</span>
            </div>
          </div>
        </div>

        <!-- Additional Work Estimate -->
        <div class="cost-box cost-box-yellow">
          <div class="cost-box-title" style="color: #b45309;">ADDITIONAL WORK ESTIMATE</div>
          <div class="summary-row">
            <span>Labor</span>
            <span>${(parseFloat(quote.labor_total) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Materials</span>
            <span>${(parseFloat(quote.materials_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Equipment</span>
            <span>${(parseFloat(quote.equipment_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Rental</span>
            <span>${(parseFloat(quote.rental_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Trailer</span>
            <span>${(parseFloat(quote.trailer_with_markup) || 0).toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>Mileage</span>
            <span>${(parseFloat(quote.mileage_total) || 0).toFixed(2)}</span>
          </div>
          ${(Array.isArray(quote.extra_costs) ? quote.extra_costs : []).map((l) => `
          <div class="summary-row">
            <span>${String(l.description || 'Additional cost').replace(/</g, '&lt;')}</span>
            <span>${(parseFloat(l.amount) || 0).toFixed(2)}</span>
          </div>`).join('')}
          <div class="summary-total">
            <div class="summary-row" style="border: none;">
              <span>ADDITIONAL WORK TOTAL</span>
              <span>${additionalTotal.toFixed(2)}</span>
            </div>
          </div>
        </div>

        <!-- NTE Increase Summary -->
        <div class="cost-box cost-box-green">
          <div class="cost-box-title" style="color: #065f46;">NTE INCREASE SUMMARY</div>
          <div class="summary-row">
            <span>${fixedAmount ? 'NTE at request' : isChainFollowUp ? 'Previous NTE Ceiling' : 'Current Costs Accrued'}</span>
            <span>${summaryBase.toFixed(2)}</span>
          </div>
          <div class="summary-row">
            <span>${fixedAmount ? 'Requested increase' : 'Additional Work Estimate'}</span>
            <span>${additionalTotal.toFixed(2)}</span>
          </div>
          <div class="summary-total">
            <div class="summary-row" style="border: none; font-size: 14px;">
              <span>PROJECTED TOTAL COST</span>
              <span>${(summaryBase + additionalTotal).toFixed(2)}</span>
            </div>
          </div>
        </div>

        <!-- New NTE Needed -->
        <div class="new-nte-box">
          <div class="new-nte-label">Original NTE Budget: ${originalNTE.toFixed(2)}</div>
          <div class="new-nte-label" style="font-size: 14px; margin-top: 10px;">NEW NTE BUDGET NEEDED:</div>
          <div class="new-nte-value">${newNTENeeded.toFixed(2)}</div>
        </div>
        `}

        ${quote.notes ? `
        <div class="section">
          <div class="section-title">Additional Notes</div>
          <p style="padding: 10px; background: #f9fafb; border-radius: 5px;">${quote.notes}</p>
        </div>
        ` : ''}

        <div class="footer">
          <p><strong>EMF Contracting LLC</strong></p>
          <p>Created by: ${quote.creator?.first_name || ''} ${quote.creator?.last_name || ''}</p>
          <p>Generated: ${new Date().toLocaleString()}</p>
        </div>

        <div class="no-print" style="text-align: center; margin-top: 20px;">
          <button onclick="window.print()" style="background: #1e40af; color: white; padding: 12px 30px; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; margin-right: 10px;">
            🖨️ Print
          </button>
          <button onclick="window.close()" style="background: #6b7280; color: white; padding: 12px 30px; border: none; border-radius: 6px; font-size: 14px; cursor: pointer;">
            Close
          </button>
        </div>
      </body>
      </html>
    `;

    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write(htmlContent);
      printWindow.document.close();
    }
  };

  const checkCanGenerateInvoice = async () => {
    const { data: invoice } = await supabase
      .from('invoices')
      .select('invoice_id, status')
      .eq('wo_id', selectedWO.wo_id)
      .single();

    setShowInvoiceButton(selectedWO?.acknowledged && !invoice && !selectedWO?.is_locked);
  };

  // Handle updating a daily hours entry
  // FIXED: Use log_id instead of id (matches database schema)
  const handleUpdateDailyHours = async (logId, field, value) => {
    try {
      setSavingHours(true);
      
      const { error } = await supabase
        .from('daily_hours_log')
        .update({ [field]: value })
        .eq('log_id', logId);

      if (error) throw error;

      // Update local state - use log_id for matching
      const updatedLog = dailyHoursLog.map(entry => 
        (entry.log_id || entry.id) === logId ? { ...entry, [field]: value } : entry
      );
      setDailyHoursLog(updatedLog);
      calculateTotals(updatedLog);

      // Clear editing state for this field
      setEditingHours(prev => {
        const key = `${logId}_${field}`;
        const { [key]: removed, ...rest } = prev;
        return rest;
      });

    } catch (err) {
      alert('Error updating hours: ' + err.message);
    } finally {
      setSavingHours(false);
    }
  };

  // Handle deleting a daily hours entry
  // FIXED: Use log_id instead of id (matches database schema)
  const handleDeleteDailyHours = async (logId) => {
    if (!confirm('Delete this hours entry? This cannot be undone.')) return;

    try {
      setSavingHours(true);
      
      const { error } = await supabase
        .from('daily_hours_log')
        .delete()
        .eq('log_id', logId);

      if (error) throw error;

      // Update local state - use log_id for matching
      const updatedLog = dailyHoursLog.filter(entry => (entry.log_id || entry.id) !== logId);
      setDailyHoursLog(updatedLog);
      calculateTotals(updatedLog);

      alert('✅ Hours entry deleted');
    } catch (err) {
      alert('Error deleting hours: ' + err.message);
    } finally {
      setSavingHours(false);
    }
  };

  // Handle adding new hours entry
  const handleAddHoursEntry = async () => {
    if (!newHoursEntry.user_id) {
      alert('Please select a team member');
      return;
    }

    try {
      setSavingHours(true);

      const { data, error } = await supabase
        .from('daily_hours_log')
        .insert({
          wo_id: selectedWO.wo_id,
          user_id: newHoursEntry.user_id,
          work_date: newHoursEntry.work_date,
          hours_regular: parseFloat(newHoursEntry.hours_regular) || 0,
          hours_overtime: parseFloat(newHoursEntry.hours_overtime) || 0,
          miles: parseFloat(newHoursEntry.miles) || 0,
          notes: newHoursEntry.notes || '[Added by Admin]'
        })
        .select(`*, user:users!daily_hours_log_user_id_fkey(first_name, last_name)`)
        .single();

      if (error) throw error;

      // Update local state
      const updatedLog = [data, ...dailyHoursLog];
      setDailyHoursLog(updatedLog);
      calculateTotals(updatedLog);

      // Reset form - FIXED: Use getLocalDateString() instead of toISOString()
      setNewHoursEntry({
        user_id: '',
        work_date: getLocalDateString(),
        hours_regular: 0,
        hours_overtime: 0,
        miles: 0,
        notes: ''
      });
      setShowAddHoursForm(false);

      alert('✅ Hours entry added');
    } catch (err) {
      alert('Error adding hours: ' + err.message);
    } finally {
      setSavingHours(false);
    }
  };

  // Get field value for editing - FIXED: use log_id consistently
  const getHoursFieldValue = (logId, field, originalValue) => {
    const key = `${logId}_${field}`;
    return editingHours.hasOwnProperty(key) ? editingHours[key] : originalValue;
  };

  // Handle field change for editing - FIXED: use log_id consistently
  const handleHoursFieldChange = (logId, field, value) => {
    const key = `${logId}_${field}`;
    setEditingHours(prev => ({ ...prev, [key]: value }));
  };

  // Fields that must never be saved empty: the work order number is the
  // identity every other table, e-mail and CBRE form keys on. The inline
  // inputs save on blur, so clearing one by accident used to wipe it
  // (C3297218 lost its number on 2026-09-08 that way).
  const REQUIRED_FIELDS = { wo_number: 'Work Order #', building: 'Building' };

  const handleUpdateField = async (field, value) => {
    // Never write a field this user is not allowed to change, even if the
    // control somehow stayed enabled.
    if (!canEditField(field, currentUser, selectedWO)) {
      alert(`You cannot edit this field: ${whyBlocked(field, currentUser, selectedWO)}`);
      return;
    }
    if (REQUIRED_FIELDS[field] && !String(value ?? '').trim()) {
      alert(`${REQUIRED_FIELDS[field]} cannot be empty.`);
      // put the stored value back into the input
      await reloadSelectedWO();
      return;
    }
    try {
      await updateWorkOrder(supabase, selectedWO.wo_id, { [field]: value });
      setSelectedWO({ ...selectedWO, [field]: value });
      refreshWorkOrders();
    } catch (error) {
      alert('Failed to update field: ' + error.message);
    }
  };

  // Re-fetch the current WO from the DB and update local state. Used by the
  // submission status section after a refresh/override so the icons + badges
  // update without a full page reload.

  // A sub work order and the original it replaces have to find each other from
  // either side: the original carries dispute_sub_wo, the sub carries nothing,
  // so the sub is found by looking for whoever points at its number.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!selectedWO?.wo_number) { setSubLink(null); return; }
      try {
        if (selectedWO.dispute_sub_wo) {
          const { data } = await supabase.from('work_orders')
            .select('wo_id, wo_number, building, status, cbre_status, dispute_status')
            .eq('wo_number', selectedWO.dispute_sub_wo).maybeSingle();
          if (!cancelled) setSubLink(data ? { role: 'sub', wo: data } : { role: 'sub', wo: { wo_number: selectedWO.dispute_sub_wo } });
          return;
        }
        const { data } = await supabase.from('work_orders')
          .select('wo_id, wo_number, building, status, cbre_status, dispute_status, dispute_amount')
          .eq('dispute_sub_wo', selectedWO.wo_number).maybeSingle();
        if (!cancelled) setSubLink(data ? { role: 'parent', wo: data } : null);
      } catch {
        if (!cancelled) setSubLink(null);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [selectedWO?.wo_number, selectedWO?.dispute_sub_wo, supabase]);

  // The open pause and who set it. Keyed on waiting_reason so ending a pause
  // (which clears it) re-runs this and empties the panel.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!selectedWO?.wo_id || !selectedWO?.waiting_reason) { setOpenPause(null); return; }
      try {
        const { data } = await supabase
          .from('work_order_clock_pauses')
          .select('pause_id, reason, note, source, started_at, created_by')
          .eq('wo_id', selectedWO.wo_id)
          .is('ended_at', null)
          .order('started_at', { ascending: false })
          .limit(1);
        const row = data?.[0] || null;
        if (!row) {
          // waiting_reason set but no open pause row — the work order still
          // says it is waiting, so show that rather than nothing.
          if (!cancelled) setOpenPause({ reason: selectedWO.waiting_reason, started_at: selectedWO.waiting_since, orphan: true });
          return;
        }
        // The user is fetched separately: the FK constraint name is not
        // something to guess at inside a select.
        let who = null;
        if (row.created_by) {
          const { data: u } = await supabase
            .from('users').select('first_name, last_name').eq('user_id', row.created_by).maybeSingle();
          who = u ? `${u.first_name || ''} ${u.last_name || ''}`.trim() : null;
        }
        if (!cancelled) setOpenPause({ ...row, who });
      } catch {
        if (!cancelled) setOpenPause(null);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [selectedWO?.wo_id, selectedWO?.waiting_reason, selectedWO?.waiting_since, supabase]);

  // End the pause from the office. Mirrors closePause() in the field app:
  // close the row, then clear the work order's waiting flag. If the second
  // write fails the badge would lie, so it is reported rather than swallowed.
  const endPause = async () => {
    if (!openPause || endingPause) return;
    setEndingPause(true);
    try {
      const now = new Date().toISOString();
      if (openPause.pause_id) {
        const { error } = await supabase
          .from('work_order_clock_pauses')
          .update({ ended_at: now })
          .eq('pause_id', openPause.pause_id)
          .is('ended_at', null);
        if (error) throw error;
      }
      const { error: woErr } = await supabase
        .from('work_orders')
        .update({ waiting_reason: null, waiting_since: null })
        .eq('wo_id', selectedWO.wo_id);
      if (woErr) throw woErr;
      setSelectedWO((prev) => ({ ...prev, waiting_reason: null, waiting_since: null }));
      setOpenPause(null);
    } catch (e) {
      alert(`Could not end the pause: ${e.message}`);
    } finally {
      setEndingPause(false);
    }
  };

  const reloadSelectedWO = async () => {
    try {
      const { data, error } = await supabase
        .from('work_orders')
        .select('*')
        .eq('wo_id', selectedWO.wo_id)
        .single();
      if (error) throw error;
      if (data) setSelectedWO(prev => ({ ...prev, ...data }));
      refreshWorkOrders();
    } catch (e) {
      console.error('reloadSelectedWO error:', e);
    }
  };

  // ─────────────────────────────────────────────────────────────────────────
  // Dedicated handler for the CBRE Status dropdown.
  // When status flips to 'quote_approved' we also need to:
  //   1. Pull the latest pending/submitted quote for this WO
  //   2. Apply its `new_nte_amount` to work_orders.nte
  //   3. Mark that quote as approved
  // All three are handled by the shared `applyQuoteApproval` helper so the
  // dashboard and the Gmail email-sync stay in lock-step.
  // ─────────────────────────────────────────────────────────────────────────
  const handleCBREStatusChange = async (rawValue) => {
    const newStatus = rawValue || null;
    const updatedAt = new Date().toISOString();

    try {
      // 1. Update the status field itself (always — even if NTE update fails)
      await updateWorkOrder(supabase, selectedWO.wo_id, {
        cbre_status: newStatus,
        cbre_status_updated_at: updatedAt,
      });

      let nextNTE = selectedWO.nte;

      // 2. If approving a quote, run the centralised approval helper
      if (newStatus === 'quote_approved') {
        try {
          const result = await applyQuoteApproval(supabase, selectedWO.wo_id);
          if (result.applied) {
            nextNTE = result.newNTE;
            alert(
              `✅ Quote approved\n\n` +
              `NTE updated: ${result.oldNTE.toFixed(2)} → ${result.newNTE.toFixed(2)}\n` +
              `Source: ${result.source === 'quote' ? 'pending NTE increase request' : 'override'}`
            );
            // Reload quotes so the approval status badge refreshes
            await loadNteIncreases();
          } else {
            alert(
              `⚠️ CBRE status set to Quote Approved, but the NTE was NOT updated.\n\n` +
              `Reason: ${result.reason}\n\n` +
              `If this is a verbal approval, you can edit the NTE field manually.`
            );
          }
        } catch (approvalErr) {
          alert(
            `Status updated, but auto-NTE update failed:\n${approvalErr.message}\n\n` +
            `You can update the NTE field manually.`
          );
        }
      }

      // 3. Sync local UI state
      setSelectedWO({
        ...selectedWO,
        cbre_status: newStatus,
        cbre_status_updated_at: updatedAt,
        nte: nextNTE,
      });
      refreshWorkOrders();
    } catch (error) {
      alert('Failed to update CBRE status: ' + error.message);
    }
  };

  // ─────────────────────────────────────────────────────────────────────────
  // Escalation is an independent overlay FLAG (work_orders.escalation), NOT a
  // cbre_status value — so raising/clearing it never touches the lifecycle
  // status. Toggled manually here; also set automatically by the Gmail sync.
  // ─────────────────────────────────────────────────────────────────────────
  const handleToggleEscalation = async () => {
    const next = !selectedWO.escalation;
    const now = new Date().toISOString();
    try {
      await updateWorkOrder(supabase, selectedWO.wo_id, {
        escalation: next,
        escalation_updated_at: now,
        escalation_acknowledged_at: next ? null : now,
      });
      setSelectedWO({
        ...selectedWO,
        escalation: next,
        escalation_updated_at: now,
        escalation_acknowledged_at: next ? null : now,
      });
      refreshWorkOrders();
    } catch (error) {
      alert('Failed to update escalation: ' + error.message);
    }
  };

  const handleUpdateStatus = async (newStatus) => {
    if (!canEditField('status', currentUser, selectedWO)) {
      alert(`You cannot change the status: ${whyBlocked('status', currentUser, selectedWO)}`);
      return;
    }
    // Special handling for 'missing_data' — don't write directly, open the modal instead.
    // The dropdown value will visually snap back to the real status because we don't update state.
    if (newStatus === 'missing_data') {
      setMissingDataModalMode('create');
      setShowMissingDataModal(true);
      return;
    }

    // Same pattern for 'update_required' — open the blue flag modal
    if (newStatus === 'update_required') {
      setUpdateRequiredModalMode('create');
      setShowUpdateRequiredModal(true);
      return;
    }

    await handleUpdateField('status', newStatus);
    if (newStatus === 'completed' && !selectedWO.is_locked) {
      alert('✅ Work Order marked as Completed! Please acknowledge to lock it.');

      // 📧 Notify subscribed office staff that the WO is completed.
      // Recipients managed in Messages > Notifications tab.
      // The current user is excluded (they don't need to email themselves).
      try {
        const { sendSubscribedNotification } = await import('@/lib/notificationRecipients');
        await sendSubscribedNotification(supabase, {
          type: 'work_order_completed',
          workOrder: {
            wo_id: selectedWO.wo_id,
            wo_number: selectedWO.wo_number,
            building: selectedWO.building,
            work_order_description: selectedWO.work_order_description,
            nte: selectedWO.nte,
            priority: selectedWO.priority
          },
          actorName: `${currentUser?.first_name || ''} ${currentUser?.last_name || ''}`.trim() || 'Office',
          excludeUserId: currentUser?.user_id
        });
      } catch (notifyErr) {
        // Non-fatal — the status change already succeeded
        console.error('Completion notification failed (non-fatal):', notifyErr);
      }
    }
  };

  // Called by MissingDataModal after a successful save (create or edit).
  const handleMissingDataSaved = (updatedWO) => {
    setSelectedWO(prev => ({ ...prev, ...updatedWO }));
    refreshWorkOrders();
  };

  // Office/admin clicks "Resolve" — restore previous_status and clear all missing_data_* fields.
  const handleResolveMissingData = async () => {
    if (selectedWO.status !== 'missing_data') return;

    const confirmed = window.confirm(
      'Resolve the Missing Data flag for this work order?\n\n' +
      'The status will be restored to: ' + (selectedWO.previous_status || 'in_progress') + '\n\n' +
      'The tech will see the alert disappear on their next sync.'
    );
    if (!confirmed) return;

    try {
      setResolvingMissingData(true);

      const restoredStatus = selectedWO.previous_status || 'in_progress';
      const resolverName =
        `${currentUser?.first_name || ''} ${currentUser?.last_name || ''}`.trim() ||
        'Office';

      const logEntry =
        `[${new Date().toLocaleString()}] ${resolverName} — ✅ RESOLVED MISSING DATA FLAG\n` +
        `Status restored to: ${restoredStatus}`;

      // Pull fresh comments to avoid clobbering
      const { data: freshWO, error: fetchErr } = await supabase
        .from('work_orders')
        .select('comments')
        .eq('wo_id', selectedWO.wo_id)
        .single();
      if (fetchErr) throw fetchErr;

      const existingComments = freshWO?.comments || '';
      const newComments = existingComments ? `${existingComments}\n\n${logEntry}` : logEntry;

      const { data: updated, error: updateErr } = await supabase
        .from('work_orders')
        .update({
          status: restoredStatus,
          previous_status: null,
          missing_data_items: null,
          missing_data_comment: null,
          missing_data_flagged_by: null,
          missing_data_flagged_at: null,
          missing_data_snoozed_until: null,
          missing_data_snooze_reason: null,
          missing_data_tech_marked_fixed_at: null,
          missing_data_office_reminded_at: null,
          comments: newComments
        })
        .eq('wo_id', selectedWO.wo_id)
        .select()
        .single();

      if (updateErr) throw updateErr;

      setSelectedWO(prev => ({ ...prev, ...updated }));
      refreshWorkOrders();
    } catch (err) {
      console.error('Error resolving missing data:', err);
      alert('Failed to resolve: ' + err.message);
    } finally {
      setResolvingMissingData(false);
    }
  };

  // Called by UpdateRequiredModal after a successful save (create or edit).
  const handleUpdateRequiredSaved = (updatedWO) => {
    setSelectedWO(prev => ({ ...prev, ...updatedWO }));
    refreshWorkOrders();
  };

  // Office/admin clicks "Resolve" on the blue Update Required flag.
  // SOFT flag (Option B): status was never changed, so we only clear the
  // update_required_* columns. The work status is left exactly as-is.
  const handleResolveUpdateRequired = async () => {
    if (!selectedWO.update_required_flagged_at) return;

    const confirmed = window.confirm(
      'Resolve the Status Update flag for this work order?\n\n' +
      'This clears the blue reminder. The work order status is not affected.\n\n' +
      'The tech will see the alert disappear on their next sync.'
    );
    if (!confirmed) return;

    try {
      setResolvingUpdateRequired(true);

      const resolverName =
        `${currentUser?.first_name || ''} ${currentUser?.last_name || ''}`.trim() ||
        'Office';

      const logEntry =
        `[${new Date().toLocaleString()}] ${resolverName} — ✅ RESOLVED STATUS UPDATE FLAG`;

      const { data: freshWO, error: fetchErr } = await supabase
        .from('work_orders')
        .select('comments')
        .eq('wo_id', selectedWO.wo_id)
        .single();
      if (fetchErr) throw fetchErr;

      const existingComments = freshWO?.comments || '';
      const newComments = existingComments ? `${existingComments}\n\n${logEntry}` : logEntry;

      const { data: updated, error: updateErr } = await supabase
        .from('work_orders')
        .update({
          update_required_items: null,
          update_required_comment: null,
          update_required_flagged_by: null,
          update_required_flagged_at: null,
          update_required_snoozed_until: null,
          update_required_snooze_reason: null,
          update_required_tech_marked_done_at: null,
          update_required_office_reminded_at: null,
          comments: newComments
        })
        .eq('wo_id', selectedWO.wo_id)
        .select()
        .single();

      if (updateErr) throw updateErr;

      setSelectedWO(prev => ({ ...prev, ...updated }));
      refreshWorkOrders();
    } catch (err) {
      console.error('Error resolving update required:', err);
      alert('Failed to resolve: ' + err.message);
    } finally {
      setResolvingUpdateRequired(false);
    }
  };

  // Re-authenticate the signed-in admin before destructive actions. Verifies
  // the caller's OWN Supabase password server-side (no shared secret in code).
  const confirmAdminPassword = async (what) => {
    if (!isAdmin) { alert('❌ Admin access required'); return false; }
    const password = prompt(`Enter YOUR login password to ${what}:`);
    if (!password) return false;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const email = user?.email || currentUser?.email;
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) { alert('❌ Incorrect password'); return false; }
      return true;
    } catch (e) {
      alert('❌ Could not verify password: ' + e.message);
      return false;
    }
  };

  const handleDeleteWorkOrder = async () => {
    if (!(await confirmAdminPassword('delete this work order'))) return;

    const confirmText = prompt('Type DELETE to confirm deletion:');
    if (confirmText !== 'DELETE') {
      alert('Deletion cancelled');
      return;
    }

    try {
      await deleteWorkOrder(supabase, selectedWO.wo_id);
      alert('✅ Work order deleted');
      onClose();
      refreshWorkOrders();
    } catch (error) {
      alert('Failed to delete work order: ' + error.message);
    }
  };

  const handleAcknowledge = async () => {
    if (!confirm('Acknowledge this completed work order?\n\nThis will prepare it for invoicing.')) {
      return;
    }

    try {
      await acknowledgeWorkOrder(supabase, selectedWO.wo_id);
      alert('✅ Work order acknowledged and ready for invoicing!');
      setSelectedWO({ ...selectedWO, acknowledged: true, acknowledged_at: new Date().toISOString() });
      refreshWorkOrders();
    } catch (error) {
      alert('Failed to acknowledge work order: ' + error.message);
    }
  };

  const handleAssignToField = async () => {
    if (!confirm('Assign this work order to field workers?\n\nThis will make it visible in the mobile app and send email notifications to the lead tech and team members.')) {
      return;
    }

    try {
      await assignToField(supabase, selectedWO.wo_id);
      
      // Send email notifications to lead tech and team members
      await sendAssignmentNotifications();
      
      alert('✅ Work order assigned to field workers!\nEmail notifications sent.');
      onClose();
      refreshWorkOrders();
    } catch (error) {
      alert('❌ Error assigning to field: ' + error.message);
    }
  };

const sendAssignmentNotifications = async () => {
    try {
      // Gather recipients: lead tech + team members
      const recipients = [];
      
      // Add lead tech if exists
      if (selectedWO.lead_tech_id) {
        const { data: leadTech } = await supabase
          .from('users')
          .select('user_id, first_name, last_name, email')
          .eq('user_id', selectedWO.lead_tech_id)
          .single();
        
        if (leadTech) {
          recipients.push(leadTech);
        }
      }
      
      // Add team members
      if (selectedWO.teamMembers && selectedWO.teamMembers.length > 0) {
        for (const member of selectedWO.teamMembers) {
          const { data: teamMember } = await supabase
            .from('users')
            .select('user_id, first_name, last_name, email')
            .eq('user_id', member.user_id)
            .single();
          
          if (teamMember) {
            // Avoid duplicates
            if (!recipients.find(r => r.user_id === teamMember.user_id)) {
              recipients.push(teamMember);
            }
          }
        }
      }
      
      if (recipients.length === 0) {
        console.log('No recipients found for notifications');
        return;
      }

      console.log('Sending notifications to:', recipients.map(r => `${r.first_name} ${r.last_name}`));
      
      // Send notifications (email + push)
      const notificationType = (selectedWO.priority === 'P1' || selectedWO.priority === 'emergency') ? 
        'emergency_work_order' : 'work_order_assigned';
      
      const response = await apiFetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: notificationType,
          recipients,
          workOrder: {
            wo_id: selectedWO.wo_id,
            wo_number: selectedWO.wo_number,
            building: selectedWO.building,
            priority: selectedWO.priority,
            work_order_description: selectedWO.work_order_description
          }
        })
      });
      
      const result = await response.json();
      console.log('Notification result:', result);
      
      // Show summary if there were failures
      if (result.summary) {
        const { email, push } = result.summary;
        if (email.failed > 0 || push.failed > 0) {
          console.warn(`Notifications: Email ${email.sent}/${email.sent + email.failed}, Push ${push.sent}/${push.sent + push.failed}`);
        }
      }
      
    } catch (error) {
      console.error('Error sending notifications:', error);
      // Don't throw - notification failure shouldn't block assignment
    }
  };

  const handleUnassignFromField = async () => {
    if (!confirm('Remove this work order from field workers?\n\nThis will hide it from the mobile app.')) {
      return;
    }

    try {
      await unassignFromField(supabase, selectedWO.wo_id);
      alert('✅ Work order removed from field workers!');
      onClose();
      refreshWorkOrders();
    } catch (error) {
      alert('❌ Error unassigning from field: ' + error.message);
    }
  };

  const handleRemoveTeamMember = async (assignmentId) => {
    if (!confirm('Remove this team member?')) return;
    
    try {
      await removeTeamMember(supabase, assignmentId);
      alert('✅ Team member removed');
      const updatedMembers = selectedWO.teamMembers.filter(m => m.assignment_id !== assignmentId);
      setSelectedWO({ ...selectedWO, teamMembers: updatedMembers });
    } catch (error) {
      alert('Failed to remove team member: ' + error.message);
    }
  };

  // Handle deleting customer signature
  const handleDeleteSignature = async () => {
    if (!(await confirmAdminPassword('delete the signature'))) return;

    if (!confirm('Delete the customer signature?\n\nThis will remove:\n- Signature image\n- Customer name\n- Signature date\n- GPS location\n\nThis cannot be undone. Continue?')) {
      return;
    }

    try {
      const { error } = await supabase
        .from('work_orders')
        .update({
          customer_signature: null,
          customer_name: null,
          signature_date: null,
          signature_location: null
        })
        .eq('wo_id', selectedWO.wo_id);

      if (error) throw error;

      setSelectedWO({
        ...selectedWO,
        customer_signature: null,
        customer_name: null,
        signature_date: null,
        signature_location: null
      });
      refreshWorkOrders();
      alert('✅ Signature deleted successfully');
    } catch (error) {
      alert('Failed to delete signature: ' + error.message);
    }
  };

  const handleGenerateInvoice = async () => {
    if (!confirm('Generate invoice for this work order?\n\nThis will:\n- Create a draft invoice\n- Lock the work order\n- Send to invoicing for review\n\nContinue?')) {
      return;
    }

    setGeneratingInvoice(true);

    try {
      const response = await apiFetch('/api/invoices/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wo_id: selectedWO.wo_id })
      });

      const result = await response.json();

      if (result.success) {
        alert('✅ Invoice generated successfully!\n\nThe work order is now locked and ready for review in the Invoicing section.');
        onClose();
        refreshWorkOrders();
      } else {
        alert('❌ Error generating invoice:\n' + result.error);
      }
    } catch (error) {
      alert('❌ Failed to generate invoice');
    } finally {
      setGeneratingInvoice(false);
    }
  };

  // Format date/time helper
  const formatDateTime = (dateString) => {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  };

  // Get all available team members (lead tech + team members)
  const getAvailableWorkers = () => {
    const workers = [];
    
    // Add lead tech if exists
    if (selectedWO.lead_tech_id) {
      const leadTech = users.find(u => u.user_id === selectedWO.lead_tech_id);
      if (leadTech) {
        workers.push({ ...leadTech, role_label: 'Lead Tech' });
      }
    }
    
    // Add team members
    (selectedWO.teamMembers || []).forEach(member => {
      if (member.user) {
        workers.push({ 
          user_id: member.user_id, 
          first_name: member.user.first_name, 
          last_name: member.user.last_name,
          role_label: 'Team Member'
        });
      }
    });

    // Also add all techs/helpers from users list for flexibility
    users.filter(u => ['tech', 'helper', 'lead_tech'].includes(u.role)).forEach(user => {
      if (!workers.find(w => w.user_id === user.user_id)) {
        workers.push({ ...user, role_label: user.role.replace('_', ' ') });
      }
    });

    return workers;
  };

  // Download Completion Certificate
  // Download Completion Certificate - MATCHES MOBILE APP VERSION
  const downloadCompletionCertificate = () => {
    const completionDate = selectedWO.date_completed ? formatDateTime(selectedWO.date_completed) : formatDateTime(new Date().toISOString());
    const signatureDateTime = selectedWO.signature_date ? formatDateTime(selectedWO.signature_date) : 'N/A';
    
    // Parse GPS location if available
    let locationDisplay = '';
    if (selectedWO.signature_location) {
      const [lat, lng] = selectedWO.signature_location.split(',');
      locationDisplay = `${parseFloat(lat).toFixed(6)}, ${parseFloat(lng).toFixed(6)}`;
    }
    
    // Escape HTML in comments to prevent XSS
    const escapedComments = (selectedWO.comments || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    const escapedDescription = (selectedWO.work_order_description || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Work Order Completion Certificate - ${selectedWO.wo_number}</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { font-family: Arial, sans-serif; padding: 40px; background: white; color: #333; }
          .certificate { max-width: 800px; margin: 0 auto; border: 3px solid #1e40af; padding: 40px; background: white; }
          .header { text-align: center; border-bottom: 2px solid #1e40af; padding-bottom: 20px; margin-bottom: 30px; }
          .header h1 { color: #1e40af; font-size: 24px; margin-bottom: 10px; }
          .header .company { font-size: 18px; color: #666; }
          .badge { display: inline-block; background: #22c55e; color: white; padding: 8px 20px; border-radius: 20px; font-weight: bold; margin-top: 15px; }
          .section { margin-bottom: 25px; }
          .section-title { font-size: 14px; color: #1e40af; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; border-bottom: 2px solid #e5e7eb; padding-bottom: 5px; font-weight: bold; }
          .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }
          .info-item { padding: 10px; background: #f9fafb; border-radius: 6px; }
          .info-label { font-size: 11px; color: #666; text-transform: uppercase; margin-bottom: 4px; }
          .info-value { font-size: 14px; font-weight: 600; color: #333; }
          .description-box { background: #f9fafb; border-radius: 8px; padding: 15px; margin-top: 10px; }
          .description-text { font-size: 14px; line-height: 1.6; color: #333; }
          .comments-box { background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 15px; margin-top: 10px; max-height: 200px; overflow-y: auto; }
          .comments-text { font-size: 12px; line-height: 1.5; color: #333; white-space: pre-wrap; font-family: inherit; }
          .signature-section { margin-top: 30px; padding-top: 25px; border-top: 2px solid #1e40af; }
          .signature-grid { display: grid; grid-template-columns: auto 1fr; gap: 30px; align-items: start; }
          .signature-image { border: 2px solid #e5e7eb; padding: 10px; background: #f9fafb; border-radius: 8px; }
          .signature-image img { max-width: 250px; height: auto; display: block; }
          .signature-details { }
          .signature-item { margin-bottom: 12px; }
          .signature-label { font-size: 11px; color: #666; text-transform: uppercase; margin-bottom: 2px; }
          .signature-value { font-size: 14px; font-weight: 600; color: #333; }
          .location-link { color: #1e40af; text-decoration: none; }
          .location-link:hover { text-decoration: underline; }
          .verification { background: #f0fdf4; border: 1px solid #22c55e; border-radius: 8px; padding: 15px; margin-top: 20px; text-align: center; }
          .verification-text { color: #166534; font-weight: bold; font-size: 14px; }
          .footer { margin-top: 30px; text-align: center; color: #666; font-size: 11px; padding-top: 20px; border-top: 1px solid #e5e7eb; }
          @media print { 
            body { padding: 20px; } 
            .certificate { border: 2px solid #1e40af; } 
            .no-print { display: none; }
            .comments-box { max-height: none; }
          }
        </style>
      </head>
      <body>
        <div class="certificate">
          <div class="header">
            <h1>WORK ORDER COMPLETION CERTIFICATE</h1>
            <div class="company">EMF Contracting LLC</div>
            <div class="badge">✓ COMPLETED</div>
          </div>
          
          <!-- Work Order Info -->
          <div class="section">
            <div class="section-title">Work Order Information</div>
            <div class="info-grid">
              <div class="info-item">
                <div class="info-label">Work Order #</div>
                <div class="info-value">${selectedWO.wo_number}</div>
              </div>
              <div class="info-item">
                <div class="info-label">Building</div>
                <div class="info-value">${selectedWO.building || 'N/A'}</div>
              </div>
              <div class="info-item">
                <div class="info-label">Requestor</div>
                <div class="info-value">${selectedWO.requestor || 'N/A'}</div>
              </div>
              <div class="info-item">
                <div class="info-label">Date Completed</div>
                <div class="info-value">${completionDate}</div>
              </div>
            </div>
          </div>
          
          <!-- Job Description -->
          <div class="section">
            <div class="section-title">Job Description</div>
            <div class="description-box">
              <p class="description-text">${escapedDescription || 'No description provided'}</p>
            </div>
          </div>
          
          <!-- Comments/Notes -->
          ${selectedWO.comments ? `
          <div class="section">
            <div class="section-title">Work Notes & Comments</div>
            <div class="comments-box">
              <div class="comments-text">${escapedComments}</div>
            </div>
          </div>
          ` : ''}
          
          <!-- Signature Section -->
          ${selectedWO.customer_signature ? `
            <div class="signature-section">
              <div class="section-title">Customer Verification & Signature</div>
              <div class="signature-grid">
                <div class="signature-image">
                  <img src="${selectedWO.customer_signature}" alt="Customer Signature" />
                </div>
                <div class="signature-details">
                  <div class="signature-item">
                    <div class="signature-label">Signed By</div>
                    <div class="signature-value">${selectedWO.customer_name || 'N/A'}</div>
                  </div>
                  <div class="signature-item">
                    <div class="signature-label">Date & Time Signed</div>
                    <div class="signature-value">${signatureDateTime}</div>
                  </div>
                  ${locationDisplay ? `
                  <div class="signature-item">
                    <div class="signature-label">Location (GPS)</div>
                    <div class="signature-value">
                      <a href="https://www.google.com/maps?q=${selectedWO.signature_location}" target="_blank" class="location-link">
                        📍 ${locationDisplay}
                      </a>
                    </div>
                  </div>
                  ` : ''}
                </div>
              </div>
              <div class="verification">
                <span class="verification-text">✓ Work completed and verified by customer signature</span>
              </div>
            </div>
          ` : `
            <div class="section">
              <div class="section-title">Signature</div>
              <p style="color: #666; font-style: italic;">No customer signature on file</p>
            </div>
          `}
          
          <div class="footer">
            <p><strong>EMF Contracting LLC</strong></p>
            <p>Certificate Generated: ${new Date().toLocaleString()}</p>
          </div>
        </div>
        
        <div class="no-print" style="text-align: center; margin-top: 30px;">
          <button onclick="window.print()" style="background: #1e40af; color: white; padding: 15px 40px; border: none; border-radius: 8px; font-size: 16px; cursor: pointer; margin-right: 10px;">
            🖨️ Print Certificate
          </button>
          <button onclick="window.close()" style="background: #6b7280; color: white; padding: 15px 40px; border: none; border-radius: 8px; font-size: 16px; cursor: pointer;">
            Close
          </button>
        </div>
      </body>
      </html>
    `;

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Unable to open window. Please check popup settings.');
      return;
    }
    printWindow.document.write(htmlContent);
    printWindow.document.close();
  };

  // Calculate cost summary with daily hours
  const calculateCostSummaryWithDailyHours = () => {
    // Legacy hours from work_orders table
    const legacyRT = parseFloat(selectedWO.hours_regular) || 0;
    const legacyOT = parseFloat(selectedWO.hours_overtime) || 0;
    const legacyMiles = parseFloat(selectedWO.miles) || 0;

    // Legacy team hours
    let legacyTeamRT = 0, legacyTeamOT = 0, legacyTeamMiles = 0;
    (selectedWO.teamMembers || []).forEach(m => {
      legacyTeamRT += parseFloat(m.hours_regular) || 0;
      legacyTeamOT += parseFloat(m.hours_overtime) || 0;
      legacyTeamMiles += parseFloat(m.miles) || 0;
    });

    // Combined totals
    const totalRT = legacyRT + legacyTeamRT + dailyTotals.totalRT;
    const totalOT = legacyOT + legacyTeamOT + dailyTotals.totalOT;
    const totalMiles = legacyMiles + legacyTeamMiles + dailyTotals.totalMiles;

    // lib/billing — the one formula (admin hours per client policy).
    const c = calcBillable(selectedWO, { hours: { rt: totalRT, ot: totalOT, miles: totalMiles, techMaterial: dailyTotals.totalTechMaterial }, extras: extraCosts });
    const adminHours = c.adminHours;
    const laborCost = c.labor.total;
    const emfMaterialBase = c.materials.emf;
    const emfMaterialWithMarkup = emfMaterialBase * RATES.MARKUP;
    const techMaterialBase = c.materials.tech;
    const techMaterialWithMarkup = techMaterialBase * RATES.MARKUP;
    const totalMaterialBase = c.materials.base;
    const totalMaterialWithMarkup = c.materials.total;
    const equipmentBase = c.equipment.base;
    const equipmentWithMarkup = c.equipment.total;
    const trailerBase = c.trailer.base;
    const trailerWithMarkup = c.trailer.total;
    const rentalBase = c.rental.base;
    const rentalWithMarkup = c.rental.total;
    const mileageCost = c.mileage;
    const extrasCost = c.extras.costAll;
    const extrasBilled = c.extras.total;
    const grandTotal = c.total;
    const remaining = (selectedWO.nte || 0) - grandTotal;

    return {
      totalRT,
      totalOT,
      totalMiles,
      laborCost,
      adminHours,
      // EMF Material
      emfMaterialBase,
      emfMaterialWithMarkup,
      // Tech Material (from daily logs)
      techMaterialBase,
      techMaterialWithMarkup,
      // Total Material (EMF + Tech)
      totalMaterialBase,
      totalMaterialWithMarkup,
      // Keep old names for backward compatibility
      materialBase: totalMaterialBase,
      materialWithMarkup: totalMaterialWithMarkup,
      equipmentBase,
      equipmentWithMarkup,
      trailerBase,
      trailerWithMarkup,
      rentalBase,
      rentalWithMarkup,
      extrasCost,
      extrasBilled,
      mileageCost,
      grandTotal,
      remaining,
      isOverBudget: remaining < 0,
      hasLegacy: (legacyRT + legacyOT + legacyMiles + legacyTeamRT + legacyTeamOT + legacyTeamMiles) > 0,
      hasDaily: dailyTotals.totalRT + dailyTotals.totalOT + dailyTotals.totalMiles > 0,
      hasTechMaterial: techMaterialBase > 0
    };
  };

  const costSummary = calculateCostSummaryWithDailyHours();

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-2xl max-w-6xl w-full my-8 shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 bg-[#0d0d14] border-b border-[#2d2d44] p-4 md:p-6 flex flex-col md:flex-row justify-between items-start gap-3 md:gap-4 z-10 rounded-t-2xl">
          <div className="min-w-0">
            <h2 className="text-xl md:text-2xl font-bold break-all">{selectedWO.wo_number}</h2>
            <div className="flex gap-2 mt-2 flex-wrap">
              {(() => {
                const ct = getClientType(selectedWO);
                if (!ct) return null;
                const st = CLIENT_STYLES[ct];
                return (
                  <div
                    className="px-3 py-1 rounded-lg text-sm font-black tracking-wider inline-block"
                    style={{ backgroundColor: st.bgHex, color: st.textHex }}
                    title={ct + ' work order'}
                  >
                    {ct}
                  </div>
                );
              })()}
              {selectedWO.acknowledged && (
                <div className="bg-blue-600 text-white px-3 py-1 rounded-lg text-sm inline-block">
                  ✅ Acknowledged
                </div>
              )}
              {selectedWO.is_locked && (
                <div className="bg-red-900 text-red-200 px-3 py-1 rounded-lg text-sm inline-block">
                  🔒 Locked
                </div>
              )}
              {selectedWO.customer_signature && (
                <div className="bg-green-600 text-white px-3 py-1 rounded-lg text-sm inline-block">
                  ✍️ Signed
                </div>
              )}
              {(() => {
                const cfg = postingBadgeConfig(selectedWO.cbre_posting_status);
                if (!cfg) return null;
                const payout = computePostingPayoutDate(selectedWO);
                const tip = payout
                  ? `CBRE: ${cfg.label} · payout ~${payout.date.toLocaleDateString()} (${payout.daysRemaining}d)`
                  : `CBRE: ${cfg.label}`;
                return (
                  <div title={tip} className={`px-3 py-1 rounded-lg text-sm inline-block border ${cfg.badge}`}>
                    {cfg.emoji} {cfg.short}
                  </div>
                );
              })()}
              <CbreConfirmations workOrder={selectedWO} supabase={supabase} />
            </div>
          </div>
          <div className="flex gap-2 flex-wrap w-full md:w-auto justify-start md:justify-end">
            <button
              onClick={() => exportSingleWOCostDetail(supabase, selectedWO)}
              className="bg-purple-600 hover:bg-purple-700 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
              title="Download cost detail CSV for this work order"
            >
              💰 Cost CSV
            </button>
            <button
              onClick={() => setShowActivityLog(true)}
              className="bg-indigo-600 hover:bg-indigo-700 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
              title="Export activity log (check-ins, status changes, submissions, etc)"
            >
              📜 Activity Log
            </button>
            <button
              onClick={() => setShowCbreModal(true)}
              className="bg-sky-600 hover:bg-sky-700 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
              title="Queue a CBRE Vendor App action for this work order"
            >
              📤 Send to CBRE
            </button>
            <button
              onClick={() => setShowMsgTech(true)}
              className="bg-teal-600 hover:bg-teal-700 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
              title="Message the crew assigned to this work order"
            >
              ✉️ Message Crew
            </button>
            {isDisputeActive(selectedWO) ? (
              <a
                href="/dashboard?view=ups-escalation"
                className="bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/40 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
                title={`${DISPUTE_STATUS[selectedWO.dispute_status]?.label} — this work order is being worked in the Escalations tab and is out of the normal flow`}
              >
                ⚠️ {DISPUTE_STATUS[selectedWO.dispute_status]?.short || 'Escalated'}
              </a>
            ) : (
              <button
                onClick={() => setShowDisputeModal(true)}
                className="bg-amber-700 hover:bg-amber-600 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
                title="Move this work order to the Escalations tab — it leaves the dashboard, CBRE Data Entry and Invoicing until the problem is settled"
              >
                ⚠️ Escalate
              </button>
            )}
            <button
              onClick={downloadCompletionCertificate}
              className="bg-green-600 hover:bg-green-700 px-3 md:px-4 py-2 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap"
            >
              📄 Completion Cert
            </button>
            <button
              onClick={onClose}
              className="text-slate-500 hover:text-slate-200 text-3xl leading-none w-9 h-9 flex items-center justify-center rounded-lg hover:bg-[#2d2d44] transition ml-auto md:ml-0"
            >
              ×
            </button>
          </div>
        </div>

        {/* ── Tabs (admin only gets Profitability tab) ── */}
        <div className="flex border-b border-[#2d2d44] px-6 bg-[#0a0a0f]">
          <button
            onClick={() => setActiveTab('details')}
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition -mb-px ${
              activeTab === 'details'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-300'
            }`}>
            📋 Details
          </button>
          {isAdmin && (
            <button
              onClick={() => setActiveTab('profitability')}
              className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition -mb-px ${
                activeTab === 'profitability'
                  ? 'border-emerald-500 text-emerald-400'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
              }`}>
              💰 Profitability
            </button>
          )}
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 max-h-[calc(100vh-240px)] overflow-y-auto bg-[#0a0a0f] rounded-b-2xl">

          {/* ── Profitability Tab ── */}
          {activeTab === 'profitability' && isAdmin && (
            <ProfitabilityTab
              workOrder={selectedWO}
              dailyHoursLog={dailyHoursLog}
              dailyTotals={dailyTotals}
              extraCosts={extraCosts}
            />
          )}

          {/* ── Details Tab ── */}
          {activeTab !== 'profitability' && (<>
          {/* The technician stopped the clock in the field app. Shown before
              everything else because it explains why nothing is happening on
              this job — the single question the office asks about a stalled
              work order. */}
          {openPause && (() => {
            const meta = PAUSE_REASONS[openPause.reason] || PAUSE_REASONS.other;
            const since = openPause.started_at ? new Date(openPause.started_at) : null;
            const days = since && !isNaN(since) ? Math.floor((Date.now() - since.getTime()) / 86400000) : null;
            return (
              <div className="rounded-lg border px-3 py-2 text-sm bg-amber-500/10 border-amber-500/30 text-amber-100">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{meta.emoji} Clock paused — {meta.label}</span>
                  {since && !isNaN(since) && (
                    <span className="text-amber-200/70 text-xs">
                      since {since.toLocaleDateString('en-US')}{days != null ? ` · ${days} day${days === 1 ? '' : 's'}` : ''}
                    </span>
                  )}
                  {openPause.who && <span className="text-amber-200/70 text-xs">· set by {openPause.who}</span>}
                  {openPause.source === 'tech' && <span className="text-amber-200/70 text-xs">· from the field app</span>}
                  <button
                    onClick={endPause}
                    disabled={endingPause}
                    className="ml-auto text-xs font-semibold px-2 py-1 rounded border border-amber-400/50 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    {endingPause ? 'Ending…' : '▶ End pause'}
                  </button>
                </div>
                {openPause.note && (
                  <p className="text-amber-200/90 text-xs mt-1 whitespace-pre-wrap">&ldquo;{openPause.note}&rdquo;</p>
                )}
                <p className="text-amber-200/50 text-[11px] mt-1">
                  This time does not count against the completion target. It is also what the hold reporter
                  sends CBRE as a target-date extension, so the work order does not age out while it waits.
                  {openPause.orphan && ' (No open pause record — the work order carries the flag on its own.)'}
                </p>
              </div>
            );
          })()}

          {/* Sub work order link — visible from both ends */}
          {subLink && (
            <div className={`rounded-lg border px-3 py-2 text-sm flex flex-wrap items-center gap-2 ${
              subLink.role === 'sub'
                ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-200'
                : 'bg-sky-500/10 border-sky-500/30 text-sky-200'}`}>
              {subLink.role === 'sub' ? (
                <>
                  <span className="font-semibold">🔗 Replaced by sub work order</span>
                  <span className="font-mono text-slate-100">{subLink.wo.wo_number}</span>
                  {subLink.wo.wo_id
                    ? <span className="text-slate-400 text-xs">· {subLink.wo.status}{subLink.wo.cbre_status ? ` / ${String(subLink.wo.cbre_status).replace(/_/g, ' ')}` : ''}</span>
                    : <span className="text-amber-400 text-xs">· not in FSM yet</span>}
                  <span className="text-slate-500 text-xs ml-auto">Hours, costs and the invoice live on the sub.</span>
                </>
              ) : (
                <>
                  <span className="font-semibold">↩ Sub work order for</span>
                  <span className="font-mono text-slate-100">{subLink.wo.wo_number}</span>
                  <span className="text-slate-400 text-xs">· {subLink.wo.building || ''}</span>
                  <span className="text-slate-500 text-xs ml-auto">Bill this one — the original is closed at CBRE.</span>
                </>
              )}
            </div>
          )}
          {/* Client type marker + admin-hours override (CBRE/UPS differentiation) */}
          <ClientBillingStrip
            wo={selectedWO}
            supabase={supabase}
            canEdit={isAdmin}
            onUpdated={(fields) => {
              setSelectedWO(prev => ({ ...prev, ...fields }));
              refreshWorkOrders();
            }}
          />
          {/* Basic Info */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Work Order #</label>
              <input
                type="text"
                value={selectedWO.wo_number}
                onChange={(e) => setSelectedWO({ ...selectedWO, wo_number: e.target.value })}
                onBlur={() => handleUpdateField('wo_number', selectedWO.wo_number)}
                className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
                disabled={lockField('wo_number')}
                title={whyBlocked('wo_number', currentUser, selectedWO)}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Date & Time Entered</label>
              <input
                type="date"
                value={selectedWO.date_entered ? String(selectedWO.date_entered).slice(0, 10) : ''}
                onChange={(e) => setSelectedWO({ ...selectedWO, date_entered: e.target.value || null })}
                onBlur={() => handleUpdateField('date_entered', selectedWO.date_entered)}
                className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
                disabled={lockField('date_entered')}
                title={whyBlocked('date_entered', currentUser, selectedWO)}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Building</label>
            <input
              type="text"
              value={selectedWO.building}
              onChange={(e) => setSelectedWO({ ...selectedWO, building: e.target.value })}
              onBlur={() => handleUpdateField('building', selectedWO.building)}
              className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
              disabled={lockField('building')}
              title={whyBlocked('building', currentUser, selectedWO)}
            />
          </div>

          <div>
            <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Description</label>
            <textarea
              value={selectedWO.work_order_description}
              onChange={(e) => setSelectedWO({ ...selectedWO, work_order_description: e.target.value })}
              onBlur={() => handleUpdateField('work_order_description', selectedWO.work_order_description)}
              className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
              rows="3"
              disabled={lockField('work_order_description')}
              title={whyBlocked('work_order_description', currentUser, selectedWO)}
            />
          </div>

          <div>
            <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Requestor</label>
            <input
              type="text"
              value={selectedWO.requestor || ''}
              onChange={(e) => setSelectedWO({ ...selectedWO, requestor: e.target.value })}
              onBlur={() => handleUpdateField('requestor', selectedWO.requestor)}
              className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
              disabled={lockField('requestor')}
              title={whyBlocked('requestor', currentUser, selectedWO)}
            />
          </div>

          {/* Status, Priority, Lead Tech */}
          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Work Status</label>
              <select
                value={selectedWO.status}
                onChange={(e) => handleUpdateStatus(e.target.value)}
                disabled={lockField('status')}
                className={`w-full px-4 py-2 rounded-lg font-semibold ${
                  selectedWO.status === 'missing_data' ? 'bg-red-600 text-white animate-pulse'
                    : getStatusColor(selectedWO.status)
                } ${
                  lockField('status') ? 'opacity-90 cursor-not-allowed' : ''
                }`}
              >
                <option value="pending" className="bg-[#0d0d14] text-slate-200">Pending</option>
                <option value="assigned" className="bg-[#0d0d14] text-slate-200">Assigned</option>
                <option value="in_progress" className="bg-[#0d0d14] text-slate-200">In Progress</option>
                <option value="return_trip" className="bg-[#0d0d14] text-slate-200">Return Trip</option>
                <option value="tech_review" className="bg-[#0d0d14] text-slate-200">🔍 Tech Review (returned from invoicing)</option>
                <option value="completed" className="bg-[#0d0d14] text-slate-200">Completed</option>
                <option value="rejected" className="bg-[#0d0d14] text-slate-200">❌ Rejected</option>
                {selectedWO.status === 'missing_data' && (
                  <option value="missing_data" className="bg-[#0d0d14] text-slate-200">🚩 Missing Data</option>
                )}
                {selectedWO.status !== 'missing_data' && (
                  <option value="missing_data" className="bg-[#0d0d14] text-slate-200">🚩 Flag as Missing Data...</option>
                )}
                {/* Update Required is a soft flag (does not become the status) — always show the flag action */}
                <option value="update_required" className="bg-[#0d0d14] text-slate-200">🔵 Flag for Status Update...</option>
              </select>
              {selectedWO.status === 'missing_data' && (
                <p className="text-xs text-red-400 mt-1">
                  Locked — use the banner below to edit or resolve.
                </p>
              )}
              {selectedWO.update_required_flagged_at && selectedWO.status !== 'missing_data' && (
                <p className="text-xs text-blue-400 mt-1">
                  🔵 Status-update flag active (reminder only) — you can still change status.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Priority</label>
              <select
                value={selectedWO.priority}
                onChange={(e) => handleUpdateField('priority', e.target.value)}
                className={`w-full px-4 py-2 rounded-lg font-semibold ${getPriorityColor(selectedWO.priority)}`}
              >
                <option value="P1">🚨 P1 · Emergency</option>
                <option value="P2">⚡ P2 · Urgent</option>
                <option value="P3">🔥 P3 · Urgent - Non-Emergency</option>
                <option value="P4">📢 P4 · Non-Urgent</option>
                <option value="P5">🛠️ P5 · Handyman</option>
                <option value="P6">🔧 P6 · Tech/Vendor</option>
                <option value="P7">⏸ P7 · SLA Extended</option>
                <option value="P10">🗓️ P10 · PM</option>
                <option value="P11">✅ P11 · PM Compliance</option>
                <option value="P23">📣 P23 · Complaints</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Lead Tech</label>
              <select
                value={selectedWO.lead_tech_id || ''}
                onChange={(e) => handleUpdateField('lead_tech_id', e.target.value || null)}
                className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition"
              >
                <option value="">Unassigned</option>
                {users.filter(u => u.role === 'lead_tech' || u.role === 'admin').map(user => (
                  <option key={user.user_id} value={user.user_id}>
                    {user.first_name} {user.last_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Escalation flag — independent overlay, never overwrites CBRE Status */}
          <div className={`rounded-xl p-4 border ${selectedWO.escalation ? 'bg-red-500/10 border-red-500/40' : 'bg-[#0d0d14] border-[#2d2d44]'}`}>
            <div className="flex justify-between items-center">
              <div>
                <label className={`block text-sm font-semibold mb-1 ${selectedWO.escalation ? 'text-red-300' : 'text-slate-300'}`}>🚨 Escalation</label>
                <p className="text-xs text-slate-400">Priority flag — independent of CBRE Status</p>
              </div>
              <button
                type="button"
                onClick={handleToggleEscalation}
                className={`px-4 py-2 rounded-lg font-semibold transition ${selectedWO.escalation ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-[#2d2d44] text-slate-300 hover:bg-[#3a3a55]'}`}
              >
                {selectedWO.escalation ? 'Escalated — clear' : 'Mark escalated'}
              </button>
            </div>
            {selectedWO.escalation && (
              <div className="mt-3 bg-red-500/10 border border-red-500/30 rounded-lg p-2 text-sm text-red-300 animate-pulse">
                🚨 ESCALATION - This ticket requires immediate attention!
              </div>
            )}
            {selectedWO.escalation && selectedWO.escalation_updated_at && (
              <div className="mt-2 text-xs text-slate-500">
                Escalated: {new Date(selectedWO.escalation_updated_at).toLocaleString()}
              </div>
            )}
          </div>

          {/* CBRE Status - Synced from Gmail Labels */}
          <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
            <div className="flex justify-between items-center">
              <div>
                <label className="block text-sm text-slate-300 font-semibold mb-1">📧 CBRE Status</label>
                <p className="text-xs text-slate-400">Status from Gmail labels (auto-synced or manual)</p>
              </div>
              <select
                value={selectedWO.cbre_status || ''}
                onChange={(e) => handleCBREStatusChange(e.target.value)}
                className={`px-4 py-2 rounded-lg font-semibold ${
                  selectedWO.cbre_status === 'quote_rejected' ? 'bg-red-700 text-white' :
                  selectedWO.cbre_status === 'invoice_rejected' ? 'bg-red-800 text-white' :
                  selectedWO.cbre_status === 'cancelled' ? 'bg-[#2d2d44] text-white' :
                  selectedWO.cbre_status === 'pending_quote' ? 'bg-orange-600 text-white' :
                  selectedWO.cbre_status === 'quote_submitted' ? 'bg-blue-600 text-white' :
                  selectedWO.cbre_status === 'quote_approved' ? 'bg-green-600 text-white' :
                  selectedWO.cbre_status === 'reassigned' ? 'bg-purple-600 text-white' :
                  'bg-[#2d2d44] text-white'
                }`}
              >
                <option value="">— No CBRE Status —</option>
                <option value="pending_quote">📋 Pending Quote</option>
                <option value="quote_submitted">📤 Quote Submitted</option>
                <option value="quote_approved">✅ Quote Approved</option>
                <option value="quote_rejected">❌ Quote Rejected</option>
                <option value="reassigned">🔄 Reassigned</option>
                <option value="invoice_rejected">❌ Invoice Rejected</option>
                <option value="cancelled">🚫 Cancelled</option>
              </select>
            </div>
            {selectedWO.cbre_status === 'quote_rejected' && (
              <div className="mt-3 bg-red-500/10 border border-red-500/30 rounded-lg p-2 text-sm text-red-300">
                ❌ Quote was rejected by CBRE. Review and resubmit if needed.
              </div>
            )}
            {selectedWO.cbre_status === 'pending_quote' && (
              <div className="mt-3 bg-orange-500/10 border border-orange-500/30 rounded-lg p-2 text-sm text-orange-300">
                📋 This ticket requires a CBRE quote submission.
              </div>
            )}
            {selectedWO.cbre_status === 'invoice_rejected' && (
              <div className="mt-3 bg-red-500/10 border border-red-500/30 rounded-lg p-2 text-sm text-red-300">
                ❌ Invoice was rejected by CBRE. Review the invoice and resubmit.
              </div>
            )}
            {selectedWO.cbre_status === 'cancelled' && (
              <div className="mt-3 bg-[#1e1e2e]/50 rounded p-2 text-sm text-slate-200">
                🚫 This work order has been cancelled by CBRE.
              </div>
            )}
            {selectedWO.cbre_status_updated_at && (
              <div className="mt-2 text-xs text-slate-500">
                Last updated: {new Date(selectedWO.cbre_status_updated_at).toLocaleString()}
              </div>
            )}
          </div>

          {/* CBRE Open List (read-only) — the dispatch lifecycle from the CBRE
              open-orders export. A third, separate thing: `status` is where our
              crew is, `cbre_status` is where the quote conversation stands, the
              posting block below is how far CBRE is through paying, and this is
              simply what CBRE's own open list said the last time we imported it.
              Only QUA is carried into cbre_status; the rest is shown, never
              interpreted. An old "last seen" here on a work order we still have
              open is the aging warning. */}
          {(() => {
            const cfg = gridBadgeConfig(selectedWO.cbre_grid_status);
            if (!cfg) return null;
            const days = daysSinceGridSeen(selectedWO.cbre_grid_seen_at);
            const past = selectedWO.cbre_past_target_days;
            const stale = days != null && days > 30;
            return (
              <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
                <div className="flex justify-between items-start gap-3 flex-wrap">
                  <div>
                    <label className="block text-sm text-slate-300 font-semibold mb-1">📋 CBRE Open List</label>
                    <p className="text-xs text-slate-400">
                      What CBRE&apos;s own list of open work orders said — from the grid export, not from us
                    </p>
                  </div>
                  <div title={cfg.label} className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${cfg.badge}`}>
                    {cfg.emoji} {cfg.short}
                  </div>
                </div>
                {/* The whole dispatch chain, so the stages already passed are
                    visible instead of only the one CBRE currently reports. */}
                <StatusTrack track="dispatch" wo={selectedWO} size="full" className="mt-3" />
                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs">
                  {days != null && (
                    <span className={stale ? 'text-amber-400' : 'text-slate-500'}>
                      {days === 0 ? 'listed there today' : `last listed there ${days} day${days === 1 ? '' : 's'} ago`}
                    </span>
                  )}
                  {past != null && (
                    <span className={past > 60 ? 'text-red-400' : past > 0 ? 'text-amber-400' : 'text-slate-500'}>
                      {past > 0 ? `${past} days past CBRE target` : `${-past} days before target`}
                    </span>
                  )}
                </div>
                {stale && !selectedWO.acknowledged && !selectedWO.is_locked && (
                  <div className="mt-2 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded px-2 py-1">
                    Still open here, but CBRE has not listed it as open for {days} days. CBRE closes at 60 — worth checking the portal before it ages out.
                  </div>
                )}
              </div>
            );
          })()}

          {/* CBRE Posting Status (read-only) — separate track from active cbre_status.
              Populated by the weekly CBRE Sync sheet upload. Shows the CBRE-side
              processing chain (CPW → CIS → CIR → CA1 → CA2 → CMP) for a completed WO. */}
          {(() => {
            const cfg = postingBadgeConfig(selectedWO.cbre_posting_status);
            if (!cfg) return null;
            const payout = computePostingPayoutDate(selectedWO);

            return (
              <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <label className="block text-sm text-slate-300 font-semibold mb-1">🏢 CBRE Posting Status</label>
                    <p className="text-xs text-slate-400">CBRE-side processing after completion (from weekly sync) — separate from the status above</p>
                  </div>
                  <div title={cfg.label} className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${cfg.badge}`}>
                    {cfg.emoji} {cfg.short}
                  </div>
                </div>

                {/* Same chain component as the open list above and the invoice
                    panel, so one shape means one thing everywhere. */}
                <StatusTrack track="posting" wo={selectedWO} size="full" className="mb-2" />

                {/* CMP payout countdown */}
                {payout && (
                  <div className="mt-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3">
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-emerald-300 font-semibold">✅ Posted — payment expected</span>
                      <span className="text-emerald-400 font-mono font-bold">{payout.date.toLocaleDateString()}</span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {payout.daysRemaining > 0
                        ? `~${payout.daysRemaining} day${payout.daysRemaining !== 1 ? 's' : ''} remaining (75 days from posting)`
                        : `Payout date reached (${Math.abs(payout.daysRemaining)} day${Math.abs(payout.daysRemaining) !== 1 ? 's' : ''} ago)`}
                      {selectedWO.cmp_date && <> · CMP date: {fmtDate(selectedWO.cmp_date)}</>}
                    </div>
                  </div>
                )}

                {selectedWO.cbre_posting_updated_at && (
                  <div className="mt-2 text-xs text-slate-500">
                    Last posting sync: {new Date(selectedWO.cbre_posting_updated_at).toLocaleString()}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Missing Data Banner */}
          {selectedWO.status === 'missing_data' && (
            <div className="bg-red-500/10 border-2 border-red-500/60 rounded-xl p-4 animate-pulse-slow"
                 style={{ animation: 'pulse 2.5s cubic-bezier(0.4, 0, 0.6, 1) infinite' }}>
              <div className="flex justify-between items-start mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-2xl">🚩</span>
                  <div>
                    <h3 className="font-bold text-lg text-red-300">Missing Data Flag Active</h3>
                    {selectedWO.missing_data_flagged_at && (
                      <p className="text-xs text-red-400/80">
                        Flagged {new Date(selectedWO.missing_data_flagged_at).toLocaleString()}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setMissingDataModalMode('edit');
                      setShowMissingDataModal(true);
                    }}
                    disabled={resolvingMissingData}
                    className="bg-yellow-600 hover:bg-yellow-700 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50"
                  >
                    ✏️ Edit
                  </button>
                  <button
                    onClick={handleResolveMissingData}
                    disabled={resolvingMissingData}
                    className="bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 rounded text-xs font-bold text-white disabled:opacity-50"
                  >
                    {resolvingMissingData ? '⏳ Resolving...' : '✅ Resolve'}
                  </button>
                </div>
              </div>

              {Array.isArray(selectedWO.missing_data_items) && selectedWO.missing_data_items.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {selectedWO.missing_data_items.map(item => {
                    const labelMap = {
                      photos: '📷 Photos',
                      writeup: '✍️ Write-up',
                      daily_hours: '⏱️ Daily Hours',
                      material_costs: '💲 Material costs',
                      signature: '✒️ Signature',
                      checkin_checkout: '🚪 Check-in/out',
                      other: '❓ Other'
                    };
                    return (
                      <span
                        key={item}
                        className="bg-red-500/20 border border-red-500/40 text-red-200 px-2 py-0.5 rounded text-xs font-semibold"
                      >
                        {labelMap[item] || item}
                      </span>
                    );
                  })}
                </div>
              )}

              {selectedWO.missing_data_comment && (
                <div className="bg-[#0a0a0f] border border-red-500/30 rounded-lg p-3 text-sm text-slate-200 whitespace-pre-wrap">
                  {selectedWO.missing_data_comment}
                </div>
              )}

              <div className="flex justify-between items-center mt-3 text-xs text-slate-400">
                <span>
                  Will be restored to: <span className="font-semibold text-slate-300">{selectedWO.previous_status || 'in_progress'}</span>
                </span>
                {selectedWO.missing_data_snoozed_until && new Date(selectedWO.missing_data_snoozed_until) > new Date() && (
                  <span className="text-amber-400">
                    💤 Tech snoozed until {new Date(selectedWO.missing_data_snoozed_until).toLocaleTimeString()}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Update Required Banner (blue) — SOFT flag, detected via flagged_at (not status) */}
          {selectedWO.update_required_flagged_at && (
            <div className="bg-blue-500/10 border-2 border-blue-500/60 rounded-xl p-4"
                 style={{ animation: 'pulse 2.5s cubic-bezier(0.4, 0, 0.6, 1) infinite' }}>
              <div className="flex justify-between items-start mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-2xl">🔵</span>
                  <div>
                    <h3 className="font-bold text-lg text-blue-300">Status Update Flag Active</h3>
                    {selectedWO.update_required_flagged_at && (
                      <p className="text-xs text-blue-400/80">
                        Flagged {new Date(selectedWO.update_required_flagged_at).toLocaleString()}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setUpdateRequiredModalMode('edit');
                      setShowUpdateRequiredModal(true);
                    }}
                    disabled={resolvingUpdateRequired}
                    className="bg-yellow-600 hover:bg-yellow-700 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50"
                  >
                    ✏️ Edit
                  </button>
                  <button
                    onClick={handleResolveUpdateRequired}
                    disabled={resolvingUpdateRequired}
                    className="bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 rounded text-xs font-bold text-white disabled:opacity-50"
                  >
                    {resolvingUpdateRequired ? '⏳ Resolving...' : '✅ Resolve'}
                  </button>
                </div>
              </div>

              {Array.isArray(selectedWO.update_required_items) && selectedWO.update_required_items.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {selectedWO.update_required_items.map(item => {
                    const labelMap = {
                      nte_status: '📞 NTE Status',
                      material_delivery: '📦 Material Delivery',
                      quote_status: '💰 Quote Status',
                      other: '❓ Other'
                    };
                    return (
                      <span
                        key={item}
                        className="bg-blue-500/20 border border-blue-500/40 text-blue-200 px-2 py-0.5 rounded text-xs font-semibold"
                      >
                        {labelMap[item] || item}
                      </span>
                    );
                  })}
                </div>
              )}

              {selectedWO.update_required_comment && (
                <div className="bg-[#0a0a0f] border border-blue-500/30 rounded-lg p-3 text-sm text-slate-200 whitespace-pre-wrap">
                  {selectedWO.update_required_comment}
                </div>
              )}

              <div className="flex justify-between items-center mt-3 text-xs text-slate-400">
                <div className="flex gap-3 flex-wrap">
                  {selectedWO.update_required_tech_marked_done_at && (
                    <span className="text-emerald-400">
                      ✅ Tech followed up {new Date(selectedWO.update_required_tech_marked_done_at).toLocaleString()}
                    </span>
                  )}
                  {selectedWO.update_required_snoozed_until && new Date(selectedWO.update_required_snoozed_until) > new Date() && (
                    <span className="text-amber-400">
                      💤 Tech snoozed until {new Date(selectedWO.update_required_snoozed_until).toLocaleTimeString()}
                    </span>
                  )}
                </div>
                <span className="text-slate-500 italic">Reminder only — does not block work</span>
              </div>
            </div>
          )}

          {/* Customer Signature Section */}
          {selectedWO.customer_signature && (
            <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4">
              <div className="flex justify-between items-center mb-3">
                <h3 className="font-bold text-lg text-emerald-300">✍️ Customer Signature</h3>
                <button
                  onClick={handleDeleteSignature}
                  className="bg-red-600 hover:bg-red-700 px-3 py-1 rounded text-sm font-semibold"
                  title="Delete Signature (Admin Only)"
                >
                  🗑️ Delete Signature
                </button>
              </div>
              <div className="flex gap-4 items-start">
                <div className="bg-white/95 rounded-xl p-3 flex-shrink-0 shadow-lg">
                  <img 
                    src={selectedWO.customer_signature} 
                    alt="Customer Signature" 
                    className="max-w-[250px] h-auto"
                  />
                </div>
                <div className="space-y-2">
                  <div>
                    <span className="text-slate-400 text-sm">Signed By:</span>
                    <p className="font-semibold text-white">{selectedWO.customer_name || 'N/A'}</p>
                  </div>
                  <div>
                    <span className="text-slate-400 text-sm">Signed On:</span>
                    <p className="font-semibold text-white">{formatDateTime(selectedWO.signature_date)}</p>
                  </div>
                  {selectedWO.signature_location && (
                    <div>
                      <span className="text-slate-400 text-sm">Location (GPS):</span>
                      <p className="font-semibold text-white">
                        <a 
                          href={`https://www.google.com/maps?q=${selectedWO.signature_location}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:text-blue-300 underline"
                        >
                          📍 View on Map
                        </a>
                      </p>
                    </div>
                  )}
                  <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-2 mt-2">
                    <p className="text-emerald-200 text-sm">✓ Work verified and signed by customer</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Tech Submissions Status (photos / receipts / PMI write-ups) */}
          <SubmissionStatusSection
            workOrder={selectedWO}
            currentUser={currentUser}
            onUpdated={reloadSelectedWO}
          />

          {/* Flags for Review — admin/office only */}
          <FlagsSection
            workOrder={selectedWO}
            currentUser={currentUser}
          />

          {/* Daily Hours Log Section - EDITABLE - Compact */}
          <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-3 md:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <h3 className="font-bold text-sm text-slate-200">📅 Daily Hours Log <span className="text-xs text-slate-400 font-normal hidden md:inline">(Admin Editable)</span></h3>
              <div className="flex items-center gap-2">
                <span className="text-xs text-emerald-400 font-bold">{dailyTotals.totalRT.toFixed(1)} RT</span>
                <span className="text-slate-500">|</span>
                <span className="text-xs text-orange-400 font-bold">{dailyTotals.totalOT.toFixed(1)} OT</span>
                <button
                  onClick={() => setShowAddHoursForm(!showAddHoursForm)}
                  className="bg-green-600 hover:bg-green-700 px-2 py-0.5 rounded text-xs font-semibold"
                >
                  + Add
                </button>
              </div>
            </div>

            {/* Add New Hours Form */}
            {showAddHoursForm && (
              <div className="bg-[#0a0a0f] border border-[#2d2d44] rounded-xl p-4 mb-4">
                <h4 className="font-semibold mb-3 text-yellow-400">➕ Add New Hours Entry</h4>
                <div className="grid grid-cols-2 gap-3 mb-3">
                  <div>
                    <label className="text-xs text-slate-400">Team Member</label>
                    <select
                      value={newHoursEntry.user_id}
                      onChange={(e) => setNewHoursEntry({ ...newHoursEntry, user_id: e.target.value })}
                      className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                    >
                      <option value="">Select Worker...</option>
                      {getAvailableWorkers().map(worker => (
                        <option key={worker.user_id} value={worker.user_id}>
                          {worker.first_name} {worker.last_name} ({worker.role_label})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-slate-400">Work Date</label>
                    <input
                      type="date"
                      value={newHoursEntry.work_date}
                      onChange={(e) => setNewHoursEntry({ ...newHoursEntry, work_date: e.target.value })}
                      className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3 mb-3">
                  <div>
                    <label className="text-xs text-slate-400">RT Hours</label>
                    <input
                      type="number"
                      step="0.5"
                      value={newHoursEntry.hours_regular}
                      onChange={(e) => setNewHoursEntry({ ...newHoursEntry, hours_regular: e.target.value })}
                      className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400">OT Hours</label>
                    <input
                      type="number"
                      step="0.5"
                      value={newHoursEntry.hours_overtime}
                      onChange={(e) => setNewHoursEntry({ ...newHoursEntry, hours_overtime: e.target.value })}
                      className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400">Miles</label>
                    <input
                      type="number"
                      step="0.1"
                      value={newHoursEntry.miles}
                      onChange={(e) => setNewHoursEntry({ ...newHoursEntry, miles: e.target.value })}
                      className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                      placeholder="0"
                    />
                  </div>
                </div>
                <div className="mb-3">
                  <label className="text-xs text-slate-400">Notes (optional)</label>
                  <input
                    type="text"
                    value={newHoursEntry.notes}
                    onChange={(e) => setNewHoursEntry({ ...newHoursEntry, notes: e.target.value })}
                    className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-3 py-2 rounded-lg mt-1 focus:outline-none focus:border-blue-500/60"
                    placeholder="Add notes..."
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={handleAddHoursEntry}
                    disabled={savingHours}
                    className="bg-green-600 hover:bg-green-700 px-4 py-2 rounded font-semibold disabled:bg-[#3d3d5c]"
                  >
                    {savingHours ? 'Saving...' : '✓ Add Entry'}
                  </button>
                  <button
                    onClick={() => setShowAddHoursForm(false)}
                    className="bg-[#3d3d5c] hover:bg-[#2d2d44] px-4 py-2 rounded font-semibold"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {loadingHours ? (
              <div className="text-center py-4 text-slate-600 text-xs">Loading...</div>
            ) : dailyHoursLog.length === 0 ? (
              <div className="text-center py-4 text-slate-600 text-xs">
                No hours logged yet
              </div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {dailyHoursLog.map((entry) => {
                  // FIXED: Use log_id as the unique identifier
                  const entryId = entry.log_id || entry.id;
                  
                  return (
                    <div key={entryId} className="bg-[#1e1e2e] border border-[#2d2d44] rounded-lg p-3">
                      <div className="flex justify-between items-start mb-2">
                        <div>
                          <span className="font-semibold text-white">
                            {entry.user?.first_name} {entry.user?.last_name}
                          </span>
                          <span className="text-slate-400 text-sm ml-2">
                            {/* FIXED: Use parseLocalDate to prevent timezone shift */}
                            {parseLocalDate(entry.work_date).toLocaleDateString('en-US', { 
                              weekday: 'short', 
                              month: 'short', 
                              day: 'numeric' 
                            })}
                          </span>
                          {entry.notes?.includes('[MIGRATED]') && (
                            <span className="text-yellow-400 text-xs ml-2">📋 Migrated</span>
                          )}
                          {entry.notes?.includes('[Added by Admin]') && (
                            <span className="text-blue-400 text-xs ml-2">👤 Admin Added</span>
                          )}
                          {(parseFloat(entry.tech_material_cost) || 0) > 0 &&
                            (parseFloat(entry.hours_regular) || 0) === 0 &&
                            (parseFloat(entry.hours_overtime) || 0) === 0 && (
                            <span className="text-emerald-400 text-xs ml-2">🧰 Material entry — no labor</span>
                          )}
                        </div>
                        <button
                          onClick={() => handleDeleteDailyHours(entryId)}
                          disabled={savingHours}
                          className="text-red-400 hover:text-red-300 text-sm"
                        >
                          🗑️
                        </button>
                      </div>
                      
                      {/* Editable Fields - FIXED: Each entry uses its own log_id for state */}
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <label className="text-xs text-slate-400">RT Hours</label>
                          <input
                            type="number"
                            step="0.5"
                            value={getHoursFieldValue(entryId, 'hours_regular', entry.hours_regular || 0)}
                            onChange={(e) => handleHoursFieldChange(entryId, 'hours_regular', e.target.value)}
                            onBlur={(e) => handleUpdateDailyHours(entryId, 'hours_regular', parseFloat(e.target.value) || 0)}
                            disabled={savingHours}
                            className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-2 py-1 rounded-lg mt-1 text-sm focus:outline-none focus:border-blue-500/60"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-slate-400">OT Hours</label>
                          <input
                            type="number"
                            step="0.5"
                            value={getHoursFieldValue(entryId, 'hours_overtime', entry.hours_overtime || 0)}
                            onChange={(e) => handleHoursFieldChange(entryId, 'hours_overtime', e.target.value)}
                            onBlur={(e) => handleUpdateDailyHours(entryId, 'hours_overtime', parseFloat(e.target.value) || 0)}
                            disabled={savingHours}
                            className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-2 py-1 rounded-lg mt-1 text-sm focus:outline-none focus:border-blue-500/60"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-slate-400">Miles</label>
                          <input
                            type="number"
                            step="0.1"
                            value={getHoursFieldValue(entryId, 'miles', entry.miles || 0)}
                            onChange={(e) => handleHoursFieldChange(entryId, 'miles', e.target.value)}
                            onBlur={(e) => handleUpdateDailyHours(entryId, 'miles', parseFloat(e.target.value) || 0)}
                            disabled={savingHours}
                            className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-2 py-1 rounded-lg mt-1 text-sm focus:outline-none focus:border-blue-500/60"
                          />
                        </div>
                      </div>

                      {/* Labor + Material Cost Display */}
                      <div className="mt-2 flex justify-between text-xs">
                        <span className="flex items-center gap-3">
                          <span className="text-slate-400">
                            Labor: ${(((parseFloat(entry.hours_regular) || 0) * RATES.RT) + ((parseFloat(entry.hours_overtime) || 0) * RATES.OT)).toFixed(2)}
                          </span>
                          {(parseFloat(entry.tech_material_cost) || 0) > 0 && (
                            <span className="text-emerald-400 font-semibold">🧰 Material: ${(parseFloat(entry.tech_material_cost) || 0).toFixed(2)}</span>
                          )}
                        </span>
                        {entry.notes && !entry.notes.includes('[MIGRATED]') && !entry.notes.includes('[Added by Admin]') && (
                          <span className="text-slate-400">📝 {entry.notes}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Check-in / check-out sessions — the rows the technician app shows.
              Editing here also rewrites the matching activity-log line. Hours
              (daily_hours_log) are deliberately untouched: entered separately. */}
          <TimeLogSection
            woId={selectedWO.wo_id}
            supabase={supabase}
            users={users || []}
            canEdit={isAdmin || currentUser?.role === 'office_staff'}
            onChanged={async () => {
              const { data } = await supabase.from('work_orders').select('time_in, time_out, comments').eq('wo_id', selectedWO.wo_id).single();
              if (data) setSelectedWO((prev) => ({ ...prev, ...data }));
            }}
          />

          {/* Additional / external costs — shop, subcontractors, rentals paid
              outside the tech flow. Feed lib/billing (extras) → cost summary,
              invoice lines, NTE accrued costs, profitability. */}
          <ExtraCostsSection
            woId={selectedWO.wo_id}
            supabase={supabase}
            currentUser={currentUser}
            canEdit={isAdmin || currentUser?.role === 'office_staff'}
            onChanged={(rows) => setExtraCosts(rows)}
          />

          {/* NTE INCREASES SECTION - Compact */}
          <div className="bg-yellow-500/5 border border-yellow-500/20 rounded-xl p-3 md:p-4">
            <div className="flex justify-between items-center mb-2">
              <h3 className="font-bold text-sm text-yellow-300">💰 NTE Increase Requests</h3>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowNTEModal(true)}
                  className="bg-green-600 hover:bg-green-700 px-2 py-0.5 rounded text-xs font-semibold"
                >
                  + Create
                </button>
                <button
                  onClick={loadNteIncreases}
                  className="text-yellow-400 hover:text-yellow-300 text-xs"
                >
                  🔄
                </button>
              </div>
            </div>

            {loadingNteIncreases ? (
              <div className="text-center py-4 text-slate-600 text-xs">Loading...</div>
            ) : nteIncreases.length === 0 ? (
              <div className="text-center py-4 text-slate-600 text-xs">
                No NTE increase requests
              </div>
            ) : (
              <div className="space-y-4 max-h-96 overflow-y-auto">
                {nteIncreases.map((quote) => {
                  const isReconciliation = quote.request_type === 'reconciliation';
                  return (
                  <div key={quote.quote_id} className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
                    {/* Header */}
                    <div className="flex justify-between items-start mb-3">
                      <div>
                        {isReconciliation && (
                          <span className="inline-block px-3 py-1 rounded text-xs font-bold mr-2 bg-purple-700 text-purple-100">
                            🔄 Reconciliation
                          </span>
                        )}
                        <span className={`inline-block px-3 py-1 rounded text-xs font-bold mr-2 ${
                          quote.is_verbal_nte 
                            ? 'bg-yellow-600 text-yellow-100' 
                            : 'bg-blue-600 text-blue-100'
                        }`}>
                          {quote.is_verbal_nte ? '📞 Verbal NTE' : '📄 Written NTE'}
                        </span>
                        {!isReconciliation && (
                          <span className={`inline-block px-3 py-1 rounded text-xs font-bold mr-2 ${
                            quote.billing_mode === 'fixed' ? 'bg-emerald-600 text-emerald-100' : 'bg-slate-600 text-slate-100'
                          }`}>
                            {quote.billing_mode === 'fixed' ? '💵 Fixed Quote' : '📊 T&M'}
                          </span>
                        )}
                        <span className="text-slate-400 text-sm">
                          {new Date(quote.created_at).toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric'
                          })}
                        </span>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => printNTEIncrease(quote)}
                          className="bg-blue-600 hover:bg-blue-700 px-2 py-1 rounded text-xs"
                          title="Print"
                        >
                          🖨️
                        </button>
                        <button
                          onClick={() => setEditingNTE(editingNTE === quote.quote_id ? null : quote.quote_id)}
                          className="bg-yellow-600 hover:bg-yellow-700 px-2 py-1 rounded text-xs"
                          title="Edit"
                        >
                          ✏️
                        </button>
                        <button
                          onClick={() => handleDeleteNTEIncrease(quote.quote_id)}
                          disabled={savingNTE}
                          className="bg-red-600 hover:bg-red-700 px-2 py-1 rounded text-xs"
                          title="Delete"
                        >
                          🗑️
                        </button>
                      </div>
                    </div>

                    {/* Verbal Approval Info */}
                    {quote.is_verbal_nte && (
                      <div className="mb-3">
                        <label className="text-xs text-slate-400">Approved By:</label>
                        {editingNTE === quote.quote_id ? (
                          <input
                            type="text"
                            value={quote.verbal_approved_by || ''}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, verbal_approved_by: e.target.value } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { verbal_approved_by: e.target.value })}
                            className="w-full bg-[#2d2d44] text-white px-3 py-1 rounded mt-1 text-sm"
                          />
                        ) : (
                          <p className="text-yellow-300">{quote.verbal_approved_by || 'Not specified'}</p>
                        )}
                      </div>
                    )}

                    {/* Description */}
                    {(quote.description || editingNTE === quote.quote_id) && (
                      <div className="mb-3">
                        <label className="text-xs text-slate-400">Description:</label>
                        {editingNTE === quote.quote_id ? (
                          <textarea
                            value={quote.description || ''}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, description: e.target.value } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { description: e.target.value })}
                            className="w-full bg-[#2d2d44] text-white px-3 py-2 rounded mt-1 text-sm"
                            rows="2"
                          />
                        ) : (
                          <p className="text-slate-300 text-sm">{quote.description}</p>
                        )}
                      </div>
                    )}

                    {/* Structured CBRE description fields (read-only) */}
                    {quote.troubleshooting_findings && (
                      <div className="mb-3">
                        <label className="text-xs text-slate-400">Troubleshooting / Findings:</label>
                        <p className="text-slate-300 text-sm whitespace-pre-wrap">{quote.troubleshooting_findings}</p>
                      </div>
                    )}
                    {quote.work_required && (
                      <div className="mb-3">
                        <label className="text-xs text-slate-400">Work Required:</label>
                        <p className="text-slate-300 text-sm whitespace-pre-wrap">{quote.work_required}</p>
                      </div>
                    )}
                    {quote.parts_materials && (
                      <div className="mb-3">
                        <label className="text-xs text-slate-400">Parts / Materials:</label>
                        <p className="text-slate-300 text-sm whitespace-pre-wrap">{quote.parts_materials}</p>
                      </div>
                    )}

                    {/* Billing mode toggle (fixed quote vs T&M) — only while editing, estimate quotes only */}
                    {editingNTE === quote.quote_id && !isReconciliation && (
                      <div className="mb-3 bg-[#0a0a0f] border border-emerald-500/30 rounded-lg p-3">
                        <label className="text-xs text-slate-400 block mb-2">🧾 How will CBRE be billed?</label>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const updated = nteIncreases.map(q => q.quote_id === quote.quote_id ? { ...q, billing_mode: 'actual' } : q);
                              setNteIncreases(updated);
                              handleUpdateNTEIncrease(quote.quote_id, { billing_mode: 'actual' });
                            }}
                            className={`px-3 py-2 rounded text-xs font-semibold border-2 transition ${
                              quote.billing_mode !== 'fixed' ? 'bg-blue-700 border-blue-400 text-white' : 'bg-[#2d2d44] border-[#3d3d5c] text-slate-400'
                            }`}
                          >
                            📊 T&M / Estimate
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const updated = nteIncreases.map(q => q.quote_id === quote.quote_id ? { ...q, billing_mode: 'fixed' } : q);
                              setNteIncreases(updated);
                              handleUpdateNTEIncrease(quote.quote_id, { billing_mode: 'fixed' });
                            }}
                            className={`px-3 py-2 rounded text-xs font-semibold border-2 transition ${
                              quote.billing_mode === 'fixed' ? 'bg-emerald-700 border-emerald-400 text-white' : 'bg-[#2d2d44] border-[#3d3d5c] text-slate-400'
                            }`}
                          >
                            💵 Fixed Quote
                          </button>
                        </div>
                        {quote.billing_mode === 'fixed' && (
                          <p className="text-[11px] text-emerald-300 mt-2">Invoice will bill this quote amount as-is (not actual costs).</p>
                        )}
                      </div>
                    )}

                    {/* Cost Fields */}
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">
                      <div>
                        <label className="text-xs text-slate-400">Labor Total</label>
                        {editingNTE === quote.quote_id ? (
                          <input
                            type="number"
                            step="0.01"
                            value={quote.labor_total || 0}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, labor_total: parseFloat(e.target.value) || 0 } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { labor_total: parseFloat(e.target.value) || 0 })}
                            className="w-full bg-[#2d2d44] text-white px-2 py-1 rounded mt-1 text-sm"
                          />
                        ) : (
                          <p className="text-white font-semibold">${(quote.labor_total || 0).toFixed(2)}</p>
                        )}
                      </div>
                      <div>
                        <label className="text-xs text-slate-400">Materials (w/ markup)</label>
                        {editingNTE === quote.quote_id ? (
                          <input
                            type="number"
                            step="0.01"
                            value={quote.materials_with_markup || 0}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, materials_with_markup: parseFloat(e.target.value) || 0 } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { materials_with_markup: parseFloat(e.target.value) || 0 })}
                            className="w-full bg-[#2d2d44] text-white px-2 py-1 rounded mt-1 text-sm"
                          />
                        ) : (
                          <p className="text-white font-semibold">${(quote.materials_with_markup || 0).toFixed(2)}</p>
                        )}
                      </div>
                      <div>
                        <label className="text-xs text-slate-400">Equipment (w/ markup)</label>
                        {editingNTE === quote.quote_id ? (
                          <input
                            type="number"
                            step="0.01"
                            value={quote.equipment_with_markup || 0}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, equipment_with_markup: parseFloat(e.target.value) || 0 } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { equipment_with_markup: parseFloat(e.target.value) || 0 })}
                            className="w-full bg-[#2d2d44] text-white px-2 py-1 rounded mt-1 text-sm"
                          />
                        ) : (
                          <p className="text-white font-semibold">${(quote.equipment_with_markup || 0).toFixed(2)}</p>
                        )}
                      </div>
                      <div>
                        <label className="text-xs text-slate-400">Mileage</label>
                        {editingNTE === quote.quote_id ? (
                          <input
                            type="number"
                            step="0.01"
                            value={quote.mileage_total || 0}
                            onChange={(e) => {
                              const updated = nteIncreases.map(q => 
                                q.quote_id === quote.quote_id ? { ...q, mileage_total: parseFloat(e.target.value) || 0 } : q
                              );
                              setNteIncreases(updated);
                            }}
                            onBlur={(e) => handleUpdateNTEIncrease(quote.quote_id, { mileage_total: parseFloat(e.target.value) || 0 })}
                            className="w-full bg-[#2d2d44] text-white px-2 py-1 rounded mt-1 text-sm"
                          />
                        ) : (
                          <p className="text-white font-semibold">${(quote.mileage_total || 0).toFixed(2)}</p>
                        )}
                      </div>
                    </div>

                    {/* NTE Summary - Mode-aware (estimate vs reconciliation) */}
                    {(() => {
                      // Check if this quote has stored snapshot values (new system)
                      const hasSnapshot = quote.current_costs_snapshot !== null && quote.current_costs_snapshot !== undefined;
                      
                      // Additional work total from quote
                      let additionalTotal = 
                        (parseFloat(quote.labor_total) || 0) +
                        (parseFloat(quote.materials_with_markup) || 0) +
                        (parseFloat(quote.equipment_with_markup) || 0) +
                        (parseFloat(quote.rental_with_markup) || 0) +
                        (parseFloat(quote.trailer_with_markup) || 0) +
                        (parseFloat(quote.mileage_total) || 0);
                      
                      let currentCosts;
                      let newNTENeeded;
                      
                      // Cumulative chain: a follow-up builds on the PREVIOUS CEILING
                      // (stored original_nte, which already includes prior labor/costs),
                      // NOT the accrued snapshot. Detected via supersedes/sequence so the
                      // displayed NEW NTE matches the chain + create-modal (ceiling + additional).
                      const isChainFollowUp = !!quote.supersedes_quote_id || (parseInt(quote.sequence_number) || 1) > 1;
                      // Fixed-amount request: the office asked CBRE for a specific NTE
                      // (sub work orders, reconciliation scripts) — no line items, only
                      // new_nte_amount / grand_total / original_nte. Show exactly that;
                      // recomputing from accrued costs printed $1,138 for a $2,335 request.
                      const fixedAmount = additionalTotal === 0 && (parseFloat(quote.new_nte_amount) || 0) > 0;
                      if (fixedAmount) {
                        currentCosts = parseFloat(quote.original_nte) || 0;
                        newNTENeeded = parseFloat(quote.new_nte_amount) || 0;
                        additionalTotal = (parseFloat(quote.grand_total) || 0) || Math.max(0, newNTENeeded - currentCosts);
                      } else if (hasSnapshot) {
                        // First increase → base = accrued snapshot.
                        // Follow-up    → base = previous NTE ceiling (original_nte), labor included.
                        currentCosts = isChainFollowUp
                          ? (parseFloat(quote.original_nte) || 0)
                          : (parseFloat(quote.current_costs_snapshot) || 0);
                        // Always recompute newNTENeeded fresh from line items
                        // (don't trust stored new_nte_amount — it may be stale after edits)
                        newNTENeeded = currentCosts + additionalTotal;
                      } else {
                        // Accrued so far — lib/billing (legacy + team + daily log combined,
                        // tech material included, admin hours per client policy).
                        currentCosts = calcBillable(selectedWO, { assignments: selectedWO.teamMembers || [], dailyLogs: dailyHoursLog || [], extras: extraCosts }).total;
                        newNTENeeded = currentCosts + additionalTotal;
                      }

                      // Reconciliation values
                      const originalNTE = (hasSnapshot && quote.original_nte) ? parseFloat(quote.original_nte) : (parseFloat(selectedWO.nte) || 0);
                      const finalActualTotal = isReconciliation
                        ? (parseFloat(quote.actual_final_total) || parseFloat(quote.new_nte_amount) || currentCosts)
                        : 0;
                      const overageAmount = isReconciliation ? Math.max(0, finalActualTotal - originalNTE) : 0;

                      if (isReconciliation) {
                        return (
                          <div className="border-t border-purple-500/30 pt-3 mt-3 space-y-2">
                            <div className="text-xs text-purple-400 text-center mb-2">
                              🔄 Reconciliation — Final actual costs vs original NTE
                            </div>
                            <div className="flex justify-between items-center text-sm">
                              <span className="text-slate-400">Original NTE Budget:</span>
                              <span className="text-slate-300 font-semibold">${originalNTE.toFixed(2)}</span>
                            </div>
                            <div className="flex justify-between items-center text-sm">
                              <span className="text-purple-400">Final Actual Total:</span>
                              <span className="text-purple-400 font-semibold">${finalActualTotal.toFixed(2)}</span>
                            </div>
                            <div className="border-t border-[#3d3d5c] my-2"></div>
                            <div className="flex justify-between items-center text-lg">
                              <span className={overageAmount > 0 ? 'text-red-400 font-bold' : 'text-emerald-400 font-bold'}>
                                {overageAmount > 0 ? 'ADDITIONAL NEEDED:' : 'WITHIN BUDGET:'}
                              </span>
                              <span className={overageAmount > 0 ? 'text-red-400 font-bold' : 'text-emerald-400 font-bold'}>
                                ${overageAmount > 0 ? overageAmount.toFixed(2) : (originalNTE - finalActualTotal).toFixed(2)}
                              </span>
                            </div>
                            <div className="flex justify-between items-center text-sm pt-1">
                              <span className="text-emerald-300">New NTE Required:</span>
                              <span className="text-emerald-300 font-bold">${finalActualTotal.toFixed(2)}</span>
                            </div>
                          </div>
                        );
                      }
                      
                      return (
                        <div className="border-t border-[#2d2d44] pt-3 mt-3 space-y-2">
                          {/* Snapshot indicator */}
                          {hasSnapshot && (
                            <div className="text-xs text-slate-500 text-center mb-2">
                              📸 Snapshot from {new Date(quote.created_at).toLocaleDateString()}
                            </div>
                          )}
                          
                          {/* Current Costs (first increase) / Previous Ceiling (follow-up) */}
                          <div className="flex justify-between items-center text-sm">
                            <span className="text-blue-400">
                              {fixedAmount ? 'NTE at request' : isChainFollowUp ? 'Previous NTE Ceiling' : `Current Costs ${hasSnapshot ? '(at submission)' : 'Accrued'}`}:
                            </span>
                            <span className="text-blue-400 font-semibold">${currentCosts.toFixed(2)}</span>
                          </div>
                          
                          {/* Additional Work */}
                          <div className="flex justify-between items-center text-sm">
                            <span className="text-yellow-400">{fixedAmount ? '+ Requested increase:' : '+ Additional Work Estimate:'}</span>
                            <span className="text-yellow-400 font-semibold">${additionalTotal.toFixed(2)}</span>
                          </div>
                          
                          {/* Divider */}
                          <div className="border-t border-[#3d3d5c] my-2"></div>
                          
                          {/* New NTE Needed */}
                          <div className="flex justify-between items-center text-lg">
                            <span className="text-emerald-400 font-bold">NEW NTE:</span>
                            <span className="text-emerald-400 font-bold">${newNTENeeded.toFixed(2)}</span>
                          </div>
                          
                          {/* Work Order's Current NTE for reference */}
                          <div className="flex justify-between items-center text-xs text-slate-500">
                            <span>Work Order NTE:</span>
                            <span>${(selectedWO.nte || 0).toFixed(2)}</span>
                          </div>
                        </div>
                      );
                    })()}



                    {/* Creator Info */}
                    <div className="text-xs text-slate-400 mt-3">
                      Created by: {quote.creator?.first_name} {quote.creator?.last_name}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Team Members - Compact */}
          <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-3 md:p-4">
            <div className="flex justify-between items-center mb-2">
              <h3 className="font-bold text-sm text-slate-200">👥 Team Members</h3>
              <button
                onClick={() => setShowTeamModal(true)}
                className="bg-blue-600 hover:bg-blue-700 px-2 py-0.5 rounded text-xs font-semibold"
              >
                + Add Team
              </button>
            </div>

            <div className="space-y-2">
              {(!selectedWO.teamMembers || selectedWO.teamMembers.length === 0) ? (
                <div className="text-center text-slate-500 py-2 text-xs">
                  No team members assigned
                </div>
              ) : (
                selectedWO.teamMembers.map(member => (
                  <div key={member.assignment_id} className="bg-[#1e1e2e] border border-[#2d2d44] rounded-lg p-3">
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="font-bold">
                          {member.user?.first_name} {member.user?.last_name}
                        </div>
                        <div className="text-xs text-slate-400">
                          {member.user?.email} • {member.user?.role?.replace('_', ' ').toUpperCase()}
                        </div>
                      </div>
                      <button
                        onClick={() => handleRemoveTeamMember(member.assignment_id)}
                        className="text-red-400 hover:text-red-300 text-sm"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Materials & Equipment */}
          <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
            <h3 className="font-bold mb-3 text-slate-200">🛠️ Materials & Equipment</h3>
            
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Material Cost ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={selectedWO.material_cost || 0}
                  onChange={(e) => setSelectedWO({ ...selectedWO, material_cost: parseFloat(e.target.value) || 0 })}
                  onBlur={() => handleUpdateField('material_cost', selectedWO.material_cost)}
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Equipment Cost ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={selectedWO.emf_equipment_cost || 0}
                  onChange={(e) => setSelectedWO({ ...selectedWO, emf_equipment_cost: parseFloat(e.target.value) || 0 })}
                  onBlur={() => handleUpdateField('emf_equipment_cost', selectedWO.emf_equipment_cost)}
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Trailer Cost ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={selectedWO.trailer_cost || 0}
                  onChange={(e) => setSelectedWO({ ...selectedWO, trailer_cost: parseFloat(e.target.value) || 0 })}
                  onBlur={() => handleUpdateField('trailer_cost', selectedWO.trailer_cost)}
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Rental Cost ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={selectedWO.rental_cost || 0}
                  onChange={(e) => setSelectedWO({ ...selectedWO, rental_cost: parseFloat(e.target.value) || 0 })}
                  onBlur={() => handleUpdateField('rental_cost', selectedWO.rental_cost)}
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Budget & Cost Summary */}
          <div className="bg-[#0d0d14] border border-[#2d2d44] rounded-xl p-4">
            <h3 className="font-bold mb-3 text-slate-200">💰 Budget & Cost Summary</h3>

            {(costSummary.hasLegacy && costSummary.hasDaily) && (
              <div className="bg-blue-500/10 border border-blue-500/20 text-blue-200 rounded-lg p-2 mb-3 text-sm text-center">
                ℹ️ Includes legacy hours + daily log entries
              </div>
            )}
            
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">NTE (Not To Exceed)</label>
                <input
                  type="number"
                  step="0.01"
                  value={selectedWO.nte || ''}
                  onChange={(e) => setSelectedWO({ ...selectedWO, nte: parseFloat(e.target.value) || 0 })}
                  onBlur={() => handleUpdateField('nte', selectedWO.nte)}
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">Estimated Invoice Total</label>
                <div className="bg-[#0a0a0f] border border-emerald-500/30 px-4 py-2 rounded-lg font-bold text-2xl text-emerald-400">
                  ${costSummary.grandTotal.toFixed(2)}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  Includes all markups & admin hours
                </div>
              </div>
            </div>

            <div className="bg-blue-500/10 border border-blue-500/20 text-blue-100 rounded-xl p-3 mb-3">
              <div className="font-bold mb-2">LABOR {costSummary.adminHours > 0 ? '(with ' + costSummary.adminHours + ' Admin Hours)' : '(no Admin Hours)'}</div>
              <div className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <span>Regular Hours ({costSummary.totalRT.toFixed(1)} hrs × $64)</span>
                  <span>${(costSummary.totalRT * RATES.RT).toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Overtime Hours ({costSummary.totalOT.toFixed(1)} hrs × $96)</span>
                  <span>${(costSummary.totalOT * RATES.OT).toFixed(2)}</span>
                </div>
                <div className={costSummary.adminHours > 0 ? 'flex justify-between text-yellow-300' : 'flex justify-between text-slate-500'}>
                  <span>+ Admin Hours</span>
                  <span>
                    {costSummary.adminHours > 0 ? (
                      <>{costSummary.adminHours} hrs × {"$"}{RATES.RT} = {"$"}{(costSummary.adminHours * RATES.RT).toFixed(2)}</>
                    ) : (
                      <>0 hrs (off for this client)</>
                    )}
                  </span>
                </div>
                <div className="border-t border-blue-500/30 pt-1 mt-1 flex justify-between font-bold">
                  <span>Total Labor:</span>
                  <span>${costSummary.laborCost.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Materials Section - Split EMF and Tech */}
            <div className="mb-3">
              <div className="text-sm font-semibold text-slate-300 mb-2">📦 Materials</div>
              
              {/* EMF Material */}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-400 ml-2">EMF Material (company):</span>
                  <span>${costSummary.emfMaterialBase.toFixed(2)}</span>
                </div>
                {costSummary.emfMaterialBase > 0 && (
                  <div className="flex justify-between text-yellow-300">
                    <span className="text-slate-400">+ 25% Markup:</span>
                    <span>= ${costSummary.emfMaterialWithMarkup.toFixed(2)}</span>
                  </div>
                )}
              </div>
              
              {/* Tech Material */}
              <div className="grid grid-cols-2 gap-3 text-sm mt-1">
                <div className="flex justify-between">
                  <span className="text-orange-400 ml-2">Tech Material (reimbursable):</span>
                  <span className="text-orange-400">${costSummary.techMaterialBase.toFixed(2)}</span>
                </div>
                {costSummary.techMaterialBase > 0 && (
                  <div className="flex justify-between text-yellow-300">
                    <span className="text-slate-400">+ 25% Markup:</span>
                    <span>= ${costSummary.techMaterialWithMarkup.toFixed(2)}</span>
                  </div>
                )}
              </div>
              
              {/* Total Material */}
              {(costSummary.emfMaterialBase > 0 || costSummary.techMaterialBase > 0) && (
                <div className="grid grid-cols-2 gap-3 text-sm border-t border-[#2d2d44] pt-1 mt-1">
                  <div className="flex justify-between font-semibold">
                    <span className="text-slate-300 ml-2">Total Material (w/ markup):</span>
                    <span>${costSummary.totalMaterialWithMarkup.toFixed(2)}</span>
                  </div>
                  <div></div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm mb-3">
              <div className="flex justify-between">
                <span className="text-slate-400">Equipment:</span>
                <span>${costSummary.equipmentBase.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-yellow-300">
                <span className="text-slate-400">+ 25% Markup:</span>
                <span>= ${costSummary.equipmentWithMarkup.toFixed(2)}</span>
              </div>
              
              <div className="flex justify-between">
                <span className="text-slate-400">Trailer:</span>
                <span>${costSummary.trailerBase.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-yellow-300">
                <span className="text-slate-400">+ 25% Markup:</span>
                <span>= ${costSummary.trailerWithMarkup.toFixed(2)}</span>
              </div>
              
              <div className="flex justify-between">
                <span className="text-slate-400">Rental:</span>
                <span>${costSummary.rentalBase.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-yellow-300">
                <span className="text-slate-400">+ 25% Markup:</span>
                <span>= ${costSummary.rentalWithMarkup.toFixed(2)}</span>
              </div>
              
              <div className="flex justify-between col-span-2">
                <span className="text-slate-400">Total Mileage:</span>
                <span>{costSummary.totalMiles.toFixed(1)} mi × $1.00 = ${costSummary.mileageCost.toFixed(2)}</span>
              </div>
              {(costSummary.extrasCost > 0 || costSummary.extrasBilled > 0) && (
                <div className="flex justify-between col-span-2">
                  <span className="text-slate-400">External costs (cost ${costSummary.extrasCost.toFixed(2)}):</span>
                  <span className="text-yellow-300">billed = ${costSummary.extrasBilled.toFixed(2)}</span>
                </div>
              )}
            </div>

            <div className="border-t border-[#2d2d44]/60 pt-3 mt-3">
              <div className="flex justify-between text-sm mb-1">
                <span className="text-slate-400">NTE Budget:</span>
                <span>${(selectedWO.nte || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-400">Remaining:</span>
                <span className={costSummary.isOverBudget ? 'text-red-400 font-bold' : 'text-emerald-400'}>
                  ${costSummary.remaining.toFixed(2)}
                </span>
              </div>
            </div>

            {costSummary.isOverBudget && (
              <div className="bg-red-500/10 border border-red-500/20 text-red-300 p-3 rounded-lg mt-3 text-sm">
                ⚠️ Over budget by ${Math.abs(costSummary.remaining).toFixed(2)}
              </div>
            )}
          </div>

          {/* Comments — human-written only. This is what invoices bill from. */}
          <div>
            <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">
              Comments <span className="text-slate-600 normal-case tracking-normal">· billed as “Work Performed”</span>
            </label>
            <textarea
              value={selectedWO.tech_comments || ''}
              onChange={(e) => setSelectedWO({ ...selectedWO, tech_comments: e.target.value })}
              onBlur={() => handleUpdateField('tech_comments', selectedWO.tech_comments)}
              className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-200 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition font-mono text-sm leading-relaxed min-h-[120px] md:min-h-[400px] resize-y"
              rows="4"
              placeholder="What was done on this job…"
            />
            <p className="text-[10px] text-slate-600 mt-1 hidden md:block">Drag the bottom-right corner to resize</p>
          </div>

          {/* System activity — check-in/out, CBRE updates, sync. Read-only and
              kept out of the comments above so invoices stay clean. */}
          {(selectedWO.comments || isAdmin) && (
            <div>
              <label className="block text-xs text-slate-500 uppercase tracking-wider mb-1.5">
                🔧 Activity / System notes
                {isAdmin && <span className="text-slate-600 normal-case tracking-normal"> · admin editable</span>}
              </label>
              {isAdmin ? (
                <textarea
                  value={selectedWO.comments || ''}
                  onChange={(e) => setSelectedWO({ ...selectedWO, comments: e.target.value })}
                  onBlur={() => handleUpdateField('comments', selectedWO.comments)}
                  className="w-full bg-[#0a0a0f] border border-[#2d2d44] text-slate-400 px-4 py-2 rounded-lg focus:outline-none focus:border-blue-500/60 transition font-mono text-xs leading-relaxed min-h-[120px] resize-y"
                  rows="5"
                  placeholder="System activity log — check-in/out, CBRE updates, sync…"
                />
              ) : (
                <div className="w-full bg-[#0a0a0f] border border-[#2d2d44] rounded-lg px-4 py-2 max-h-48 overflow-y-auto">
                  <pre className="text-xs text-slate-400 whitespace-pre-wrap font-mono leading-relaxed">{selectedWO.comments}</pre>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-col gap-3 pt-4 border-t border-[#2d2d44]">
            {selectedWO.status === 'completed' && !selectedWO.acknowledged && !selectedWO.is_locked && (
              <button
                onClick={handleAcknowledge}
                className="w-full bg-blue-600 hover:bg-blue-700 px-6 py-3 rounded-lg font-bold text-lg transition"
              >
                ✅ Acknowledge Completion & Lock
              </button>
            )}

            {selectedWO.acknowledged && !selectedWO.is_locked && (
              <div className="bg-blue-500/10 border border-blue-500/20 text-blue-200 p-4 rounded-xl text-center">
                <div className="font-bold">✅ Acknowledged - Ready for Invoice</div>
                <div className="text-sm mt-1">
                  Acknowledged on {new Date(selectedWO.acknowledged_at).toLocaleString()}
                </div>
              </div>
            )}

            {selectedWO.lead_tech_id && !selectedWO.assigned_to_field && (
              <button
                onClick={handleAssignToField}
                className="w-full bg-blue-600 hover:bg-blue-700 px-6 py-3 rounded-lg font-bold text-lg transition"
              >
                📱 Assign to Field Workers
              </button>
            )}

            {selectedWO.assigned_to_field && (
              <div className="space-y-2">
                <div className="bg-blue-500/10 border border-blue-500/20 text-blue-200 p-4 rounded-xl text-center">
                  <div className="font-bold">📱 Assigned to Field Workers</div>
                  <div className="text-sm mt-1">
                    {selectedWO.assigned_to_field_at && (
                      <>Assigned on {new Date(selectedWO.assigned_to_field_at).toLocaleString()}</>
                    )}
                  </div>
                </div>
                <button
                  onClick={handleUnassignFromField}
                  className="w-full bg-red-600 hover:bg-red-700 px-6 py-3 rounded-lg font-semibold transition"
                >
                  ❌ Remove from Field Workers
                </button>
              </div>
            )}

            {selectedWO.acknowledged && !selectedWO.is_locked && showInvoiceButton && (
              <button
                onClick={handleGenerateInvoice}
                disabled={generatingInvoice}
                className="w-full bg-green-600 hover:bg-green-700 disabled:bg-[#2d2d44] disabled:cursor-not-allowed px-6 py-3 rounded-lg font-bold text-lg transition"
              >
                {generatingInvoice ? '⏳ Generating...' : '📄 Generate Invoice'}
              </button>
            )}

            {selectedWO.is_locked && selectedWO.acknowledged && (
              <div className="bg-purple-500/10 border border-purple-500/20 text-purple-200 p-4 rounded-xl text-center">
                <div className="font-bold">🔒 Invoice Generated</div>
                <div className="text-sm mt-1">
                  <button 
                    onClick={() => window.location.href = '/invoices'}
                    className="underline hover:text-purple-100"
                  >
                    View in Invoicing →
                  </button>
                </div>
              </div>
            )}

            <button
              onClick={handleDeleteWorkOrder}
              className="bg-red-600 hover:bg-red-700 px-6 py-3 rounded-lg font-semibold transition"
            >
              🗑️ Delete
            </button>
          </div>
          </>)}
        </div>
      </div>

      {/* Team Member Modal */}
      {showTeamModal && (
        <TeamMemberModal
          workOrder={selectedWO}
          users={users}
          supabase={supabase}
          onClose={() => setShowTeamModal(false)}
          onTeamMemberAdded={(updatedWO) => {
            setSelectedWO(updatedWO);
            setShowTeamModal(false);
          }}
        />
      )}

      {/* NTE Increase Modal */}
      {showNTEModal && (
        <NTEIncreaseModal
          workOrder={selectedWO}
          currentUser={currentUser || users.find(u => u.role === 'admin' || u.role === 'office_staff')}
          supabase={supabase}
          onClose={() => setShowNTEModal(false)}
          onSave={(newNTE) => {
            setNteIncreases([newNTE, ...nteIncreases]);
            setShowNTEModal(false);
          }}
        />
      )}

      {/* Activity Log Export Modal */}
      {showActivityLog && (
        <ActivityLogExportModal
          woIds={[selectedWO.wo_id]}
          supabase={supabase}
          onClose={() => setShowActivityLog(false)}
        />
      )}

      {showCbreModal && (
        <SendToCbreModal
          workOrder={selectedWO}
          supabase={supabase}
          currentUser={currentUser}
          onClose={() => setShowCbreModal(false)}
        />
      )}

      {showDisputeModal && (
        <MarkDisputedModal
          workOrder={selectedWO}
          onClose={() => setShowDisputeModal(false)}
          onSaved={async () => {
            setShowDisputeModal(false);
            await reloadSelectedWO();
            refreshWorkOrders?.();
            onClose?.();     // it now lives in the Escalations tab, not here
          }}
        />
      )}

      {showMsgTech && (
        <MessageTechModal
          workOrder={selectedWO}
          supabase={supabase}
          currentUser={currentUser}
          onClose={() => setShowMsgTech(false)}
        />
      )}

      {/* Missing Data Modal */}
      {showMissingDataModal && (
        <MissingDataModal
          workOrder={selectedWO}
          currentUser={currentUser}
          supabase={supabase}
          mode={missingDataModalMode}
          onClose={() => setShowMissingDataModal(false)}
          onSaved={handleMissingDataSaved}
        />
      )}

      {/* Update Required Modal */}
      {showUpdateRequiredModal && (
        <UpdateRequiredModal
          workOrder={selectedWO}
          currentUser={currentUser}
          supabase={supabase}
          mode={updateRequiredModalMode}
          onClose={() => setShowUpdateRequiredModal(false)}
          onSaved={handleUpdateRequiredSaved}
        />
      )}
    </div>
  );
}
