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
import { LangSwitch } from '@/app/contractor/components/LangProvider';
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
  const [money, setMoney] = useState({ year: '', months: Array(12).fill(0), paidYear: 0, open: 0, overdue: 0, openCount: 0 });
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

      // Paid per month this year (part payments by their day; paid invoices
      // without payment rows by paid_at) + open / overdue balance.
      const year = dateKeyET().slice(0, 4);
      const months = Array(12).fill(0);
      let openBal = 0, overdueBal = 0, openCount = 0;
      for (const inv of invoices || []) {
        const pays = inv.payments || [];
        if (pays.length) {
          for (const p of pays) if (String(p.paid_on).startsWith(year)) months[Number(p.paid_on.slice(5, 7)) - 1] += Number(p.amount) || 0;
        } else if (inv.status === 'paid' && inv.paid_at) {
          const k = dateKeyET(parseDate(inv.paid_at));
          if (k.startsWith(year)) months[Number(k.slice(5, 7)) - 1] += parseFloat(inv.grand_total || 0);
        }
        if (inv.status === 'sent') {
          const rest = (parseFloat(inv.grand_total) || 0) - (parseFloat(inv.amount_paid) || 0);
          if (rest > 0.005) {
            openBal += rest; openCount++;
            const d = inv.sent_at ? daysBetweenET(parseDate(inv.sent_at)) : 0;
            if (d >= 30) overdueBal += rest;
          }
        }
      }
      setMoney({ year, months, paidYear: months.reduce((a, b) => a + b, 0), open: openBal, overdue: overdueBal, openCount });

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

  const usd = (v) => '$' + (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd0 = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
  const toneColor = { red: '#B42318', yellow: '#8A5A00', gray: '#3A4943' };
  const card = { background: '#FFFFFF', border: '1px solid #E3EAE6', borderRadius: 20, boxShadow: '0 1px 2px rgba(19,32,27,0.04)' };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: '#F6F8F7' }}>
        <div style={{ color: '#56655E', fontWeight: 600 }}>{t('Loading...')}</div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const maxMonth = Math.max(...money.months, 1);
  const thisMonthIdx = Number(dateKeyET().slice(5, 7)) - 1;
  const businessName = user.profile?.business_name || `${user.first_name || ''} ${user.last_name || ''}`.trim();
  const hasWeek = week && week.uninvoiced > 0;

  return (
    <div className="min-h-screen" style={{ background: '#F6F8F7' }}>
      {/* Hero */}
      <div style={{ background: '#0E3B2E', color: '#FFFFFF' }} className="px-5 pt-6 pb-9">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p style={{ fontSize: 13, color: '#A9D8C2', fontWeight: 600 }}>{user.first_name} {user.last_name}</p>
              <h1 className="truncate" style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.01em' }}>{businessName}</h1>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <LangSwitch />
              <Link href="/contractor/settings" aria-label={t('Profile')}
                className="hidden md:inline-flex items-center px-3 py-1.5 text-sm"
                style={{ background: 'rgba(255,255,255,.14)', borderRadius: 999, color: '#FFFFFF', fontWeight: 700 }}>
                {t('Profile')}
              </Link>
              <button onClick={handleLogout} className="px-3 py-1.5 text-sm"
                style={{ background: 'rgba(255,255,255,.14)', borderRadius: 999, color: '#FFFFFF', fontWeight: 700 }}>
                {t('Logout')}
              </button>
            </div>
          </div>

          <p className="mt-6" style={{ fontSize: 13, color: '#A9D8C2', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            {t('Paid in {year}', { year: money.year })}
          </p>
          <p style={{ fontSize: 40, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.1 }}>{usd(money.paidYear)}</p>
          <p style={{ fontSize: 13, color: '#A9D8C2', marginTop: 2 }}>
            {t('This month: {amount}', { amount: usd(money.months[thisMonthIdx]) })}
          </p>

          {/* Monthly bars */}
          <div className="mt-5 flex items-end gap-1.5" style={{ height: 64 }} aria-hidden="true">
            {money.months.map((v, i) => (
              <div key={i} className="flex-1" style={{
                height: `${Math.max(6, Math.round((v / maxMonth) * 100))}%`,
                background: i === thisMonthIdx || v > 0 ? '#7CF2B4' : 'rgba(255,255,255,.18)',
                opacity: i > thisMonthIdx ? 0.35 : 1,
                borderRadius: 6,
              }} title={usd(v)} />
            ))}
          </div>
          <div className="flex justify-between mt-1.5" style={{ fontSize: 11, color: '#A9D8C2', fontWeight: 600 }}>
            <span>{t('Jan')}</span><span>{t('Jun')}</span><span>{t('Dec')}</span>
          </div>
        </div>
      </div>

      {/* Sheet */}
      <div style={{ background: '#F6F8F7', borderRadius: '28px 28px 0 0', marginTop: -20, minHeight: '60vh' }} className="px-4 pt-5 pb-8">
        <div className="max-w-4xl mx-auto space-y-4">
          {/* Two main buttons */}
          <div className="grid grid-cols-2 gap-3">
            <Link href="/contractor/invoices/new" className="flex items-center justify-center gap-2"
              style={{ height: 54, borderRadius: 16, background: '#13201B', color: '#FFFFFF', fontWeight: 800, fontSize: 16 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              {t('Invoice')}
            </Link>
            <Link href="/contractor/time" className="flex items-center justify-center gap-2"
              style={{ height: 54, borderRadius: 16, background: '#FFFFFF', border: '1px solid #DCE5E0', color: '#13201B', fontWeight: 800, fontSize: 16 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
              {t('Work hours')}
            </Link>
          </div>

          {/* Open balance */}
          <Link href="/contractor/invoices" className="block p-5" style={card}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p style={{ fontSize: 13, color: '#56655E', fontWeight: 700 }}>{t('Open balance')}</p>
                <p style={{ fontSize: 28, fontWeight: 800, color: '#13201B', letterSpacing: '-0.01em' }}>{usd(money.open)}</p>
                <p style={{ fontSize: 13, color: '#6B7A73' }}>
                  {t(money.openCount === 1 ? '{n} invoice waiting for payment' : '{n} invoices waiting for payment', { n: money.openCount })}
                </p>
              </div>
              {money.overdue > 0 && (
                <span style={{ background: '#FFEED8', color: '#8A4B08', borderRadius: 999, padding: '4px 10px', fontSize: 12, fontWeight: 800, whiteSpace: 'nowrap' }}>
                  {t('{amount} overdue', { amount: usd0(money.overdue) })}
                </span>
              )}
            </div>
          </Link>

          {/* To do */}
          <div style={card} className="overflow-hidden">
            <div className="px-5 pt-4 pb-2 flex items-center justify-between">
              <h2 style={{ fontSize: 16, fontWeight: 800, color: '#13201B' }}>{t('To do')}</h2>
              {(todos.length + (hasWeek ? 1 : 0)) > 0 && (
                <span style={{ background: '#E6F4EC', color: '#0E7A4F', borderRadius: 999, padding: '2px 9px', fontSize: 12, fontWeight: 800 }}>
                  {todos.length + (hasWeek ? 1 : 0)}
                </span>
              )}
            </div>
            <div>
              {hasWeek && (
                <div className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center gap-3 justify-between" style={{ borderTop: '1px solid #EEF2F0' }}>
                  <div>
                    <p style={{ fontWeight: 700, color: '#13201B', fontSize: 14 }}>
                      {t('Week {start} – {end} is ready to invoice', { start: fmtDateShort(week.start), end: fmtDateShort(week.end) })}
                    </p>
                    <p style={{ fontSize: 13, color: '#6B7A73' }}>
                      {t(week.uninvoiced === 1 ? '{n} entry' : '{n} entries', { n: week.uninvoiced })}
                      {week.recurring ? t(week.recurring === 1 ? ' + {n} weekly item' : ' + {n} weekly items', { n: week.recurring }) : ''}
                      {' · '}{t('about {amount}', { amount: '$' + week.amount.toFixed(2) })}
                      {week.partly && t(' · some entries of this week are already on another invoice')}
                    </p>
                    {createError && <p style={{ fontSize: 13, color: '#B42318', marginTop: 4 }}>{createError}</p>}
                  </div>
                  {week.partly ? (
                    <Link href="/contractor/invoices/new" className="px-4 py-2 text-sm text-center"
                      style={{ background: '#0E7A4F', color: '#FFFFFF', borderRadius: 12, fontWeight: 800 }}>
                      {t('Review & create')}
                    </Link>
                  ) : (
                    <button onClick={createWeekInvoice} disabled={creating} className="px-4 py-2 text-sm disabled:opacity-50"
                      style={{ background: '#0E7A4F', color: '#FFFFFF', borderRadius: 12, fontWeight: 800 }}>
                      {creating ? t('Creating…') : t('Create invoice')}
                    </button>
                  )}
                </div>
              )}
              {todos.map(todo => (
                <Link key={todo.key} href={todo.href} className="px-5 py-3.5 flex items-center justify-between gap-3"
                  style={{ borderTop: '1px solid #EEF2F0' }}>
                  <span className="flex items-start gap-2.5" style={{ fontSize: 14, color: toneColor[todo.tone] || '#3A4943', fontWeight: 600 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 999, marginTop: 6, flexShrink: 0, background: todo.tone === 'red' ? '#B42318' : todo.tone === 'yellow' ? '#E0A100' : '#B8C4BE' }} />
                    <span>{todo.text}</span>
                  </span>
                  <span style={{ fontSize: 14, color: '#0E7A4F', fontWeight: 800, whiteSpace: 'nowrap' }}>{todo.action} →</span>
                </Link>
              ))}
              {!hasWeek && todos.length === 0 && (
                <p className="px-5 py-4" style={{ fontSize: 14, color: '#6B7A73', borderTop: '1px solid #EEF2F0' }}>{t('All caught up — nothing to do right now.')}</p>
              )}
            </div>
          </div>

          {/* Quick links */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { href: '/contractor/tax-records?add=1', label: t('Add receipt'), sub: t('Photo of a receipt') },
              { href: '/contractor/customers', label: t('Customers'), sub: t('Your own clients') },
              { href: '/contractor/estimates', label: t('Estimates'), sub: t('Quotes for customers') },
              { href: '/contractor/tax-report', label: t('Tax Report'), sub: t('Year-end income summary') },
            ].map(q => (
              <Link key={q.href} href={q.href} className="p-4" style={card}>
                <p style={{ fontSize: 15, fontWeight: 800, color: '#13201B' }}>{q.label}</p>
                <p style={{ fontSize: 12, color: '#6B7A73', marginTop: 2 }}>{q.sub}</p>
              </Link>
            ))}
          </div>

          {/* Last week + rates */}
          <div className="grid grid-cols-3 gap-3">
            <div className="p-4" style={card}>
              <p style={{ fontSize: 12, color: '#6B7A73', fontWeight: 700 }}>{t('Last Week')}</p>
              <p style={{ fontSize: 20, fontWeight: 800, color: '#13201B' }}>{stats.currentPeriodHours.toFixed(1)}h</p>
              <p style={{ fontSize: 12, color: '#6B7A73' }}>{stats.currentPeriodMiles.toFixed(0)} mi</p>
            </div>
            <div className="p-4" style={card}>
              <p style={{ fontSize: 12, color: '#6B7A73', fontWeight: 700 }}>{t('Uninvoiced')}</p>
              <p style={{ fontSize: 20, fontWeight: 800, color: '#0E7A4F' }}>{usd0(stats.currentPeriodAmount)}</p>
              <p style={{ fontSize: 12, color: '#6B7A73' }}>{t('Last week')}</p>
            </div>
            <Link href="/contractor/settings" className="p-4" style={card}>
              <p style={{ fontSize: 12, color: '#6B7A73', fontWeight: 700 }}>{t('Your Rates')}</p>
              <p style={{ fontSize: 20, fontWeight: 800, color: '#13201B' }}>${parseFloat(user.profile?.hourly_rate || 35).toFixed(0)}/h</p>
              <p style={{ fontSize: 12, color: '#6B7A73' }}>OT ${parseFloat(user.profile?.ot_rate || 52.50).toFixed(2)} · ${parseFloat(user.profile?.mileage_rate || 0.67).toFixed(2)}/mi</p>
            </Link>
          </div>

          {/* Recent invoices */}
          <div style={card} className="overflow-hidden">
            <div className="px-5 pt-4 pb-2 flex items-center justify-between">
              <h2 style={{ fontSize: 16, fontWeight: 800, color: '#13201B' }}>{t('Recent Invoices')}</h2>
              <Link href="/contractor/invoices" style={{ fontSize: 13, color: '#0E7A4F', fontWeight: 800 }}>{t('All →')}</Link>
            </div>
            {recentInvoices.length === 0 ? (
              <div className="p-8 text-center" style={{ borderTop: '1px solid #EEF2F0' }}>
                <p style={{ color: '#6B7A73' }}>{t('No invoices yet')}</p>
                <Link href="/contractor/invoices/new" style={{ color: '#0E7A4F', fontWeight: 800, fontSize: 14 }}>
                  {t('Create your first invoice →')}
                </Link>
              </div>
            ) : (
              recentInvoices.map(invoice => (
                <Link key={invoice.invoice_id} href={`/contractor/invoices/${invoice.invoice_id}`}
                  className="flex items-center justify-between px-5 py-3.5" style={{ borderTop: '1px solid #EEF2F0' }}>
                  <div className="min-w-0">
                    <p style={{ fontWeight: 800, color: '#13201B', fontSize: 14 }}>{invoice.invoice_number}</p>
                    <p className="truncate" style={{ fontSize: 13, color: '#6B7A73' }}>
                      {invoice.client_type === 'other' && invoice.client_name ? invoice.client_name + ' · ' : ''}
                      {fmtDateShort(invoice.period_start)} – {fmtDateShort(invoice.period_end)}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p style={{ fontWeight: 800, color: '#13201B', fontSize: 15 }}>{usd(invoice.grand_total)}</p>
                    <StatusPill invoice={invoice} />
                  </div>
                </Link>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
