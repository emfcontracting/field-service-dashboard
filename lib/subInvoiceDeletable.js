// lib/subInvoiceDeletable.js  (server + client)
// -----------------------------------------------------------------------------
// Can the subcontractor delete this invoice himself? (Staff can always.)
//   draft                         → yes
//   rejected by EMF               → yes
//   sent (also part paid)         → yes — unless EMF already accepted or paid it
//   paid                          → no: "Undo paid" first (it is in his income)
// Deleting frees the hours / time entries / estimate for a new invoice; the
// payments on it go with it (ON DELETE CASCADE).
// -----------------------------------------------------------------------------
export function subInvoiceDeletable(invoice) {
  if (!invoice) return { ok: false, reason: 'Invoice not found' };
  if (invoice.status === 'draft' || invoice.emf_review_status === 'rejected') return { ok: true };
  if (invoice.status === 'paid') {
    return { ok: false, reason: 'A paid invoice can\'t be deleted — use "Undo Paid" first.' };
  }
  if (invoice.emf_paid_at || invoice.emf_review_status === 'accepted') {
    return { ok: false, reason: 'EMF already approved or paid this invoice — contact EMF to cancel it.' };
  }
  return { ok: true };
}

// Can the subcontractor still change the lines of this invoice?
//   draft                         → yes
//   sent (also part paid)         → yes, then send it again — unless EMF
//                                   already accepted or paid it
//   rejected by EMF               → no: "Correct" makes a new draft
//   paid                          → no: "Undo Paid" first
export function subInvoiceEditable(invoice) {
  if (!invoice) return { ok: false, reason: 'Invoice not found' };
  if (invoice.status === 'draft') return { ok: true };
  if (invoice.status === 'paid') return { ok: false, reason: 'A paid invoice can\'t be changed — use "Undo Paid" first.' };
  if (invoice.emf_review_status === 'rejected') return { ok: false, reason: 'EMF rejected this invoice — use "Correct" to make a new one.' };
  if (invoice.emf_paid_at || invoice.emf_review_status === 'accepted') {
    return { ok: false, reason: 'EMF already approved or paid this invoice — contact EMF to change it.' };
  }
  return { ok: true };
}
