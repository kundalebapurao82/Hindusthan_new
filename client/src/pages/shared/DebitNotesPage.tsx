import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileOutput, Plus, Trash2, X, XCircle } from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';
import type { SupplierDto } from './SuppliersPage';

interface DebitNoteDto {
  id: string;
  debit_note_no: string;
  supplier_id: string;
  supplier_name: string;
  supplier_gstin: string;
  purchase_invoice_no: string | null;
  note_date: string;
  reason: string;
  tax_type: 'CGST_SGST' | 'IGST';
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;
  deduct_stock: boolean;
  status: 'ACTIVE' | 'CANCELLED';
}

interface VariantOption {
  id: string;
  label: string;
  product_name: string;
  hsn_code: string;
  pieces_per_pack: number;
  default_rate: number;
  gst_pct: number;
}

interface DnItemForm {
  key: string;
  variant_id: string;
  product_name: string;
  hsn_code: string;
  packs: number;
  qty_pcs: number;
  rate: number;
  gst_pct: number;
}

const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export function DebitNotesPage() {
  const canManage = usePermission('debit_notes.manage');
  const queryClient = useQueryClient();

  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [formOpen, setFormOpen] = useState(false);

  const [supplierId, setSupplierId] = useState('');
  const [noteDate, setNoteDate] = useState(todayYmd());
  const [reason, setReason] = useState('PURCHASE_RETURN');
  const [remarks, setRemarks] = useState('');
  const [taxType, setTaxType] = useState<'CGST_SGST' | 'IGST'>('CGST_SGST');
  const [deductStock, setDeductStock] = useState(true);
  const [items, setItems] = useState<DnItemForm[]>([
    {
      key: '1',
      variant_id: '',
      product_name: '',
      hsn_code: '6212',
      packs: 1,
      qty_pcs: 6,
      rate: 0,
      gst_pct: 5,
    },
  ]);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useBackClose(formOpen, () => setFormOpen(false));

  const qs = new URLSearchParams();
  if (q.trim()) qs.set('q', q.trim());
  if (status) qs.set('status', status);
  if (dateFrom) qs.set('dateFrom', dateFrom);
  if (dateTo) qs.set('dateTo', dateTo);

  const listQuery = useQuery({
    queryKey: ['debit-notes', qs.toString()],
    queryFn: () => apiFetch<{ debit_notes: DebitNoteDto[] }>(`/api/debit-notes?${qs.toString()}`),
  });

  const suppliersQuery = useQuery({
    queryKey: ['suppliers', 'dn'],
    queryFn: () => apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers'),
    enabled: formOpen,
  });

  const variantsQuery = useQuery({
    queryKey: ['purchase-variants'],
    queryFn: () => apiFetch<{ variants: VariantOption[] }>('/api/purchases/variants'),
    enabled: formOpen,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/debit-notes', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: supplierId,
          note_date: noteDate,
          reason,
          remarks: remarks.trim() || null,
          tax_type: taxType,
          deduct_stock: deductStock,
          items: items.map((it) => ({
            variant_id: it.variant_id || null,
            product_name: it.product_name.trim(),
            hsn_code: it.hsn_code.trim(),
            packs: Number(it.packs) || 0,
            qty_pcs: Math.max(1, Number(it.qty_pcs) || 1),
            rate: Number(it.rate) || 0,
            gst_pct: Number(it.gst_pct) || 0,
          })),
        }),
      }),
    onSuccess: () => {
      setMsg({ type: 'ok', text: 'Debit Note created.' });
      setFormOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['debit-notes'] });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    },
    onError: (err) => setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Failed to create debit note' }),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/debit-notes/${id}/cancel`, { method: 'POST', body: '{}' }),
    onSuccess: () => {
      setMsg({ type: 'ok', text: 'Debit note cancelled.' });
      void queryClient.invalidateQueries({ queryKey: ['debit-notes'] });
    },
    onError: (err) => setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Cancel failed' }),
  });

  const notes = listQuery.data?.debit_notes ?? [];
  const suppliers = suppliersQuery.data?.suppliers ?? [];
  const variants = variantsQuery.data?.variants ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        icon={FileOutput}
        title="Debit Notes (Purchase Returns)"
        subtitle="Return defective or excess goods to factories, adjust ITC & Supplier balances automatically"
        actions={
          canManage ? (
            <button
              type="button"
              onClick={() => {
                setMsg(null);
                setFormOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              New Debit Note
            </button>
          ) : undefined
        }
      />

      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium border ${
            msg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Search</label>
          <SearchAutocomplete
            value={q}
            onChange={setQ}
            options={notes
              .flatMap((n) => [
                { value: n.debit_note_no, label: n.debit_note_no, sublabel: n.supplier_name, badge: 'DN' },
                { value: n.supplier_name, label: n.supplier_name, sublabel: 'Supplier' },
              ])
              .filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
            placeholder="DN no, supplier..."
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">From Date</label>
          <CustomDatePicker value={dateFrom} onChange={setDateFrom} />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">To Date</label>
          <CustomDatePicker value={dateTo} onChange={setDateTo} />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
          <CustomSelect
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: '', label: 'All Statuses' },
              { value: 'ACTIVE', label: 'Active' },
              { value: 'CANCELLED', label: 'Cancelled' },
            ]}
          />
        </div>
      </div>

      {/* Table */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        {listQuery.isLoading ? (
          <div className="p-4">
            <TableRowsSkeleton rows={5} cols={6} />
          </div>
        ) : notes.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            No purchase return debit notes found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3">DN No &amp; Date</th>
                  <th className="text-left px-4 py-3">Supplier</th>
                  <th className="text-left px-4 py-3">Reason</th>
                  <th className="text-right px-4 py-3">Taxable</th>
                  <th className="text-right px-4 py-3">Total (₹)</th>
                  <th className="text-center px-4 py-3">Status</th>
                  <th className="text-right px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {notes.map((n) => (
                  <tr key={n.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{n.debit_note_no}</div>
                      <div className="text-xs text-slate-500">
                        {new Date(n.note_date).toLocaleDateString('en-IN')}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800">{n.supplier_name}</div>
                      <div className="text-xs font-mono text-slate-500">{n.supplier_gstin || 'Unregistered'}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{n.reason}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtInr(n.taxable_amount)}</td>
                    <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                      {fmtInr(n.total_amount)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          n.status === 'ACTIVE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {n.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canManage && n.status === 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={() => cancelMutation.mutate(n.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Create Debit Note Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3"
          onClick={() => setFormOpen(false)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 bg-[#1E3A5F] text-white">
              <h3 className="font-bold text-sm">Create Purchase Return Debit Note</h3>
              <button type="button" onClick={() => setFormOpen(false)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createMutation.mutate();
              }}
              className="flex-1 overflow-y-auto p-5 space-y-4 text-sm"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier *</label>
                  <CustomSelect
                    label="Supplier"
                    value={supplierId}
                    onChange={setSupplierId}
                    searchable
                    options={suppliers.map((s) => ({ value: s.id, label: s.firm_name }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Note Date</label>
                  <CustomDatePicker value={noteDate} onChange={setNoteDate} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Tax Type</label>
                  <CustomSelect
                    label="Tax Type"
                    value={taxType}
                    onChange={(v) => setTaxType(v as 'CGST_SGST' | 'IGST')}
                    options={[
                      { value: 'CGST_SGST', label: 'Local (CGST+SGST)' },
                      { value: 'IGST', label: 'Interstate (IGST)' },
                    ]}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Remarks</label>
                  <input
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="Optional return note remarks"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={deductStock}
                  onChange={(e) => setDeductStock(e.target.checked)}
                />
                Deduct returned packs from Inventory Stock
              </label>

              <div className="space-y-2">
                {items.map((it) => (
                  <div key={it.key} className="grid grid-cols-12 gap-2 items-center border border-slate-200 rounded-xl p-2 text-xs">
                    <div className="col-span-4">
                      <select
                        value={it.variant_id}
                        onChange={(e) => {
                          const v = variants.find((x) => x.id === e.target.value);
                          setItems((prev) =>
                            prev.map((row) =>
                              row.key === it.key
                                ? {
                                    ...row,
                                    variant_id: e.target.value,
                                    ...(v
                                      ? {
                                          product_name: v.product_name,
                                          hsn_code: v.hsn_code,
                                          rate: v.default_rate,
                                          gst_pct: v.gst_pct,
                                          qty_pcs: row.packs * v.pieces_per_pack,
                                        }
                                      : {}),
                                  }
                                : row
                            )
                          );
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">Link SKU (optional)</option>
                        {variants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-3">
                      <input
                        required
                        placeholder="Item name"
                        value={it.product_name}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((row) =>
                              row.key === it.key ? { ...row, product_name: e.target.value } : row
                            )
                          )
                        }
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="col-span-1">
                      <input
                        type="number"
                        min={0}
                        placeholder="Pks"
                        value={it.packs}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((row) =>
                              row.key === it.key ? { ...row, packs: Number(e.target.value) || 0 } : row
                            )
                          )
                        }
                        className="w-full px-1.5 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </div>
                    <div className="col-span-1">
                      <input
                        type="number"
                        min={1}
                        placeholder="Qty"
                        value={it.qty_pcs}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((row) =>
                              row.key === it.key ? { ...row, qty_pcs: Number(e.target.value) || 1 } : row
                            )
                          )
                        }
                        className="w-full px-1.5 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </div>
                    <div className="col-span-2">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="Rate"
                        value={it.rate}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((row) =>
                              row.key === it.key ? { ...row, rate: Number(e.target.value) || 0 } : row
                            )
                          )
                        }
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </div>
                    <div className="col-span-1 text-right">
                      {items.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setItems((prev) => prev.filter((x) => x.key !== it.key))}
                          className="p-1 text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setItems((prev) => [
                      ...prev,
                      {
                        key: String(Date.now()),
                        variant_id: '',
                        product_name: '',
                        hsn_code: '6212',
                        packs: 1,
                        qty_pcs: 6,
                        rate: 0,
                        gst_pct: 5,
                      },
                    ])
                  }
                  className="text-xs font-semibold text-[#1E3A5F] hover:underline"
                >
                  + Add Item
                </button>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending || !supplierId}
                  className="px-4 py-2 rounded-xl bg-[#C2410C] text-white text-xs font-semibold"
                >
                  {createMutation.isPending ? 'Saving...' : 'Create Debit Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
