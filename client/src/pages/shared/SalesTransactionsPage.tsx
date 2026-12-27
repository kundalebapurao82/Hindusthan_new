import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Download, ExternalLink, FileText, RotateCcw } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { OrderDetailModal } from '../../components/OrderDetailModal';
import { InvoicePreviewModal } from '../../components/InvoicePreviewModal';
import { downloadInvoicePdf } from '../../lib/pdfDownload';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { BalanceBadge, RecordPaymentModal, type InvoiceBalance } from '../../components/RecordPaymentModal';
import { usePermission } from '../../lib/permissions';

interface SalesInvoiceDto {
  id: string;
  invoice_no: string;
  order_id: string;
  order_number: string;
  order_type: 'FRESH' | 'ADDITIONAL';
  order_status: string;
  tax_type: 'CGST_SGST' | 'IGST';
  grand_total: number;
  created_at: string;
  party_firm_name: string;
  party_gstin: string;
  party_state: string;
  balance?: InvoiceBalance | null;
}

export function SalesTransactionsPage() {
  const [invoiceNo, setInvoiceNo] = useState('');
  const [party, setParty] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null);
  const [paymentInvoice, setPaymentInvoice] = useState<{ id: string; invoice_no: string } | null>(null);
  const canSeePayments = usePermission('payments.view');
  const extraActions = (inv: SalesInvoiceDto) => (
    <>
      {canSeePayments && inv.balance && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPaymentInvoice({ id: inv.id, invoice_no: inv.invoice_no });
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white text-xs font-medium hover:bg-slate-100"
          title="Payments"
        >
          <BalanceBadge balance={inv.balance} />
        </button>
      )}
    </>
  );

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (invoiceNo.trim()) params.set('invoiceNo', invoiceNo.trim());
    if (party.trim()) params.set('party', party.trim());
    if (dateFrom) {
      params.set('dateFrom', new Date(`${dateFrom}T00:00:00`).toISOString());
    }
    if (dateTo) {
      params.set('dateTo', new Date(`${dateTo}T23:59:59.999`).toISOString());
    }
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }, [invoiceNo, party, dateFrom, dateTo]);

  const hasActiveFilters = Boolean(
    invoiceNo.trim() ||
      party.trim() ||
      dateFrom ||
      dateTo
  );

  const clearFilters = () => {
    setInvoiceNo('');
    setParty('');
    setDateFrom('');
    setDateTo('');
  };

  const { data, isLoading } = useQuery({
    queryKey: ['sales-invoices', queryString],
    queryFn: () =>
      apiFetch<{ invoices: SalesInvoiceDto[] }>(`/api/invoices${queryString}`),
  });

  const handleDownload = async (inv: SalesInvoiceDto) => {
    setPdfError(null);
    try {
      await downloadInvoicePdf(inv.id, inv.invoice_no);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Excel download failed');
    }
  };

  const handlePreview = (inv: SalesInvoiceDto) => {
    setPdfError(null);
    setPreviewInvoiceId(inv.id);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={FileText}
        title="Sales Transactions"
        subtitle="Browse finalized tax invoices, track payment receipts, and download invoice PDFs"
      />

      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-4 sm:p-5 space-y-4">
        {/* Filter Bar */}
        <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Invoice No.
              </label>
              <SearchAutocomplete
                value={invoiceNo}
                onChange={setInvoiceNo}
                options={(data?.invoices ?? []).map((inv) => ({
                  value: inv.invoice_no,
                  label: inv.invoice_no,
                  sublabel: inv.party_firm_name,
                }))}
                placeholder="e.g. 401/26-27"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Party (Retailer)
              </label>
              <SearchAutocomplete
                value={party}
                onChange={setParty}
                options={[...new Set((data?.invoices ?? []).map((i) => i.party_firm_name))].map(
                  (name) => ({ value: name, label: name, sublabel: 'Retailer' })
                )}
                placeholder="Firm name..."
              />
            </div>

            <div>
              <CustomDatePicker
                ariaLabel="From Date"
                label="From Date"
                value={dateFrom}
                onChange={setDateFrom}
                placeholder="From (dd-mm-yyyy)"
              />
            </div>

            <div>
              <CustomDatePicker
                ariaLabel="To Date"
                label="To Date"
                value={dateTo}
                onChange={setDateTo}
                placeholder="To (dd-mm-yyyy)"
              />
            </div>

            <div className="flex items-end">
              <button
                type="button"
                disabled={!hasActiveFilters}
                onClick={clearFilters}
                title="Clear all filters"
                className="w-full h-[38px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Clear Filters
              </button>
            </div>
          </div>
        </div>

        {pdfError && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
            {pdfError}
          </div>
        )}

        {isLoading ? (
          <TableRowsSkeleton rows={7} cols={6} />
      ) : !data?.invoices.length ? (
        <div className="py-10 text-center text-sm text-slate-500">
          {hasActiveFilters
            ? 'No sales transactions match the selected filters.'
            : 'No sales invoices generated yet.'}
        </div>
      ) : (
        <>
          {/* Mobile Stacked Cards (< md) */}
          <div className="md:hidden space-y-2.5">
            {data.invoices.map((inv) => (
              <div
                key={inv.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedOrderId(inv.order_id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedOrderId(inv.order_id);
                  }
                }}
                className="border border-slate-200 hover:border-navy/40 hover:bg-slate-50/80 rounded-xl p-3.5 space-y-2.5 cursor-pointer transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-navy text-sm">
                        {inv.invoice_no}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {new Date(inv.created_at).toLocaleDateString('en-IN')} •{' '}
                      <span className="font-mono">{inv.order_number}</span>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                </div>

                <div>
                  <div className="text-sm font-semibold text-navy">{inv.party_firm_name}</div>
                  <div className="text-[11px] text-slate-500">
                    {inv.party_gstin
                      ? `${inv.party_state} • ${inv.party_gstin}`
                      : inv.party_state}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <span className="text-sm font-bold text-navy">
                    ₹{inv.grand_total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {extraActions(inv)}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePreview(inv);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs font-medium hover:bg-slate-100"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDownload(inv);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-navy hover:bg-navy-light text-white text-xs font-semibold"
                    >
                      <Download className="w-3 h-3" />
                      Excel
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-100 text-slate-700 text-xs">
                <tr>
                  <th className="text-left px-3 py-2.5">Invoice No.</th>
                  <th className="text-left px-3 py-2.5">Date</th>
                  <th className="text-left px-3 py-2.5">Order Ref</th>
                  <th className="text-left px-3 py-2.5">Party</th>
                  <th className="text-right px-3 py-2.5">Grand Total</th>
                  <th className="text-right px-3 py-2.5">Tax Invoice (Excel)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {data.invoices.map((inv) => (
                  <tr
                    key={inv.id}
                    onClick={() => setSelectedOrderId(inv.order_id)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="px-3 py-2.5 font-mono font-bold text-navy">
                      {inv.invoice_no}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {new Date(inv.created_at).toLocaleDateString('en-IN')}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">{inv.order_number}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-navy">{inv.party_firm_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {inv.party_gstin
                          ? `${inv.party_state} • ${inv.party_gstin}`
                          : inv.party_state}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-navy">
                      ₹{inv.grand_total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-3 py-2.5 text-right space-x-2 whitespace-nowrap">
                      {extraActions(inv)}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePreview(inv);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-medium hover:bg-slate-100"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDownload(inv);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-navy hover:bg-navy-light text-white text-xs font-semibold"
                      >
                        <Download className="w-3 h-3" />
                        Excel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <OrderDetailModal
        orderId={selectedOrderId}
        onClose={() => setSelectedOrderId(null)}
      />

      <InvoicePreviewModal
        invoiceId={previewInvoiceId}
        onClose={() => setPreviewInvoiceId(null)}
      />

      <RecordPaymentModal invoice={paymentInvoice} onClose={() => setPaymentInvoice(null)} />

      </section>
    </div>
  );
}
