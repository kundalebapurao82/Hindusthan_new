import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileCode,
  FileSpreadsheet,
  IndianRupee,
  PackagePlus,
  Plus,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';
import type { SupplierDto } from './SuppliersPage';

interface VariantOption {
  id: string;
  label: string;
  product_name: string;
  hsn_code: string;
  color: string;
  size_label: string;
  pieces_per_pack: number;
  stock_packs: number;
  default_rate: number;
  gst_pct: number;
}

interface ReviewLine {
  key: string;
  variant_id: string;
  product_name: string;
  item_style: string;
  hsn_code: string;
  color: string;
  size_label: string;
  packs: number;
  pieces_per_pack: number;
  qty_pcs: number;
  rate: number;
  discount_amount: number;
  gst_pct: number;
}

interface DuplicateBillInfo {
  id: string;
  invoice_no: string;
  invoice_date: string;
  grand_total: number;
  supplier_name: string;
}

interface ParsedBillResponse {
  parsed: {
    source_file_type: 'PT' | 'PDF' | 'IMAGE' | 'EXCEL';
    source_file_name: string;
    matched_supplier_id: string | null;
    supplier_name: string;
    supplier_gstin: string;
    supplier_state: string;
    invoice_no: string;
    invoice_date: string;
    tax_type: 'CGST_SGST' | 'IGST';
    charges_total: number;
    round_off: number;
    grand_total: number;
    raw_text: string;
    warnings: string[];
    duplicate_bill?: DuplicateBillInfo | null;
    items: Array<{
      product_name: string;
      item_style: string;
      hsn_code: string;
      color: string;
      size_label: string;
      packs: number;
      pieces_per_pack: number;
      qty_pcs: number;
      rate: number;
      discount_amount: number;
      gst_pct: number;
      suggested_variant_id: string | null;
    }>;
  };
}

interface PurchaseRow {
  id: string;
  supplier_id: string | null;
  supplier_name: string;
  supplier_gstin: string;
  invoice_no: string;
  invoice_date: string;
  tax_type: 'CGST_SGST' | 'IGST';
  subtotal: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  grand_total: number;
  paid_amount: number;
  balance_due: number;
  itc_eligible: boolean;
  stock_synced: boolean;
  source_file_type: string | null;
  status: string;
  items_count: number;
}

interface PurchaseDetail extends PurchaseRow {
  supplier_state: string;
  due_date: string | null;
  discount_total: number;
  charges_total: number;
  round_off: number;
  notes: string | null;
  packs_added?: number;
  items: Array<{
    id: string;
    variant_id?: string | null;
    product_name: string;
    hsn_code: string;
    color: string;
    size_label: string;
    packs: number;
    pieces_per_pack?: number;
    qty_pcs: number;
    rate: number;
    taxable_amount: number;
    gst_pct: number;
    line_total: number;
  }>;
  payments: Array<{
    id: string;
    amount: number;
    mode: string;
    reference: string | null;
    paid_at: string;
  }>;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

const newBlankLine = (): ReviewLine => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  variant_id: '',
  product_name: '',
  item_style: '',
  hsn_code: '6212',
  color: '',
  size_label: '',
  packs: 1,
  pieces_per_pack: 6,
  qty_pcs: 6,
  rate: 0,
  discount_amount: 0,
  gst_pct: 5,
});

export function PurchasesPage() {
  const canManage = usePermission('purchases.manage');
  const queryClient = useQueryClient();

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Review / Create Purchase Bill state
  const [editorOpen, setEditorOpen] = useState(false);
  const [rawTextOpen, setRawTextOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [sourceFileType, setSourceFileType] = useState<'PT' | 'PDF' | 'IMAGE' | 'EXCEL' | 'MANUAL'>('MANUAL');
  const [sourceFileName, setSourceFileName] = useState<string>('');
  const [supplierId, setSupplierId] = useState<string>('');
  const [supplierName, setSupplierName] = useState<string>('');
  const [supplierGstin, setSupplierGstin] = useState<string>('');
  const [supplierState, setSupplierState] = useState<string>('Maharashtra');
  const [invoiceNo, setInvoiceNo] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(todayYmd());
  const [dueDate, setDueDate] = useState<string>('');
  const [taxType, setTaxType] = useState<'CGST_SGST' | 'IGST'>('CGST_SGST');
  const [chargesTotal, setChargesTotal] = useState<string>('0');
  const [roundOff, setRoundOff] = useState<string>('0');
  const [parsedGrandTotal, setParsedGrandTotal] = useState<number | null>(null);
  const [itcEligible, setItcEligible] = useState<boolean>(true);
  const [syncStock, setSyncStock] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>('');
  const [lines, setLines] = useState<ReviewLine[]>([newBlankLine()]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [detectedDuplicate, setDetectedDuplicate] = useState<{
    bill: DuplicateBillInfo;
    invoiceNoKey: string;
    supplierKey: string;
  } | null>(null);

  // Quick Create Supplier inside Review
  const [quickSupOpen, setQuickSupOpen] = useState(false);
  const [quickSupForm, setQuickSupForm] = useState({
    firm_name: '',
    gstin: '',
    state: 'Maharashtra',
    mobile: '',
  });

  // Detail & Payment Modals
  const [detailId, setDetailId] = useState<string | null>(null);
  const [payBill, setPayBill] = useState<PurchaseRow | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState<'NEFT' | 'UPI' | 'CASH' | 'RTGS' | 'CHEQUE'>('NEFT');
  const [payRef, setPayRef] = useState('');

  useBackClose(Boolean(detailId), () => setDetailId(null));
  useBackClose(Boolean(payBill), () => setPayBill(null));
  useBackClose(quickSupOpen, () => setQuickSupOpen(false));

  const purchasesQuery = useQuery({
    queryKey: ['purchases', q, statusFilter],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (q.trim()) sp.set('q', q.trim());
      if (statusFilter) sp.set('status', statusFilter);
      return apiFetch<{ purchases: PurchaseRow[] }>(`/api/purchases?${sp.toString()}`);
    },
  });

  const suppliersQuery = useQuery({
    queryKey: ['suppliers', 'all-min'],
    queryFn: () => apiFetch<{ suppliers: SupplierDto[] }>('/api/suppliers'),
  });

  const variantsQuery = useQuery({
    queryKey: ['purchase-variants'],
    queryFn: () => apiFetch<{ variants: VariantOption[] }>('/api/purchases/variants'),
    enabled: editorOpen,
  });

  const detailQuery = useQuery({
    queryKey: ['purchase-detail', detailId],
    queryFn: () => apiFetch<{ purchase: PurchaseDetail }>(`/api/purchases/${detailId}`),
    enabled: Boolean(detailId),
  });

  const suppliers = suppliersQuery.data?.suppliers ?? [];
  const variants = variantsQuery.data?.variants ?? [];

  const computedTotals = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;

    const lineCalcs = lines.map((l) => {
      const gross = r2((Number(l.qty_pcs) || 0) * (Number(l.rate) || 0));
      const disc = r2(Number(l.discount_amount) || 0);
      const taxable = r2(Math.max(0, gross - disc));
      const gstPct = Number(l.gst_pct) || 0;
      const c = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
      const s = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
      const i = taxType === 'IGST' ? r2((taxable * gstPct) / 100) : 0;
      const total = r2(taxable + c + s + i);
      subtotal = r2(subtotal + taxable);
      discountTotal = r2(discountTotal + disc);
      cgst = r2(cgst + c);
      sgst = r2(sgst + s);
      igst = r2(igst + i);
      return { taxable, c, s, i, total };
    });

    const charges = r2(Number(chargesTotal) || 0);
    const ro = r2(Number(roundOff) || 0);
    const grand = r2(subtotal + charges + cgst + sgst + igst + ro);
    const diff = parsedGrandTotal !== null ? r2(Math.abs(grand - parsedGrandTotal)) : 0;

    return { lineCalcs, subtotal, discountTotal, charges, cgst, sgst, igst, ro, grand, diff };
  }, [lines, taxType, chargesTotal, roundOff, parsedGrandTotal]);

  const handleFileUpload = async (file: File) => {
    setParseError(null);
    setParsing(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<ParsedBillResponse>('/api/purchases/parse-file', {
        method: 'POST',
        body: fd,
      });
      const p = res.parsed;
      setSourceFileType(p.source_file_type);
      setSourceFileName(p.source_file_name);
      setSupplierId(p.matched_supplier_id ?? '');
      setSupplierName(p.supplier_name);
      setSupplierGstin(p.supplier_gstin);
      setSupplierState(p.supplier_state || 'Maharashtra');
      setInvoiceNo(p.invoice_no);
      setInvoiceDate(p.invoice_date || todayYmd());
      setTaxType(p.tax_type);
      setChargesTotal(String(p.charges_total ?? 0));
      setRoundOff(String(p.round_off ?? 0));
      setParsedGrandTotal(p.grand_total > 0 ? p.grand_total : null);
      setRawText(p.raw_text || '');
      setParseWarnings(p.warnings || []);
      setItcEligible(true);
      setSyncStock(true);
      setSaveError(null);
      if (p.duplicate_bill) {
        setDetectedDuplicate({
          bill: p.duplicate_bill,
          invoiceNoKey: (p.invoice_no || '').trim().toUpperCase(),
          supplierKey: (p.matched_supplier_id || (p.supplier_name || '').trim().toLowerCase()),
        });
      } else {
        setDetectedDuplicate(null);
      }
      setLines(
        p.items.length > 0
          ? p.items.map((it, idx) => {
              const ppp = Math.max(1, Number(it.pieces_per_pack) || 1);
              const qty = Number(it.qty_pcs) || 1;
              const autoPacks =
                Number(it.packs) > 0
                  ? Number(it.packs)
                  : qty > 0 && ppp > 0
                    ? Math.floor(qty / ppp)
                    : 0;
              return {
                key: `parsed-${Date.now()}-${idx}`,
                variant_id: it.suggested_variant_id ?? '',
                product_name: it.product_name,
                item_style: it.item_style,
                hsn_code: it.hsn_code,
                color: it.color,
                size_label: it.size_label,
                packs: autoPacks,
                pieces_per_pack: ppp,
                qty_pcs: qty,
                rate: it.rate,
                discount_amount: it.discount_amount || 0,
                gst_pct: it.gst_pct,
              };
            })
          : [newBlankLine()]
      );
      setEditorOpen(true);
    } catch (err) {
      setParseError(err instanceof ApiError ? err.message : 'Unable to parse factory bill file');
    } finally {
      setParsing(false);
    }
  };

  const openManualPurchase = () => {
    setSourceFileType('MANUAL');
    setSourceFileName('');
    setSupplierId('');
    setSupplierName('');
    setSupplierGstin('');
    setSupplierState('Maharashtra');
    setInvoiceNo('');
    setInvoiceDate(todayYmd());
    setDueDate('');
    setTaxType('CGST_SGST');
    setChargesTotal('0');
    setRoundOff('0');
    setParsedGrandTotal(null);
    setRawText('');
    setParseWarnings([]);
    setItcEligible(true);
    setSyncStock(true);
    setNotes('');
    setSaveError(null);
    setDetectedDuplicate(null);
    setLines([newBlankLine()]);
    setEditorOpen(true);
  };

  const createSupplierQuickMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ supplier: SupplierDto }>('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          firm_name: quickSupForm.firm_name.trim(),
          gstin: quickSupForm.gstin.trim().toUpperCase(),
          state: quickSupForm.state.trim(),
          mobile: quickSupForm.mobile.trim() || null,
        }),
      }),
    onSuccess: (res) => {
      setSupplierId(res.supplier.id);
      setSupplierName(res.supplier.firm_name);
      setSupplierGstin(res.supplier.gstin);
      setSupplierState(res.supplier.state);
      setQuickSupOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    },
  });

  const savePurchaseMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ purchase: PurchaseDetail }>('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: supplierId || null,
          supplier_name: supplierName.trim(),
          supplier_gstin: supplierGstin.trim().toUpperCase(),
          supplier_state: supplierState.trim(),
          invoice_no: invoiceNo.trim(),
          invoice_date: invoiceDate,
          due_date: dueDate || null,
          tax_type: taxType,
          subtotal: computedTotals.subtotal,
          discount_total: computedTotals.discountTotal,
          charges_total: computedTotals.charges,
          cgst_amount: computedTotals.cgst,
          sgst_amount: computedTotals.sgst,
          igst_amount: computedTotals.igst,
          round_off: computedTotals.ro,
          grand_total: computedTotals.grand,
          itc_eligible: itcEligible,
          sync_stock: syncStock,
          source_file_type: sourceFileType,
          source_file_name: sourceFileName || null,
          notes: notes.trim() || null,
          status: 'POSTED',
          items: lines.map((l, idx) => ({
            variant_id: l.variant_id || null,
            product_name: l.product_name.trim(),
            item_style: l.item_style.trim(),
            hsn_code: l.hsn_code.trim(),
            color: l.color.trim(),
            size_label: l.size_label.trim(),
            packs: Number(l.packs) || 0,
            pieces_per_pack: Math.max(1, Number(l.pieces_per_pack) || 1),
            qty_pcs: Math.max(1, Number(l.qty_pcs) || 1),
            rate: Number(l.rate) || 0,
            discount_amount: Number(l.discount_amount) || 0,
            taxable_amount: computedTotals.lineCalcs[idx].taxable,
            gst_pct: Number(l.gst_pct) || 0,
            cgst_amount: computedTotals.lineCalcs[idx].c,
            sgst_amount: computedTotals.lineCalcs[idx].s,
            igst_amount: computedTotals.lineCalcs[idx].i,
            line_total: computedTotals.lineCalcs[idx].total,
          })),
        }),
      }),
    onSuccess: (res) => {
      setSaveError(null);
      setDetectedDuplicate(null);
      setEditorOpen(false);
      const totalPacksAdded =
        typeof res.purchase.packs_added === 'number'
          ? res.purchase.packs_added
          : res.purchase.items.reduce((s, it) => s + (it.variant_id ? Number(it.packs) || 0 : 0), 0);
      setBannerMsg({
        type: 'ok',
        text: res.purchase.stock_synced
          ? `Bill ${res.purchase.invoice_no} posted — +${totalPacksAdded} pack${
              totalPacksAdded === 1 ? '' : 's'
            } added to inventory stock.`
          : `Purchase bill ${res.purchase.invoice_no} posted.`,
      });
      for (const key of [
        ['purchases'],
        ['suppliers'],
        ['purchase-variants'],
        ['inventory'],
        ['admin-inventory'],
        ['worker-inventory'],
        ['companies'],
        ['company-products'],
        ['products'],
        ['variants'],
        ['stock-products'],
        ['stock-product-detail'],
        ['catalog-products'],
        ['accounting-overview'],
        ['dashboard-summary'],
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: (err) => setSaveError(err instanceof ApiError ? err.message : 'Unable to save purchase bill'),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/purchases/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      setBannerMsg({ type: 'ok', text: 'Purchase bill cancelled and linked stock reversed.' });
      setDetailId(null);
      for (const key of [
        ['purchases'],
        ['suppliers'],
        ['purchase-variants'],
        ['inventory'],
        ['admin-inventory'],
        ['worker-inventory'],
        ['companies'],
        ['company-products'],
        ['products'],
        ['variants'],
        ['stock-products'],
        ['stock-product-detail'],
        ['catalog-products'],
        ['accounting-overview'],
        ['dashboard-summary'],
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });

  const currentSupplierKey = supplierId || supplierName.trim().toLowerCase();
  const activeDuplicateBill =
    detectedDuplicate &&
    invoiceNo.trim().toUpperCase() === detectedDuplicate.invoiceNoKey &&
    currentSupplierKey === detectedDuplicate.supplierKey
      ? detectedDuplicate.bill
      : null;

  const payBillMutation = useMutation({
    mutationFn: () => {
      if (!payBill || !payBill.supplier_id) throw new Error('Link a supplier before recording payment');
      return apiFetch(`/api/purchases/${payBill.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: payBill.supplier_id,
          amount: Number(payAmt),
          mode: payMode,
          reference: payRef.trim() || null,
        }),
      });
    },
    onSuccess: () => {
      setBannerMsg({ type: 'ok', text: `Payment recorded against bill ${payBill?.invoice_no}.` });
      setPayBill(null);
      setPayAmt('');
      setPayRef('');
      void queryClient.invalidateQueries({ queryKey: ['purchases'] });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    },
    onError: (err) =>
      setBannerMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Payment failed' }),
  });

  const updateLine = (key: string, patch: Partial<ReviewLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const purchases = purchasesQuery.data?.purchases ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        icon={PackagePlus}
        title="Purchase Bills & Factory Scanner"
        subtitle="Scan .pt factory print files, PDFs, photos, or Excel bills — review, sync stock & claim GST ITC"
        actions={
          canManage ? (
            <button
              type="button"
              onClick={openManualPurchase}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              New Manual Purchase
            </button>
          ) : undefined
        }
      />

      {bannerMsg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium border ${
            bannerMsg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {bannerMsg.text}
        </div>
      )}

      {/* Drag & Drop Factory Bill Importer & Scanner */}
      {canManage && !editorOpen && (
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFileUpload(file);
          }}
          className={`bg-white border-2 border-dashed rounded-2xl p-6 text-center transition-colors shadow-xs ${
            dragActive ? 'border-[#C2410C] bg-orange-50/40' : 'border-slate-300 hover:border-[#1E3A5F]'
          }`}
        >
          <div className="max-w-xl mx-auto space-y-2.5">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-[#1E3A5F] mx-auto flex items-center justify-center">
              <Upload className="w-5 h-5" />
            </div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Scan / Import Factory Bill (.pt, .prn, .txt, .pdf, Image, .xlsx / .csv)
            </h2>
            <p className="text-xs text-slate-500">
              Drop your factory dot-matrix <code>.pt</code> print file, supplier PDF, photo, or Excel bill here.
              We extract GSTIN, Invoice No, HSN codes, items &amp; GST for side-by-side verification before saving.
            </p>
            <div className="pt-1 flex flex-wrap justify-center gap-2">
              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold cursor-pointer">
                <FileSpreadsheet className="w-4 h-4" />
                {parsing ? 'Scanning File...' : 'Choose Bill File'}
                <input
                  type="file"
                  accept=".pt,.prn,.txt,.pdf,.png,.jpg,.jpeg,.webp,.xlsx,.csv"
                  className="hidden"
                  disabled={parsing}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            {parseError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {parseError}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Interactive Review & Verify Purchase Bill Workspace */}
      {editorOpen && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900 flex items-center gap-2">
                Review &amp; Verify Purchase Bill
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-[#1E3A5F] text-[11px] font-bold">
                  {sourceFileType}
                </span>
              </h2>
              {sourceFileName && (
                <p className="text-xs text-slate-500 mt-0.5">Source file: {sourceFileName}</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              {rawText && (
                <button
                  type="button"
                  onClick={() => setRawTextOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <FileCode className="w-3.5 h-3.5" />
                  {rawTextOpen ? 'Hide Raw Text' : 'View Raw .pt / Text'}
                  {rawTextOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-2 rounded-xl border border-slate-300 text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {activeDuplicateBill && (
            <div className="rounded-xl bg-red-50 border border-red-300 px-4 py-3 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>
                  Bill <strong>{activeDuplicateBill.invoice_no}</strong> for{' '}
                  <strong>{activeDuplicateBill.supplier_name}</strong> was already posted on{' '}
                  <strong>{activeDuplicateBill.invoice_date}</strong> (
                  <strong>{fmtInr(activeDuplicateBill.grand_total)}</strong>). Duplicate posting is blocked.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDetailId(activeDuplicateBill.id)}
                className="px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white font-semibold shrink-0"
              >
                View Existing Bill
              </button>
            </div>
          )}

          {parseWarnings.length > 0 && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs text-amber-900 space-y-1">
              {parseWarnings.map((w, i) => (
                <div key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {rawTextOpen && rawText && (
            <pre className="max-h-56 overflow-auto bg-slate-900 text-slate-100 text-[11px] font-mono p-3.5 rounded-xl whitespace-pre">
              {rawText}
            </pre>
          )}

          {/* Header Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
            <div className="lg:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-700">Linked Supplier (Factory/Mill)</label>
                <button
                  type="button"
                  onClick={() => {
                    setQuickSupForm({
                      firm_name: supplierName,
                      gstin: supplierGstin,
                      state: supplierState || 'Maharashtra',
                      mobile: '',
                    });
                    setQuickSupOpen(true);
                  }}
                  className="text-[11px] font-bold text-[#C2410C] hover:underline"
                >
                  + Create New Supplier
                </button>
              </div>
              <CustomSelect
                label="Supplier"
                value={supplierId}
                onChange={(val) => {
                  setSupplierId(val);
                  const found = suppliers.find((s) => s.id === val);
                  if (found) {
                    setSupplierName(found.firm_name);
                    if (found.gstin) setSupplierGstin(found.gstin);
                    if (found.state) setSupplierState(found.state);
                  }
                }}
                searchable
                options={[
                  { value: '', label: '— Custom / Unlinked Supplier —' },
                  ...suppliers.map((s) => ({
                    value: s.id,
                    label: s.gstin ? `${s.firm_name} (${s.gstin})` : s.firm_name,
                  })),
                ]}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier Name *</label>
              <input
                required
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                className="w-full h-10 px-3 border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier GSTIN</label>
              <input
                value={supplierGstin}
                onChange={(e) => setSupplierGstin(e.target.value.toUpperCase())}
                placeholder="15-char GSTIN"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier State *</label>
              <CustomSelect
                label="Supplier State"
                value={supplierState}
                onChange={(v) => setSupplierState(v)}
                searchable
                options={INDIAN_STATES.map((s) => ({ value: s, label: s }))}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Invoice No *</label>
              <input
                required
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                placeholder="e.g. FAC/2026/104"
                className="w-full h-10 px-3 border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Invoice Date *</label>
              <CustomDatePicker value={invoiceDate} onChange={setInvoiceDate} />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Tax Type *</label>
              <CustomSelect
                label="Tax Type"
                value={taxType}
                onChange={(v) => setTaxType(v as 'CGST_SGST' | 'IGST')}
                options={[
                  { value: 'CGST_SGST', label: 'Local (CGST + SGST)' },
                  { value: 'IGST', label: 'Interstate (IGST)' },
                ]}
              />
            </div>
          </div>

          {/* Options Toggles */}
          <div className="flex flex-wrap items-center gap-5 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-semibold text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={itcEligible}
                onChange={(e) => setItcEligible(e.target.checked)}
              />
              Eligible for Input Tax Credit (GSTR-3B / GSTR-2B ITC)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={syncStock}
                onChange={(e) => setSyncStock(e.target.checked)}
              />
              Auto-Add Linked Packs to Inventory Stock
            </label>
          </div>

          {/* Line Items Table */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-slate-100 text-slate-700 uppercase">
                <tr>
                  <th className="text-left px-2.5 py-2.5">Description</th>
                  <th className="text-left px-2 py-2.5">Link Inventory SKU</th>
                  <th className="text-left px-2 py-2.5 w-20">HSN</th>
                  <th className="text-right px-2 py-2.5 w-16">Packs</th>
                  <th className="text-right px-2 py-2.5 w-16">Qty Pcs</th>
                  <th className="text-right px-2 py-2.5 w-20">Rate (₹)</th>
                  <th className="text-right px-2 py-2.5 w-16">Disc</th>
                  <th className="text-right px-2 py-2.5 w-16">GST %</th>
                  <th className="text-right px-2.5 py-2.5 w-24">Total (₹)</th>
                  <th className="px-2 py-2.5 w-8"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {lines.map((l, idx) => (
                  <tr key={l.key}>
                    <td className="p-2">
                      <input
                        value={l.product_name}
                        onChange={(e) => updateLine(l.key, { product_name: e.target.value })}
                        placeholder="Garment item description"
                        className="w-44 px-2 py-1.5 border border-slate-300 rounded-lg"
                      />
                    </td>
                    <td className="p-2">
                      <select
                        value={l.variant_id}
                        onChange={(e) => {
                          const vid = e.target.value;
                          const v = variants.find((x) => x.id === vid);
                          if (v) {
                            const ppp = Math.max(1, v.pieces_per_pack || 1);
                            const nextPacks =
                              l.qty_pcs > 0
                                ? Math.floor(l.qty_pcs / ppp)
                                : l.packs;
                            const nextQty =
                              l.qty_pcs > 0
                                ? l.qty_pcs
                                : nextPacks > 0
                                  ? nextPacks * ppp
                                  : 0;
                            updateLine(l.key, {
                              variant_id: vid,
                              hsn_code: l.hsn_code || v.hsn_code,
                              color: l.color || v.color,
                              size_label: l.size_label || v.size_label,
                              pieces_per_pack: ppp,
                              packs: nextPacks,
                              qty_pcs: nextQty,
                            });
                          } else {
                            updateLine(l.key, { variant_id: vid });
                          }
                        }}
                        className="w-44 px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">No SKU Link</option>
                        {variants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="p-2">
                      <input
                        value={l.hsn_code}
                        onChange={(e) => updateLine(l.key, { hsn_code: e.target.value })}
                        className="w-16 px-2 py-1.5 border border-slate-300 rounded-lg font-mono"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={0}
                        value={l.packs}
                        onChange={(e) => {
                          const packs = Math.max(0, Number(e.target.value) || 0);
                          const ppp = Math.max(1, l.pieces_per_pack || 1);
                          updateLine(l.key, {
                            packs,
                            qty_pcs: packs * ppp,
                          });
                        }}
                        className="w-14 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </td>
                    <td className="p-2">
                      <div>
                        <input
                          type="number"
                          min={1}
                          value={l.qty_pcs}
                          onChange={(e) => {
                            const qty = Math.max(0, Number(e.target.value) || 0);
                            const ppp = Math.max(1, l.pieces_per_pack || 1);
                            updateLine(l.key, {
                              qty_pcs: qty,
                              packs: Math.floor(qty / ppp),
                            });
                          }}
                          className="w-16 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                        />
                        {l.variant_id && l.pieces_per_pack > 1 && l.qty_pcs > 0 && l.qty_pcs % l.pieces_per_pack !== 0 && (
                          <div className="text-[10px] text-amber-700 font-semibold mt-0.5 leading-tight whitespace-nowrap">
                            ÷{l.pieces_per_pack} rem {l.qty_pcs % l.pieces_per_pack}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={l.rate}
                        onChange={(e) => updateLine(l.key, { rate: Number(e.target.value) || 0 })}
                        className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={l.discount_amount}
                        onChange={(e) =>
                          updateLine(l.key, { discount_amount: Number(e.target.value) || 0 })
                        }
                        className="w-16 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={0}
                        max={40}
                        step="0.5"
                        value={l.gst_pct}
                        onChange={(e) => updateLine(l.key, { gst_pct: Number(e.target.value) || 0 })}
                        className="w-16 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                      />
                    </td>
                    <td className="px-2.5 py-2 text-right font-bold tabular-nums text-slate-900">
                      {fmtInr(computedTotals.lineCalcs[idx]?.total ?? 0)}
                    </td>
                    <td className="p-2">
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                          className="p-1 text-red-600 hover:bg-red-50 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setLines((prev) => [...prev, newBlankLine()])}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Row
            </button>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-600">Freight/Charges ₹</span>
                <input
                  type="number"
                  step="0.01"
                  value={chargesTotal}
                  onChange={(e) => setChargesTotal(e.target.value)}
                  className="w-24 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-600">Round Off ₹</span>
                <input
                  type="number"
                  step="0.01"
                  value={roundOff}
                  onChange={(e) => setRoundOff(e.target.value)}
                  className="w-20 px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* Totals & Math Reconciliation */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div>
                Taxable: <strong className="tabular-nums">{fmtInr(computedTotals.subtotal)}</strong>
              </div>
              <div>
                GST:{' '}
                <strong className="tabular-nums">
                  {fmtInr(computedTotals.cgst + computedTotals.sgst + computedTotals.igst)}
                </strong>
              </div>
              <div>
                Grand Total:{' '}
                <strong className="text-base text-[#1E3A5F] tabular-nums">
                  {fmtInr(computedTotals.grand)}
                </strong>
              </div>
              {parsedGrandTotal !== null && (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold ${
                    computedTotals.diff <= 1
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {computedTotals.diff <= 1 ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" /> Matches Parsed Total ({fmtInr(parsedGrandTotal)})
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5" /> Diff vs Parsed Total ({fmtInr(parsedGrandTotal)}):{' '}
                      {fmtInr(computedTotals.diff)}
                    </>
                  )}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  savePurchaseMutation.isPending ||
                  Boolean(activeDuplicateBill) ||
                  !supplierName.trim() ||
                  !invoiceNo.trim()
                }
                onClick={() => savePurchaseMutation.mutate()}
                className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold shadow-xs"
              >
                {savePurchaseMutation.isPending ? 'Posting Bill...' : 'Post Purchase Bill'}
              </button>
            </div>
          </div>

          {saveError && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
              {saveError}
            </div>
          )}
        </section>
      )}

      {/* Search & Filter + Purchase Register List */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-4 space-y-4">
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <SearchAutocomplete
            value={q}
            onChange={setQ}
            options={purchases.flatMap((p) => [
              { value: p.invoice_no, label: p.invoice_no, sublabel: p.supplier_name, badge: 'Bill' },
              { value: p.supplier_name, label: p.supplier_name, sublabel: p.supplier_gstin || 'Supplier' },
            ]).filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
            placeholder="Search bill no, supplier name, GSTIN..."
            className="flex-1"
          />
          <div className="w-full sm:w-44">
            <CustomSelect
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: '', label: 'All Statuses' },
                { value: 'POSTED', label: 'Posted' },
                { value: 'CANCELLED', label: 'Cancelled' },
              ]}
            />
          </div>
        </div>

        {purchasesQuery.isLoading ? (
          <TableRowsSkeleton rows={5} cols={7} />
        ) : purchases.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            No purchase bills recorded yet. Scan a factory file or add a manual purchase bill above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-y border-slate-200">
                <tr>
                  <th className="text-left px-3 py-2.5">Bill No &amp; Date</th>
                  <th className="text-left px-3 py-2.5">Supplier</th>
                  <th className="text-center px-3 py-2.5">Source / ITC</th>
                  <th className="text-right px-3 py-2.5">Grand Total</th>
                  <th className="text-right px-3 py-2.5">Balance Due</th>
                  <th className="text-center px-3 py-2.5">Status</th>
                  <th className="text-right px-3 py-2.5">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {purchases.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-3 py-3">
                      <div className="font-bold text-slate-900">{p.invoice_no}</div>
                      <div className="text-xs text-slate-500">
                        {new Date(p.invoice_date).toLocaleDateString('en-IN')} • {p.items_count} items
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-semibold text-slate-800">{p.supplier_name}</div>
                      <div className="text-xs font-mono text-slate-500">
                        {p.supplier_gstin || 'Unregistered'}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-center text-xs space-x-1">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-semibold">
                        {p.source_file_type || 'MANUAL'}
                      </span>
                      {p.itc_eligible && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">
                          ITC
                        </span>
                      )}
                      {p.stock_synced && (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-[#1E3A5F] font-semibold">
                          Stock+
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-bold tabular-nums text-slate-900">
                      {fmtInr(p.grand_total)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-semibold text-amber-700">
                      {fmtInr(p.balance_due)}
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          p.status === 'POSTED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setDetailId(p.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-100"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                      {canManage && p.status === 'POSTED' && p.supplier_id && p.balance_due > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPayBill(p);
                            setPayAmt(String(p.balance_due));
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1E3A5F] text-white text-xs font-semibold"
                        >
                          <IndianRupee className="w-3 h-3" />
                          Pay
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

      {/* Quick Create Supplier Modal */}
      {quickSupOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
          onClick={() => setQuickSupOpen(false)}
        >
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3 bg-[#1E3A5F] text-white">
              <h3 className="font-bold text-sm">Quick Add Supplier</h3>
              <button type="button" onClick={() => setQuickSupOpen(false)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createSupplierQuickMutation.mutate();
              }}
              className="p-5 space-y-3 text-sm"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Firm Name *</label>
                <input
                  required
                  value={quickSupForm.firm_name}
                  onChange={(e) => setQuickSupForm({ ...quickSupForm, firm_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">GSTIN</label>
                <input
                  value={quickSupForm.gstin}
                  onChange={(e) =>
                    setQuickSupForm({ ...quickSupForm, gstin: e.target.value.toUpperCase() })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">State *</label>
                <CustomSelect
                  label="State"
                  value={quickSupForm.state}
                  onChange={(v) => setQuickSupForm({ ...quickSupForm, state: v })}
                  searchable
                  options={INDIAN_STATES.map((s) => ({ value: s, label: s }))}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setQuickSupOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createSupplierQuickMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-[#C2410C] text-white text-xs font-semibold"
                >
                  Save &amp; Link
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Purchase Detail Modal */}
      {detailId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
          onClick={() => setDetailId(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[88vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 bg-[#1E3A5F] text-white">
              <div className="flex items-center gap-2.5">
                <h3 className="font-bold text-sm">
                  Purchase Bill {detailQuery.data?.purchase.invoice_no ?? ''}
                </h3>
                {detailQuery.data && (
                  detailQuery.data.purchase.stock_synced ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-300/40 text-emerald-100 text-[10px] font-bold">
                      Stock Synced (+
                      {detailQuery.data.purchase.items.reduce(
                        (s, it) => s + (it.variant_id ? Number(it.packs) || 0 : 0),
                        0
                      )}{' '}
                      packs)
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-white/15 text-slate-200 text-[10px] font-semibold">
                      Not Synced
                    </span>
                  )
                )}
              </div>
              <button type="button" onClick={() => setDetailId(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
              {detailQuery.isLoading || !detailQuery.data ? (
                <TableRowsSkeleton rows={4} cols={5} />
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs">
                    <div>
                      <div className="text-slate-500">Supplier</div>
                      <div className="font-bold text-slate-900">{detailQuery.data.purchase.supplier_name}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">GSTIN</div>
                      <div className="font-mono font-semibold">{detailQuery.data.purchase.supplier_gstin || '—'}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Taxable</div>
                      <div className="font-bold tabular-nums">{fmtInr(detailQuery.data.purchase.subtotal)}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Grand Total</div>
                      <div className="font-bold text-[#1E3A5F] tabular-nums">
                        {fmtInr(detailQuery.data.purchase.grand_total)}
                      </div>
                    </div>
                  </div>
                  <table className="w-full text-xs border border-slate-200 rounded-xl overflow-hidden">
                    <thead className="bg-slate-100 text-slate-700">
                      <tr>
                        <th className="text-left px-3 py-2">Item</th>
                        <th className="text-left px-3 py-2">HSN</th>
                        <th className="text-right px-3 py-2">Packs</th>
                        <th className="text-right px-3 py-2">Qty Pcs</th>
                        <th className="text-right px-3 py-2">Rate</th>
                        <th className="text-right px-3 py-2">GST %</th>
                        <th className="text-right px-3 py-2">Line Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detailQuery.data.purchase.items.map((it) => (
                        <tr key={it.id}>
                          <td className="px-3 py-2 font-medium">{it.product_name}</td>
                          <td className="px-3 py-2 font-mono">{it.hsn_code || '—'}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">{it.packs}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{it.qty_pcs}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{fmtInr(it.rate)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{it.gst_pct}%</td>
                          <td className="px-3 py-2 text-right font-bold tabular-nums">
                            {fmtInr(it.line_total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {canManage && detailQuery.data.purchase.status === 'POSTED' && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => cancelMutation.mutate(detailQuery.data!.purchase.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold"
                      >
                        <XCircle className="w-4 h-4" />
                        Cancel Purchase Bill
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Pay Against Purchase Bill Modal */}
      {payBill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
          onClick={() => setPayBill(null)}
        >
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3 bg-[#1E3A5F] text-white">
              <h3 className="font-bold text-sm">Pay Against {payBill.invoice_no}</h3>
              <button type="button" onClick={() => setPayBill(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                payBillMutation.mutate();
              }}
              className="p-5 space-y-3 text-sm"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (₹) *</label>
                <input
                  type="number"
                  required
                  min={0.01}
                  step="0.01"
                  value={payAmt}
                  onChange={(e) => setPayAmt(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mode</label>
                <CustomSelect
                  label="Mode"
                  value={payMode}
                  onChange={(v) => setPayMode(v as typeof payMode)}
                  options={[
                    { value: 'NEFT', label: 'NEFT' },
                    { value: 'UPI', label: 'UPI' },
                    { value: 'CASH', label: 'Cash' },
                    { value: 'RTGS', label: 'RTGS' },
                    { value: 'CHEQUE', label: 'Cheque' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reference / UTR</label>
                <input
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayBill(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={payBillMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-[#C2410C] text-white text-xs font-semibold"
                >
                  Record Payment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
