// lib/woAddress.js
// -----------------------------------------------------------------------------
// Street address of a work order's site. There is NO address column on
// work_orders: the CBRE e-mail import (lib/cbreEmailParser.js) and the grid
// backfill write it as an "Address: …" line into the activity log
// (work_orders.comments). The office sees that log in the dashboard; the
// technician app did not show it at all. This reads the line back so the
// mobile app can show the address and open it in Maps.
// -----------------------------------------------------------------------------

/** "241 FARMINGTON ROAD, SUMMERVILLE, SC, 29483" or '' when the log has no address. */
export function siteAddress(wo) {
  for (const src of [wo?.comments, wo?.comments_english]) {
    if (!src) continue;
    const m = String(src).match(/^\s*Address:\s*(.+?)\s*$/m);
    if (m && m[1]) {
      return m[1].replace(/,\s*US\s*$/i, '').replace(/\s*,\s*$/, '').trim();
    }
  }
  return '';
}

/** Google Maps search link — opens the Maps app on phones, the website elsewhere. */
export function mapsUrl(address) {
  return address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : '';
}
