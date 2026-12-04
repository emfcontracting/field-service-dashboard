'use client';
// One plain-language status for a subcontractor invoice, combining the sub's
// own status with EMF's answer:
//   Draft — not sent · Sent to EMF Nov 20 · Accepted by EMF · Rejected by EMF
//   · Paid Nov 24 (+ "EMF paid" when EMF recorded payment and the sub hasn't)
import { fmtDateShort } from '@/lib/dates';
import { invoiceRecipient } from '@/lib/invoiceRecipient';
import { translate } from '@/lib/contractorI18n';
import { useLang } from './LangProvider';

const TONES = {
  gray:   { bg: '#EEF2F0', fg: '#3A4943' },
  yellow: { bg: '#FFEED8', fg: '#8A4B08' },
  blue:   { bg: '#E3EEFB', fg: '#1D4F91' },
  red:    { bg: '#FDE7E5', fg: '#B42318' },
  green:  { bg: '#E6F4EC', fg: '#0B6340' },
};

/** tr = translate function (defaults to English) */
export function invoiceStatusInfo(invoice, tr = (s, v) => translate('en', s, v)) {
  if (!invoice) return { label: '', tone: 'gray', hint: '' };
  const to = invoiceRecipient(invoice);
  const toShort = to.isEmf ? 'EMF' : to.name;
  if (invoice.status === 'paid') {
    return {
      label: invoice.paid_at ? tr('Paid {date}', { date: fmtDateShort(invoice.paid_at, '') }) : tr('Paid'),
      tone: 'green', hint: tr('You marked this invoice as paid.'),
    };
  }
  if (invoice.emf_review_status === 'rejected') {
    return { label: tr('Rejected by EMF'), tone: 'red', hint: invoice.emf_review_note || tr('EMF rejected this invoice — correct and send a new one.') };
  }
  if (invoice.status === 'sent' && invoice.emf_review_status === 'accepted') {
    return { label: tr('Accepted by EMF'), tone: 'blue', hint: tr('EMF approved it — payment is planned.') };
  }
  const partPaid = Number(invoice.amount_paid) || 0;
  if (invoice.status === 'sent' && partPaid > 0) {
    const money = (v) => '$' + (Number(v) || 0).toFixed(2);
    return {
      label: tr('Part paid {paid} of {total}', { paid: money(partPaid), total: money(invoice.grand_total) }),
      tone: 'yellow', hint: tr('{open} still open from {name}.', { open: money((Number(invoice.grand_total) || 0) - partPaid), name: to.name }),
    };
  }
  if (invoice.status === 'sent') {
    return {
      label: invoice.sent_at ? tr('Sent to {to} {date}', { to: toShort, date: fmtDateShort(invoice.sent_at, '') }) : tr('Sent to {to}', { to: toShort }),
      tone: 'yellow', hint: tr('Waiting for payment from {name}.', { name: to.name }),
    };
  }
  return { label: tr('Draft — not sent'), tone: 'gray', hint: tr('Check it and press Send.') };
}

export default function StatusPill({ invoice, withHint = false }) {
  const { t } = useLang();
  const s = invoiceStatusInfo(invoice, t);
  const tone = TONES[s.tone];
  const emfPaidOnly = invoice?.emf_paid_at && invoice?.status !== 'paid';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }} title={s.hint}>
      <span style={{ fontSize: '12px', padding: '3px 10px', borderRadius: '9999px', backgroundColor: tone.bg, color: tone.fg, fontWeight: 700, whiteSpace: 'nowrap' }}>
        {s.label}
      </span>
      {emfPaidOnly && (
        <span style={{ fontSize: '11px', padding: '3px 8px', borderRadius: '9999px', backgroundColor: TONES.green.bg, color: TONES.green.fg, fontWeight: 600 }}
          title={t('EMF recorded that it paid this invoice. Mark it paid once the money is in.')}>
          {t('EMF paid')}
        </span>
      )}
      {withHint && <span style={{ fontSize: '12px', color: '#6B7A73' }}>{s.hint}</span>}
    </span>
  );
}
