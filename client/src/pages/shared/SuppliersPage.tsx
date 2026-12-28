import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Building2, Edit2, IndianRupee, Plus, Trash2, X } from 'lucide-react';
import { SupplierPaymentHistoryView } from '../../components/SupplierPaymentHistoryView';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';

export interface SupplierDto {
  id: string;
  firm_name: string;
  contact_person: string | null;
  mobile: string | null;
  email: string | null;
  gstin: string;
  address: string;
  city: string;
  state: string;
  opening_balance: number;
  opening_balance_type: 'CR' | 'DR';
  credit_days: number;
  is_active: boolean;
  purchase_count: number;
  total_purchases: number;
  total_debit_notes: number;
  total_paid: number;
  closing_payable: number;
}

interface SupplierForm {
  id?: string;
  firm_name: string;
  contact_person: string;
  mobile: string;
  email: string;
  gstin: string;
  address: string;
  city: string;
  state: string;
  opening_balance: string;
  opening_balance_type: 'CR' | 'DR';
  credit_days: string;
  is_active: boolean;
}

const EMPTY_FORM: SupplierForm = {
  firm_name: '',
  contact_person: '',
  mobile: '',
  email: '',
  gstin: '',
  address: '',
  city: '',
  state: 'Maharashtra',
  opening_balance: '0',
  opening_balance_type: 'CR',
  credit_days: '30',
  is_active: true,
};

export function SuppliersPage() {
  const canManage = usePermission('suppliers.manage');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const historySupplierId = searchParams.get('history') || '';

  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<SupplierForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [payTarget, setPayTarget] = useState<SupplierDto | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState<'NEFT' | 'UPI' | 'CASH' | 'RTGS' | 'CHEQUE' | 'BANK'>('NEFT');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  useBackClose(modalOpen, () => setModalOpen(false));
  useBackClose(Boolean(payTarget), () => setPayTarget(null));

  const suppliersQuery = useQuery({
    queryKey: ['suppliers', search],
    queryFn: () =>
      apiFetch<{ suppliers: SupplierDto[] }>(
        `/api/suppliers?includeInactive=true${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`
      ),
  });

  // Unfiltered lookup so deep links like /suppliers?history=<id> always resolve even when search is set
  const allSuppliersQuery = useQuery({
    queryKey: ['suppliers', 'all-lookup'],
    enabled: Boolean(historySupplierId),
    queryFn: () => apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers?includeInactive=true'),
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        firm_name: form.firm_name.trim(),
        contact_person: form.contact_person.trim() || null,
        mobile: form.mobile.trim() || null,
        email: form.email.trim() || null,
        gstin: form.gstin.trim().toUpperCase(),
        address: form.address.trim(),
        city: form.city.trim(),
        state: form.state.trim(),
        opening_balance: Number(form.opening_balance) || 0,
        opening_balance_type: form.opening_balance_type,
        credit_days: Number(form.credit_days) || 30,
        is_active: form.is_active,
      };
      if (form.id) {
        return apiFetch<{ supplier: SupplierDto }>(`/api/suppliers/${form.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return apiFetch<{ supplier: SupplierDto }>('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (res) => {
      setFormError(null);
      setStatusMsg({
        type: 'ok',
        text: form.id
          ? `Supplier "${res.supplier.firm_name}" updated.`
          : `Supplier "${res.supplier.firm_name}" created.`,
      });
      setModalOpen(false);
      setForm(EMPTY_FORM);
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : 'Unable to save supplier'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/suppliers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setStatusMsg({ type: 'ok', text: 'Supplier deleted.' });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    },
    onError: (err) =>
      setStatusMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Delete failed' }),
  });

  const paymentMutation = useMutation({
    mutationFn: () => {
      if (!payTarget) throw new Error('No supplier selected');
      return apiFetch(`/api/suppliers/${payTarget.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: payTarget.id,
          amount: Number(payAmount),
          mode: payMode,
          reference: payRef.trim() || null,
          notes: payNotes.trim() || null,
        }),
      });
    },
    onSuccess: () => {
      setStatusMsg({
        type: 'ok',
        text: `Recorded ₹${Number(payAmount).toFixed(2)} payment to ${payTarget?.firm_name}.`,
      });
      setPayTarget(null);
      setPayAmount('');
      setPayRef('');
      setPayNotes('');
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      void queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['purchase-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['purchase-payment-summaries'] });
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
    },
    onError: (err) =>
      setStatusMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Payment failed' }),
  });

  const suppliers = suppliersQuery.data?.suppliers ?? [];
  const totalPayable = suppliers.reduce((s, x) => s + x.closing_payable, 0);

  const historySupplier = historySupplierId
    ? (allSuppliersQuery.data?.suppliers ?? suppliers).find((s) => s.id === historySupplierId) ?? null
    : null;

  const openHistory = (supplierId: string) => {
    setStatusMsg(null);
    const next = new URLSearchParams(searchParams);
    next.set('history', supplierId);
    setSearchParams(next);
  };

  const closeHistory = () => {
    setStatusMsg(null);
    const next = new URLSearchParams(searchParams);
    next.delete('history');
    setSearchParams(next);
  };

  const openPayModalFor = (s: SupplierDto) => {
    setPayTarget(s);
    setPayAmount(s.closing_payable > 0 ? String(s.closing_payable) : '');
    setPayRef('');
    setPayNotes('');
  };

  const openEdit = (s: SupplierDto) => {
    setFormError(null);
    setForm({
      id: s.id,
      firm_name: s.firm_name,
      contact_person: s.contact_person ?? '',
      mobile: s.mobile ?? '',
      email: s.email ?? '',
      gstin: s.gstin ?? '',
      address: s.address ?? '',
      city: s.city ?? '',
      state: s.state || 'Maharashtra',
      opening_balance: String(s.opening_balance ?? 0),
      opening_balance_type: s.opening_balance_type ?? 'CR',
      credit_days: String(s.credit_days ?? 30),
      is_active: s.is_active,
    });
    setModalOpen(true);
  };

  const payModalNode = payTarget ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
      onClick={() => setPayTarget(null)}
    >
      <div
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#1E3A5F] text-white">
          <h3 className="font-bold text-sm">Record Payment — {payTarget.firm_name}</h3>
          <button type="button" onClick={() => setPayTarget(null)} className="p-1 rounded-lg hover:bg-white/15">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            paymentMutation.mutate();
          }}
          className="p-5 space-y-3 text-sm"
        >
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Amount Paid (₹) *</label>
            <input
              type="number"
              required
              min={0.01}
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Mode *</label>
            <CustomSelect
              label="Payment Mode"
              value={payMode}
              onChange={(v) => setPayMode(v as typeof payMode)}
              options={[
                { value: 'NEFT', label: 'NEFT / Bank Transfer' },
                { value: 'UPI', label: 'UPI' },
                { value: 'RTGS', label: 'RTGS' },
                { value: 'CHEQUE', label: 'Cheque' },
                { value: 'CASH', label: 'Cash' },
              ]}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">UTR / Cheque Ref</label>
            <input
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
            <input
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setPayTarget(null)}
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={paymentMutation.isPending}
              className="px-4 py-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold"
            >
              {paymentMutation.isPending ? 'Saving...' : 'Save Payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null;

  if (historySupplierId) {
    if (!historySupplier) {
      return (
        <div className="bg-white border border-slate-200/80 rounded-2xl p-6 shadow-xs space-y-3">
          {allSuppliersQuery.isLoading || suppliersQuery.isLoading ? (
            <TableRowsSkeleton rows={5} cols={6} />
          ) : (
            <div className="text-center py-8 space-y-3">
              <p className="text-sm text-slate-600">Supplier not found.</p>
              <button
                type="button"
                onClick={closeHistory}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
              >
                ← Back to Suppliers
              </button>
            </div>
          )}
        </div>
      );
    }

    return (
      <>
        <SupplierPaymentHistoryView
          supplier={historySupplier}
          canManage={canManage}
          onBack={closeHistory}
          onPay={openPayModalFor}
          externalBanner={statusMsg}
          onDismissExternalBanner={() => setStatusMsg(null)}
        />
        {payModalNode}
      </>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Building2}
        title="Suppliers (Factories & Mills)"
        subtitle="Manage Sundry Creditors, GSTINs, opening balances, and outgoing factory payments"
        actions={
          canManage ? (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setForm(EMPTY_FORM);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Add Supplier
            </button>
          ) : undefined
        }
      />

      {statusMsg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium border ${
            statusMsg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Search + Payable KPI */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="lg:col-span-3 bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex items-center gap-3">
          <SearchAutocomplete
            value={search}
            onChange={setSearch}
            options={suppliers.map((s) => ({
              value: s.firm_name,
              label: s.firm_name,
              sublabel: [s.city || s.state, s.gstin, s.mobile].filter(Boolean).join(' • ') || undefined,
            }))}
            placeholder="Search factory / mill name, GSTIN, city, mobile..."
            className="flex-1"
          />
        </div>
        <div className="bg-amber-50/70 border border-amber-200 border-l-4 border-l-amber-600 rounded-2xl p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
            Total Payable (Creditors)
          </p>
          <p className="mt-1 text-xl font-extrabold text-slate-900 tabular-nums">
            {fmtInr(totalPayable)}
          </p>
        </div>
      </div>

      {/* Suppliers Table */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        {suppliersQuery.isLoading ? (
          <div className="p-4">
            <TableRowsSkeleton rows={5} cols={6} />
          </div>
        ) : suppliers.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            No factory suppliers added yet. Click <strong>Add Supplier</strong> or scan a factory bill to get started.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3">Supplier / Mill</th>
                  <th className="text-left px-4 py-3">GSTIN &amp; Place</th>
                  <th className="text-right px-4 py-3">Purchases</th>
                  <th className="text-right px-4 py-3">Paid</th>
                  <th className="text-right px-4 py-3">Closing Payable</th>
                  <th className="text-right px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {suppliers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => openHistory(s.id)}
                        title="View payment history"
                        className="font-bold text-slate-900 hover:text-orange-700 hover:underline cursor-pointer text-left transition-colors"
                      >
                        {s.firm_name}
                      </button>
                      <div className="text-xs text-slate-500">
                        {s.contact_person || '—'} {s.mobile ? `• ${s.mobile}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-mono text-slate-700">{s.gstin || 'Unregistered'}</div>
                      <div className="text-slate-500">
                        {s.city ? `${s.city}, ` : ''}
                        {s.state}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-medium text-slate-800">
                      {fmtInr(s.total_purchases)}
                      <div className="text-[11px] text-slate-400">{s.purchase_count} bills</div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-emerald-700 font-medium">
                      {fmtInr(s.total_paid)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-bold text-slate-900">
                      {fmtInr(Math.abs(s.closing_payable))}{' '}
                      <span className="text-[11px] text-slate-500">
                        {s.closing_payable >= 0 ? 'Cr' : 'Dr'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => openPayModalFor(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold"
                          >
                            <IndianRupee className="w-3 h-3" />
                            Pay
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Edit2 className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMutation.mutate(s.id)}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs"
                            aria-label={`Delete ${s.firm_name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Add/Edit Supplier Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 bg-[#1E3A5F] text-white">
              <h3 className="font-bold text-sm">{form.id ? 'Edit Supplier' : 'Add Factory / Mill Supplier'}</h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded-lg hover:bg-white/15">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveMutation.mutate();
              }}
              className="p-5 space-y-3 text-sm max-h-[82vh] overflow-y-auto"
            >
              {formError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                  {formError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Firm Name *</label>
                  <input
                    required
                    value={form.firm_name}
                    onChange={(e) => setForm({ ...form, firm_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Person</label>
                  <input
                    value={form.contact_person}
                    onChange={(e) => setForm({ ...form, contact_person: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">GSTIN</label>
                  <input
                    value={form.gstin}
                    onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                    placeholder="15-char GSTIN"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">State *</label>
                  <CustomSelect
                    label="State"
                    value={form.state}
                    onChange={(v) => setForm({ ...form, state: v })}
                    searchable
                    options={INDIAN_STATES.map((s) => ({ value: s, label: s }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                  <input
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile</label>
                  <input
                    value={form.mobile}
                    onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Opening Balance (₹)</label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={form.opening_balance}
                      onChange={(e) => setForm({ ...form, opening_balance: e.target.value })}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-xl tabular-nums"
                    />
                    <select
                      value={form.opening_balance_type}
                      onChange={(e) =>
                        setForm({ ...form, opening_balance_type: e.target.value as 'CR' | 'DR' })
                      }
                      className="px-2 py-2 border border-slate-300 rounded-xl bg-white text-xs font-semibold"
                    >
                      <option value="CR">Cr</option>
                      <option value="DR">Dr</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Credit Days</label>
                  <input
                    type="number"
                    min={0}
                    value={form.credit_days}
                    onChange={(e) => setForm({ ...form, credit_days: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Address</label>
                <textarea
                  rows={2}
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold"
                >
                  {saveMutation.isPending ? 'Saving...' : 'Save Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Supplier Payment Modal */}
      {payModalNode}
    </div>
  );
}
