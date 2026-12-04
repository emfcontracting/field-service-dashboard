'use client';

import { useState, useEffect } from 'react';
import { useLang } from '@/app/contractor/components/LangProvider';
import { docReminders } from '@/lib/contractorDocs';
import StatusPill from '../components/StatusPill';
import { lastBillingWeek } from '@/lib/billingWeek';
import { daysBetweenET } from '@/lib/dates';
import { readContractorSession, clearContractorSession, saveContractorSession } from '@/lib/contractorSession';
import { fmtDate, fmtDateTime, fmtDateShort, fmtTime, parseDate, dateKeyET } from '@/lib/dates';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { getTodayEST, getDateRangeEST, formatDateEST } from '../../mobile/utils/dateUtils';
import { setAppToken } from '@/lib/apiClient';
import { contractorApi } from '@/lib/contractorClient';

export default function ContractorDashboard() {
  const { t } = useLang();
  const router = useRouter();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    currentPeriodHours: 0,
    currentPeriodMiles: 0,
    currentPeriodAmount: 0,
    pendingInvoices: 0,
    paidThisMonth: 0
  });
  const [recentInvoices, setRecentInvoices] = useState([]);
  const [week, setWeek] = useState(null);          // { start, end, entries, uninvoiced, amount, partly }
  const [todos, setTodos] = useState([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  useEffect(() => {
    const userData = readContractorSession();
    if (!userData) {
      router.push('/contractor');
      return;
    }
    
    try {
      const parsed = JSON.parse(userData);
      setUser(parsed);
      
      if (parsed.needsPinSetup || parsed.profile?.has_pin === false) {
        router.push('/contractor/welcome');
        return;
      }
      
      // Fresh profile (rates EMF changed, recurring lines) — fall back to the stored one.
      contractorApi.me()
        .then(({ profile }) => {
          const next = { ...parsed, profile: { ...parsed.profile, ...profile } };
          saveContractorSession(next);
          setUser(next);
          loadDashboardData(parsed.user_id, next.profile);
        })
        .catch(() => loadDashboardData(parsed.user_id, parsed.profile));
    } catch (e) {
      console.error('Error parsing user data:', e);
      router.push('/contractor');
    }
  }, [router]);

  async function loadDashboardData(userId, profile) {
    try {
      // The week that is due: last completed Friday–Thursday (lib/billingWeek)
      const w = lastBillingWeek(getTodayEST());
      let hoursData = [];
      let alreadyInvoiced = [];
      try {
        const r = await contractorApi.hoursChecked(w.start, w.end);
        hoursData = r.hours || [];
        alreadyInvoiced = r.already_invoiced || [];
      } catch (hoursError) { console.error('Error fetching hours:', hoursError); }

      const hourlyRate = parseFloat(profile?.hourly_rate || 35);
      const otRate = parseFloat(profile?.ot_rate || 52.50);
      const mileageRate = parseFloat(profile?.mileage_rate || 0.67);
      const billed = new Set(alreadyInvoiced.map(a => a.wo_id + '|' + a.work_date));
      const open = hoursData.filter(h => !billed.has(h.wo_id + '|' + h.work_date));

      let totalRegular = 0, totalOT = 0, totalMiles = 0, openAmount = 0;
      hoursData.forEach(e => {
        totalRegular += parseFloat(e.hours_regular || 0);
        totalOT += parseFloat(e.hours_overtime || 0);
        totalMiles += parseFloat(e.miles || 0);
      });
      open.forEach(e => {
        openAmount += parseFloat(e.hours_regular || 0) * hourlyRate
          + parseFloat(e.hours_overtime || 0) * otRate
          + parseFloat(e.miles || 0) * mileageRate
          + parseFloat(e.tech_material_cost || 0);
      });

      let invoices = [];
      try { ({ invoices } = await contractorApi.invoices()); }
      catch (invoicesError) { console.error('Error fetching invoices:', invoicesError); }

      const waiting = (invoices || []).filter(i => i.status === 'sent').length;

      // Paid this month (Eastern), by the date the sub marked it paid.
      const thisMonth = dateKeyET().slice(0, 7);
      const paidThisMonth = (invoices || [])
        .filter(i => i.status === 'paid' && i.paid_at && dateKeyET(parseDate(i.paid_at)).slice(0, 7) === thisMonth)
        .reduce((sum, i) => sum + parseFloat(i.grand_total || 0), 0);

      const recurringAmount = (profile?.recurring_lines || []).reduce((s, l) => s + (parseFloat(l.quantity) || 0) * (parseFloat(l.rate) || 0), 0);
      setWeek({ ...w, entries: hoursData.length, uninvoiced: open.length, amount: openAmount + recurringAmount, recurring: (profile?.recurring_lines || []).length, partly: alreadyInvoiced.length > 0 });

      // To-do list, most urgent first
      const list = [];
      for (const inv of invoices || []) {
        if (inv.emf_review_status === 'rejected' && inv.status !== 'paid' && !invoices.some(x => x.replaces_invoice_id === inv.invoice_id)) {
          list.push({ key: 'rej' + inv.invoice_id, tone: 'red', text: inv.emf_review_note ? t('{inv} was rejected by EMF: {note}', { inv: inv.invoice_number, note: inv.emf_review_note }) : t('{inv} was rejected by EMF', { inv: inv.invoice_number }), href: `/contractor/invoices/${inv.invoice_id}`, action: t('Fix') });
        }
      }
      for (const inv of invoices || []) {
        if (inv.status === 'draft') {
          list.push({ key: 'draft' + inv.invoice_id, tone: 'yellow', text: t('{inv} is a draft — check it and send it', { inv: inv.invoice_number }), href: `/contractor/invoices/${inv.invoice_id}`, action: t('Open') });
        }
      }
      const remindAfter = profile?.reminder_days || 14;
      for (const inv of invoices || []) {
        const days = inv.sent_at ? daysBetweenET(parseDate(inv.sent_at)) : 0;
        // Own customers with an e-mail: suggest a payment reminder
        // (every `reminder_days` since sending or the last reminder).
        if (inv.status === 'sent' && inv.client_type === 'other' && inv.client_email) {
          const since = daysBetweenET(parseDate(inv.last_reminder_at || inv.sent_at));
          if (since != null && since >= remindAfter) {
            const open = (parseFloat(inv.grand_total) || 0) - (parseFloat(inv.amount_paid) || 0);
            list.push({ key: 'rem' + inv.invoice_id, tone: 'yellow', text: t('{inv} to {name}: {amount} open for {days} days — send a reminder?', { inv: inv.invoice_number, name: inv.client_name, amount: '$' + open.toFixed(2), days }), href: `/contractor/invoices/${inv.invoice_id}`, action: t('Remind') });
          }
          continue;
        }
        if (inv.status === 'sent' && days >= 30) {
          list.push({ key: 'old' + inv.invoice_id, tone: 'gray', text: t('{inv} was sent {days} days ago — paid yet?', { inv: inv.invoice_number, days }), href: `/contractor/invoices/${inv.invoice_id}`, action: t('Open') });
        }
      }
      // Timer: running, or time for own customers not invoiced yet
      try {
        const [now, ub] = await Promise.all([contractorApi.time({ days: 1 }), contractorApi.time({ unbilled: 1 })]);
        if (now.running) {
          list.unshift({ key: 'timer', tone: 'yellow', text: t('🕒 Clocked in for {name} since {time}', { name: now.running.customer?.name || '', time: fmtTime(now.running.started_at) }), href: '/contractor/time', action: t('Clock out') });
        }
        const by = {};
        for (const e of ub.entries || []) {
          by[e.customer_id] ||= { name: e.customer?.name || '', min: 0 };
          by[e.customer_id].min += e.minutes || 0;
        }
        for (const [cid, v] of Object.entries(by)) {
          list.push({ key: 'time' + cid, tone: 'gray', text: t('{h} h for {name} not invoiced yet', { h: (v.min / 60).toFixed(2), name: v.name }), href: `/contractor/invoices/new?customer=${cid}&time=1`, action: t('Invoice') });
        }
      } catch { /* timer is optional here */ }
      // Documents: W-9 / insurance missing, expired or expiring within 30 days
      try {
        const docs = await contractorApi.documents();
        for (const r of docReminders(docs, dateKeyET())) {
          list.push({ key: r.key, tone: r.tone, text: t(r.msg, { ...r.vars, label: t(r.vars.label) }), href: '/contractor/settings', action: t('Upload') });
        }
      } catch { /* documents are optional here */ }
      setTodos(list);

      setStats({
        currentPeriodHours: totalRegular + totalOT,
        currentPeriodMiles: totalMiles,
        currentPeriodAmount: openAmount,
        pendingInvoices: waiting,
        paidThisMonth
      });

      setRecentInvoices((invoices || []).slice(0, 5));
    } catch (error) {
      console.error('Error loading dashboard:', error);
    } finally {
      setLoading(false);
    }
  }

  // One click: invoice the due week with everything EMF logged for it.
  async function createWeekInvoice() {
    if (!week) return;
    setCreating(true);
    setCreateError('');
    try {
      const invoice = await contractorApi.createInvoice({ period_start: week.start, period_end: week.end, line_items: [], use_recurring: true });
      router.push(`/contractor/invoices/${invoice.invoice_id}`);
    } catch (e) {
      setCreateError(e.message || t('Could not create the invoice'));
      setCreating(false);
    }
  }

  function handleLogout() {
    clearContractorSession();
    router.push('/contractor');
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="text-white">{t('Loading...')}</div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      {/* Header */}
      <header className="bg-gray-800 border-b border-gray-700 px-4 py-4">
        <div className="max-w-4xl mx-auto flex justify-between items-center">
          <div>
            <h1 className="text-xl font-bold">{t('🧾 Contractor Portal')}</h1>
            <p className="text-sm text-gray-400">{user.first_name} {user.last_name}</p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/contractor/settings"
              className="px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm"
            >
              {t('⚙️ Settings')}
            </Link>
            <button
              onClick={handleLogout}
              className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm"
            >
              {t('Logout')}
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-4xl mx-auto p-4 space-y-6">
        {/* To do */}
        <div className="bg-gray-800 rounded-xl border border-gray-700 overflow-hidden">
          <div className="p-4 border-b border-gray-700">
            <h2 className="font-bold">{t('✅ To do')}</h2>
          </div>
          <div className="divide-y divide-gray-700">
            {week && week.uninvoiced > 0 && (
              <div className="p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                <div>
                  <p className="font-medium">
                    {t('Week {start} – {end} is ready to invoice', { start: fmtDateShort(week.start), end: fmtDateShort(week.end) })}
                  </p>
                  <p className="text-sm text-gray-400">
                    {t(week.uninvoiced === 1 ? '{n} entry' : '{n} entries', { n: week.uninvoiced })}
                    {week.recurring ? t(week.recurring === 1 ? ' + {n} weekly item' : ' + {n} weekly items', { n: week.recurring }) : ''}
                    {' · '}{t('about {amount}', { amount: '$' + week.amount.toFixed(2) })}
                    {week.partly && t(' · some entries of this week are already on another invoice')}
                  </p>
                  {createError && <p className="text-sm text-red-400 mt-1">{createError}</p>}
                </div>
                {week.partly ? (
                  <Link href="/contractor/invoices/new" className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg text-sm font-bold text-center">
                    {t('Review & create')}
                  </Link>
                ) : (
                  <button onClick={createWeekInvoice} disabled={creating}
                    className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg text-sm font-bold disabled:opacity-50">
                    {creating ? t('Creating…') : t('Create invoice')}
                  </button>
                )}
              </div>
            )}
            {todos.map(todo => (
              <Link key={todo.key} href={todo.href} className="p-4 flex items-center justify-between gap-3 hover:bg-gray-700/50">
                <span className={`text-sm ${todo.tone === 'red' ? 'text-red-300' : todo.tone === 'yellow' ? 'text-yellow-200' : 'text-gray-300'}`}>{todo.text}</span>
                <span className="text-sm text-blue-400 whitespace-nowrap">{todo.action} →</span>
              </Link>
            ))}
            {!(week && week.uninvoiced > 0) && todos.length === 0 && (
              <p className="p-4 text-sm text-gray-400">{t('All caught up — nothing to do right now.')}</p>
            )}
          </div>
        </div>

        {/* Timer for own customers */}
        <Link href="/contractor/time"
          className="flex items-center justify-center gap-2 bg-gray-800 border border-gray-700 hover:bg-gray-700 rounded-xl py-3 font-bold">
          {t('🕒 Work hours for your customers')}
        </Link>

        {/* Quick receipt */}
        <Link href="/contractor/tax-records?add=1"
          className="flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 rounded-xl py-3 font-bold">
          {t('📸 Add receipt')}
        </Link>

        {/* Quick Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
            <p className="text-gray-400 text-sm">{t('Last Week')}{week ? ` (${fmtDateShort(week.start)}–${fmtDateShort(week.end)})` : ''}</p>
            <p className="text-2xl font-bold">{stats.currentPeriodHours.toFixed(1)}h</p>
            <p className="text-xs text-gray-500">{stats.currentPeriodMiles.toFixed(0)} miles</p>
          </div>
          <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
            <p className="text-gray-400 text-sm">{t('Uninvoiced')}</p>
            <p className="text-2xl font-bold text-green-400">${stats.currentPeriodAmount.toFixed(2)}</p>
            <p className="text-xs text-gray-500">{t('Last week, not invoiced yet')}</p>
          </div>
          <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
            <p className="text-gray-400 text-sm">{t('Waiting')}</p>
            <p className="text-2xl font-bold text-yellow-400">{stats.pendingInvoices}</p>
            <p className="text-xs text-gray-500">{t('Awaiting payment')}</p>
          </div>
          <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
            <p className="text-gray-400 text-sm">{t('Paid This Month')}</p>
            <p className="text-2xl font-bold text-blue-400">${stats.paidThisMonth.toFixed(2)}</p>
          </div>
        </div>

        {/* Current Rates */}
        <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
          <h2 className="font-bold mb-3">{t('📊 Your Rates')}</h2>
          <div className="grid grid-cols-3 gap-4 text-center">
            <div>
              <p className="text-2xl font-bold">${parseFloat(user.profile?.hourly_rate || 35).toFixed(2)}</p>
              <p className="text-xs text-gray-400">{t('Hourly Rate')}</p>
            </div>
            <div>
              <p className="text-2xl font-bold">${parseFloat(user.profile?.ot_rate || 52.50).toFixed(2)}</p>
              <p className="text-xs text-gray-400">{t('OT Rate')}</p>
            </div>
            <div>
              <p className="text-2xl font-bold">${parseFloat(user.profile?.mileage_rate || 0.67).toFixed(2)}</p>
              <p className="text-xs text-gray-400">{t('Per Mile')}</p>
            </div>
          </div>
          <Link href="/contractor/settings" className="block text-center text-sm text-blue-400 hover:text-blue-300 mt-3">
            {t('Change Rates →')}
          </Link>
        </div>

        {/* Main Actions */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Link
            href="/contractor/invoices/new"
            className="bg-green-600 hover:bg-green-700 rounded-xl p-6 text-center transition"
          >
            <span className="text-4xl block mb-2">📝</span>
            <span className="text-xl font-bold">{t('Create Invoice')}</span>
            <p className="text-green-200 text-sm mt-1">{t('Pull hours & generate invoice')}</p>
          </Link>
          <Link
            href="/contractor/invoices"
            className="bg-blue-600 hover:bg-blue-700 rounded-xl p-6 text-center transition"
          >
            <span className="text-4xl block mb-2">📋</span>
            <span className="text-xl font-bold">{t('View Invoices')}</span>
            <p className="text-blue-200 text-sm mt-1">{t('History & status')}</p>
          </Link>
          <Link
            href="/contractor/tax-report"
            className="bg-purple-600 hover:bg-purple-700 rounded-xl p-6 text-center transition"
          >
            <span className="text-4xl block mb-2">📊</span>
            <span className="text-xl font-bold">{t('Tax Report')}</span>
            <p className="text-purple-200 text-sm mt-1">{t('Year-end income summary')}</p>
          </Link>
          <Link
            href="/contractor/tax-records"
            className="bg-yellow-600 hover:bg-yellow-700 rounded-xl p-6 text-center transition"
          >
            <span className="text-4xl block mb-2">💰</span>
            <span className="text-xl font-bold">{t('Tax Records')}</span>
            <p className="text-yellow-200 text-sm mt-1">{t('Track expenses & receipts')}</p>
          </Link>
        </div>

        {/* Recent Invoices */}
        <div className="bg-gray-800 rounded-xl border border-gray-700 overflow-hidden">
          <div className="p-4 border-b border-gray-700">
            <h2 className="font-bold">{t('📄 Recent Invoices')}</h2>
          </div>
          {recentInvoices.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <p>{t('No invoices yet')}</p>
              <Link href="/contractor/invoices/new" className="text-blue-400 hover:text-blue-300 text-sm">
                {t('Create your first invoice →')}
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-gray-700">
              {recentInvoices.map(invoice => (
                <Link
                  key={invoice.invoice_id}
                  href={`/contractor/invoices/${invoice.invoice_id}`}
                  className="flex items-center justify-between p-4 hover:bg-gray-700/50 transition"
                >
                  <div>
                    <p className="font-medium">{invoice.invoice_number}</p>
                    <p className="text-sm text-gray-400">
                      {fmtDate(invoice.period_start)} - {fmtDate(invoice.period_end)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold">${parseFloat(invoice.grand_total || 0).toFixed(2)}</p>
                    <StatusPill invoice={invoice} />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
