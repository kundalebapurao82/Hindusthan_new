import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FileMinus, Plus, X } from 'lucide-react';
import { ApiError, apiFetch } from '../../lib/api';
import { fetchApiPdf } from '../../lib/pdfDownload';
import { useBackClose } from '../../hooks/useBackClose';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { BillSaveControls } from '../../components/BillSaveControls';
import { CreditNoteFormModal } from '../../components/CreditNoteFormModal';
import { safePdfName } from '../../lib/billSaver';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';
import { formatIstDateTime } from '../../utils/orderStatus';

interface CreditNoteRow {
  id: string;
  credit_note_no: string;
  note_date: string;
  invoice_id: string | null;
  invoice_no: string | null;
  party_id: string;
  party_name: string;
  reason: string;
  reason_label: string;
  status: 'ACTIVE' | 'CANCELLED';
  taxable_amount: number;
  total_tax: number;
  total_amount: number;
  created_by: string;
}

interface CreditNoteDetail extends CreditNoteRow {
  invoice_date: string | null;
  remarks: string | null;
  restock: boolean;
  tax_type: 'CGST_SGST' | 'IGST';
  place_of_supply: string;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  created_at: string;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  snapshot: {
    lines: Array<{
      invoice_item_id?: string;
      variant_id?: string;
      product_name: string;
      mrp?: number;
      item_style: string;
      color: string;
      size_label: string;
      packs: number;
      qty_pcs: number;
      rate: number;
      gst_pct: number;
      taxable_amount: number;
      line_total: number;
    }>;
  };
}

function StatusBadge({ status }: { status: CreditNoteRow['status'] }) {
  return (
    <span
      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
        status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
      }`}
    >
      {status === 'ACTIVE' ? 'Active' : 'Cancelled'}
    </span>
  );
}

export function CreditNotesPage() {
  const canCreate = usePermission('credit_notes.create');
  const [q, setQ] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [status, setStatus] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (dateFrom) params.set('dateFrom', dateFrom);
  if (dateTo) params.set('dateTo', dateTo);
  if (status) params.set('status', status);
  const qs = params.toString();

  const { data, isLoading, error } = useQuery({
    queryKey: ['credit-notes', qs],
    queryFn: () => apiFetch<{ credit_notes: CreditNoteRow[] }>(`/api/credit-notes${qs ? `?${qs}` : ''}`),
  });
  const notes = data?.credit_notes ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        icon={FileMinus}
        title="Credit Notes"
        subtitle="Record sales returns, auto-restock packs, and export GST credit note PDFs"
        actions={
          canCreate ? (
            <button
              type="button"
              onClick={() => setFormOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              + New Credit Note
            </button>
          ) : undefined
        }
      />

      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Search</label>
          <SearchAutocomplete
            value={q}
            onChange={setQ}
            options={notes
              .flatMap((n) => [
                { value: n.credit_note_no, label: n.credit_note_no, sublabel: n.party_name, badge: 'CN' },
                { value: n.party_name, label: n.party_name, sublabel: 'Party' },
              ])
              .filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
            placeholder="Credit note or party"
          />
        </div>
        <div>
          <CustomDatePicker
            label="From Date"
            ariaLabel="From date"
            value={dateFrom}
            onChange={setDateFrom}
            placeholder="dd-mm-yyyy"
          />
        </div>
        <div>
          <CustomDatePicker
            label="To Date"
            ariaLabel="To date"
            value={dateTo}
            onChange={setDateTo}
            placeholder="dd-mm-yyyy"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Status</label>
          <select
            className="w-full h-[38px] px-3 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All</option>
            <option value="ACTIVE">Active</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
      </div>

      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        {isLoading ? (
          <TableRowsSkeleton rows={6} cols={5} />
        ) : error ? (
          <div className="m-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
            {error instanceof ApiError ? error.message : 'Unable to load credit notes'}
          </div>
        ) : notes.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">No credit notes found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[560px]">
              <thead className="bg-slate-100 text-slate-700 text-xs">
                <tr>
                  <th className="text-left px-3 py-2.5">Credit note</th>
                  <th className="text-left px-3 py-2.5">Date</th>
                  <th className="text-left px-3 py-2.5">Party</th>
                  <th className="text-right px-3 py-2.5">Amount</th>
                  <th className="text-center px-3 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {notes.map((n) => (
                  <tr key={n.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setDetailId(n.id)}>
                    <td className="px-3 py-2.5 font-mono font-semibold text-navy">{n.credit_note_no}</td>
                    <td className="px-3 py-2.5 text-xs">{formatIstDateTime(n.note_date)}</td>
                    <td className="px-3 py-2.5 text-xs">{n.party_name}</td>
                    <td className="px-3 py-2.5 text-right font-bold tabular-nums text-navy">{fmtInr(n.total_amount)}</td>
                    <td className="px-3 py-2.5 text-center">
                      <StatusBadge status={n.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CreditNoteFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onCreated={(res) => {
          setFormOpen(false);
          setDetailId(res.credit_note.id);
        }}
      />

      <CreditNoteDetailModal noteId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}

function CreditNoteDetailModal({
  noteId,
  onClose,
}: {
  noteId: string | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const canCancel = usePermission('credit_notes.cancel');
  const canEdit = usePermission('credit_notes.create');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [remarks, setRemarks] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  useBackClose(Boolean(noteId), onClose);

  const { data, isLoading, error } = useQuery({
    queryKey: ['credit-note', noteId],
    enabled: Boolean(noteId),
    queryFn: () => apiFetch<{ credit_note: CreditNoteDetail }>(`/api/credit-notes/${noteId}`),
  });
  const n = data?.credit_note;

  const cancelMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/credit-notes/${noteId}/cancel`, { method: 'POST', body: JSON.stringify({ reason: cancelReason.trim() }) }),
    onSuccess: () => {
      setShowCancel(false);
      setCancelReason('');
      void queryClient.invalidateQueries({ queryKey: ['credit-notes'] });
      void queryClient.invalidateQueries({ queryKey: ['credit-note', noteId] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not cancel' }),
  });

  const remarksMutation = useMutation({
    mutationFn: () => apiFetch(`/api/credit-notes/${noteId}`, { method: 'PATCH', body: JSON.stringify({ remarks }) }),
    onSuccess: () => {
      setRemarks(null);
      void queryClient.invalidateQueries({ queryKey: ['credit-note', noteId] });
    },
    onError: (err) => setMsg({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not update remarks' }),
  });

  if (!noteId) return null;
  const close = () => {
    setMsg(null);
    setShowCancel(false);
    setRemarks(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[63] bg-slate-900/60 flex items-center justify-center p-2 sm:p-4" onClick={close} role="dialog" aria-modal="true">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[92dvh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 bg-navy text-white flex items-center justify-between gap-2">
          <h2 className="text-sm sm:text-base font-bold truncate">Credit Note {n ? `— ${n.credit_note_no}` : ''}</h2>
          <div className="flex items-center gap-1.5">
            {n && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void fetchApiPdf(`/api/credit-notes/${n.id}/pdf?inline=1`)
                      .then((blob) => {
                        const url = URL.createObjectURL(blob);
                        window.open(url, '_blank', 'noopener,noreferrer');
                        setTimeout(() => URL.revokeObjectURL(url), 60_000);
                      })
                      .catch((err) => setMsg({ type: 'error', text: err instanceof Error ? err.message : 'Could not open the PDF' }))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/15 hover:bg-white/25 text-xs font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Open PDF</span>
                </button>
                <BillSaveControls
                  pdfPath={`/api/credit-notes/${n.id}/pdf`}
                  fileName={safePdfName('CreditNote', n.credit_note_no)}
                  enterToSave={!showCancel && remarks === null}
                  onMessage={setMsg}
                />
              </>
            )}
            <button type="button" onClick={close} aria-label="Close" className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/15">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 text-xs">
          {msg && (
            <div
              className={`rounded-lg px-3 py-2 border ${
                msg.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {msg.text}
            </div>
          )}
          {isLoading ? (
            <div className="py-10 text-center text-slate-500">Loading…</div>
          ) : error || !n ? (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-red-700">
              {error instanceof ApiError ? error.message : 'Unable to load the credit note'}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
                <Field label="Status" value={<StatusBadge status={n.status} />} />
                <Field label="Date" value={formatIstDateTime(n.note_date)} />
                <Field label="Party" value={n.party_name} />
                {n.invoice_no && n.invoice_date && (
                  <Field label="Original invoice" value={`${n.invoice_no} (${new Date(n.invoice_date).toLocaleDateString('en-IN')})`} />
                )}
                <Field label="Stock" value={n.restock ? 'Returned to stock' : 'Not restocked'} />
                <Field label="Created by" value={n.created_by} />
              </div>

              <div className="border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full min-w-[520px]">
                  <thead className="bg-slate-100 text-slate-600">
                    <tr>
                      <th className="text-left px-2 py-1.5">Company</th>
                      <th className="text-left px-2 py-1.5">Product</th>
                      <th className="text-center px-2 py-1.5">Size</th>
                      <th className="text-right px-2 py-1.5">MRP</th>
                      <th className="text-right px-2 py-1.5">Packs</th>
                      <th className="text-right px-2 py-1.5">Pcs</th>
                      <th className="text-right px-2 py-1.5">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {n.snapshot.lines.map((l, i) => (
                      <tr key={l.variant_id ?? l.invoice_item_id ?? i}>
                        <td className="px-2 py-1.5 text-slate-600">{l.product_name}</td>
                        <td className="px-2 py-1.5 font-semibold text-navy">{l.item_style}</td>
                        <td className="px-2 py-1.5 text-center">{l.size_label}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmtInr(l.mrp ?? l.rate)}</td>
                        <td className="px-2 py-1.5 text-right">{l.packs || '—'}</td>
                        <td className="px-2 py-1.5 text-right">{l.qty_pcs || '—'}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmtInr(l.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end">
                <div className="w-full sm:w-72 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                  <Row label="Amount" value={fmtInr(n.taxable_amount)} />
                  {n.total_tax <= 0 ? null : n.tax_type === 'IGST' ? (
                    <Row label="IGST reversed" value={fmtInr(n.igst_amount)} />
                  ) : (
                    <>
                      <Row label="CGST reversed" value={fmtInr(n.cgst_amount)} />
                      <Row label="SGST reversed" value={fmtInr(n.sgst_amount)} />
                    </>
                  )}
                  {Math.abs(n.round_off) >= 0.005 && (
                    <Row label="Round off" value={n.round_off >= 0 ? `+₹${n.round_off.toFixed(2)}` : `−₹${Math.abs(n.round_off).toFixed(2)}`} />
                  )}
                  <div className="flex justify-between pt-1.5 border-t-2 border-navy text-sm font-extrabold text-navy">
                    <span>Credit total</span>
                    <span className="tabular-nums">{fmtInr(n.total_amount)}</span>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <span className="font-semibold text-slate-700">Remarks</span>
                {remarks === null ? (
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-slate-600">{n.remarks || '—'}</p>
                    {canEdit && n.status === 'ACTIVE' && (
                      <button type="button" className="text-navy font-semibold hover:underline" onClick={() => setRemarks(n.remarks ?? '')}>
                        Edit
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg" maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                    <button
                      type="button"
                      onClick={() => remarksMutation.mutate()}
                      disabled={remarksMutation.isPending}
                      className="px-3 py-1.5 rounded-lg bg-navy text-white font-semibold"
                    >
                      Save
                    </button>
                    <button type="button" onClick={() => setRemarks(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold">
                      Cancel
                    </button>
                  </div>
                )}
                <p className="text-[11px] text-slate-500">Amounts and items cannot be changed. To correct a credit note, cancel it and create a new one.</p>
              </div>

              {n.status === 'CANCELLED' && (
                <div className="rounded-lg bg-slate-100 border border-slate-200 px-3 py-2 text-slate-700">
                  Cancelled {n.cancelled_at ? formatIstDateTime(n.cancelled_at) : ''} by {n.cancelled_by ?? '—'}: {n.cancel_reason}
                </div>
              )}

              {n.status === 'ACTIVE' && canCancel && (
                <div className="border-t border-slate-200 pt-3">
                  {!showCancel ? (
                    <button
                      type="button"
                      onClick={() => setShowCancel(true)}
                      className="px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold"
                    >
                      Cancel this credit note
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-slate-600">
                        Cancelling keeps the credit note on record (it is never deleted)
                        {n.restock ? ' and takes the returned packs back out of stock' : ''}.
                      </p>
                      <div className="flex gap-2">
                        <input
                          className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg"
                          placeholder="Reason for cancelling (required)"
                          maxLength={300}
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                        />
                        <button
                          type="button"
                          disabled={cancelReason.trim().length < 3 || cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate()}
                          className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold"
                        >
                          {cancelMutation.isPending ? 'Cancelling…' : 'Confirm cancel'}
                        </button>
                        <button type="button" onClick={() => setShowCancel(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold">
                          Back
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</div>
      <div className="font-semibold text-navy truncate">{value}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-slate-600">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
