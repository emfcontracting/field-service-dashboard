'use client';

import { useState, useEffect, useMemo } from 'react';
import { useLang } from '@/app/contractor/components/LangProvider';
import { isMileage, dollarTotal, milesTotal, recordMiles, fmtMiles, mileageFields } from '@/lib/mileageRecord';
import { contractorApi } from '@/lib/contractorClient';
import { downscaleImage } from '@/lib/imageDownscale';
import { readContractorSession } from '@/lib/contractorSession';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  DEFAULT_TAX_CATEGORIES,
  TAX_CATEGORY_GROUPS,
  mergeCategories,
  groupCategories,
} from '@/lib/taxRecordCategories';
import { contractorFetch } from '@/lib/contractorClient';


export default function TaxRecordsPage() {
  const { t } = useLang();
  const router = useRouter();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [year, setYear] = useState(new Date().getFullYear());
  const [records, setRecords] = useState([]);
  const [customCategories, setCustomCategories] = useState([]);
  const [filterGroup, setFilterGroup] = useState('all');
  const [exporting, setExporting] = useState(false);

  // Add record modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);

  // Manage categories modal
  const [showCategoriesModal, setShowCategoriesModal] = useState(false);

  const availableYears = [];
  const currentYear = new Date().getFullYear();
  for (let y = currentYear; y >= 2024; y--) availableYears.push(y);

  // Auth
  useEffect(() => {
    const userData = readContractorSession();
    if (!userData) {
      router.push('/contractor');
      return;
    }
    try {
      setUser(JSON.parse(userData));
      // /contractor/tax-records?add=1 (Home → "Add receipt") opens the scan dialog
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('add') === '1') {
        setShowAddModal(true);
      }
    } catch {
      router.push('/contractor');
    }
  }, [router]);

  // Load data when user or year changes
  useEffect(() => {
    if (user) loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, year]);

  async function loadData() {
    setLoading(true);
    try {
      const [recordsRes, catsRes] = await Promise.all([
        contractorFetch(`/api/contractor/tax-records?user_id=${user.user_id}&year=${year}&sync=1`),
        contractorFetch(`/api/contractor/tax-categories?user_id=${user.user_id}`),
      ]);
      const recordsData = await recordsRes.json();
      const catsData    = await catsRes.json();
      setRecords(recordsData.records || []);
      setCustomCategories(catsData.categories || []);
    } catch (err) {
      console.error('Load error:', err);
    } finally {
      setLoading(false);
    }
  }

  const allCategories = useMemo(
    () => mergeCategories(customCategories),
    [customCategories]
  );

  const groupedCategories = useMemo(
    () => groupCategories(allCategories),
    [allCategories]
  );

  // Filter records by group
  const filteredRecords = useMemo(() => {
    if (filterGroup === 'all') return records;
    const namesInGroup = allCategories
      .filter(c => c.group === filterGroup)
      .map(c => c.name);
    return records.filter(r => namesInGroup.includes(r.category_name));
  }, [records, filterGroup, allCategories]);

  // Totals by category
  const totalsByCategory = useMemo(() => {
    const map = {};
    for (const rec of records) {
      if (isMileage(rec)) continue;          // Mileage is counted in miles, not dollars
      map[rec.category_name] = (map[rec.category_name] || 0) + parseFloat(rec.amount);
    }
    return map;
  }, [records]);
  const totalMiles = useMemo(() => milesTotal(records), [records]);

  // Totals by group
  const totalsByGroup = useMemo(() => {
    const map = {};
    for (const rec of records) {
      const cat = allCategories.find(c => c.name === rec.category_name);
      const group = cat ? cat.group : 'custom';
      if (isMileage(rec)) continue;
      map[group] = (map[group] || 0) + parseFloat(rec.amount);
    }
    return map;
  }, [records, allCategories]);

  const grandTotal = useMemo(
    () => dollarTotal(records),
    [records]
  );

  async function handleExport(format) {
    setExporting(true);
    try {
      if (format === 'pdf') {
        // Open print page in new window
        window.open(`/contractor/tax-records/print?year=${year}`, '_blank');
      } else {
        const res = await contractorFetch('/api/contractor/tax-export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: user.user_id, year, format }),
        });
        if (!res.ok) throw new Error(await res.text());

        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.headers.get('Content-Disposition')?.match(/filename="(.+)"/)?.[1]
                  || `TaxRecords_${year}.xlsx`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      alert(t('Export failed: ') + err.message);
    } finally {
      setExporting(false);
    }
  }

  async function handleDelete(recordId) {
    const rec = records.find(r => r.record_id === recordId);
    const auto = rec && rec.source && rec.source !== 'manual';
    if (!confirm(auto ? t('Remove this entry? It was filled in from the system and will not come back.') : t('Delete this record?'))) return;
    try {
      await contractorFetch(`/api/contractor/tax-records/${recordId}`, { method: 'DELETE' });
      loadData();
    } catch (err) {
      alert('Delete failed: ' + err.message);
    }
  }

  if (!user) return null;

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      {/* Header */}
      <header className="bg-gray-800 border-b border-gray-700 px-4 py-4">
        <div className="max-w-6xl mx-auto flex justify-between items-center flex-wrap gap-2">
          <div>
            <Link href="/contractor/dashboard" className="text-sm text-blue-400 hover:text-blue-300">
              {t('← Dashboard')}
            </Link>
            <h1 className="text-xl font-bold mt-1">{t('💰 Tax Records')}</h1>
            <p className="text-sm text-gray-400">{t('Personal & business expense tracking for tax prep')}</p>
          </div>
          <div className="flex gap-2 items-center">
            <select
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value, 10))}
              className="bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm"
            >
              {availableYears.map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto p-4 space-y-6">
        {/* Action Buttons */}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => { setEditingRecord(null); setShowAddModal(true); }}
            className="bg-green-600 hover:bg-green-700 px-4 py-2 rounded-lg font-medium"
          >
            {t('➕ Add Receipt')}
          </button>
          <button
            onClick={() => setShowCategoriesModal(true)}
            className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded-lg font-medium"
          >
            {t('🏷️ Manage Categories')}
          </button>
          <div className="flex-grow" />
          <button
            onClick={() => handleExport('xlsx')}
            disabled={exporting || records.length === 0}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 rounded-lg font-medium"
          >
            {t('📊 Excel Export')}
          </button>
          <button
            onClick={() => handleExport('pdf')}
            disabled={exporting || records.length === 0}
            className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 px-4 py-2 rounded-lg font-medium"
          >
            {t('📄 PDF Export')}
          </button>
          <button
            onClick={() => handleExport('master-xlsx')}
            disabled={exporting || records.length === 0}
            className="bg-yellow-600 hover:bg-yellow-700 disabled:opacity-50 px-4 py-2 rounded-lg font-medium"
            title={t('Combined Personal Expenses + EMF Income')}
          >
            {t('🏆 Master Report')}
          </button>
        </div>

        {/* Summary Cards by Group */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
          <div
            className={`p-3 rounded-lg cursor-pointer border-2 transition ${
              filterGroup === 'all' ? 'border-white bg-gray-700' : 'border-transparent bg-gray-800 hover:bg-gray-700'
            }`}
            onClick={() => setFilterGroup('all')}
          >
            <div className="text-xs text-gray-400">{t('📦 All')}</div>
            <div className="text-lg font-bold">${grandTotal.toFixed(2)}</div>
            {totalMiles > 0 && <div className="text-xs text-gray-300">+ {fmtMiles(totalMiles)}</div>}
          </div>
          {TAX_CATEGORY_GROUPS.map(grp => (
            <div
              key={grp.key}
              className={`p-3 rounded-lg cursor-pointer border-2 transition ${
                filterGroup === grp.key ? 'border-white' : 'border-transparent hover:opacity-80'
              }`}
              style={{ backgroundColor: grp.color + '30' }}
              onClick={() => setFilterGroup(grp.key)}
            >
              <div className="text-xs flex items-center gap-1">
                <span>{grp.icon}</span>
                <span>{grp.label}</span>
              </div>
              <div className="text-lg font-bold">${(totalsByGroup[grp.key] || 0).toFixed(2)}</div>
              {grp.key === allCategories.find(c => c.name === 'Mileage')?.group && totalMiles > 0 && (
                <div className="text-xs text-gray-300">+ {fmtMiles(totalMiles)}</div>
              )}
            </div>
          ))}
        </div>

        {/* Category Totals Grid */}
        <div className="bg-gray-800 rounded-xl border border-gray-700 p-4">
          <h2 className="font-bold mb-3">📈 Category Totals — {year}</h2>
          {Object.entries(groupedCategories).map(([groupKey, cats]) => {
            const groupInfo = TAX_CATEGORY_GROUPS.find(g => g.key === groupKey);
            if (!groupInfo) return null;
            return (
              <div key={groupKey} className="mb-4 last:mb-0">
                <div
                  className="text-sm font-semibold mb-2 px-2 py-1 rounded"
                  style={{ backgroundColor: groupInfo.color + '30' }}
                >
                  {groupInfo.icon} {groupInfo.label}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
                  {cats.map(cat => {
                    const total = isMileage(cat.name) ? totalMiles : (totalsByCategory[cat.name] || 0);
                    return (
                      <div
                        key={cat.category_id}
                        className="p-2 rounded text-sm"
                        style={{ backgroundColor: cat.color + '15' }}
                      >
                        <div className="text-xs text-gray-400 truncate">{cat.name}</div>
                        <div className={`font-bold ${total > 0 ? 'text-white' : 'text-gray-600'}`}>
                          {isMileage(cat.name) ? fmtMiles(total) : `$${total.toFixed(2)}`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Records Table */}
        <div className="bg-gray-800 rounded-xl border border-gray-700 overflow-hidden">
          <div className="p-4 border-b border-gray-700 flex justify-between items-center">
            <h2 className="font-bold">📋 Records ({filteredRecords.length})</h2>
            {filterGroup !== 'all' && (
              <button
                onClick={() => setFilterGroup('all')}
                className="text-sm text-blue-400 hover:text-blue-300"
              >
                {t('Clear filter ✕')}
              </button>
            )}
          </div>
          {loading ? (
            <div className="p-8 text-center text-gray-500">{t('Loading...')}</div>
          ) : filteredRecords.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <p className="mb-2">No records yet for {year}</p>
              <button
                onClick={() => { setEditingRecord(null); setShowAddModal(true); }}
                className="text-blue-400 hover:text-blue-300 text-sm"
              >
                {t('Add your first receipt →')}
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-900 text-gray-400">
                  <tr>
                    <th className="px-4 py-2 text-left">{t('Date')}</th>
                    <th className="px-4 py-2 text-left">{t('INV #')}</th>
                    <th className="px-4 py-2 text-left">{t('Category')}</th>
                    <th className="px-4 py-2 text-right">{t('Amount')}</th>
                    <th className="px-4 py-2 text-left">{t('Notes')}</th>
                    <th className="px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {filteredRecords.map(rec => {
                    const cat = allCategories.find(c => c.name === rec.category_name);
                    return (
                      <tr key={rec.record_id} className="hover:bg-gray-700/50">
                        <td className="px-4 py-2">{rec.entry_date}</td>
                        <td className="px-4 py-2 text-gray-400">
                          <div>{rec.vendor || rec.invoice_ref || '—'}</div>
                          {rec.vendor && rec.invoice_ref && <div className="text-xs text-gray-500">{rec.invoice_ref}</div>}
                          {rec.source && rec.source !== 'manual' && (
                            <span className="inline-block mt-1 mr-1 text-[10px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300"
                              title={rec.edited ? t('Filled in from the system, changed by you — no longer updated automatically') : t('Filled in from the system — updated automatically until you change it')}>
                              {rec.source === 'material' ? t('auto · material') : rec.source === 'mileage' ? t('auto · mileage') : t('auto · invoice')}{rec.edited ? t(' · edited') : ''}
                            </span>
                          )}
                          {rec.bill_to_emf && (
                            <span className={`inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded ${rec.billed_invoice_id ? 'bg-green-500/20 text-green-300' : 'bg-blue-500/20 text-blue-300'}`}>
                              {rec.billed_invoice_id ? t('billed to EMF') : t('→ next EMF invoice')}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          <span
                            className="px-2 py-1 rounded text-xs"
                            style={{ backgroundColor: (cat?.color || '#9CA3AF') + '40' }}
                          >
                            {rec.category_name}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-bold whitespace-nowrap">
                          {isMileage(rec) ? (
                            <>
                              {fmtMiles(recordMiles(rec))}
                              <div className="text-[11px] font-normal text-gray-500" title={t('Value at the IRS business rate — for the estimate only; the tax return asks for the miles')}>
                                ≈ ${parseFloat(rec.amount).toFixed(2)} {t('at IRS rate')}
                              </div>
                            </>
                          ) : `$${parseFloat(rec.amount).toFixed(2)}`}
                        </td>
                        <td className="px-4 py-2 text-gray-400 max-w-xs truncate">
                          {rec.notes || ''}
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <button
                            onClick={() => { setEditingRecord(rec); setShowAddModal(true); }}
                            className="text-blue-400 hover:text-blue-300 mr-2"
                            title={t('Edit')}
                          >
                            ✏️
                          </button>
                          <button
                            onClick={() => handleDelete(rec.record_id)}
                            className="text-red-400 hover:text-red-300"
                            title={t('Delete')}
                          >
                            🗑️
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-gray-900 font-bold">
                  <tr>
                    <td colSpan="3" className="px-4 py-2 text-right">{t('Total:')}</td>
                    <td className="px-4 py-2 text-right">
                      ${dollarTotal(filteredRecords).toFixed(2)}
                      {milesTotal(filteredRecords) > 0 && <div className="text-xs font-normal text-gray-300">+ {fmtMiles(milesTotal(filteredRecords))}</div>}
                    </td>
                    <td colSpan="2"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add/Edit Record Modal */}
      {showAddModal && (
        <RecordModal
          user={user}
          year={year}
          categories={allCategories}
          groupedCategories={groupedCategories}
          record={editingRecord}
          onClose={() => { setShowAddModal(false); setEditingRecord(null); }}
          onSaved={() => { setShowAddModal(false); setEditingRecord(null); loadData(); }}
        />
      )}

      {/* Manage Categories Modal */}
      {showCategoriesModal && (
        <CategoriesModal
          user={user}
          customCategories={customCategories}
          onClose={() => setShowCategoriesModal(false)}
          onChanged={loadData}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Record Modal — add or edit a single tax record
// ─────────────────────────────────────────────────────────────────────────────
function RecordModal({ user, year, categories, groupedCategories, record, onClose, onSaved }) {
  const { t } = useLang();
  const isEdit = !!record;
  const [entryDate, setEntryDate]     = useState(record?.entry_date || new Date().toISOString().slice(0, 10));
  const [invoiceRef, setInvoiceRef]   = useState(record?.invoice_ref || '');
  const [categoryName, setCategoryName] = useState(record?.category_name || categories[0]?.name || '');
  const [amount, setAmount]           = useState(record?.amount?.toString() || '');
  const [miles, setMiles]             = useState(record && isMileage(record) ? String(recordMiles(record)) : '');
  const mileage = isMileage(categoryName);
  const [notes, setNotes]             = useState(record?.notes || '');
  const [receiptUrl, setReceiptUrl]   = useState(record?.receipt_url || '');   // storage path (older: full URL)
  const [vendor, setVendor]           = useState(record?.vendor || '');
  const [woNumber, setWoNumber]       = useState(record?.wo_number || '');
  const [billToEmf, setBillToEmf]     = useState(!!record?.bill_to_emf);
  const [scanning, setScanning]       = useState(false);
  const [scanNote, setScanNote]       = useState('');
  const billed = !!record?.billed_invoice_id;
  const [saving, setSaving]           = useState(false);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [error, setError]             = useState('');

  async function handleSave() {
    setError('');
    if (mileage ? !(parseFloat(miles) > 0) : (!categoryName || !amount || parseFloat(amount) <= 0)) {
      setError(mileage ? t('Enter the miles driven') : t('Category and a positive amount are required'));
      return;
    }
    setSaving(true);
    try {
      const body = {
        user_id: user.user_id,
        // Tax year follows the receipt date (a scanned date may be in another year)
        tax_year: parseInt(String(entryDate).slice(0, 4), 10) || year,
        entry_date: entryDate,
        invoice_ref: invoiceRef || null,
        category_name: categoryName,
        amount: mileage ? mileageFields(miles, entryDate).amount : parseFloat(amount),
        ...(mileage ? { miles: parseFloat(miles) } : {}),
        notes: notes || null,
        receipt_url: receiptUrl || null,
        vendor: vendor || null,
        wo_number: woNumber.trim() || null,
        bill_to_emf: billToEmf,
      };

      const url = isEdit
        ? `/api/contractor/tax-records/${record.record_id}`
        : `/api/contractor/tax-records`;
      const method = isEdit ? 'PATCH' : 'POST';

      const res = await contractorFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  // Photo / PDF → private bucket. With scan, Claude reads vendor, date,
  // amount and suggests a category; the sub checks and saves.
  async function handleReceiptUpload(e, scan = false) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setUploadingReceipt(true);
    setScanning(scan);
    setError('');
    setScanNote('');
    try {
      const file = await downscaleImage(picked);
      const { path, scan: result } = await contractorApi.uploadReceipt(file, { scan, categories: categories.map(c => c.name) });
      setReceiptUrl(path);
      if (scan && result && !result.error) {
        if (result.vendor) setVendor(result.vendor);
        if (result.date) setEntryDate(result.date);
        if (result.total) setAmount(String(result.total));
        if (result.receipt_number) setInvoiceRef(result.receipt_number);
        if (result.category) setCategoryName(result.category);
        if (result.summary && !notes) setNotes(result.summary);
        setScanNote(t('Read from the receipt — please check before saving.'));
      } else if (scan && result?.error) {
        setScanNote(result.error);
      }
    } catch (err) {
      setError('Upload failed: ' + err.message);
    } finally {
      setUploadingReceipt(false);
      setScanning(false);
    }
  }

  async function viewReceipt() {
    const w = window.open('', '_blank');
    try {
      const url = await contractorApi.receiptLink(receiptUrl);
      if (w) w.location.href = url; else window.location.href = url;
    } catch (err) {
      if (w) w.close();
      setError('Could not open receipt: ' + err.message);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
      <div className="bg-gray-800 rounded-xl border border-gray-700 max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="p-4 border-b border-gray-700 flex justify-between items-center">
          <h2 className="text-lg font-bold">{isEdit ? t('Edit Receipt') : t('Add Receipt')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-white">✕</button>
        </div>
        <div className="p-4 space-y-4">
          {!isEdit && !receiptUrl && (
            <label className={`block w-full text-center py-3 rounded-lg font-bold cursor-pointer ${uploadingReceipt ? 'bg-gray-600' : 'bg-blue-600 hover:bg-blue-700'}`}>
              {scanning ? t('⏳ Reading receipt…') : t('📸 Scan receipt')}
              <input type="file" accept="image/*,.pdf" capture="environment" className="hidden"
                disabled={uploadingReceipt} onChange={(e) => handleReceiptUpload(e, true)} />
            </label>
          )}
          {scanNote && <p className="text-xs text-yellow-300">{scanNote}</p>}

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Vendor')}</label>
            <input type="text" value={vendor} onChange={(e) => setVendor(e.target.value)}
              placeholder={t('e.g., Home Depot')} className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2" />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Date')}</label>
            <input
              type="date"
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Receipt / INV #')}</label>
            <input
              type="text"
              value={invoiceRef}
              onChange={(e) => setInvoiceRef(e.target.value)}
              placeholder={t('e.g., HD-12345 (optional)')}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Category')}</label>
            <select
              value={categoryName}
              onChange={(e) => setCategoryName(e.target.value)}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2"
            >
              {Object.entries(groupedCategories).map(([groupKey, cats]) => {
                const groupInfo = TAX_CATEGORY_GROUPS.find(g => g.key === groupKey);
                return (
                  <optgroup key={groupKey} label={groupInfo ? `${groupInfo.icon} ${groupInfo.label}` : groupKey}>
                    {cats.map(c => (
                      <option key={c.category_id} value={c.name}>{c.name}</option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </div>

          {mileage ? (
            <div>
              <label className="block text-sm text-gray-400 mb-1">{t('Miles driven')}</label>
              <input
                type="number"
                step="0.1"
                value={miles}
                onChange={(e) => setMiles(e.target.value)}
                placeholder="0.0"
                className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-lg font-bold"
              />
              <p className="text-xs text-gray-500 mt-1">
                {t('The tax return asks for the miles. Value at the IRS rate: ≈ {amount} (estimate only).', { amount: '$' + mileageFields(miles, entryDate).amount.toFixed(2) })}
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-sm text-gray-400 mb-1">{t('Amount ($)')}</label>
              <input
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-lg font-bold"
              />
            </div>
          )}

          <div className="bg-gray-900/60 rounded-lg p-3 space-y-2">
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" className="mt-1" checked={billToEmf} disabled={billed}
                onChange={(e) => setBillToEmf(e.target.checked)} />
              <span className="text-sm">
                <span className="font-medium">{t('Bill to EMF')}</span>
                <span className="block text-xs text-gray-400">
                  {billed ? t('Already on an EMF invoice.') : t('EMF reimburses this — it is added to your next EMF invoice automatically.')}
                </span>
              </span>
            </label>
            <div>
              <label className="block text-xs text-gray-400 mb-1">{t('Work order # (optional)')}</label>
              <input type="text" value={woNumber} onChange={(e) => setWoNumber(e.target.value.toUpperCase())}
                placeholder={t('e.g., C3297218')} className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm" />
            </div>
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Notes (optional)')}</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">{t('Receipt Photo (optional)')}</label>
            {receiptUrl ? (
              <div className="flex items-center gap-2">
                <button type="button" onClick={viewReceipt}
                   className="text-blue-400 hover:text-blue-300 text-sm flex-grow text-left truncate">
                  {t('📷 View receipt')}
                </button>
                <button
                  onClick={() => setReceiptUrl('')}
                  className="text-red-400 text-xs"
                >
                  {t('Remove')}
                </button>
              </div>
            ) : (
              <input
                type="file"
                accept="image/*,.pdf"
                onChange={(e) => handleReceiptUpload(e, false)}
                disabled={uploadingReceipt}
                className="w-full text-sm text-gray-400"
              />
            )}
            {uploadingReceipt && <div className="text-xs text-gray-500 mt-1">{t('Uploading...')}</div>}
          </div>

          {error && (
            <div className="bg-red-500/20 border border-red-500/50 rounded-lg p-2 text-red-400 text-sm">
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="flex-grow bg-gray-700 hover:bg-gray-600 py-2 rounded-lg"
            >
              {t('Cancel')}
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex-grow bg-green-600 hover:bg-green-700 disabled:opacity-50 py-2 rounded-lg font-bold"
            >
              {saving ? t('Saving...') : isEdit ? t('Save') : t('Add')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Categories Modal — manage custom categories
// ─────────────────────────────────────────────────────────────────────────────
function CategoriesModal({ user, customCategories, onClose, onChanged }) {
  const { t } = useLang();
  const [newName, setNewName]   = useState('');
  const [newColor, setNewColor] = useState('#9CA3AF');
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState('');

  async function handleAdd() {
    if (!newName.trim()) return;
    setSaving(true); setError('');
    try {
      const res = await contractorFetch('/api/contractor/tax-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: user.user_id,
          category_name: newName.trim(),
          color_hex: newColor,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add');
      setNewName('');
      setNewColor('#9CA3AF');
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(catId) {
    if (!confirm(t('Delete this custom category? Existing records will keep the category name but it will no longer be selectable for new entries.'))) return;
    try {
      await contractorFetch(`/api/contractor/tax-categories/${catId}`, { method: 'DELETE' });
      onChanged();
    } catch (err) {
      alert('Delete failed: ' + err.message);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
      <div className="bg-gray-800 rounded-xl border border-gray-700 max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <div className="p-4 border-b border-gray-700 flex justify-between items-center">
          <h2 className="text-lg font-bold">{t('🏷️ Manage Custom Categories')}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-white">✕</button>
        </div>
        <div className="p-4 space-y-4">
          <p className="text-sm text-gray-400">
            {t('The 25 default categories from the standard template are always available. Add your own here for anything not covered.')}
          </p>

          {/* Add new */}
          <div className="bg-gray-900 rounded-lg p-3 space-y-2">
            <div className="text-sm font-semibold">{t('Add New Category')}</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('Category name')}
                className="flex-grow bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-sm"
              />
              <input
                type="color"
                value={newColor}
                onChange={(e) => setNewColor(e.target.value)}
                className="w-12 h-10 bg-gray-700 border border-gray-600 rounded-lg cursor-pointer"
              />
              <button
                onClick={handleAdd}
                disabled={saving || !newName.trim()}
                className="bg-green-600 hover:bg-green-700 disabled:opacity-50 px-4 py-2 rounded-lg text-sm font-medium"
              >
                {t('Add')}
              </button>
            </div>
            {error && <div className="text-red-400 text-xs">{error}</div>}
          </div>

          {/* Existing customs */}
          <div>
            <div className="text-sm font-semibold mb-2">{t('Your Custom Categories')}</div>
            {customCategories.length === 0 ? (
              <div className="text-sm text-gray-500 italic">{t('No custom categories yet')}</div>
            ) : (
              <div className="space-y-1">
                {customCategories.map(cat => (
                  <div key={cat.category_id} className="flex items-center gap-2 p-2 bg-gray-900 rounded-lg">
                    <div
                      className="w-4 h-4 rounded"
                      style={{ backgroundColor: cat.color_hex }}
                    />
                    <span className="flex-grow">{cat.category_name}</span>
                    <button
                      onClick={() => handleDelete(cat.category_id)}
                      className="text-red-400 hover:text-red-300 text-sm"
                    >
                      🗑️
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Defaults reference */}
          <div>
            <div className="text-sm font-semibold mb-2">{t('Default Categories (always available)')}</div>
            <div className="flex flex-wrap gap-1">
              {DEFAULT_TAX_CATEGORIES.map(c => (
                <span
                  key={c.name}
                  className="text-xs px-2 py-1 rounded"
                  style={{ backgroundColor: c.color + '30' }}
                >
                  {c.name}
                </span>
              ))}
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-full bg-gray-700 hover:bg-gray-600 py-2 rounded-lg"
          >
            {t('Close')}
          </button>
        </div>
      </div>
    </div>
  );
}
