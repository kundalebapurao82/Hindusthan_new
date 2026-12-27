import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import { fmtInr } from '../lib/invoiceSummary';
import { usePermission } from '../lib/permissions';
import { useAuthStore } from '../stores/authStore';
import { formatIstDateTime } from '../utils/orderStatus';

export interface InvoiceBalance {
  grand_total: number;
  paid: number;
  credited: number;
  balance: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'CREDITED';
}

export function BalanceBadge({ balance }: { balance: InvoiceBalance | null | undefined }) {
  if (!balance) return null;
  const map = {
    PAID: ['Paid', 'bg-emerald-100 text-emerald-800'],
    PARTIAL: [`Due ${fmtInr(balance.balance)}`, 'bg-amber-100 text-amber-800'],
    UNPAID: ['Unpaid', 'bg-red-100 text-red-700'],
    CREDITED: ['Credited', 'bg-slate-200 text-slate-700'],
  } as const;
  const [label, cls] = map[balance.status];
  return <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${cls}`}>{label}</span>;
}

const MODES = [
  ['CASH', 'Cash'],
  ['UPI', 'UPI / Online'],
  ['NET_BANKING', 'Net Banking / NEFT / RTGS'],
  ['CHEQUE', 'Cheque'],
] as const;

interface BankAccountOption {
  id: string;
  bank_name: string;
  account_number: string;
  branch_name: string;
  is_default: boolean;
}

interface PaymentsResponse {
  payments: Array<{
    id: string;
    receipt_no?: string | null;
    is_lump_sum?: boolean;
    amount: number;
    mode: string;
    reference: string | null;
    paid_at: string;
    recorded_by?: string;
    bank_account?: { label: string } | null;
  }>;
  balance: InvoiceBalance | null;
}

/** Payments received against one invoice, with a form to record another. */
export function RecordPaymentModal({ invoice, onClose }: { invoice: { id: string; invoice_no: string } | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';
  const canRecord = usePermission('payments.record');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('UPI');
  const [bankAccountId, setBankAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  useBackClose(Boolean(invoice), onClose);

  const { data, isLoading } = useQuery({
    queryKey: ['invoice-payments', invoice?.id],
    enabled: Boolean(invoice),
    queryFn: () => apiFetch<PaymentsResponse>(`/api/invoices/${invoice!.id}/payments`),
  });

  const bankAccountsQuery = useQuery({
    queryKey: ['bank-accounts', 'active'],
    enabled: Boolean(invoice),
    queryFn: () => apiFetch<{ bank_accounts: BankAccountOption[] }>('/api/bank-accounts'),
  });
  const bankAccounts = bankAccountsQuery.data?.bank_accounts ?? [];
  const defaultBankId = useMemo(
    () => bankAccounts.find((b) => b.is_default)?.id ?? bankAccounts[0]?.id ?? '',
    [bankAccounts]
  );

  useEffect(() => {
    if (invoice && mode !== 'CASH' && !bankAccountId && defaultBankId) {
      setBankAccountId(defaultBankId);
    }
  }, [invoice, mode, bankAccountId, defaultBankId]);

  const record = useMutation({
    mutationFn: () =>
      apiFetch(`/api/invoices/${invoice!.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(amount),
          mode,
          bank_account_id: mode === 'CASH' ? null : bankAccountId || null,
          reference: reference.trim() || null,
        }),
      }),
    onSuccess: () => {
      setAmount('');
      setReference('');
      setMsg({ type: 'success', text: 'Payment recorded.' });
      void queryClient.invalidateQueries({ queryKey: ['invoice-payments', invoice?.id] });
      void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['party-payment-summaries'] });
      void queryClient.invalidateQueries({ queryKey: ['party-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not record payment' }),
  });

  if (!invoice) return null;
  const b = data?.balance;
  const amt = Number(amount);
  const valid = amount.trim() !== '' && Number.isFinite(amt) && amt > 0 && (!b || amt <= b.balance + 0.001);

  return (
    <div className="fixed inset-0 z-[62] bg-slate-900/60 flex items-center justify-center p-3" onClick={onClose} role="dialog" aria-modal="true">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 bg-navy text-white flex items-center justify-between rounded-t-xl">
          <h3 className="text-sm font-bold">Payments — Invoice {invoice.invoice_no}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 flex items-center justify-center rounded hover:bg-white/15">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs">
          {isLoading || !b ? (
            <p className="text-slate-500">Loading…</p>
          ) : (
            <div className="grid grid-cols-4 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
              {[
                ['Invoice', b.grand_total],
                ['Paid', b.paid],
                ['Credit notes', b.credited],
                ['Balance', b.balance],
              ].map(([l, v]) => (
                <div key={l as string}>
                  <div className="text-[10px] uppercase font-semibold text-slate-500">{l}</div>
                  <div className="font-bold text-navy tabular-nums">{fmtInr(v as number)}</div>
                </div>
              ))}
            </div>
          )}
          {msg && (
            <div className={`rounded-lg px-3 py-2 border ${msg.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
              {msg.text}
            </div>
          )}
          {data && data.payments.length > 0 && (
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {data.payments.map((p) => (
                <li key={p.id} className="flex justify-between gap-2 px-3 py-1.5 items-center">
                  <span>
                    {p.receipt_no ? (
                      <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 mr-1.5">
                        {p.receipt_no}
                      </span>
                    ) : null}
                    {formatIstDateTime(p.paid_at)} • {p.mode.replace('_', ' ')}
                    {p.bank_account?.label ? ` • ${p.bank_account.label}` : ''}
                    {p.reference ? ` • ${p.reference}` : ''}
                    {p.is_lump_sum ? (
                      <span className="ml-1.5 text-[10px] font-semibold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                        Lump-sum
                      </span>
                    ) : null}
                  </span>
                  <span className="font-semibold tabular-nums">{fmtInr(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {canRecord && b && b.balance > 0 && (
            <form
              className="grid grid-cols-3 gap-2 items-end"
              onSubmit={(e) => {
                e.preventDefault();
                setMsg(null);
                if (valid) record.mutate();
              }}
            >
              <label className="block">
                <span className="block font-semibold text-slate-600 mb-0.5">Amount (₹)</span>
                <input type="number" min={0} step="0.01" max={b.balance} className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label className="block">
                <span className="block font-semibold text-slate-600 mb-0.5">Mode</span>
                <select
                  className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                  value={mode}
                  onChange={(e) => {
                    const next = e.target.value;
                    setMode(next);
                    if (next !== 'CASH' && !bankAccountId && defaultBankId) {
                      setBankAccountId(defaultBankId);
                    }
                  }}
                >
                  {MODES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="block font-semibold text-slate-600 mb-0.5">Reference</span>
                <input className="w-full px-2 py-1.5 border border-slate-300 rounded-lg" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} />
              </label>
              {mode !== 'CASH' && (
                <div className="col-span-3">
                  <div className="flex items-center justify-between mb-0.5">
                    <span className="font-semibold text-slate-600">Deposited Into Bank Account</span>
                    {isAdmin && bankAccounts.length === 0 && (
                      <Link to="/admin/settings" className="text-[11px] font-semibold text-[#C2410C] hover:underline">
                        + Add bank in Settings
                      </Link>
                    )}
                  </div>
                  {bankAccounts.length > 0 ? (
                    <select
                      className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      value={bankAccountId}
                      onChange={(e) => setBankAccountId(e.target.value)}
                    >
                      <option value="">General Bank / UPI (Unspecified)</option>
                      {bankAccounts.map((bk) => (
                        <option key={bk.id} value={bk.id}>
                          {bk.bank_name} — ••••{bk.account_number.slice(-4)}
                          {bk.branch_name ? ` (${bk.branch_name})` : ''}
                          {bk.is_default ? ' ★ Default' : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      No bank accounts added yet. Payment will post to general Bank / UPI ledger.
                    </p>
                  )}
                </div>
              )}
              {amount.trim() !== '' && !valid && (
                <p className="col-span-3 text-red-600">Enter an amount above 0 and up to the balance of {fmtInr(b.balance)}.</p>
              )}
              <div className="col-span-3 flex justify-end">
                <button type="submit" disabled={!valid || record.isPending} className="px-4 py-2 rounded-lg bg-navy text-white font-bold disabled:opacity-50">
                  {record.isPending ? 'Saving…' : 'Record payment'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
