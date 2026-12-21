// app/dashboard/page.js
'use client';

import { useState, useEffect, Suspense, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { getSupabase } from '@/lib/supabase';
import WorkOrdersView from './components/WorkOrdersView';
import AvailabilityView from './components/AvailabilityView';
import MissingHoursView from './components/MissingHoursView';
import WorkOrderDetailModal from './components/WorkOrderDetailModal';
import NewWorkOrderModal from './components/NewWorkOrderModal';
import ImportModal from '../components/ImportModal';
import GlobalWOSearch from '../components/GlobalWOSearch';
import { CalendarView } from './components/calendar';
import ProfitabilityView from './components/ProfitabilityView';
import CashFlowView from './components/CashFlowView';
import PerformanceView from './components/PerformanceView';
import UPSEscalationView from './components/UPSEscalationView';
import SyncView from './components/SyncView';
import CBREDataEntryView from './components/CBREDataEntryView';
import ReviewQueueView from './components/ReviewQueueView';
import ApprovalsView from './components/ApprovalsView';
import { fetchWorkOrders, fetchUsers } from './utils/dataFetchers';
import { useCurrentUser } from '../components/CurrentUserContext';
import ArchiveView from './components/ArchiveView';
import { calculateStats } from './utils/calculations';
import { parseDate } from '@/lib/dates';
import { homeViewFor } from '@/lib/uiThemes';
import { TodayView, PipelineView, CockpitView, useTodayData } from './components/today';

// One shared browser client (lib/supabase) — a client per file meant ~20
// GoTrue instances fighting over the same session storage.
const supabase = getSupabase();


function DashboardContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user: currentUser, isSuperuser, isAdmin, uiTheme } = useCurrentUser();   // resolved once by AppShell
  // No ?view= → the theme's home screen: Work Orders on classic, Today on the
  // Today theme (lib/uiThemes.js). An explicit ?view= always wins.
  const activeView = searchParams.get('view') || homeViewFor(uiTheme);
  const todayTheme = uiTheme === 'today';

  const [workOrders, setWorkOrders] = useState([]);
  const [users, setUsers] = useState([]);
  const [selectedWO, setSelectedWO] = useState(null);
  const [showNewWOModal, setShowNewWOModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [loading, setLoading] = useState(true);
  const [missingHoursCount, setMissingHoursCount] = useState(0);
  const [showMobileWarning, setShowMobileWarning] = useState(false);
  const [stats, setStats] = useState({
    total: 0, pending: 0, assigned: 0, in_progress: 0,
    completed: 0, tech_review: 0, return_trip: 0,
    pending_cbre_quote: 0, quoted: 0, quote_approved: 0
  });

  // Deep link from a notification e-mail: /dashboard?wo=C3272452 opens that
  // work order straight away. The office gets these mails for tickets that are
  // often NOT in the open list any more (acknowledged, invoiced, escalated),
  // so when it is not among the loaded ones it is fetched by number rather
  // than silently doing nothing.
  const deepLinkedWO = useRef(null);
  useEffect(() => {
    const target = (searchParams.get('wo') || '').trim().toUpperCase();
    if (!target || deepLinkedWO.current === target) return;
    if (loading) return;
    deepLinkedWO.current = target;

    const openIt = async () => {
      const inList = workOrders.find(w => String(w.wo_number || '').toUpperCase() === target);
      if (inList) { setSelectedWO(inList); return; }
      const { data } = await supabase
        .from('work_orders')
        .select('*, lead_tech:users!lead_tech_id(first_name, last_name, email)')
        .eq('wo_number', target)
        .maybeSingle();
      if (data) setSelectedWO(data);
      else alert(`Work order ${target} is not in FSM.`);
    };
    openIt();
  }, [searchParams, loading, workOrders]);



  const chunkArray = (array, size) => {
    const chunks = [];
    for (let i = 0; i < array.length; i += size) chunks.push(array.slice(i, i + size));
    return chunks;
  };

  useEffect(() => {
    loadInitialData();
  }, []);

  useEffect(() => {
    const check = () => {
      const isMobile = window.innerWidth < 768;
      if (isMobile && !sessionStorage.getItem('mobileDashboardWarningShown')) {
        setShowMobileWarning(true);
        sessionStorage.setItem('mobileDashboardWarningShown', 'true');
      }
    };
    check();
  }, []);

  useEffect(() => {
    if (workOrders.length > 0) calculateMissingHoursCount();
  }, [workOrders]);

  const loadInitialData = async () => {
    setLoading(true);
    const [workOrdersData, usersData] = await Promise.all([
      fetchWorkOrders(supabase),
      fetchUsers(supabase)
    ]);
    setWorkOrders(workOrdersData);
    setUsers(usersData);
    setStats(calculateStats(workOrdersData));
    setLoading(false);
  };

  // Coalesced: the detail modal calls this after every field save; a burst of
  // saves now results in one reload (plus one trailing reload if a call came
  // in while a reload was running) instead of a full reload per call.
  const refreshInFlight = useRef(null);
  const refreshQueued = useRef(false);
  const refreshWorkOrders = async () => {
    if (refreshInFlight.current) { refreshQueued.current = true; return refreshInFlight.current; }
    refreshInFlight.current = (async () => {
      try {
        do {
          refreshQueued.current = false;
          const workOrdersData = await fetchWorkOrders(supabase);
          setWorkOrders(workOrdersData);
          setStats(calculateStats(workOrdersData));
        } while (refreshQueued.current);
      } finally {
        refreshInFlight.current = null;
      }
    })();
    return refreshInFlight.current;
  };

  const calculateMissingHoursCount = async () => {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - 30);
      const eligibleWOs = workOrders.filter(wo => {
        return wo.lead_tech_id &&
          ['assigned', 'in_progress', 'completed'].includes(wo.status) &&
          (parseDate(wo.date_entered || wo.created_at) || 0) >= cutoffDate;
      });
      if (eligibleWOs.length === 0) { setMissingHoursCount(0); return; }

      // fetchWorkOrders already aggregated daily_hours_log + assignments into
      // total_hours_* — no need for 15 extra chunked queries on every refresh.
      const hasHours = (wo) => {
        if (typeof wo.total_hours_regular === 'number' || typeof wo.total_hours_overtime === 'number') {
          return ((wo.total_hours_regular || 0) + (wo.total_hours_overtime || 0)) > 0;
        }
        return ((parseFloat(wo.hours_regular) || 0) + (parseFloat(wo.hours_overtime) || 0)) > 0;
      };
      setMissingHoursCount(eligibleWOs.filter(wo => !hasHours(wo)).length);
    } catch { setMissingHoursCount(0); }
  };

  const handleMissingHoursClick = () => router.push('/dashboard?view=missing-hours');

  // Today theme: the three new views share one model (invoices, approvals,
  // today's clock-ins, aging) on top of the open list already loaded above.
  // Only fetched while one of them is on screen.
  const todayViewActive = ['today', 'pipeline', 'cockpit'].includes(activeView);
  const todayData = useTodayData(supabase, workOrders, users, { enabled: todayViewActive && !loading });
  const goView = (view, params = {}) => {
    const q = new URLSearchParams({ view, ...params });
    router.push(`/dashboard?${q.toString()}`);
  };

  const renderActiveView = () => {
    // The nav hides Archive for non-admins; this stops the URL from working
    // too, by sending them to the work order list instead. Not a security
    // boundary — work_orders has no RLS — but it keeps the tab out of reach
    // of anyone who should not be in it.
    const view = activeView === 'archive' && !isAdmin ? 'workorders' : activeView;
    switch (view) {
      case 'today':
        return <TodayView data={todayData} users={users} currentUser={currentUser} loading={loading} supabase={supabase}
          onSelectWorkOrder={setSelectedWO} onNewWorkOrder={() => setShowNewWOModal(true)} goView={goView} />;
      case 'pipeline':
        return <PipelineView data={todayData} loading={loading} supabase={supabase} onSelectWorkOrder={setSelectedWO}
          initialColumn={searchParams.get('col')} goView={goView} />;
      case 'cockpit':
        return <CockpitView data={todayData} users={users} loading={loading} supabase={supabase} onSelectWorkOrder={setSelectedWO} goView={goView} />;
      case 'calendar':
        return <CalendarView workOrders={workOrders} users={users} supabase={supabase} refreshWorkOrders={refreshWorkOrders} onSelectWorkOrder={setSelectedWO} currentUser={currentUser} />;
      case 'missing-hours':
        return <MissingHoursView workOrders={workOrders} users={users} supabase={supabase} onSelectWorkOrder={setSelectedWO} refreshWorkOrders={refreshWorkOrders} />;
      case 'availability':
        return <AvailabilityView supabase={supabase} users={users} />;
      case 'profitability':
        return <ProfitabilityView currentUser={currentUser} />;
      case 'cash-flow':
        return <CashFlowView currentUser={currentUser} />;
      case 'performance':
        return <PerformanceView currentUser={currentUser} onSelectWorkOrder={setSelectedWO} />;
      case 'ups-escalation':
        return <UPSEscalationView currentUser={currentUser} />;
      case 'cbre-sync':
        return <SyncView currentUser={currentUser} />;
      case 'cbre-data-entry':
        return <CBREDataEntryView currentUser={currentUser} onSelectWorkOrder={setSelectedWO} />;
      case 'approvals':
        return <ApprovalsView userInfo={currentUser} />;
      case 'archive':
        return <ArchiveView currentUser={currentUser} isSuperuser={isSuperuser} onSelectWorkOrder={setSelectedWO} />;
      case 'review-queue':
        return <ReviewQueueView currentUser={currentUser} onSelectWorkOrder={setSelectedWO} refreshWorkOrders={refreshWorkOrders} />;
      case 'workorders':
      default:
        return (
          <WorkOrdersView
            workOrders={workOrders} stats={stats} loading={loading}
            users={users} supabase={supabase}
            onSelectWorkOrder={setSelectedWO}
            onNewWorkOrder={() => setShowNewWOModal(true)}
            onImport={() => setShowImportModal(true)}
            refreshWorkOrders={refreshWorkOrders}
            isSuperuser={isSuperuser}
            isAdmin={isAdmin}
            currentUser={currentUser}
            missingHoursCount={missingHoursCount}
            onMissingHoursClick={handleMissingHoursClick}
            onGlobalSearch={() => setShowGlobalSearch(true)}
          />
        );
    }
  };

  return (
    <div className={`min-h-screen ${todayTheme ? 'bg-[#0b0d12] text-[#e6e8ef]' : 'bg-[#0a0a0f] text-slate-200'} p-4 md:p-6`}>
      {renderActiveView()}

      {/* Mobile Warning */}
      {showMobileWarning && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
          <div className="bg-[#0d0d14] border border-[#1e1e2e] rounded-xl p-5 max-w-sm w-full text-center">
            <div className="text-5xl mb-3">📱</div>
            <h2 className="text-lg font-bold mb-2 text-slate-200">Mobile Device Detected</h2>
            <p className="text-slate-400 mb-4 text-sm">The dashboard works best on larger screens. Try the Mobile App instead.</p>
            <div className="flex flex-col gap-2">
              <a href="/mobile" className="bg-blue-600 hover:bg-blue-500 px-4 py-3 rounded-lg font-semibold transition block text-white">📱 Go to Mobile App</a>
              <button onClick={() => setShowMobileWarning(false)} className="bg-[#1e1e2e] border border-[#2d2d44] px-4 py-3 rounded-lg font-semibold transition text-slate-300">Continue to Dashboard</button>
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      {selectedWO && (
        <WorkOrderDetailModal workOrder={selectedWO} users={users} supabase={supabase} currentUser={currentUser} onClose={() => setSelectedWO(null)} refreshWorkOrders={refreshWorkOrders} />
      )}
      {showNewWOModal && (
        <NewWorkOrderModal users={users} supabase={supabase} onClose={() => setShowNewWOModal(false)} refreshWorkOrders={refreshWorkOrders} />
      )}
      {showImportModal && (
        <ImportModal isOpen={showImportModal} onClose={() => setShowImportModal(false)} onImportComplete={refreshWorkOrders} />
      )}
      {showGlobalSearch && (
        <GlobalWOSearch onClose={() => setShowGlobalSearch(false)} />
      )}
    </div>
  );
}

export default function Dashboard() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center text-slate-500 text-sm">Loading...</div>}>
      <DashboardContent />
    </Suspense>
  );
}
