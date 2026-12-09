// components/WorkOrdersList.js - Bilingual Work Orders List (Mobile Responsive) - WITH OFFLINE SUPPORT + SORT/FILTER/SELECT
import { useState, useMemo, useEffect } from 'react';
import { getCheckedInWos, subscribeCheckedIn } from '../utils/checkedInStore';
import { useLanguage } from '../contexts/LanguageContext';
import { translations } from '../utils/translations';
import LanguageToggle from './LanguageToggle';
import ConnectionStatus from './ConnectionStatus';
import WeatherWidget from './WeatherWidget';
import NotificationBell from './NotificationBell';
import { formatDate, calculateAge, getPriorityColor, getPriorityBadge, getStatusBadge } from '../utils/helpers';
import { getClientType, CLIENT_STYLES } from '@/lib/clientType';
import { extractPriorityCode } from '@/lib/priorityCodes';
import { parseDate } from '@/lib/dates';
import { siteAddress } from '@/lib/woAddress';

// Tech filter options (mirror of pcs-mobile/src/lib/workOrderFilters.ts)
const STATUS_OPTS = [
  ['assigned', 'Assigned'], ['in_progress', 'In Progress'], ['pending', 'Pending'],
  ['needs_return', 'Needs Return'], ['return_trip', 'Return Trip'], ['tech_review', '🔍 Tech Review'],
  ['missing_data', '🚩 Missing Data'], ['update_required', '🔵 Update Required'],
];
const CBRE_OPTS = [
  ['escalation', '🚨 Escalation'], ['quote_approved', '✅ Approved'], ['quote_submitted', '📤 Submitted'],
  ['pending_quote', '📋 Pending Quote'], ['quote_rejected', '❌ Quote Rej.'], ['invoice_rejected', '❌ Invoice Rej.'],
  ['reassigned', '🔄 Reassigned'], ['cancelled', '🚫 Cancelled'],
];

export default function WorkOrdersList({
  currentUser,
  workOrders,
  onSelectWO,
  onShowCompleted,
  onShowChangePin,
  onLogout,
  onOpenAvailability,
  // OFFLINE MODE PROPS
  isOnline = true,
  pendingSyncCount = 0,
  syncStatus = 'idle',
  onForceSync = null,
  onDownloadOffline = null,
  cachedCount = 0,
  isDownloading = false,
  lastSyncTime = null,
  failedSyncItems = [],
  onRetryFailed = null
}) {
  const { language } = useLanguage();
  const t = (key) => translations[language]?.[key] || key;
  const [weatherExpanded, setWeatherExpanded] = useState(false);

  // SORT, FILTER, SELECT STATE
  const [showFilters, setShowFilters] = useState(false);
  const [sortBy, setSortBy] = useState('date_entered'); // date_entered, priority, nte, age, status
  const [sortOrder, setSortOrder] = useState('desc'); // asc, desc
  const [selStatuses, setSelStatuses] = useState([]);
  const [selCbre, setSelCbre] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedWOs, setSelectedWOs] = useState(new Set());
  const [selectMode, setSelectMode] = useState(false);

  const toggleFilter = (arr, setArr, val) =>
    setArr(arr.includes(val) ? arr.filter((v) => v !== val) : [...arr, val]);

  // Format last sync time
  const formatLastSync = () => {
    if (!lastSyncTime) return null;
    const diff = Date.now() - new Date(lastSyncTime).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  };

  // FILTERED AND SORTED WORK ORDERS
  // WOs THIS user is checked in on (device-local; per-tech, unlike time_in/time_out).
  const [ckVersion, setCkVersion] = useState(0);
  useEffect(() => subscribeCheckedIn(() => setCkVersion((v) => v + 1)), []);
  const myCheckedIn = useMemo(
    () => getCheckedInWos(currentUser?.user_id),
    [currentUser, ckVersion]
  );

  const filteredAndSortedWOs = useMemo(() => {
    let filtered = [...workOrders];

    // Search filter
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      filtered = filtered.filter(wo => 
        wo.wo_number?.toLowerCase().includes(term) ||
        wo.building?.toLowerCase().includes(term) ||
        wo.work_order_description?.toLowerCase().includes(term)
      );
    }

    // Status / CBRE / Priority filters (multi-select; empty = all)
    if (selStatuses.length) {
      filtered = filtered.filter(wo => selStatuses.includes(wo.status));
    }
    if (selCbre.length) {
      // Escalation lives in its own flag column (email-sync sets escalation=true),
      // NOT in cbre_status — match both so techs actually see escalations.
      filtered = filtered.filter(wo =>
        selCbre.includes(wo.cbre_status) || (selCbre.includes('escalation') && wo.escalation === true));
    }

    // Sort
    filtered.sort((a, b) => {
      // *** CHECKED-IN job pinned to the very top (stays until check-out) ***
      // Per-tech: only the tech who checked in (device-local store) gets the pin.
      const aCk = !!a.time_in && !a.time_out && myCheckedIn.has(String(a.wo_id));
      const bCk = !!b.time_in && !b.time_out && myCheckedIn.has(String(b.wo_id));
      if (aCk && !bCk) return -1;
      if (!aCk && bCk) return 1;

      // *** MISSING_DATA WOs always pinned to top, regardless of user-selected sort ***
      const aMissing = a.status === 'missing_data';
      const bMissing = b.status === 'missing_data';
      if (aMissing && !bMissing) return -1;
      if (!aMissing && bMissing) return 1;
      // If both are missing_data, fall through to normal sort below

      // *** UPDATE_REQUIRED flagged WOs pinned next (below missing_data) ***
      const aFlag = !!a.update_required_flagged_at && a.status !== 'missing_data';
      const bFlag = !!b.update_required_flagged_at && b.status !== 'missing_data';
      if (aFlag && !bFlag) return -1;
      if (!aFlag && bFlag) return 1;
      // If both are flagged (or neither), fall through to normal sort below

      let valA, valB;
      
      switch (sortBy) {
        case 'date_entered':
          valA = parseDate(a.date_entered)?.getTime() || 0;
          valB = parseDate(b.date_entered)?.getTime() || 0;
          break;
        case 'priority': {
          const rank = { P1: 9, P2: 8, P3: 7, P4: 6, P5: 5, P6: 4, P7: 4, P10: 3, P11: 2, P23: 1 };
          valA = rank[extractPriorityCode(a.priority)] || 0;
          valB = rank[extractPriorityCode(b.priority)] || 0;
          break;
        }
        case 'nte':
          valA = a.nte || 0;
          valB = b.nte || 0;
          break;
        case 'age':
          valA = calculateAge(a.date_entered);
          valB = calculateAge(b.date_entered);
          break;
        case 'status':
          valA = a.status || '';
          valB = b.status || '';
          break;
        default:
          valA = 0;
          valB = 0;
      }

      if (sortOrder === 'asc') {
        return valA > valB ? 1 : valA < valB ? -1 : 0;
      } else {
        return valA < valB ? 1 : valA > valB ? -1 : 0;
      }
    });

    return filtered;
  }, [workOrders, sortBy, sortOrder, selStatuses, selCbre, searchTerm, myCheckedIn]);

  // Count of active missing_data WOs (for the sticky banner)
  const missingDataCount = useMemo(
    () => workOrders.filter(wo => wo.status === 'missing_data').length,
    [workOrders]
  );

  // Count of WOs with an active update-required flag (excludes missing_data,
  // which takes visual priority). Counts flagged WOs even if snoozed — the
  // tech should always see what still needs follow-up.
  const updateRequiredCount = useMemo(
    () => workOrders.filter(wo => wo.update_required_flagged_at && wo.status !== 'missing_data').length,
    [workOrders]
  );

  // SELECT HANDLERS
  const toggleSelectMode = () => {
    setSelectMode(!selectMode);
    setSelectedWOs(new Set());
  };

  const toggleSelectWO = (woId) => {
    const newSelected = new Set(selectedWOs);
    if (newSelected.has(woId)) {
      newSelected.delete(woId);
    } else {
      newSelected.add(woId);
    }
    setSelectedWOs(newSelected);
  };

  const selectAll = () => {
    setSelectedWOs(new Set(filteredAndSortedWOs.map(wo => wo.wo_id)));
  };

  const deselectAll = () => {
    setSelectedWOs(new Set());
  };

  const handleBatchAction = (action) => {
    // TODO: Implement batch actions (e.g., bulk status update, bulk export, etc.)
    alert(`Batch action "${action}" on ${selectedWOs.size} work orders - Coming soon!`);
  };

  // Get unique values for filters
  const uniqueBuildings = useMemo(() => {
    const buildings = [...new Set(workOrders.map(wo => wo.building))].filter(Boolean);
    return buildings.sort();
  }, [workOrders]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (selStatuses.length) count++;
    if (selCbre.length) count++;
    if (searchTerm.trim()) count++;
    return count;
  }, [selStatuses, selCbre, searchTerm]);

  return (
    <div className="min-h-screen bg-gray-900 text-white pb-20">
      {/* Header - Fixed at top */}
      <div className="bg-gray-800 p-3 sticky top-0 z-20">
        {/* Top Row: Logo/Name, Connection Status and Logout */}
        <div className="flex justify-between items-center mb-2">
          <div className="flex items-center gap-2">
            <img 
              src="/emf-logo.png" 
              alt="EMF" 
              className="h-8 w-auto"
              onError={(e) => {
                e.target.style.display = 'none';
              }}
            />
            <div>
              <div className="flex items-center gap-2">
                <p className="font-bold text-sm leading-tight">👋 {currentUser.first_name}</p>
                {/* Compact Connection Status Indicator */}
                <ConnectionStatus
                  isOnline={isOnline}
                  pendingSyncCount={pendingSyncCount}
                  syncStatus={syncStatus}
                  compact={true}
                />
              </div>
              <p className="text-[10px] text-gray-400 leading-tight">{currentUser.role.replace('_', ' ').toUpperCase()}</p>
            </div>
          </div>
          <button
            onClick={onLogout}
            className="bg-red-600 hover:bg-red-700 px-3 py-1.5 rounded-lg text-sm"
          >
            {t('logout')}
          </button>
        </div>

        {/* Offline Status / Download Banner */}
        {!isOnline ? (
          // OFFLINE MODE - Show cached count
          <div className="mb-2 px-3 py-2 rounded-lg text-xs bg-red-900/50 border border-red-700">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span>📴</span>
                <span className="text-red-400">Working Offline</span>
              </div>
              <span className="text-gray-400">
                {cachedCount > 0 ? `${cachedCount} WOs cached` : 'No cached data'}
              </span>
            </div>
            {pendingSyncCount > 0 && (
              <div className="mt-1 text-yellow-400">
                ⏳ {pendingSyncCount} change{pendingSyncCount > 1 ? 's' : ''} will sync when online
              </div>
            )}
          </div>
        ) : failedSyncItems.length > 0 ? (
          // ONLINE BUT SOME CHANGES GAVE UP — show them, offer a retry
          <div className="mb-2 px-3 py-2 rounded-lg text-xs bg-red-900/50 border border-red-700">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span>⚠️</span>
                <span className="text-red-300 font-medium">
                  {failedSyncItems.length} change{failedSyncItems.length > 1 ? 's' : ''} could not be uploaded
                </span>
              </div>
              <button
                onClick={onRetryFailed}
                disabled={syncStatus === 'syncing'}
                className="text-red-200 hover:text-white font-semibold"
              >
                {syncStatus === 'syncing' ? 'Retrying...' : 'Retry'}
              </button>
            </div>
            <ul className="mt-1 text-[11px] text-red-200/80 space-y-0.5">
              {failedSyncItems.slice(0, 5).map((item) => (
                <li key={item.id}>
                  • {String(item.action || '').replace(/_/g, ' ')}
                  {item.data?.workDate ? ` (${item.data.workDate})` : ''}
                  {item.error ? ` — ${String(item.error).slice(0, 80)}` : ''}
                </li>
              ))}
              {failedSyncItems.length > 5 && <li>… and {failedSyncItems.length - 5} more</li>}
            </ul>
          </div>
        ) : pendingSyncCount > 0 ? (
          // ONLINE WITH PENDING - Show sync option
          <div className="mb-2 px-3 py-2 rounded-lg text-xs bg-yellow-900/50 border border-yellow-700 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span>⏳</span>
              <span className="text-yellow-400">
                {pendingSyncCount} change{pendingSyncCount > 1 ? 's' : ''} pending sync
              </span>
            </div>
            <button
              onClick={onForceSync}
              disabled={syncStatus === 'syncing'}
              className="text-yellow-400 hover:text-yellow-300 font-medium"
            >
              {syncStatus === 'syncing' ? 'Syncing...' : 'Sync Now'}
            </button>
          </div>
        ) : (
          // ONLINE - Show download button
          <div className="mb-2 px-3 py-2 rounded-lg text-xs bg-gray-700/50 border border-gray-600 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span>📥</span>
              <span className="text-gray-300">
                {cachedCount > 0 
                  ? `${cachedCount} WOs ready for offline${lastSyncTime ? ` • ${formatLastSync()}` : ''}`
                  : 'Download work orders for offline use'
                }
              </span>
            </div>
            <button
              onClick={onDownloadOffline}
              disabled={isDownloading || syncStatus === 'downloading'}
              className={`px-3 py-1 rounded font-medium text-xs ${
                isDownloading || syncStatus === 'downloading'
                  ? 'bg-gray-600 text-gray-400 cursor-not-allowed'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              {isDownloading || syncStatus === 'downloading' ? (
                <span className="flex items-center gap-1">
                  <span className="animate-spin">⟳</span> Downloading...
                </span>
              ) : (
                '📥 Download'
              )}
            </button>
          </div>
        )}

        {/* Bottom Row: Action Buttons - Scrollable on very small screens */}
        <div className="flex gap-2 overflow-x-auto pb-1">
          <NotificationBell userId={currentUser?.user_id} />
          <LanguageToggle />
          {/* Conveyor PMI checklist (public/pmi) — a plain page that works offline once
              opened; the mechanic's name is handed over in the URL. */}
          <button
            onClick={() => window.open(`/pmi/?mech=${encodeURIComponent(`${currentUser.first_name || ''} ${currentUser.last_name || ''}`.trim())}`, '_blank')}
            className="bg-orange-700 hover:bg-orange-600 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-shrink-0"
          >
            📋 PMI
          </button>
          
          {/* Only show Dashboard button for admin and office roles */}
          {(currentUser.role === 'admin' || currentUser.role === 'office') && (
            <button
              onClick={() => window.location.href = '/dashboard'}
              className="bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-shrink-0"
            >
              💻 {t('dashboard')}
            </button>
          )}
          <button
            onClick={onShowCompleted}
            className="bg-green-600 hover:bg-green-700 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-shrink-0"
          >
            ✅ {t('completed')}
          </button>
          <button
            onClick={onShowChangePin}
            className="bg-gray-700 hover:bg-gray-600 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-shrink-0"
          >
            🔒 {t('pin')}
          </button>
          {onOpenAvailability && (
            <button
              onClick={onOpenAvailability}
              className="bg-yellow-600 hover:bg-yellow-700 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-shrink-0"
            >
              ⏰ {t('myAvailability')}
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="p-4">
        {/* === STICKY MISSING DATA BANNER === */}
        {missingDataCount > 0 && (
          <div
            className="mb-4 bg-red-700 border-2 border-red-400 rounded-xl p-3 text-white shadow-lg"
            style={{ animation: 'pulse 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite' }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-2xl">🚩</span>
                <div>
                  <div className="font-bold text-sm leading-tight">
                    {missingDataCount === 1
                      ? (language === 'es' ? '1 orden con datos faltantes' : '1 work order with missing data')
                      : (language === 'es'
                          ? `${missingDataCount} órdenes con datos faltantes`
                          : `${missingDataCount} work orders with missing data`)
                    }
                  </div>
                  <div className="text-xs text-red-100">
                    {language === 'es' ? 'Toca arriba para resolver' : 'Tap above to resolve'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* === STICKY UPDATE REQUIRED BANNER === blue, always blinks while any flag
            is active (even snoozed), so the tech sees what still needs follow-up */}
        {updateRequiredCount > 0 && (
          <div
            className="mb-4 bg-blue-700 border-2 border-blue-400 rounded-xl p-3 text-white shadow-lg"
            style={{ animation: 'pulse 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite' }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-2xl">🔵</span>
                <div>
                  <div className="font-bold text-sm leading-tight">
                    {updateRequiredCount === 1
                      ? (language === 'es' ? '1 orden necesita actualización' : '1 work order needs a status update')
                      : (language === 'es'
                          ? `${updateRequiredCount} órdenes necesitan actualización`
                          : `${updateRequiredCount} work orders need a status update`)
                    }
                  </div>
                  <div className="text-xs text-blue-100">
                    {language === 'es' ? 'Toca la orden azul para hacer seguimiento' : 'Tap the blue work order to follow up'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Weather Widget */}
        {isOnline && (
          <WeatherWidget 
            expanded={weatherExpanded} 
            onToggle={() => setWeatherExpanded(!weatherExpanded)} 
          />
        )}

        {/* HEADER WITH SORT/FILTER/SELECT */}
        <div className="mb-4">
          <div className="flex justify-between items-start mb-2">
            <div>
              <h2 className="text-xl font-bold">{t('myWorkOrders')}</h2>
              <p className="text-gray-400 text-sm">
                {filteredAndSortedWOs.length} of {workOrders.length} {t('activeWork')} {workOrders.length === 1 ? t('order') : t('orders')}
                {activeFiltersCount > 0 && (
                  <span className="ml-1 text-yellow-500">({activeFiltersCount} filter{activeFiltersCount > 1 ? 's' : ''})</span>
                )}
              </p>
            </div>
            <div className="flex gap-2">
              {/* Select Mode Toggle */}
              <button
                onClick={toggleSelectMode}
                className={`px-3 py-2 rounded-lg text-xs font-semibold ${
                  selectMode 
                    ? 'bg-blue-600 text-white' 
                    : 'bg-gray-700 text-gray-300'
                }`}
              >
                {selectMode ? '✓ Select' : '☐ Select'}
              </button>
              {/* Filter Toggle */}
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`px-3 py-2 rounded-lg text-xs font-semibold ${
                  showFilters || activeFiltersCount > 0
                    ? 'bg-blue-600 text-white' 
                    : 'bg-gray-700 text-gray-300'
                }`}
              >
                🔍 Filter
                {activeFiltersCount > 0 && (
                  <span className="ml-1 bg-yellow-500 text-gray-900 rounded-full px-1.5 text-xs">
                    {activeFiltersCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* SEARCH BAR */}
          <div className="mb-3">
            <input
              type="text"
              placeholder="Search by WO#, building, or description..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-2 text-sm focus:outline-none focus:border-blue-500"
            />
          </div>

          {/* FILTER/SORT PANEL */}
          {showFilters && (
            <div className="bg-gray-800 rounded-lg p-3 space-y-3 mb-3">
              {/* Sort By */}
              <div>
                <label className="block text-xs font-semibold text-gray-400 mb-1">Sort By</label>
                <div className="flex gap-2">
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                  >
                    <option value="date_entered">Date Entered</option>
                    <option value="age">Age (Days Old)</option>
                    <option value="priority">Priority</option>
                    <option value="nte">NTE Amount</option>
                    <option value="status">Status</option>
                  </select>
                  <button
                    onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                    className="bg-gray-700 hover:bg-gray-600 px-3 py-1.5 rounded text-sm font-semibold"
                  >
                    {sortOrder === 'asc' ? '↑ Asc' : '↓ Desc'}
                  </button>
                </div>
              </div>

              {/* Filter chips: Status / CBRE */}
              {[
                { label: 'Status', opts: STATUS_OPTS, sel: selStatuses, set: setSelStatuses },
                { label: 'CBRE Status', opts: CBRE_OPTS, sel: selCbre, set: setSelCbre },
              ].map(group => (
                <div key={group.label}>
                  <label className="block text-xs font-semibold text-gray-400 mb-1">{group.label}</label>
                  <div className="flex flex-wrap gap-1.5">
                    {group.opts.map(([val, lbl]) => {
                      const on = group.sel.includes(val);
                      return (
                        <button
                          key={val}
                          onClick={() => toggleFilter(group.sel, group.set, val)}
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                            on
                              ? 'bg-blue-600 border-blue-400 text-white'
                              : 'bg-gray-700 border-gray-600 text-gray-300 hover:bg-gray-600'
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Clear Filters */}
              {activeFiltersCount > 0 && (
                <button
                  onClick={() => {
                    setSelStatuses([]);
                    setSelCbre([]);
                    setSearchTerm('');
                  }}
                  className="w-full bg-red-600 hover:bg-red-700 py-2 rounded text-sm font-semibold"
                >
                  Clear All Filters
                </button>
              )}
            </div>
          )}
        </div>

        {/* SELECT MODE HEADER */}
        {selectMode && (
          <div className="mb-3 bg-blue-900/30 border border-blue-700 rounded-lg p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">
                {selectedWOs.size} selected
              </span>
              <div className="flex gap-2">
                <button
                  onClick={selectAll}
                  className="bg-blue-600 hover:bg-blue-700 px-3 py-1 rounded text-xs font-semibold"
                >
                  Select All ({filteredAndSortedWOs.length})
                </button>
                {selectedWOs.size > 0 && (
                  <button
                    onClick={deselectAll}
                    className="bg-gray-700 hover:bg-gray-600 px-3 py-1 rounded text-xs font-semibold"
                  >
                    Deselect All
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* WORK ORDERS LIST */}
        <div className="space-y-3">
          {filteredAndSortedWOs.length === 0 ? (
            <div className="bg-gray-800 rounded-lg p-8 text-center">
              <div className="text-4xl mb-3">📋</div>
              {workOrders.length === 0 ? (
                <>
                  <p className="text-gray-400 text-lg">{t('noActiveWorkOrders')}</p>
                  <p className="text-gray-500 text-sm mt-2">{t('checkBackLater')}</p>
                  {isOnline && onDownloadOffline && (
                    <button
                      onClick={onDownloadOffline}
                      disabled={isDownloading}
                      className="mt-4 bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg text-sm font-medium"
                    >
                      {isDownloading ? '⟳ Downloading...' : '🔄 Refresh Work Orders'}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <p className="text-gray-400 text-lg">No work orders match your filters</p>
                  <button
                    onClick={() => {
                      setSelStatuses([]);
                      setSelCbre([]);
                      setSearchTerm('');
                    }}
                    className="mt-4 bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg text-sm font-medium"
                  >
                    Clear Filters
                  </button>
                </>
              )}
            </div>
          ) : (
            filteredAndSortedWOs.map(wo => {
              // CBRE status badge config
              const cbreConfigs = {
                'pending_quote': { bg: 'bg-orange-600', text: language === 'en' ? '📋 NTE Pending' : '📋 NTE Pendiente' },
                'quote_submitted': { bg: 'bg-blue-600', text: language === 'en' ? '📤 NTE Submitted' : '📤 NTE Enviado' },
                'quote_approved': { bg: 'bg-green-600', text: language === 'en' ? '✅ NTE Approved' : '✅ NTE Aprobado' },
                'quote_rejected': { bg: 'bg-red-600', text: language === 'en' ? '❌ NTE Rejected' : '❌ NTE Rechazado' },
                'escalation': { bg: 'bg-red-600 animate-pulse', text: language === 'en' ? '🚨 Escalation' : '🚨 Escalación' },
                'reassigned': { bg: 'bg-purple-600', text: language === 'en' ? '🔄 Reassigned' : '🔄 Reasignado' },
                'invoice_rejected': { bg: 'bg-red-600', text: language === 'en' ? '❌ Invoice Rejected' : '❌ Factura Rechazada' },
                'cancelled': { bg: 'bg-gray-600', text: language === 'en' ? '🚫 Cancelled' : '🚫 Cancelado' },
              };
              const cbreConfig = wo.cbre_status ? cbreConfigs[wo.cbre_status] : null;
              const isEscalation = wo.escalation === true || wo.cbre_status === 'escalation';
              const isRejected = wo.cbre_status === 'quote_rejected' || wo.cbre_status === 'invoice_rejected';

              // Cost-center tint (shared logic with the dashboard table):
              // CBRE work gets a green card + green left border, UPS stays
              // default gray. Escalation / rejected keep their red / orange
              // borders and suppress the green entirely.
              const clientType = getClientType(wo);
              const isCbreWork = clientType === 'CBRE';
              const cbreBorder = isEscalation ? 'border-l-4 border-red-500'
                : isRejected ? 'border-l-4 border-orange-500'
                : isCbreWork ? 'border-l-4 border-green-500/70'
                : '';
              
              return (
              <div
                key={wo.wo_id}
                onClick={() => {
                  if (selectMode) {
                    toggleSelectWO(wo.wo_id);
                  } else {
                    onSelectWO(wo);
                  }
                }}
                className={`rounded-lg p-4 transition cursor-pointer active:scale-[0.99] ${cbreBorder} ${
                  wo.status === 'missing_data'
                    ? 'bg-red-900 border-2 border-red-500'
                    : wo.status === 'tech_review' 
                    ? 'bg-red-900 border-2 border-red-500 animate-pulse' 
                    : wo.update_required_flagged_at
                    ? 'bg-blue-900 border-2 border-blue-500'
                    : selectedWOs.has(wo.wo_id)
                    ? 'bg-blue-900 border-2 border-blue-500'
                    : (isCbreWork && !isEscalation && !isRejected)
                    ? 'bg-green-900/60 hover:bg-green-900/80'
                    : 'bg-gray-800 hover:bg-gray-750'
                }`}
                style={
                  wo.status === 'missing_data'
                    ? { animation: 'pulse 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite' }
                    : (wo.update_required_flagged_at && wo.status !== 'missing_data')
                    ? { animation: 'pulse 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite' }
                    : undefined
                }
              >
                {/* SELECT CHECKBOX */}
                {selectMode && (
                  <div className="flex justify-end mb-2">
                    <input
                      type="checkbox"
                      checked={selectedWOs.has(wo.wo_id)}
                      onChange={() => toggleSelectWO(wo.wo_id)}
                      className="w-5 h-5 rounded cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                    />
                  </div>
                )}

                {/* TECH REVIEW ALERT BANNER */}
                {wo.status === 'tech_review' && (
                  <div className="bg-red-600 text-white text-center py-2 px-3 rounded-lg mb-3 font-bold text-sm">
                    ⚠️ RETURNED FROM INVOICE - ACTION REQUIRED ⚠️
                  </div>
                )}

                {/* MISSING DATA ALERT BANNER (on card) */}
                {wo.status === 'missing_data' && (
                  <div className="bg-red-600 text-white text-center py-2 px-3 rounded-lg mb-3 font-bold text-sm">
                    🚩 {language === 'es' ? 'DATOS FALTANTES - REQUIERE ACCIÓN' : 'MISSING DATA - ACTION REQUIRED'} 🚩
                  </div>
                )}

                {/* UPDATE REQUIRED ALERT BANNER (on card) — blue, shows whenever the
                    flag is active (even if snoozed), as long as not missing_data */}
                {wo.update_required_flagged_at && wo.status !== 'missing_data' && (
                  <div className="bg-blue-600 text-white text-center py-2 px-3 rounded-lg mb-3 font-bold text-sm">
                    🔵 {language === 'es' ? 'ACTUALIZACIÓN REQUERIDA' : 'STATUS UPDATE REQUIRED'} 🔵
                    {wo.update_required_snoozed_until && new Date(wo.update_required_snoozed_until) > new Date() && (
                      <span className="block text-[10px] font-normal text-blue-100 mt-0.5">
                        💤 {language === 'es' ? 'pospuesto hasta' : 'snoozed until'} {new Date(wo.update_required_snoozed_until).toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                )}
                
                {(!!wo.time_in && !wo.time_out && myCheckedIn.has(String(wo.wo_id))) && (
                  <div className="bg-green-600 text-white text-center py-2 px-3 rounded-lg mb-3 font-bold text-sm">
                    🟢 {language === 'es' ? 'INGRESADO — EN EL TRABAJO' : 'CHECKED IN — ON THE JOB'}
                  </div>
                )}
                <div className="flex justify-between items-start mb-2">
                  <div className="flex-1 min-w-0">
                    <span className="font-bold text-lg">{wo.wo_number}</span>
                    {clientType && (
                      <span
                        className="ml-2 align-middle text-[10px] font-bold px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: CLIENT_STYLES[clientType].bgHex, color: CLIENT_STYLES[clientType].textHex }}
                      >
                        {clientType}
                      </span>
                    )}
                    <span className={`ml-2 text-sm ${getPriorityColor(wo.priority)}`}>
                      {getPriorityBadge(wo.priority)}
                    </span>
                    {/* Show if locally modified */}
                    {wo.locally_modified && (
                      <span className="ml-2 text-xs text-yellow-500">⏳</span>
                    )}
                  </div>
                  <span className={`text-xs px-2 py-1 rounded-full ml-2 flex-shrink-0 ${
                    wo.status === 'tech_review' 
                      ? 'bg-red-600 text-white font-bold' 
                      : 'bg-gray-700'
                  }`}>
                    {getStatusBadge(wo.status)}
                  </span>
                </div>
                
                {/* CBRE Status Badge */}
                {cbreConfig && (
                  <div className="mb-2">
                    <span className={`${cbreConfig.bg} text-white text-xs px-2 py-0.5 rounded-full font-semibold`}>
                      {cbreConfig.text}
                    </span>
                  </div>
                )}
                
                <h3 className="font-semibold mb-1">{wo.building}</h3>
                {siteAddress(wo) && (
                  <p className="text-xs text-gray-500 mb-1">📍 {siteAddress(wo)}</p>
                )}
                <p className="text-sm text-gray-400 mb-2 line-clamp-2">{wo.work_order_description}</p>
                
                <div className="flex flex-wrap justify-between items-center text-xs text-gray-500 gap-1">
                  <div>
                    <span>{t('entered')}: {formatDate(wo.date_entered)}</span>
                    <span className="ml-2 text-orange-500 font-semibold">
                      {calculateAge(wo.date_entered)} {t('daysOld')}
                    </span>
                  </div>
                  <span className="text-green-500 font-bold">{t('nte')}: ${(wo.nte || 0).toFixed(2)}</span>
                </div>
              </div>
            );
            })
          )}
        </div>
      </div>

      {/* FLOATING ACTION BAR (when items selected) */}
      {selectMode && selectedWOs.size > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-blue-900 border-t-2 border-blue-500 p-4 z-30">
          <div className="max-w-md mx-auto flex items-center justify-between">
            <span className="font-bold text-lg">{selectedWOs.size} Selected</span>
            <div className="flex gap-2">
              <button
                onClick={() => handleBatchAction('export')}
                className="bg-green-600 hover:bg-green-700 px-4 py-2 rounded-lg text-sm font-semibold"
              >
                📄 Export
              </button>
              <button
                onClick={() => handleBatchAction('print')}
                className="bg-purple-600 hover:bg-purple-700 px-4 py-2 rounded-lg text-sm font-semibold"
              >
                🖨️ Print
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
