// app/dashboard/components/NTEIncreaseModal.js
// FIXED: Matches CostSummarySection calculation exactly
// ADDED: Edit mode, Warning banner, Verbal/Written NTE logic, Approve button
// ADDED: Reconciliation Mode (admin + office_staff) - after-the-fact NTE requests
'use client';

import { useState, useEffect } from 'react';
import { getCurrentNteCeiling, markSubmittedToCBRE } from '../../mobile/services/quoteService';
import { RATES, calcBillable, calcEstimate, sumQuoteExtraLines } from '@/lib/billing';
import { loadExtraCosts } from '@/lib/extraCosts';
import { billableComments } from '@/lib/commentsSplit';
import { apiFetch } from '@/lib/apiClient';

// Rates and formula: lib/billing.js (RATES.RT / OT / MILEAGE / MARKUP / ADMIN_HOURS).

export default function NTEIncreaseModal({ 
  workOrder, 
  currentUser, 
  supabase, 
  onClose, 
  onSave,
  // Edit mode props
  existingQuote = null,  // Pass existing quote for edit mode
  editMode = false
}) {
  // Reconciliation Mode is available to admins and office staff.
  // Field techs still only see the standard (forward-looking estimate) mode.
  const canUseReconciliationMode = ['admin', 'office_staff'].includes(currentUser?.role);

  // Request mode: 'estimate' (default, forward-looking) or 'reconciliation' (after-the-fact)
  const [requestMode, setRequestMode] = useState('estimate');

  const [formData, setFormData] = useState({
    is_verbal_nte: false,
    billing_mode: 'actual',
    verbal_approved_by: '',
    description: '',
    estimated_techs: 1,
    hours_regular: 0,
    hours_overtime: 0,
    miles: 0,
    materials_base: 0,
    equipment_base: 0,
    rental_base: 0,
    trailer_base: 0,
    notes: ''
  });
  // Free extra lines on the estimate: [{ description, amount }] — amount is what
  // we bill (markup already inside). For external costs a quote has to carry
  // (shop fabrication, subcontractor, rental quotes) — PJ3363988, 17 Dec 2026.
  const [extraLines, setExtraLines] = useState([]);

  // Reconciliation mode: editable actual final cost breakdown
  // Pre-filled from currentCosts when entering reconciliation mode
  const [reconciliationCosts, setReconciliationCosts] = useState({
    rt_hours: 0,
    ot_hours: 0,
    miles: 0,
    materials_base: 0,  // EMF + Tech combined base
    equipment_base: 0,
    rental_base: 0,
    trailer_base: 0
  });

  const [currentCosts, setCurrentCosts] = useState({
    totalRT: 0, totalOT: 0, totalMiles: 0,
    labor: 0, materials: 0, equipment: 0, rental: 0, trailer: 0,
    mileage: 0, admin: 0, total: 0,
    emfMaterialBase: 0, techMaterialBase: 0
  });

  const [saving, setSaving] = useState(false);
  const [loadingCosts, setLoadingCosts] = useState(true);

  // Cumulative NTE chain: current ceiling + count of prior increases for this WO.
  // Excludes the quote being edited so a follow-up baselines off its predecessor.
  const [nteChain, setNteChain] = useState({ ceiling: 0, priorCount: 0, latestStatus: null, latestQuoteId: null });
  useEffect(() => {
    let active = true;
    (async () => {
      const excludeId = editMode && existingQuote ? existingQuote.quote_id : null;
      const chain = await getCurrentNteCeiling(supabase, workOrder.wo_id, workOrder.nte, excludeId);
      if (active) setNteChain(chain);
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workOrder.wo_id, editMode, existingQuote?.quote_id]);

  // Load current accrued costs on mount
  useEffect(() => {
    calculateCurrentCosts();
  }, []);

  // Load existing quote data if editing
  useEffect(() => {
    if (existingQuote && editMode) {
      // Restore request mode from existing quote
      if (existingQuote.request_type === 'reconciliation') {
        setRequestMode('reconciliation');
        setReconciliationCosts({
          rt_hours: existingQuote.actual_rt_hours || 0,
          ot_hours: existingQuote.actual_ot_hours || 0,
          miles: existingQuote.actual_miles || 0,
          materials_base: existingQuote.actual_material_cost || 0,
          equipment_base: existingQuote.actual_equipment_cost || 0,
          rental_base: existingQuote.actual_rental_cost || 0,
          trailer_base: existingQuote.actual_trailer_cost || 0
        });
      }

      setFormData({
        is_verbal_nte: existingQuote.is_verbal_nte || false,
        billing_mode: existingQuote.billing_mode || 'actual',
        verbal_approved_by: existingQuote.verbal_approved_by || '',
        description: existingQuote.description || '',
        estimated_techs: existingQuote.estimated_techs || 1,
        hours_regular: existingQuote.estimated_rt_hours || 0,
        hours_overtime: existingQuote.estimated_ot_hours || 0,
        miles: existingQuote.estimated_miles || 0,
        materials_base: existingQuote.material_cost || 0,
        equipment_base: existingQuote.equipment_cost || 0,
        rental_base: existingQuote.rental_cost || 0,
        trailer_base: existingQuote.trailer_cost || 0,
        notes: existingQuote.notes || ''
      });
      setExtraLines(Array.isArray(existingQuote.extra_costs) ? existingQuote.extra_costs.map((l) => ({ description: l.description || '', amount: l.amount ?? '' })) : []);
    }
  }, [existingQuote, editMode]);

  // When switching INTO reconciliation mode for the first time (not edit mode),
  // pre-fill from current accrued costs so user has a starting point.
  useEffect(() => {
    if (requestMode === 'reconciliation' && !loadingCosts && !editMode) {
      const totalMaterialBase = (currentCosts.emfMaterialBase || 0) + (currentCosts.techMaterialBase || 0);
      setReconciliationCosts({
        rt_hours: currentCosts.totalRT,
        ot_hours: currentCosts.totalOT,
        miles: currentCosts.totalMiles,
        materials_base: totalMaterialBase,
        equipment_base: parseFloat(workOrder.emf_equipment_cost) || 0,
        rental_base: parseFloat(workOrder.rental_cost) || 0,
        trailer_base: parseFloat(workOrder.trailer_cost) || 0
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestMode, loadingCosts]);

  // ============================================================
  // Calculate current costs - MATCHES CostSummarySection EXACTLY
  // Combines legacy + daily hours, includes tech_material_cost
  // ============================================================
  const calculateCurrentCosts = async () => {
    setLoadingCosts(true);
    try {
      // 1. Legacy totals from work_orders table
      const primaryRT = parseFloat(workOrder.hours_regular) || 0;
      const primaryOT = parseFloat(workOrder.hours_overtime) || 0;
      const primaryMiles = parseFloat(workOrder.miles) || 0;

      // 2. Team member assignments (legacy)
      let teamRT = 0, teamOT = 0, teamMiles = 0;
      const { data: teamMembers } = await supabase
        .from('work_order_assignments')
        .select('hours_regular, hours_overtime, miles')
        .eq('wo_id', workOrder.wo_id);

      if (teamMembers) {
        teamMembers.forEach(tm => {
          teamRT += parseFloat(tm.hours_regular) || 0;
          teamOT += parseFloat(tm.hours_overtime) || 0;
          teamMiles += parseFloat(tm.miles) || 0;
        });
      }

      const legacyTotalRT = primaryRT + teamRT;
      const legacyTotalOT = primaryOT + teamOT;
      const legacyTotalMiles = primaryMiles + teamMiles;

      // 3. Daily hours logs (including tech_material_cost)
      const { data: dailyLogs } = await supabase
        .from('daily_hours_log')
        .select('hours_regular, hours_overtime, miles, tech_material_cost')
        .eq('wo_id', workOrder.wo_id);

      let dailyTotalRT = 0, dailyTotalOT = 0, dailyTotalMiles = 0, dailyTotalTechMaterial = 0;

      if (dailyLogs) {
        dailyLogs.forEach(log => {
          dailyTotalRT += parseFloat(log.hours_regular) || 0;
          dailyTotalOT += parseFloat(log.hours_overtime) || 0;
          dailyTotalMiles += parseFloat(log.miles) || 0;
          dailyTotalTechMaterial += parseFloat(log.tech_material_cost) || 0;
        });
      }

      // 4. External costs already paid (shop, subs, rentals) — work_order_extra_costs
      const extras = await loadExtraCosts(supabase, workOrder.wo_id).catch(() => []);

      // lib/billing — same formula as the invoice (admin hours per client policy).
      const c = calcBillable(workOrder, { assignments: teamMembers || [], dailyLogs: dailyLogs || [], extras });
      setCurrentCosts({
        totalRT: c.hours.rt, totalOT: c.hours.ot, totalMiles: c.hours.miles,
        labor: c.labor.total, materials: c.materials.total, equipment: c.equipment.total, rental: c.rental.total,
        trailer: c.trailer.total, mileage: c.mileage, admin: c.labor.admin, total: c.total,
        emfMaterialBase: c.materials.emf, techMaterialBase: c.materials.tech,
        extrasBilled: c.extras.total, extrasCost: c.extras.costAll, extrasItems: c.extras.items,
      });
    } catch (err) {
      console.error('Error calculating current costs:', err);
    }
    setLoadingCosts(false);
  };

  // Calculate additional work costs (ESTIMATE mode)
  // NaN guard: a cleared input makes parseFloat("") return NaN, which would
  // poison labor/total and get saved to the DB as NULL.
  const calcAdditional = () => {
    // Additional work only — no admin hours here (they are in the accrued base).
    const c = calcEstimate({ ...workOrder, include_admin_hours: false }, {
      techs: formData.estimated_techs, rtHours: formData.hours_regular, otHours: formData.hours_overtime,
      miles: formData.miles, materials: formData.materials_base, equipment: formData.equipment_base,
      rental: formData.rental_base, trailer: formData.trailer_base, extraLines,
    });
    return { labor: c.labor.rt + c.labor.ot, materials: c.materials.total, equipment: c.equipment.total, rental: c.rental.total, trailer: c.trailer.total, mileage: c.mileage, extras: c.extras.total, total: c.total };
  };

  // RECONCILIATION totals (final actual costs, with markup + the client's admin hours)
  const calcReconciliation = () => {
    const c = calcEstimate(workOrder, {
      techs: 1, rtHours: reconciliationCosts.rt_hours, otHours: reconciliationCosts.ot_hours,
      miles: reconciliationCosts.miles, materials: reconciliationCosts.materials_base, equipment: reconciliationCosts.equipment_base,
      rental: reconciliationCosts.rental_base, trailer: reconciliationCosts.trailer_base,
    });
    return { labor: c.labor.total, materials: c.materials.total, equipment: c.equipment.total, rental: c.rental.total, trailer: c.trailer.total, mileage: c.mileage, admin: c.labor.admin, total: c.total };
  };

  const additional = calcAdditional();
  const reconciliation = calcReconciliation();

  // Cumulative chain (decken-basiert): a follow-up builds on the running ceiling,
  // while the first increase keeps the original accrued-based math.
  const isFollowUp = nteChain.priorCount > 0;
  const baselineNTE = isFollowUp ? nteChain.ceiling : (parseFloat(workOrder.nte) || 0);
  const originalNTE = baselineNTE;
  const sequenceNumber = nteChain.priorCount + 1;
  const supersedesQuoteId = isFollowUp ? nteChain.latestQuoteId : null;
  const priorNotApproved = isFollowUp && nteChain.latestStatus !== 'approved' && nteChain.latestStatus !== 'verbal_approved';

  // Mode-specific values
  const isReconciliation = requestMode === 'reconciliation';
  const projectedTotal = isReconciliation
    ? reconciliation.total
    : (isFollowUp ? baselineNTE + additional.total : currentCosts.total + additional.total);
  const isOverBudget = projectedTotal > originalNTE;
  const overageAmount = Math.max(0, projectedTotal - originalNTE);

  // Auto-fill description from the work order's comments field. Useful in both
  // estimate and reconciliation modes — the comments typically contain the
  // CBRE-imported job description plus tech notes, which is a much better
  // starting point for the description than a blank textarea.
  // What the technicians WROTE (tech_comments, or the human part of the legacy
  // log) — not work_orders.comments, which since the comments/notes split is the
  // system activity log (check-ins, CBRE imports, flags). Same source as the
  // invoice and the CBRE dialog.
  const fillFromComments = () => {
    const comments = billableComments(workOrder).trim();
    if (!comments) {
      alert('No technician comments on this work order yet — nothing to copy.');
      return;
    }
    if (formData.description.trim() && !confirm('Replace the current description with the work order comments?')) {
      return;
    }
    setFormData({ ...formData, description: comments });
  };

  // Auto-fill description with a smart breakdown (reconciliation mode helper)
  const generateReconciliationDescription = () => {
    const overage = projectedTotal - originalNTE;
    const breakdown =
`Work completed. Final actual costs reconciled against original NTE.

Original NTE:        $${originalNTE.toFixed(2)}
Final Actual Total:  $${reconciliation.total.toFixed(2)}
─────────────────────────────────────────
Additional Needed:   $${overage.toFixed(2)}

Final Cost Breakdown:
- Labor (RT ${parseFloat(reconciliationCosts.rt_hours).toFixed(2)} hrs + OT ${parseFloat(reconciliationCosts.ot_hours).toFixed(2)} hrs + 2 admin hrs): $${reconciliation.labor.toFixed(2)}
- Materials (with markup): $${reconciliation.materials.toFixed(2)}
- Equipment (with markup): $${reconciliation.equipment.toFixed(2)}
- Rental (with markup): $${reconciliation.rental.toFixed(2)}
- Trailer (with markup): $${reconciliation.trailer.toFixed(2)}
- Mileage (${parseFloat(reconciliationCosts.miles).toFixed(1)} mi): $${reconciliation.mileage.toFixed(2)}`;
    setFormData({ ...formData, description: breakdown });
  };

  const handleSubmit = async () => {
    if (!formData.description.trim()) {
      alert('Please provide a description of the additional work');
      return;
    }

    // Reconciliation mode: refuse to submit if actual is under or equal to NTE
    if (isReconciliation && overageAmount <= 0) {
      alert('⚠️ Reconciliation Mode: Final actual costs are within original NTE. No NTE increase needed.');
      return;
    }

    try {
      setSaving(true);
      const isVerbal = formData.is_verbal_nte;

      // Build base nteData payload
      const nteData = {
        wo_id: workOrder.wo_id,
        created_by: currentUser.user_id,
        billing_mode: (!isReconciliation && formData.billing_mode === 'fixed') ? 'fixed' : 'actual',
        is_verbal_nte: isVerbal,
        verbal_approved_by: isVerbal ? formData.verbal_approved_by : null,
        description: formData.description,
        request_type: requestMode,
        notes: formData.notes,
        original_nte: originalNTE,
        nte_status: isVerbal ? 'verbal_approved' : 'pending',
        approved_at: isVerbal ? new Date().toISOString() : null,
        approved_by: isVerbal ? formData.verbal_approved_by : null,
      };

      if (isReconciliation) {
        // RECONCILIATION MODE: actual final costs, the overage IS the request
        Object.assign(nteData, {
          // Use estimate fields = 0 (or store zero — these are not "future" estimates)
          estimated_techs: 1,
          estimated_rt_hours: 0,
          estimated_ot_hours: 0,
          estimated_miles: 0,
          material_cost: 0,
          equipment_cost: 0,
          rental_cost: 0,
          trailer_cost: 0,
          // Reconciliation-specific actuals
          actual_rt_hours: parseFloat(reconciliationCosts.rt_hours) || 0,
          actual_ot_hours: parseFloat(reconciliationCosts.ot_hours) || 0,
          actual_miles: parseFloat(reconciliationCosts.miles) || 0,
          actual_material_cost: parseFloat(reconciliationCosts.materials_base) || 0,
          actual_equipment_cost: parseFloat(reconciliationCosts.equipment_base) || 0,
          actual_rental_cost: parseFloat(reconciliationCosts.rental_base) || 0,
          actual_trailer_cost: parseFloat(reconciliationCosts.trailer_base) || 0,
          actual_final_total: reconciliation.total,
          // Calculated breakdown of the actual final total
          labor_total: reconciliation.labor,
          materials_with_markup: reconciliation.materials,
          equipment_with_markup: reconciliation.equipment,
          rental_with_markup: reconciliation.rental,
          trailer_with_markup: reconciliation.trailer,
          mileage_total: reconciliation.mileage,
          // grand_total = the OVERAGE (the actual NTE increase being requested)
          grand_total: overageAmount,
          // SNAPSHOT values
          current_costs_snapshot: currentCosts.total,
          new_nte_amount: reconciliation.total,
        });
      } else {
        // ESTIMATE MODE: forward-looking, original behavior
        Object.assign(nteData, {
          estimated_techs: parseInt(formData.estimated_techs) || 1,
          estimated_rt_hours: parseFloat(formData.hours_regular) || 0,
          estimated_ot_hours: parseFloat(formData.hours_overtime) || 0,
          material_cost: parseFloat(formData.materials_base) || 0,
          equipment_cost: parseFloat(formData.equipment_base) || 0,
          rental_cost: parseFloat(formData.rental_base) || 0,
          trailer_cost: parseFloat(formData.trailer_base) || 0,
          estimated_miles: parseFloat(formData.miles) || 0,
          labor_total: additional.labor,
          materials_with_markup: additional.materials,
          equipment_with_markup: additional.equipment,
          rental_with_markup: additional.rental,
          trailer_with_markup: additional.trailer,
          mileage_total: additional.mileage,
          grand_total: additional.total,
          current_costs_snapshot: currentCosts.total,
          new_nte_amount: projectedTotal,
        });
      }

      // Extra lines only when there are any — the columns come with migration
      // 2026-12-17_work_order_extra_costs; without them a plain request must
      // still save (the insert would fail on an unknown column otherwise).
      const extraClean = extraLines.filter((l) => (parseFloat(l.amount) || 0) > 0)
        .map((l) => ({ description: (l.description || '').trim() || 'Additional cost', amount: Math.round(parseFloat(l.amount) * 100) / 100 }));
      if (!isReconciliation && (extraClean.length > 0 || (editMode && Array.isArray(existingQuote?.extra_costs)))) {
        nteData.extra_costs = extraClean;
        nteData.extra_costs_total = Math.round(sumQuoteExtraLines(extraClean) * 100) / 100;
      }

      // Chain fields only on create (sequence/supersedes are immutable per increase)
      if (!editMode) {
        nteData.sequence_number = sequenceNumber;
        nteData.supersedes_quote_id = supersedesQuoteId;
      }

      let result;

      if (editMode && existingQuote) {
        // UPDATE existing quote
        const { data, error } = await supabase
          .from('work_order_quotes')
          .update({
            ...nteData,
            updated_at: new Date().toISOString()
          })
          .eq('quote_id', existingQuote.quote_id)
          .select(`*, creator:users!work_order_quotes_created_by_fkey(first_name, last_name)`)
          .single();

        if (error) throw error;
        result = data;
      } else {
        // INSERT new quote
        const { data, error } = await supabase
          .from('work_order_quotes')
          .insert(nteData)
          .select(`*, creator:users!work_order_quotes_created_by_fkey(first_name, last_name)`)
          .single();

        if (error) throw error;
        result = data;
      }

      // VERBAL → Immediately update work order NTE
      // WRITTEN → Do NOT update NTE - keep old NTE until approved
      if (isVerbal) {
        const newNteValue = isReconciliation ? reconciliation.total : projectedTotal;
        const { error: updateError } = await supabase
          .from('work_orders')
          .update({ nte: newNteValue })
          .eq('wo_id', workOrder.wo_id);

        if (updateError) console.error('Error updating work order NTE (verbal):', updateError);
      }

      // Written NTE → put the "Submit NTE Request" row in the Approvals tab
      // now, not after the next 15-minute sweep. The producer applies its own
      // rules; this only removes the wait. Best effort — the sweep is the net.
      if (!isVerbal && result?.nte_status === 'pending') {
        try {
          await apiFetch(`/api/cbre/queue-nte-requests?wo_id=${encodeURIComponent(workOrder.wo_id)}&limit=1`, { method: 'POST' });
        } catch (e) {
          console.warn('queue-nte-requests (now) failed, the sweep will pick it up:', e?.message || e);
        }
      }

      alert(editMode ? '✅ NTE Increase updated!' : '✅ NTE Increase request created!');
      onSave(result);
    } catch (err) {
      console.error('Error saving NTE increase:', err);
      alert('❌ Error: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Approve a written NTE (admin action)
  const handleApproveWrittenNTE = async () => {
    if (!existingQuote) return;
    
    const approverName = prompt('Enter the name of the person who approved this NTE:');
    if (!approverName) return;

    try {
      setSaving(true);
      const newNte = parseFloat(existingQuote.new_nte_amount) || projectedTotal;

      // Update quote status
      const { error: quoteError } = await supabase
        .from('work_order_quotes')
        .update({
          nte_status: 'approved',
          approved_at: new Date().toISOString(),
          approved_by: approverName,
          updated_at: new Date().toISOString()
        })
        .eq('quote_id', existingQuote.quote_id);

      if (quoteError) throw quoteError;

      // NOW update the work order NTE
      const { error: woError } = await supabase
        .from('work_orders')
        .update({ nte: newNte })
        .eq('wo_id', workOrder.wo_id);

      if (woError) throw woError;

      alert(`✅ NTE approved! New NTE: $${newNte.toFixed(2)}`);
      onSave({ ...existingQuote, nte_status: 'approved', approved_by: approverName });
    } catch (err) {
      console.error('Error approving NTE:', err);
      alert('❌ Error: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Mark a written NTE as uploaded to CBRE (pending → submitted)
  const handleMarkSubmitted = async () => {
    if (!existingQuote) return;
    const submitter = prompt('Mark this NTE Increase as uploaded to CBRE.\nEnter your name:');
    if (!submitter) return;
    try {
      setSaving(true);
      await markSubmittedToCBRE(supabase, existingQuote.quote_id, submitter);
      alert('✅ Marked as submitted to CBRE — now waiting on CBRE approval.');
      onSave({ ...existingQuote, nte_status: 'submitted' });
    } catch (err) {
      console.error('Error marking submitted:', err);
      alert('❌ Error: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const isWrittenPending = editMode && existingQuote && 
    !existingQuote.is_verbal_nte && 
    (existingQuote.nte_status === 'pending' || !existingQuote.nte_status);
  const isWrittenSubmitted = editMode && existingQuote &&
    !existingQuote.is_verbal_nte &&
    existingQuote.nte_status === 'submitted';
  const canApproveNTE = isWrittenPending || isWrittenSubmitted;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-[60] p-4 overflow-y-auto">
      <div className="bg-[#0d0d14] rounded-lg max-w-4xl w-full my-8">
        {/* Header */}
        <div className="sticky top-0 bg-[#0d0d14] border-b border-[#2d2d44] p-6 flex justify-between items-center z-10 rounded-t-lg">
          <div>
            <h2 className="text-2xl font-bold text-yellow-400">
              💰 {editMode ? 'Edit NTE Increase Request' : 'Create NTE Increase Request'}
            </h2>
            <p className="text-sm text-slate-400 mt-1">Work Order: {workOrder.wo_number}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white text-3xl leading-none">×</button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6 max-h-[calc(100vh-200px)] overflow-y-auto">

          {/* Follow-up NTE increase context */}
          {isFollowUp && (
            <div className={`rounded-lg p-4 border-2 ${priorNotApproved ? 'bg-orange-900 border-orange-500' : 'bg-blue-900 border-blue-500'}`}>
              <div className="flex items-start gap-3">
                <span className="text-2xl flex-shrink-0">{priorNotApproved ? '⚠️' : 'ℹ️'}</span>
                <div className="text-sm">
                  <h3 className="font-bold mb-1">Follow-up NTE Increase #{sequenceNumber}</h3>
                  <p className="leading-relaxed">
                    This builds on the current ceiling of <strong>${baselineNTE.toFixed(2)}</strong> from the previous increase. The new work below is added on top of it.
                  </p>
                  {priorNotApproved && (
                    <p className="mt-2 text-orange-200">
                      Heads up: the previous increase isn't approved yet (status: <strong>{nteChain.latestStatus || 'pending'}</strong>). This request chains on its requested amount — if that one changes, revisit this one.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ⚠️ WARNING BANNER */}
          <div className="bg-amber-900 border-2 border-amber-500 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <span className="text-2xl flex-shrink-0">⚠️</span>
              <div>
                <h3 className="font-bold text-amber-300 text-sm mb-1">IMPORTANT – Before Creating This Request</h3>
                <p className="text-amber-100 text-sm leading-relaxed">
                  ALL technicians on this ticket must have entered their complete data before this NTE Increase Request is created. 
                  This includes all hours worked, materials, mileage, and return trip home. 
                  Written approvals may take time and verbal approvals may not be granted immediately – all current costs must be fully recorded first.
                </p>
              </div>
            </div>
          </div>

          {/* 🔄 MODE TOGGLE (Superuser only) */}
          {canUseReconciliationMode && !editMode && (
            <div className="bg-[#1e1e2e] border-2 border-purple-600 rounded-lg p-4">
              <h3 className="font-bold text-sm text-purple-300 mb-3">⚙️ Request Mode (Superuser)</h3>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setRequestMode('estimate')}
                  className={`p-3 rounded-lg font-semibold text-sm transition border-2 ${
                    requestMode === 'estimate'
                      ? 'bg-yellow-700 border-yellow-400 text-white'
                      : 'bg-[#0d0d14] border-[#3d3d5e] text-slate-400 hover:border-[#3d3d5e]'
                  }`}
                >
                  📊 Estimate Mode
                  <div className="text-xs font-normal mt-1 opacity-90">Forward-looking (default)</div>
                </button>
                <button
                  type="button"
                  onClick={() => setRequestMode('reconciliation')}
                  className={`p-3 rounded-lg font-semibold text-sm transition border-2 ${
                    requestMode === 'reconciliation'
                      ? 'bg-purple-700 border-purple-400 text-white'
                      : 'bg-[#0d0d14] border-[#3d3d5e] text-slate-400 hover:border-[#3d3d5e]'
                  }`}
                >
                  🔄 Reconciliation Mode
                  <div className="text-xs font-normal mt-1 opacity-90">Work already complete</div>
                </button>
              </div>
              {isReconciliation && (
                <p className="text-xs text-purple-300 mt-3 leading-relaxed">
                  💡 Reconciliation Mode: Enter the FINAL actual costs (pre-filled from logged hours).
                  The amount over the original NTE will automatically be declared as the additional cost requested.
                </p>
              )}
            </div>
          )}

          {/* Edit-mode reconciliation indicator */}
          {editMode && existingQuote?.request_type === 'reconciliation' && (
            <div className="bg-purple-900 border-2 border-purple-500 rounded-lg p-3 text-center">
              <span className="font-bold text-purple-200">🔄 Reconciliation Mode Request</span>
            </div>
          )}

          {/* NTE Type Selection */}
          <div className="bg-[#1e1e2e] rounded-lg p-4">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.is_verbal_nte}
                onChange={(e) => setFormData({ ...formData, is_verbal_nte: e.target.checked })}
                className="w-5 h-5"
              />
              <div>
                <span className="font-semibold">📞 Verbal NTE Approval</span>
                <p className="text-sm text-slate-400">Check if this increase was verbally approved – NTE will be updated immediately</p>
              </div>
            </label>
            {!formData.is_verbal_nte && (
              <p className="text-sm text-blue-400 mt-2 ml-8">
                📄 Written NTE – The current NTE will remain unchanged until this request is formally approved.
              </p>
            )}

            {formData.is_verbal_nte && (
              <div className="mt-3">
                <label className="block text-sm text-slate-400 mb-1">Approved By (Name)</label>
                <input
                  type="text"
                  value={formData.verbal_approved_by}
                  onChange={(e) => setFormData({ ...formData, verbal_approved_by: e.target.value })}
                  placeholder="Enter name of person who approved"
                  className="w-full bg-[#2d2d44] text-white px-4 py-2 rounded-lg"
                />
              </div>
            )}
          </div>

          {/* Description */}
          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="block text-sm text-slate-400">
                Description of Additional Work <span className="text-red-400">*</span>
              </label>
              {billableComments(workOrder).trim() && (
                <button
                  type="button"
                  onClick={fillFromComments}
                  className="text-xs bg-purple-700 hover:bg-purple-600 text-white px-3 py-1 rounded transition"
                  title="Copy the technicians' comments (not the activity log) into the description"
                >
                  ✨ Auto-fill from comments
                </button>
              )}
            </div>
            <textarea
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              placeholder={
                isReconciliation
                  ? "Describe the work that was completed and why it exceeded the original NTE..."
                  : "Describe the additional work that requires NTE increase..."
              }
              className="w-full bg-[#1e1e2e] text-white px-4 py-2 rounded-lg"
              rows={isReconciliation ? "6" : "3"}
            />
          </div>

          {/* CURRENT COSTS ACCRUED (Blue Box) - shown in BOTH modes for reference */}
          <div className="bg-blue-900 border-2 border-blue-600 rounded-lg p-4">
            <h3 className="font-bold text-lg text-blue-300 mb-3">
              📊 CURRENT COSTS ACCRUED {isReconciliation && <span className="text-sm font-normal text-blue-400">(reference – from logged data)</span>}
            </h3>
            {loadingCosts ? (
              <div className="text-center py-4 text-slate-400">Calculating costs...</div>
            ) : (
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span>RT Hours ({currentCosts.totalRT.toFixed(2)} hrs × $64)</span>
                  <span className="font-semibold">${(currentCosts.totalRT * RATES.RT).toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>OT Hours ({currentCosts.totalOT.toFixed(2)} hrs × $96)</span>
                  <span className="font-semibold">${(currentCosts.totalOT * RATES.OT).toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-yellow-300">
                  <span>Admin Fee (2 hours × $64)</span>
                  <span className="font-semibold">${currentCosts.admin.toFixed(2)}</span>
                </div>
                <div className="flex justify-between font-semibold border-t border-blue-700 pt-1">
                  <span>Total Labor</span>
                  <span>${currentCosts.labor.toFixed(2)}</span>
                </div>

                {/* Materials breakdown */}
                <div className="pt-2">
                  <div className="flex justify-between text-sm">
                    <span>EMF Material (company)</span>
                    <span>${(currentCosts.emfMaterialBase || 0).toFixed(2)}</span>
                  </div>
                  {(currentCosts.techMaterialBase || 0) > 0 && (
                    <div className="flex justify-between text-sm text-orange-400">
                      <span>Tech Material (reimbursable)</span>
                      <span>${currentCosts.techMaterialBase.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold">
                    <span>Materials (with 25% markup)</span>
                    <span>${currentCosts.materials.toFixed(2)}</span>
                  </div>
                </div>

                <div className="flex justify-between">
                  <span>Equipment (with 25% markup)</span>
                  <span className="font-semibold">${currentCosts.equipment.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Rental (with 25% markup)</span>
                  <span className="font-semibold">${currentCosts.rental.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Trailer (with 25% markup)</span>
                  <span className="font-semibold">${currentCosts.trailer.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Mileage ({currentCosts.totalMiles.toFixed(1)} mi × $1.00)</span>
                  <span className="font-semibold">${currentCosts.mileage.toFixed(2)}</span>
                </div>
                {(currentCosts.extrasBilled || 0) > 0 && (
                  <div className="flex justify-between text-amber-300">
                    <span>External costs ({(currentCosts.extrasItems || []).length} item{(currentCosts.extrasItems || []).length === 1 ? '' : 's'}, with markup)</span>
                    <span className="font-semibold">${currentCosts.extrasBilled.toFixed(2)}</span>
                  </div>
                )}
                <div className="border-t border-blue-700 pt-2 mt-2 flex justify-between text-lg font-bold text-blue-300">
                  <span>CURRENT TOTAL:</span>
                  <span>${currentCosts.total.toFixed(2)}</span>
                </div>
              </div>
            )}
          </div>

          {/* ====================================================== */}
          {/* ESTIMATE MODE: Additional Work Estimate (Yellow Box)    */}
          {/* ====================================================== */}
          {!isReconciliation && (
            <div className="bg-yellow-900 border-2 border-yellow-600 rounded-lg p-4">
              <h3 className="font-bold text-lg text-yellow-300 mb-3">🔧 ADDITIONAL WORK ESTIMATE</h3>
              
              {/* # Technicians */}
              <div className="mb-3">
                <label className="block text-sm text-slate-300 mb-1"># of Technicians</label>
                <input
                  type="number"
                  min="1"
                  value={formData.estimated_techs}
                  onChange={(e) => setFormData({ ...formData, estimated_techs: e.target.value })}
                  className="w-32 bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                />
              </div>

              {/* Labor */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Regular Hours (per tech)</label>
                  <input
                    type="number" step="0.5"
                    value={formData.hours_regular}
                    onChange={(e) => setFormData({ ...formData, hours_regular: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">
                    {parseInt(formData.estimated_techs) || 1} tech(s) × {parseFloat(formData.hours_regular) || 0} hrs × ${RATES.RT} = ${((parseInt(formData.estimated_techs) || 1) * (parseFloat(formData.hours_regular) || 0) * RATES.RT).toFixed(2)}
                  </p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Overtime Hours (per tech)</label>
                  <input
                    type="number" step="0.5"
                    value={formData.hours_overtime}
                    onChange={(e) => setFormData({ ...formData, hours_overtime: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">
                    {parseInt(formData.estimated_techs) || 1} tech(s) × {parseFloat(formData.hours_overtime) || 0} hrs × $96 = ${((parseInt(formData.estimated_techs) || 1) * (parseFloat(formData.hours_overtime) || 0) * 96).toFixed(2)}
                  </p>
                </div>
              </div>

              {/* Materials & Equipment */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Materials Cost</label>
                  <input
                    type="number" step="0.01"
                    value={formData.materials_base}
                    onChange={(e) => setFormData({ ...formData, materials_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(formData.materials_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Equipment Cost</label>
                  <input
                    type="number" step="0.01"
                    value={formData.equipment_base}
                    onChange={(e) => setFormData({ ...formData, equipment_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(formData.equipment_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
              </div>

              {/* Rental & Trailer */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Rental Cost</label>
                  <input
                    type="number" step="0.01"
                    value={formData.rental_base}
                    onChange={(e) => setFormData({ ...formData, rental_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(formData.rental_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Trailer Cost</label>
                  <input
                    type="number" step="0.01"
                    value={formData.trailer_base}
                    onChange={(e) => setFormData({ ...formData, trailer_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(formData.trailer_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
              </div>

              {/* Mileage */}
              <div className="mb-3">
                <label className="block text-sm text-slate-300 mb-1">Additional Miles</label>
                <input
                  type="number" step="0.1"
                  value={formData.miles}
                  onChange={(e) => setFormData({ ...formData, miles: e.target.value })}
                  className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                />
                <p className="text-xs text-slate-400 mt-1">× $1.00/mi = ${(parseFloat(formData.miles) * 1.00).toFixed(2)}</p>
              </div>

              {/* Additional cost lines — anything the standard rows cannot hold:
                  shop fabrication, subcontractor quote, equipment rental quote,
                  transport. Amount = what we bill (markup already inside). */}
              <div className="mb-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-sm text-slate-300">Additional cost lines <span className="text-xs text-slate-500">(external / fixed-price items, amount as billed)</span></label>
                  <button type="button" onClick={() => setExtraLines([...extraLines, { description: '', amount: '' }])}
                    className="text-xs bg-[#2d2d44] hover:bg-[#3d3d54] text-white px-2 py-1 rounded">+ Line</button>
                </div>
                {extraLines.map((l, i) => (
                  <div key={i} className="flex gap-2 mb-1">
                    <input value={l.description} placeholder="e.g. Fabrication of 2 x SOR-01 tables (shop)"
                      onChange={(e) => setExtraLines(extraLines.map((x, j) => j === i ? { ...x, description: e.target.value } : x))}
                      className="flex-1 bg-[#1e1e2e] text-white px-3 py-2 rounded-lg text-sm" />
                    <input type="number" step="0.01" min="0" value={l.amount} placeholder="0.00"
                      onChange={(e) => setExtraLines(extraLines.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))}
                      className="w-32 bg-[#1e1e2e] text-white px-3 py-2 rounded-lg text-sm text-right" />
                    <button type="button" onClick={() => setExtraLines(extraLines.filter((_, j) => j !== i))}
                      className="bg-red-700 hover:bg-red-800 text-white px-2 rounded-lg text-sm">✕</button>
                  </div>
                ))}
                {extraLines.length > 0 && (
                  <p className="text-xs text-slate-400 mt-1">Additional lines total: ${additional.extras.toFixed(2)}</p>
                )}
              </div>

              {/* Additional Work Total */}
              <div className="border-t border-yellow-700 pt-3 mt-3">
                <div className="flex justify-between text-lg font-bold text-yellow-300">
                  <span>ADDITIONAL WORK TOTAL:</span>
                  <span>${additional.total.toFixed(2)}</span>
                </div>
                <p className="text-xs text-slate-400 mt-1">Note: No admin fee for additional work (already in current costs)</p>
              </div>
            </div>
          )}

          {/* ====================================================== */}
          {/* RECONCILIATION MODE: Final Actual Costs (Purple Box)    */}
          {/* ====================================================== */}
          {isReconciliation && (
            <div className="bg-purple-900 border-2 border-purple-600 rounded-lg p-4">
              <h3 className="font-bold text-lg text-purple-300 mb-1">🔄 FINAL ACTUAL COSTS</h3>
              <p className="text-xs text-purple-400 mb-3">Pre-filled from logged data. Adjust if final numbers differ.</p>

              {/* Labor */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total RT Hours (all techs)</label>
                  <input
                    type="number" step="0.25"
                    value={reconciliationCosts.rt_hours}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, rt_hours: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">
                    {parseFloat(reconciliationCosts.rt_hours) || 0} hrs × ${RATES.RT} = ${((parseFloat(reconciliationCosts.rt_hours) || 0) * RATES.RT).toFixed(2)}
                  </p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total OT Hours (all techs)</label>
                  <input
                    type="number" step="0.25"
                    value={reconciliationCosts.ot_hours}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, ot_hours: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">
                    {parseFloat(reconciliationCosts.ot_hours) || 0} hrs × $96 = ${((parseFloat(reconciliationCosts.ot_hours) || 0) * 96).toFixed(2)}
                  </p>
                </div>
              </div>

              <div className="text-xs text-yellow-300 mb-3 px-1">
                + Admin Fee ({reconciliation.admin > 0 ? `${reconciliation.admin / RATES.RT} hrs × $${RATES.RT}` : 'none for this client'}) = ${reconciliation.admin.toFixed(2)} automatically included
              </div>

              {/* Materials & Equipment */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total Materials Cost (base)</label>
                  <input
                    type="number" step="0.01"
                    value={reconciliationCosts.materials_base}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, materials_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(reconciliationCosts.materials_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total Equipment Cost (base)</label>
                  <input
                    type="number" step="0.01"
                    value={reconciliationCosts.equipment_base}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, equipment_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(reconciliationCosts.equipment_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
              </div>

              {/* Rental & Trailer */}
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total Rental Cost (base)</label>
                  <input
                    type="number" step="0.01"
                    value={reconciliationCosts.rental_base}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, rental_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(reconciliationCosts.rental_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1">Total Trailer Cost (base)</label>
                  <input
                    type="number" step="0.01"
                    value={reconciliationCosts.trailer_base}
                    onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, trailer_base: e.target.value })}
                    className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                  />
                  <p className="text-xs text-slate-400 mt-1">+ 25% = ${(parseFloat(reconciliationCosts.trailer_base) * RATES.MARKUP).toFixed(2)}</p>
                </div>
              </div>

              {/* Mileage */}
              <div className="mb-3">
                <label className="block text-sm text-slate-300 mb-1">Total Miles (all techs)</label>
                <input
                  type="number" step="0.1"
                  value={reconciliationCosts.miles}
                  onChange={(e) => setReconciliationCosts({ ...reconciliationCosts, miles: e.target.value })}
                  className="w-full bg-[#1e1e2e] text-white px-3 py-2 rounded-lg"
                />
                <p className="text-xs text-slate-400 mt-1">× $1.00/mi = ${(parseFloat(reconciliationCosts.miles) * 1.00).toFixed(2)}</p>
              </div>

              {/* Final Actual Total */}
              <div className="border-t border-purple-700 pt-3 mt-3">
                <div className="flex justify-between text-lg font-bold text-purple-300">
                  <span>FINAL ACTUAL TOTAL:</span>
                  <span>${reconciliation.total.toFixed(2)}</span>
                </div>
                <p className="text-xs text-slate-400 mt-1">Includes admin fee + 25% markup on materials/equipment/rental/trailer</p>
              </div>
            </div>
          )}

          {/* 💵 BILLING MODE: fixed quote vs T&M (estimate mode only) */}
          {!isReconciliation && (
            <div className="bg-[#1e1e2e] border-2 border-emerald-600 rounded-lg p-4">
              <h3 className="font-bold text-sm text-emerald-300 mb-3">🧾 How will CBRE be billed?</h3>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, billing_mode: 'actual' })}
                  className={`p-3 rounded-lg font-semibold text-sm transition border-2 ${
                    formData.billing_mode !== 'fixed'
                      ? 'bg-blue-700 border-blue-400 text-white'
                      : 'bg-[#0d0d14] border-[#3d3d5e] text-slate-400 hover:border-[#3d3d5e]'
                  }`}
                >
                  📊 T&M / Estimate
                  <div className="text-xs font-normal mt-1 opacity-90">Bill actual costs (capped by NTE)</div>
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, billing_mode: 'fixed' })}
                  className={`p-3 rounded-lg font-semibold text-sm transition border-2 ${
                    formData.billing_mode === 'fixed'
                      ? 'bg-emerald-700 border-emerald-400 text-white'
                      : 'bg-[#0d0d14] border-[#3d3d5e] text-slate-400 hover:border-[#3d3d5e]'
                  }`}
                >
                  💵 Fixed Quote
                  <div className="text-xs font-normal mt-1 opacity-90">Bill the quote amount as-is</div>
                </button>
              </div>
              {formData.billing_mode === 'fixed' && (
                <p className="text-xs text-emerald-300 mt-3 leading-relaxed">
                  💡 Fixed Quote: the invoice uses this quote's amount regardless of final actual costs. The invoice team sees a clear FIXED badge.
                </p>
              )}
            </div>
          )}

          {/* ====================================================== */}
          {/* SUMMARY (Green Box) - changes based on mode             */}
          {/* ====================================================== */}
          <div className="bg-green-900 border-2 border-green-600 rounded-lg p-4">
            <h3 className="font-bold text-lg text-green-300 mb-3">
              💰 {isReconciliation ? 'NTE RECONCILIATION SUMMARY' : 'NTE INCREASE SUMMARY'}
            </h3>
            <div className="space-y-2">
              {isReconciliation ? (
                <>
                  <div className="flex justify-between text-sm">
                    <span>Final Actual Total:</span>
                    <span className="font-semibold text-purple-300">${reconciliation.total.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>− Original NTE Budget:</span>
                    <span className="font-semibold text-slate-300">${originalNTE.toFixed(2)}</span>
                  </div>
                  <div className="border-t border-green-700 pt-2 mt-2 flex justify-between text-lg font-bold">
                    <span className={overageAmount > 0 ? 'text-red-300' : 'text-green-300'}>
                      {overageAmount > 0 ? 'ADDITIONAL COST NEEDED:' : 'WITHIN BUDGET:'}
                    </span>
                    <span className={overageAmount > 0 ? 'text-red-300' : 'text-green-300'}>
                      ${overageAmount > 0 ? overageAmount.toFixed(2) : (originalNTE - reconciliation.total).toFixed(2)}
                    </span>
                  </div>
                </>
              ) : isFollowUp ? (
                <>
                  <div className="flex justify-between text-sm">
                    <span>Previous NTE (current ceiling):</span>
                    <span className="font-semibold text-blue-300">${baselineNTE.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>+ Additional Work Estimate:</span>
                    <span className="font-semibold text-yellow-300">${additional.total.toFixed(2)}</span>
                  </div>
                  <div className="border-t border-green-700 pt-2 mt-2 flex justify-between text-lg font-bold text-green-300">
                    <span>NEW NTE NEEDED:</span>
                    <span>${projectedTotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-400 mt-1">
                    <span>Accrued so far (reference only):</span>
                    <span>${currentCosts.total.toFixed(2)}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between text-sm">
                    <span>Current Costs Accrued:</span>
                    <span className="font-semibold text-blue-300">${currentCosts.total.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>+ Additional Work Estimate:</span>
                    <span className="font-semibold text-yellow-300">${additional.total.toFixed(2)}</span>
                  </div>
                  <div className="border-t border-green-700 pt-2 mt-2 flex justify-between text-lg font-bold text-green-300">
                    <span>PROJECTED TOTAL COST:</span>
                    <span>${projectedTotal.toFixed(2)}</span>
                  </div>
                </>
              )}

              {/* Budget Comparison */}
              <div className="mt-4 pt-4 border-t border-green-700">
                {!isReconciliation && (
                  <div className="flex justify-between text-sm text-slate-300 mb-2">
                    <span>{isFollowUp ? 'Current NTE (ceiling):' : 'Original NTE Budget:'}</span>
                    <span>${originalNTE.toFixed(2)}</span>
                  </div>
                )}
                {isOverBudget ? (
                  <div className="bg-red-900 text-red-200 rounded-lg p-3 text-center">
                    <div className="font-bold text-lg">
                      {isReconciliation ? '⚠️ NTE INCREASE REQUIRED' : '⚠️ NEW NTE NEEDED'}
                    </div>
                    <div className="text-2xl font-bold mt-1">${projectedTotal.toFixed(2)}</div>
                    <p className="text-xs mt-1">Over budget by ${(projectedTotal - originalNTE).toFixed(2)}</p>
                    {formData.is_verbal_nte && (
                      <p className="text-xs mt-1 text-orange-300">📞 Verbal – NTE will be updated immediately upon save</p>
                    )}
                    {!formData.is_verbal_nte && (
                      <p className="text-xs mt-1 text-blue-300">📄 Written – Current NTE stays at ${originalNTE.toFixed(2)} until approved</p>
                    )}
                  </div>
                ) : (
                  <div className="bg-green-800 text-green-200 rounded-lg p-3 text-center">
                    <div className="font-bold">✓ Within Budget</div>
                    {isReconciliation ? (
                      <p className="text-sm mt-1">No NTE increase needed – under budget by ${(originalNTE - projectedTotal).toFixed(2)}</p>
                    ) : (
                      <p className="text-sm mt-1">Remaining: ${(originalNTE - projectedTotal).toFixed(2)}</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Additional Notes */}
          <div>
            <label className="block text-sm text-slate-400 mb-1">Additional Notes (Optional)</label>
            <textarea
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="Any additional notes or details..."
              className="w-full bg-[#1e1e2e] text-white px-4 py-2 rounded-lg"
              rows="2"
            />
          </div>

          {/* Action Buttons */}
          <div className="flex gap-3 pt-4 border-t border-[#2d2d44]">
            <button
              onClick={handleSubmit}
              disabled={saving || !formData.description.trim() || (isReconciliation && overageAmount <= 0)}
              className="flex-1 bg-green-600 hover:bg-green-700 disabled:bg-[#2d2d44] disabled:cursor-not-allowed px-6 py-3 rounded-lg font-bold text-lg transition"
            >
              {saving 
                ? '⏳ Saving...' 
                : editMode 
                  ? '✅ Update NTE Increase' 
                  : isReconciliation
                    ? '✅ Submit Reconciliation Request'
                    : '✅ Create NTE Increase Request'}
            </button>
            
            {/* Mark as uploaded to CBRE (pending → submitted) */}
            {isWrittenPending && (
              <button
                onClick={handleMarkSubmitted}
                disabled={saving}
                className="bg-yellow-600 hover:bg-yellow-500 disabled:bg-[#2d2d44] px-6 py-3 rounded-lg font-bold transition"
                title="Mark this NTE increase as uploaded to CBRE"
              >
                📤 Submitted to CBRE
              </button>
            )}

            {/* Approve - available once pending or submitted to CBRE */}
            {canApproveNTE && (
              <button
                onClick={handleApproveWrittenNTE}
                disabled={saving}
                className="bg-blue-600 hover:bg-blue-700 disabled:bg-[#2d2d44] px-6 py-3 rounded-lg font-bold transition"
              >
                ✅ Approve NTE
              </button>
            )}
            
            <button
              onClick={onClose}
              disabled={saving}
              className="bg-[#2d2d44] hover:bg-[#1e1e2e] disabled:bg-[#3d3d5e] px-6 py-3 rounded-lg font-semibold transition"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
