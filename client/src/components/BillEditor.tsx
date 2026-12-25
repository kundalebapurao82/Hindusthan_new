import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Clock, FileText, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { evaluateBillDraftLocally } from '../lib/billingCalc';
import { fmtInr } from '../lib/invoiceSummary';
import { usePermission } from '../lib/permissions';
import { useAuthStore } from '../stores/authStore';
import { userHasAnyPermission } from '../lib/permissions';

// ---------- API shapes (server/src/services/billingService.ts) ----------

type DiscountType = 'PERCENT' | 'AMOUNT';
type PaymentMode = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'CARD' | 'OTHER';

interface BuyerDetails {
  shop_name: string;
  owner_name: string;
  gstin: string;
  mobile: string;
  email: string;
  bill_address: string;
  ship_address: string;
  state: string;
}

/** One billable product variant (server BillContextItem). */
export interface BillWorkspaceItem {
  variant_id: string;
  product_id: string;
  product_name: string; // company / brand
  item_style: string; // product name
  hsn_code: string;
  color: string;
  size_label: string;
  image_urls: string[];
  pieces_per_pack: number;
  ordered_packs: number;
  billed_packs: number;
  available_packs: number;
  in_order: boolean;
  is_active: boolean;
  mrp: number | null;
  markdown_pct: number | null;
  default_rate: number | null;
  rate_is_manual: boolean;
  gst_override: number | null;
}

/** A product row of the bill, as the order screen edits it. */
export interface BillDraftLine {
  variant_id: string;
  ordered_packs?: number | null;
  packs: number;
  pieces_per_pack: number;
  qty_pcs: number;
  rate: number;
  mrp?: number | null;
  markdown_pct?: number | null;
  discount_type?: DiscountType | null;
  discount_value?: number | null;
  gst_pct?: number | null;
  hsn_code?: string;
}

interface BillDraft {
  lines: BillDraftLine[];
  discounts: Array<{ name: string; type: DiscountType; value: number }>;
  charges: Array<{ name: string; amount: number; gst_pct?: number | null }>;
  place_of_supply_state: string;
  buyer?: Partial<BuyerDetails> | null;
  payment?: { amount_received: number; mode: PaymentMode; reference: string | null } | null;
  no_of_parcels?: number | null;
  transport_name?: string | null;
  terms_of_payment?: string | null;
}

export interface BillSummaryDto {
  total_products: number;
  total_quantity: number;
  gross_subtotal: number;
  item_discount_total: number;
  bill_discount_total: number;
  total_discount: number;
  charges_total: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  amount_before_round_off: number;
  round_off: number;
  grand_total: number;
}

interface Evaluation {
  tax_type: 'CGST_SGST' | 'IGST';
  place_of_supply: string;
  customer_edited: boolean;
  lines: Array<{
    variant_id: string;
    gst_pct: number;
    gross_amount: number;
    item_discount_amount: number;
    net_amount: number;
    bill_discount_amount: number;
    taxable_amount: number;
    cgst_amount: number;
    sgst_amount: number;
    igst_amount: number;
    line_total: number;
  }>;
  discounts: Array<{ name: string; type: DiscountType; value: number; amount: number }>;
  charges: Array<{ name: string; amount: number; gst_pct: number }>;
  tax_slabs: Array<{
    gst_pct: number;
    taxable_amount: number;
    cgst_pct: number;
    sgst_pct: number;
    igst_pct: number;
    cgst_amount: number;
    sgst_amount: number;
    igst_amount: number;
  }>;
  summary: BillSummaryDto;
  errors: string[];
  is_valid: boolean;
}

export interface BillWorkspace {
  order: { id: string; order_number: string };
  seller_state: string;
  gst_slab: { threshold: number; low: number; high: number };
  terms_of_payment: string;
  party_buyer: BuyerDetails;
  items: BillWorkspaceItem[];
  draft: BillDraft;
  has_saved_draft: boolean;
  evaluation: Evaluation;
}

export interface BillFinalizedResult {
  order: { order_number: string };
  sales_invoice: {
    id: string;
    invoice_no: string;
    tax_type?: 'CGST_SGST' | 'IGST';
    grand_total: number;
    created_at?: string;
    no_of_parcels?: number | null;
    transport_name?: string | null;
    snapshot?: unknown;
  };
}

// ---------- form state ----------

interface DiscountForm {
  uid: number;
  name: string;
  type: DiscountType;
  value: string;
}
interface ChargeForm {
  uid: number;
  name: string;
  amount: string;
}
interface FormState {
  /** GST % typed by the user; applied to every product row and charge of this bill */
  gst: string;
  discounts: DiscountForm[];
  charges: ChargeForm[];
  pos: string;
  buyer: Omit<BuyerDetails, 'state'>;
  payAmount: string;
  payMode: PaymentMode;
  payRef: string;
}

const BUYER_FIELDS: Array<{ key: keyof Omit<BuyerDetails, 'state'>; label: string; wide?: boolean }> = [
  { key: 'shop_name', label: 'Shop / Firm Name' },
  { key: 'owner_name', label: 'Owner Name' },
  { key: 'gstin', label: 'GSTIN' },
  { key: 'mobile', label: 'Mobile' },
  { key: 'email', label: 'Email' },
  { key: 'bill_address', label: 'Billing Address', wide: true },
  { key: 'ship_address', label: 'Shipping Address', wide: true },
];

const PAYMENT_MODES: Array<{ value: PaymentMode; label: string }> = [
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI' },
  { value: 'BANK_TRANSFER', label: 'Bank Transfer' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CARD', label: 'Card' },
  { value: 'OTHER', label: 'Other' },
];

let uidSeq = 1;
const nextUid = () => uidSeq++;

/** GST % to start from: the one saved on the draft, else what the server applied, else the low slab. */
function initialGst(ws: BillWorkspace): string {
  const saved = ws.draft.lines.find((l) => l.gst_pct !== null && l.gst_pct !== undefined)?.gst_pct;
  const applied = ws.evaluation?.lines?.[0]?.gst_pct;
  const v = saved ?? applied ?? ws.gst_slab.low;
  return String(Number(v));
}

function formFromWorkspace(ws: BillWorkspace): FormState {
  const d = ws.draft;
  return {
    gst: initialGst(ws),
    discounts: d.discounts.map((x) => ({ uid: nextUid(), name: x.name, type: x.type, value: String(x.value) })),
    charges: d.charges.map((x) => ({
      uid: nextUid(),
      name: x.name,
      amount: String(x.amount),
    })),
    pos: d.place_of_supply_state,
    buyer: {
      shop_name: d.buyer?.shop_name ?? ws.party_buyer.shop_name,
      owner_name: d.buyer?.owner_name ?? ws.party_buyer.owner_name,
      gstin: d.buyer?.gstin ?? ws.party_buyer.gstin,
      mobile: d.buyer?.mobile ?? ws.party_buyer.mobile,
      email: d.buyer?.email ?? ws.party_buyer.email,
      bill_address: d.buyer?.bill_address ?? ws.party_buyer.bill_address,
      ship_address: d.buyer?.ship_address ?? ws.party_buyer.ship_address,
    },
    payAmount: d.payment && d.payment.amount_received > 0 ? String(d.payment.amount_received) : '',
    payMode: d.payment?.mode ?? 'CASH',
    payRef: d.payment?.reference ?? '',
  };
}

/** Converts the form to the API draft, collecting input errors (blank / negative / not a number). */
function buildDraft(
  form: FormState,
  ws: BillWorkspace,
  lines: BillDraftLine[]
): { draft: BillDraft; inputErrors: string[] } {
  const errors: string[] = [];
  const parseNum = (raw: string, label: string, opts: { required?: boolean; int?: boolean; max?: number } = {}) => {
    const t = raw.trim();
    if (t === '') {
      if (opts.required) errors.push(`${label} is required`);
      return null;
    }
    const n = Number(t);
    if (!Number.isFinite(n)) {
      errors.push(`${label} must be a number`);
      return null;
    }
    if (n < 0) errors.push(`${label} cannot be negative`);
    if (opts.int && !Number.isInteger(n)) errors.push(`${label} must be a whole number`);
    if (opts.max !== undefined && n > opts.max) errors.push(`${label} cannot be more than ${opts.max}`);
    return n;
  };

  const gstPct = parseNum(form.gst, 'GST %', { required: true, max: 40 }) ?? 0;

  const discounts = form.discounts.map((d, i) => {
    const value =
      parseNum(d.value, `Discount ${i + 1}`, {
        required: true,
        max: d.type === 'PERCENT' ? 100 : undefined,
      }) ?? 0;
    return { name: d.name.trim(), type: d.type, value };
  });

  const charges = form.charges.map((c, i) => {
    if (!c.name.trim()) errors.push(`Charge ${i + 1}: name is required`);
    const amount = parseNum(c.amount, `Charge ${i + 1}${c.name ? ` (${c.name})` : ''}`, { required: true }) ?? 0;
    return { name: c.name.trim(), amount, gst_pct: gstPct };
  });

  const buyerOverride: Partial<BuyerDetails> = {};
  for (const f of BUYER_FIELDS) {
    const v = form.buyer[f.key].trim();
    if (v !== (ws.party_buyer[f.key] ?? '').trim()) buyerOverride[f.key] = v;
  }

  const payAmount = parseNum(form.payAmount, 'Amount received') ?? 0;

  return {
    draft: {
      lines: lines.map((l) => ({ ...l, gst_pct: gstPct })),
      discounts,
      charges,
      place_of_supply_state: form.pos,
      buyer: Object.keys(buyerOverride).length > 0 ? buyerOverride : null,
      payment:
        payAmount > 0 ? { amount_received: payAmount, mode: form.payMode, reference: form.payRef.trim() || null } : null,
      no_of_parcels: null,
      transport_name: null,
      terms_of_payment: null,
    },
    inputErrors: [...new Set(errors)],
  };
}

const fieldBaseCls =
  'px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-navy focus:outline-none focus:ring-2 focus:ring-navy disabled:bg-slate-100 disabled:text-slate-500';
const inputCls = `w-full ${fieldBaseCls}`;
const smallBtn =
  'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-navy disabled:opacity-50';

interface BillEditorProps {
  orderId: string;
  /** The loaded bill workspace (the order screen loads it to build its product rows) */
  workspace: BillWorkspace;
  /** Extra product rows added inline during this billing session */
  extraItems?: BillWorkspaceItem[];
  /** Product rows as currently edited on the order screen */
  lines: BillDraftLine[];
  onFinalized: (res: BillFinalizedResult) => void;
  /** Called after an all-out-of-stock order is moved directly to Master Pending */
  onMovedToPending?: (res: { pendingCount: number; totalPendingPacks: number; orderNumber: string }) => void;
  /** Called after a reset so the order screen reloads its rows */
  onReset?: () => void;
}

/**
 * Bill panel for a To Bill order: bill discounts, charges, buyer / place of supply, payment and the
 * mandatory billing summary. The product rows are edited on the order screen. Live previews calculate
 * locally with the exact server engine for instant feedback; the server re-prices authoritatively on
 * draft save and finalize, and the bill can only be finalized after the full summary is reviewed.
 */
export function BillEditor({
  orderId,
  workspace: ws,
  extraItems = [],
  lines,
  onFinalized,
  onMovedToPending,
  onReset,
}: BillEditorProps) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canFinalize = usePermission('billing.finalize');
  const canMoveToPending = userHasAnyPermission(user, [
    'orders.process',
    'billing.finalize',
    'pending.manage',
  ]);

  const [form, setForm] = useState<FormState | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!ws) return;
    const f = formFromWorkspace(ws);
    setForm(f);
    setReviewed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws]);

  const built = useMemo(() => (form ? buildDraft(form, ws, lines) : null), [form, ws, lines]);
  const draftKey = useMemo(() => (built ? JSON.stringify(built.draft) : ''), [built]);
  const inputErrors = built?.inputErrors ?? [];

  const mergedItems = useMemo(() => {
    if (extraItems.length === 0) return ws.items;
    const seen = new Set(ws.items.map((it) => it.variant_id));
    return [...ws.items, ...extraItems.filter((it) => !seen.has(it.variant_id))];
  }, [ws.items, extraItems]);

  const evaluation = useMemo<Evaluation | null>(() => {
    if (!built || !ws) return ws?.evaluation ?? null;
    if (built.inputErrors.length > 0) return null;
    return evaluateBillDraftLocally(
      {
        seller_state: ws.seller_state,
        gst_slab: ws.gst_slab,
        party_buyer: ws.party_buyer,
        items: mergedItems,
      },
      built.draft
    );
  }, [built, ws, mergedItems]);
  const stale = false;

  // Any change after review requires a fresh review
  useEffect(() => {
    setReviewed(false);
  }, [draftKey]);

  const saveDraftMutation = useMutation({
    mutationFn: (draft: BillDraft) =>
      apiFetch<{ evaluation: Evaluation }>(`/api/orders/${orderId}/bill/draft`, {
        method: 'PUT',
        body: JSON.stringify({ draft }),
      }),
    onSuccess: () => setNotice({ type: 'success', text: 'Bill draft saved.' }),
    onError: (err) => setNotice({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not save the draft' }),
  });

  const discardMutation = useMutation({
    mutationFn: () => apiFetch(`/api/orders/${orderId}/bill/draft`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['order-detail', orderId] });
      void queryClient.invalidateQueries({ queryKey: ['bill-workspace', orderId] });
      onReset?.();
    },
    onError: (err) => setNotice({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not discard the draft' }),
  });

  const finalizeMutation = useMutation({
    mutationFn: (payload: { draft: BillDraft; summary: BillSummaryDto }) =>
      apiFetch<BillFinalizedResult>(`/api/orders/${orderId}/bill`, {
        method: 'POST',
        body: JSON.stringify({
          draft: payload.draft,
          confirmed_summary: {
            gross_subtotal: payload.summary.gross_subtotal,
            total_discount: payload.summary.total_discount,
            taxable_amount: payload.summary.taxable_amount,
            cgst_amount: payload.summary.cgst_amount,
            sgst_amount: payload.summary.sgst_amount,
            igst_amount: payload.summary.igst_amount,
            round_off: payload.summary.round_off,
            grand_total: payload.summary.grand_total,
          },
        }),
      }),
    onSuccess: (res) => {
      void queryClient.removeQueries({ queryKey: ['bill-workspace', orderId] });
      onFinalized(res);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'SUMMARY_MISMATCH') {
        setReviewed(false);
        void queryClient.invalidateQueries({ queryKey: ['order-detail', orderId] });
        void queryClient.invalidateQueries({ queryKey: ['bill-workspace', orderId] });
      }
      setNotice({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not finalize the bill' });
    },
  });

  const moveToPendingMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ order: { order_number: string }; pendingCount: number; totalPendingPacks: number }>(
        `/api/fulfillment/orders/${orderId}/move-to-pending`,
        {
          method: 'POST',
          body: JSON.stringify({
            lines: lines.map((l) => ({
              variant_id: l.variant_id,
              ordered_packs: Math.max(0, Math.floor(l.ordered_packs ?? 0)),
            })),
          }),
        }
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-pending'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-items-count'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      void queryClient.removeQueries({ queryKey: ['bill-workspace', orderId] });
      onMovedToPending?.({
        pendingCount: res.pendingCount,
        totalPendingPacks: res.totalPendingPacks,
        orderNumber: res.order.order_number,
      });
    },
    onError: (err) => {
      setNotice({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not move order to Master Pending',
      });
    },
  });

  if (!form || !built) {
    return <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-4 py-6 text-center">Loading bill editor…</div>;
  }

  const totalBilledPacks = lines.reduce((sum, l) => sum + (Number(l.packs) || 0), 0);
  const totalOrderedPacks = lines.reduce((sum, l) => sum + (Number(l.ordered_packs) || 0), 0);
  const isZeroBilled = totalBilledPacks === 0;

  const s = evaluation?.summary;
  const serverErrors = evaluation?.errors ?? [];
  const allErrors = [...inputErrors, ...serverErrors];
  const readyToFinalize =
    canFinalize && !stale && inputErrors.length === 0 && Boolean(evaluation?.is_valid) && reviewed && !finalizeMutation.isPending;

  const update = (fn: (f: FormState) => FormState) => {
    setNotice(null);
    setForm((prev) => (prev ? fn(prev) : prev));
  };
  const gstShown = built.draft.lines[0]?.gst_pct ?? 0;
  const discountApplied = s ? s.total_discount > 0 : false;
  const chargesApplied = s ? s.charges_total > 0 : false;
  const gstApplied = s ? s.total_tax > 0 : false;
  const discountLabel = (() => {
    const parts = built.draft.discounts
      .filter((d) => d.value > 0)
      .map((d) => (d.type === 'PERCENT' ? `${d.value}%` : fmtInr(d.value)));
    return parts.length > 0 ? `Discount applied (${parts.join(' + ')})` : 'Discount applied';
  })();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-amberB2B" />
          Bill Editor
          {ws.has_saved_draft && (
            <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold normal-case tracking-normal">
              Saved draft loaded
            </span>
          )}
        </h4>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className={smallBtn}
            disabled={saveDraftMutation.isPending || inputErrors.length > 0}
            onClick={() => saveDraftMutation.mutate(built.draft)}
          >
            <Save className="w-3.5 h-3.5" />
            {saveDraftMutation.isPending ? 'Saving…' : 'Save draft'}
          </button>
          <button
            type="button"
            className={smallBtn}
            disabled={discardMutation.isPending}
            onClick={() => discardMutation.mutate()}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-lg px-3 py-2 text-xs font-medium border ${
            notice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {notice.text}
        </div>
      )}

      {isZeroBilled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-bold">Zero Billed Packs — No GST Invoice Required</p>
              <p className="text-amber-800">
                No items are being billed (0 stock / 0 billed packs). You can move all ordered items
                directly to Master Pending without generating a GST bill.
              </p>
            </div>
          </div>
          {canMoveToPending && (
            <button
              type="button"
              disabled={totalOrderedPacks === 0 || moveToPendingMutation.isPending}
              onClick={() => {
                setNotice(null);
                moveToPendingMutation.mutate();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 text-white text-xs font-bold shrink-0 shadow-xs transition-colors"
            >
              <Clock className="w-4 h-4" />
              {moveToPendingMutation.isPending
                ? 'Moving to Pending...'
                : 'Send All to Pending (No Bill)'}
            </button>
          )}
        </div>
      )}

      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
          GST %
          <input
            className={`${fieldBaseCls} w-24 text-right font-medium tabular-nums`}
            type="number"
            min={0}
            max={40}
            step="0.01"
            value={form.gst}
            onChange={(e) => update((f) => ({ ...f, gst: e.target.value }))}
            aria-label="GST percent"
          />
        </label>
        <span className="text-[11px] text-slate-500">Applied to every product and charge on this bill, after discounts.</span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {/* Bill discounts */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700">Bill discounts (before GST)</span>
            <button
              type="button"
              className={smallBtn}
              disabled={form.discounts.length >= 20}
              onClick={() => update((f) => ({ ...f, discounts: [...f.discounts, { uid: nextUid(), name: '', type: 'PERCENT', value: '' }] }))}
            >
              <Plus className="w-3.5 h-3.5" /> Add discount
            </button>
          </div>
          {form.discounts.length === 0 ? (
            <p className="text-[11px] text-slate-500">No bill discount. Discounts apply one after another, in this order.</p>
          ) : (
            form.discounts.map((d, idx) => {
              const ev = !stale ? evaluation?.discounts[idx] : undefined;
              return (
                <div key={d.uid} className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-400 w-5 shrink-0 tabular-nums">{idx + 1}.</span>
                  <select
                    className={`${fieldBaseCls} w-16 shrink-0 px-2 font-semibold`}
                    value={d.type}
                    onChange={(e) =>
                      update((f) => ({
                        ...f,
                        discounts: f.discounts.map((x) => (x.uid === d.uid ? { ...x, type: e.target.value as DiscountType } : x)),
                      }))
                    }
                    aria-label="Discount type"
                  >
                    <option value="PERCENT">%</option>
                    <option value="AMOUNT">₹</option>
                  </select>
                  <input
                    className={`${fieldBaseCls} flex-1 min-w-[5.5rem] text-right font-medium tabular-nums`}
                    type="number"
                    min={0}
                    max={d.type === 'PERCENT' ? 100 : undefined}
                    step="0.01"
                    placeholder={d.type === 'PERCENT' ? '0 %' : '0.00'}
                    value={d.value}
                    onChange={(e) =>
                      update((f) => ({ ...f, discounts: f.discounts.map((x) => (x.uid === d.uid ? { ...x, value: e.target.value } : x)) }))
                    }
                    aria-label="Discount value"
                  />
                  <span className="min-w-[4.5rem] shrink-0 text-right text-xs font-medium text-emerald-700 tabular-nums">{ev ? `−${fmtInr(ev.amount)}` : ''}</span>
                  <button
                    type="button"
                    aria-label="Remove discount"
                    onClick={() => update((f) => ({ ...f, discounts: f.discounts.filter((x) => x.uid !== d.uid) }))}
                    className="w-7 h-7 shrink-0 inline-flex items-center justify-center rounded hover:bg-slate-200 text-slate-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Additional charges */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700">Additional charges</span>
            <button
              type="button"
              className={smallBtn}
              disabled={form.charges.length >= 10}
              onClick={() => update((f) => ({ ...f, charges: [...f.charges, { uid: nextUid(), name: '', amount: '' }] }))}
            >
              <Plus className="w-3.5 h-3.5" /> Add charge
            </button>
          </div>
          {form.charges.length === 0 ? (
            <p className="text-[11px] text-slate-500">No extra charges (freight, packing…).</p>
          ) : (
            form.charges.map((c) => (
              <div key={c.uid} className="flex items-center gap-2">
                <input
                  className={`${fieldBaseCls} flex-1 min-w-[7rem]`}
                  placeholder="Name (e.g. Freight)"
                  value={c.name}
                  maxLength={80}
                  onChange={(e) => update((f) => ({ ...f, charges: f.charges.map((x) => (x.uid === c.uid ? { ...x, name: e.target.value } : x)) }))}
                />
                <input
                  className={`${fieldBaseCls} w-28 shrink-0 text-right font-medium tabular-nums`}
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="₹"
                  value={c.amount}
                  onChange={(e) => update((f) => ({ ...f, charges: f.charges.map((x) => (x.uid === c.uid ? { ...x, amount: e.target.value } : x)) }))}
                  aria-label="Charge amount"
                />
                <button
                  type="button"
                  aria-label="Remove charge"
                  onClick={() => update((f) => ({ ...f, charges: f.charges.filter((x) => x.uid !== c.uid) }))}
                  className="w-7 h-7 shrink-0 inline-flex items-center justify-center rounded hover:bg-slate-200 text-slate-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        {/* Payment & dispatch */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 lg:col-span-2">
          <span className="text-xs font-bold text-slate-700">Payment received now (optional)</span>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <label className="block">
              <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Amount received (₹)</span>
              <input
                className={`${inputCls} text-right`}
                type="number"
                min={0}
                step="0.01"
                placeholder="0"
                value={form.payAmount}
                onChange={(e) => update((f) => ({ ...f, payAmount: e.target.value }))}
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Mode</span>
              <select className={inputCls} value={form.payMode} onChange={(e) => update((f) => ({ ...f, payMode: e.target.value as PaymentMode }))}>
                {PAYMENT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Reference</span>
              <input
                className={inputCls}
                placeholder="UTR / cheque no."
                maxLength={120}
                value={form.payRef}
                onChange={(e) => update((f) => ({ ...f, payRef: e.target.value }))}
              />
            </label>
          </div>
        </div>
      </div>

      {/* Mandatory billing summary */}
      <div className="bg-white border-2 border-navy/20 rounded-xl p-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-navy">Billing summary</span>
          {stale && inputErrors.length === 0 && <span className="text-[11px] text-slate-500">Recalculating…</span>}
        </div>
        {s ? (
          <div className={`space-y-1 text-xs ${stale ? 'opacity-50' : ''}`}>
            <SummaryRow label={`Products: ${s.total_products} • Quantity: ${s.total_quantity} pcs`} value="" />
            <SummaryRow label="Gross amount" value={fmtInr(s.gross_subtotal)} />
            {discountApplied && <SummaryRow label={discountLabel} value={`−${fmtInr(s.total_discount)}`} tone="green" />}
            {chargesApplied && <SummaryRow label="Charges applied" value={`+${fmtInr(s.charges_total)}`} />}
            {(discountApplied || chargesApplied) && <SummaryRow label="Amount after discount" value={fmtInr(s.taxable_amount)} strong />}
            {gstApplied ? (
              evaluation?.tax_type === 'IGST' ? (
                <SummaryRow label={`GST applied (IGST ${gstShown}%)`} value={`+${fmtInr(s.igst_amount)}`} />
              ) : (
                <>
                  <SummaryRow label={`GST applied (${gstShown}%)`} value={`+${fmtInr(s.total_tax)}`} />
                  <SummaryRow label={`   CGST ${gstShown / 2}% + SGST ${gstShown / 2}%`} value={`${fmtInr(s.cgst_amount)} + ${fmtInr(s.sgst_amount)}`} />
                </>
              )
            ) : (
              <SummaryRow label="GST" value="Not applied" />
            )}
            {Math.abs(s.round_off) >= 0.005 && (
              <SummaryRow
                label="Round off applied"
                value={s.round_off >= 0 ? `+₹${s.round_off.toFixed(2)}` : `−₹${Math.abs(s.round_off).toFixed(2)}`}
              />
            )}
            <div className="flex justify-between pt-2 mt-1 border-t-2 border-navy text-sm font-extrabold text-navy">
              <span>Grand total</span>
              <span className="tabular-nums">{fmtInr(s.grand_total)}</span>
            </div>
            {built.draft.payment && built.draft.payment.amount_received > 0 && (
              <SummaryRow
                label={`Payment applied (${PAYMENT_MODES.find((m) => m.value === built.draft.payment!.mode)?.label ?? ''})`}
                value={`−${fmtInr(built.draft.payment.amount_received)}`}
              />
            )}
            {built.draft.payment && built.draft.payment.amount_received > 0 && (
              <SummaryRow
                label="Balance after payment"
                value={fmtInr(Math.max(0, Math.round((s.grand_total - built.draft.payment.amount_received) * 100) / 100))}
                strong
              />
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">No summary yet.</p>
        )}

        {allErrors.length > 0 && (
          <ul className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-[11px] text-red-700 font-medium list-disc pl-6 space-y-0.5">
            {allErrors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}

        {canFinalize ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                className="w-4 h-4 accent-[#1B2A4A]"
                checked={reviewed}
                disabled={stale || !evaluation?.is_valid || inputErrors.length > 0}
                onChange={(e) => setReviewed(e.target.checked)}
              />
              I have checked this billing summary
            </label>
            <button
              type="button"
              disabled={!readyToFinalize}
              onClick={() => evaluation && finalizeMutation.mutate({ draft: built.draft, summary: evaluation.summary })}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold shadow-sm"
            >
              <CheckCircle2 className="w-4 h-4" />
              {finalizeMutation.isPending ? 'Generating bill…' : 'Finalize bill'}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">You can prepare and save this bill. Finalizing it needs the “Finalize bills” permission.</p>
        )}
        <p className="text-[11px] text-slate-500">
          After finalizing, the bill cannot be edited. Corrections are made with a credit note.
        </p>
      </div>
    </div>
  );
}

function SummaryRow({ label, value, tone, strong }: { label: string; value: string; tone?: 'green'; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${tone === 'green' ? 'text-emerald-700' : 'text-slate-700'} ${strong ? 'font-bold' : ''}`}>
      <span className="whitespace-pre">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
