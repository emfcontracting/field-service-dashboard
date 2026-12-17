'use client';
// Edit a draft invoice: the sub's own lines (admin hours, hotel, extra
// material, …) can be added, changed and removed; EMF lines (hours, mileage,
// tech material from the hours log) can be reloaded if the log was corrected.
// Totals are recomputed on the server (lib/subInvoiceCreate.updateDraftInvoice).
// "Every week" marks a line as recurring (profile.recurring_lines): it is put
// on every new EMF invoice and the Friday draft, and stays editable each time.
import { useState } from 'react';
import { useLang } from '@/app/contractor/components/LangProvider';
import { contractorApi } from '@/lib/contractorClient';

const box = { backgroundColor: '#FFFFFF', border: '1px solid #E3EAE6', borderRadius: '20px', padding: '16px', marginBottom: '24px', boxShadow: '0 1px 2px rgba(19,32,27,0.04)' };
const inp = { backgroundColor: '#FFFFFF', border: '1px solid #D3DDD8', borderRadius: '12px', padding: '8px 10px', color: '#13201B', fontSize: '14px', width: '100%' };
const btn = (bg) => ({ padding: '8px 14px', backgroundColor: bg, borderRadius: '12px', fontSize: '14px', fontWeight: 800, color: bg === '#E8EEEB' ? '#13201B' : '#FFFFFF', border: 'none', cursor: 'pointer' });

let seq = 0;
const row = (l, weekly = false) => ({ key: `r${++seq}`, description: l.description || '', quantity: String(l.quantity ?? 1), rate: String(l.rate ?? ''), weekly });
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

export default function DraftEditor({ invoice, items, suggestions = [], profile, onProfileChange, onSaved }) {
  const { t } = useLang();
  const isEmf = invoice.client_type !== 'other';
  const recurring = profile?.recurring_lines || [];
  const [rows, setRows] = useState(() => (items || []).filter(i => i.item_type === 'custom')
    .map(i => row(i, recurring.some(r => same(r.description, i.description)))));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  const amount = (r) => (parseFloat(r.quantity) || 0) * (parseFloat(r.rate) || 0);
  const linesTotal = rows.reduce((s, r) => s + amount(r), 0);
  const set = (key, field, value) => setRows(rows.map(r => (r.key === key ? { ...r, [field]: value } : r)));
  const unused = suggestions.filter(sg => !rows.some(r => r.description.trim().toLowerCase() === sg.description.trim().toLowerCase()));

  async function save(refreshHours = false) {
    setSaving(true);
    setError('');
    try {
      // Recurring lines: the lines ticked "every week" now, plus recurring
      // lines that are not on this draft at all (left untouched).
      if (isEmf) {
        const ticked = rows.filter(r => r.weekly && r.description.trim() && amount(r) > 0)
          .map(r => ({ description: r.description.trim(), quantity: parseFloat(r.quantity) || 1, rate: parseFloat(r.rate) || 0 }));
        const untouched = recurring.filter(rl => !rows.some(r => same(r.description, rl.description)));
        const next = [...ticked, ...untouched];
        const changed = JSON.stringify(next) !== JSON.stringify(recurring);
        if (changed) {
          const updated = await contractorApi.updateProfile({ recurring_lines: next });
          onProfileChange?.(updated);
        }
      }
      await contractorApi.editInvoice(invoice.invoice_id, {
        line_items: rows
          .filter(r => r.description.trim() && amount(r) > 0)
          .map(r => ({ description: r.description.trim(), quantity: parseFloat(r.quantity) || 1, rate: parseFloat(r.rate) || 0 })),
        refresh_hours: refreshHours,
      });
      await onSaved?.();
      setOpen(false);
    } catch (e) {
      setError(e.message ? t(e.message) : t('Could not save'));
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="no-print" style={{ ...box, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <p style={{ fontWeight: 'bold', margin: 0 }}>{invoice.status === 'draft' ? t('✏️ Edit draft') : t('✏️ Edit invoice')}</p>
          <p style={{ color: '#6B7A73', fontSize: '13px', margin: '4px 0 0' }}>
            {t(isEmf ? 'Add admin hours, hotel, extra material, or reload hours from the log.' : 'Add admin hours, hotel, extra material.')}
          </p>
          {invoice.status !== 'draft' && (
            <p style={{ color: '#8A4B08', fontSize: '13px', margin: '4px 0 0', fontWeight: 600 }}>
              {t('Already sent — after saving, press "Send again" so the recipient gets the new version.')}
            </p>
          )}
        </div>
        <button onClick={() => setOpen(true)} style={btn('#13201B')}>{t('Edit')}</button>
      </div>
    );
  }

  return (
    <div className="no-print" style={box}>
      <p style={{ fontWeight: 'bold', margin: '0 0 12px' }}>{t('✏️ Your own line items')}</p>

      {unused.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          {unused.map(sg => (
            <button key={sg.description} onClick={() => setRows([...rows, row(sg)])}
              style={{ ...btn('#E8EEEB'), fontWeight: 'normal', fontSize: '13px' }}
              title={t('From your recent invoices: {qty} × {rate}', { qty: sg.quantity, rate: '$' + sg.rate.toFixed(2) })}>
              + {sg.description} (${sg.rate.toFixed(2)})
            </button>
          ))}
        </div>
      )}

      {rows.length === 0 && <p style={{ color: '#6B7A73', fontSize: '13px' }}>{t('No own line items yet.')}</p>}
      {rows.map(r => (
        <div key={r.key} style={{ borderBottom: '1px solid #EEF2F0', paddingBottom: '10px', marginBottom: '10px' }}>
          <input style={{ ...inp, marginBottom: '6px' }} placeholder={t('Description (e.g. Admin Hours)')} value={r.description} onChange={e => set(r.key, 'description', e.target.value)} />
          <div style={{ display: 'grid', gridTemplateColumns: '80px 100px minmax(0,1fr) 40px', gap: '8px', alignItems: 'center' }}>
            <input style={inp} inputMode="decimal" placeholder={t('Qty')} aria-label={t('Quantity')} value={r.quantity} onChange={e => set(r.key, 'quantity', e.target.value)} />
            <input style={inp} inputMode="decimal" placeholder={t('Rate $')} aria-label={t('Rate')} value={r.rate} onChange={e => set(r.key, 'rate', e.target.value)} />
            <span style={{ textAlign: 'right', fontSize: '14px' }}>${amount(r).toFixed(2)}</span>
            <button onClick={() => setRows(rows.filter(x => x.key !== r.key))} style={{ ...btn('#B42318'), padding: '8px' }} title={t('Remove')}>✕</button>
          </div>
          {isEmf && !/\[R-[0-9a-f]{8}\]/i.test(r.description) && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '13px', color: '#6B7A73', cursor: 'pointer' }}>
              <input type="checkbox" checked={r.weekly} onChange={e => set(r.key, 'weekly', e.target.checked)} />
              {t('Every week — put this on each new EMF invoice')}
            </label>
          )}
          {/\[R-[0-9a-f]{8}\]/i.test(r.description) && (
            <p style={{ fontSize: '12px', color: '#6B7A73', marginTop: '6px' }}>
              {t('From your expenses (bill to EMF). Remove the line to keep it for a later invoice.')}
            </p>
          )}
        </div>
      ))}
      <button onClick={() => setRows([...rows, row({ quantity: 1 })])} style={{ ...btn('#E8EEEB'), marginTop: '4px' }}>{t('+ Add line')}</button>

      <p style={{ marginTop: '12px', fontSize: '14px', color: '#3A4943' }}>{t('Own items:')} <strong>${linesTotal.toFixed(2)}</strong></p>
      {error && <p style={{ color: '#B42318', fontSize: '14px' }}>{error}</p>}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
        <button disabled={saving} onClick={() => save(false)} style={btn('#0E7A4F')}>{saving ? t('Saving…') : t('Save')}</button>
        {isEmf && (
          <button disabled={saving} onClick={() => save(true)} style={btn('#13201B')}
            title={t('Rebuild hours, mileage and material from the hours log and your current rates')}>
            {t('Save + reload hours')}
          </button>
        )}
        <button disabled={saving} onClick={() => setOpen(false)} style={btn('#E8EEEB')}>{t('Cancel')}</button>
      </div>
    </div>
  );
}
