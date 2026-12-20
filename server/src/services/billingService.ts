import { OrderStatus, Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';
import { canonicalStateName, formatPlaceOfSupply, isKnownGstState } from '../utils/gstStates';
import { billDraftSchema, type BillDraft } from '../validators/billingSchemas';
import { calculateBill, resolveGarmentGstPct, type BillCalcResult } from './billingCalc';
import { roleHasPermission } from './permissions';
import { DEFAULT_GST_SLAB, resolveBillingRate, type GstSlabConfig } from './pricingService';

type Db = Prisma.TransactionClient | typeof prisma;

/** One product variant that can appear on the bill (from the order, or added while billing). */
export interface BillContextItem {
  variant_id: string;
  product_id: string;
  category_id: string | null;
  product_name: string; // company / brand name (invoice column "Product Name")
  item_style: string; // product name
  hsn_code: string;
  color: string;
  size_label: string;
  image_urls: string[];
  /** Pcs/Pkt saved on the order line (or the product default for added rows) */
  pieces_per_pack: number;
  /** Packs the party ordered; 0 for rows added while billing */
  ordered_packs: number;
  /** Packs saved on the order line to bill (the order screen's default); 0 for added rows */
  billed_packs: number;
  /** Live stock (packs) of the variant */
  available_packs: number;
  in_order: boolean;
  is_active: boolean;
  mrp: number | null;
  markdown_pct: number | null;
  default_rate: number | null;
  rate_is_manual: boolean;
  gst_override: number | null;
}

export interface BuyerDetails {
  shop_name: string;
  owner_name: string;
  gstin: string;
  mobile: string;
  email: string;
  bill_address: string;
  ship_address: string;
  state: string;
  shop_id_opt: string | null;
}

export interface BillContext {
  order: {
    id: string;
    order_number: string;
    status: OrderStatus;
    party_id: string;
    no_of_parcels: number | null;
    transport_name: string | null;
  };
  seller_state: string;
  gst_slab: GstSlabConfig;
  terms_of_payment: string;
  buyer: BuyerDetails;
  items: BillContextItem[];
  saved_draft: BillDraft | null;
}

function num(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

const variantInclude = {
  product: { include: { company: true } },
} satisfies Prisma.ProductVariantInclude;

type VariantWithProduct = Prisma.ProductVariantGetPayload<{ include: typeof variantInclude }>;

function contextItemFromVariant(
  v: VariantWithProduct,
  orderLine: { ordered_packs: number; billed_packs: number; pieces_per_pack: number } | null
): BillContextItem {
  const p = v.product;
  const mrp = num(p.mrp);
  const markdown = p.markdown_pct === null || p.markdown_pct === undefined ? null : Number(p.markdown_pct);
  return {
    variant_id: v.id,
    product_id: p.id,
    category_id: p.category_id ?? null,
    product_name: p.company.name,
    item_style: p.name,
    hsn_code: p.hsn_code,
    color: v.color,
    size_label: v.size,
    image_urls: p.image_urls ?? [],
    pieces_per_pack:
      orderLine && orderLine.pieces_per_pack > 0 ? orderLine.pieces_per_pack : p.pieces_per_pack,
    ordered_packs: orderLine?.ordered_packs ?? 0,
    billed_packs: orderLine ? (orderLine.billed_packs > 0 ? orderLine.billed_packs : orderLine.ordered_packs) : 0,
    available_packs: Number(v.stock_packs ?? 0),
    in_order: Boolean(orderLine),
    is_active: v.is_active,
    mrp,
    markdown_pct: markdown,
    default_rate: resolveBillingRate({ rate: p.rate, mrp, markdown_pct: markdown }),
    rate_is_manual: Boolean(p.rate_is_manual),
    gst_override: num(p.gst_pct),
  };
}

/**
 * Loads everything needed to price a bill. `extraVariantIds` are products added on the bill
 * that were not part of the original order.
 */
export interface PreloadedBillContext {
  order: {
    id: string;
    order_number: string;
    status: OrderStatus;
    party_id: string;
    no_of_parcels: number | null;
    transport_name: string | null;
    bill_draft_json?: unknown;
  };
  settings?: Record<string, unknown> | null;
  party?: {
    firm_name: string;
    owner_name: string;
    gstin: string | null;
    mobile: string;
    email: string | null;
    bill_address: string;
    ship_address: string;
    state: string;
    shop_id_opt: string | null;
  } | null;
}

export async function loadBillContext(
  tenantId: string,
  db: Db,
  orderId: string,
  extraVariantIds: string[] = [],
  preloaded?: PreloadedBillContext
): Promise<BillContext> {
  const uniqueRequestedExtra = [...new Set(extraVariantIds)];

  const [fetchedOrder, fetchedSettings, orderItems, prefetchedExtras] = await Promise.all([
    preloaded?.order
      ? Promise.resolve(null)
      : db.order.findFirst({
          where: { id: orderId, tenant_id: tenantId },
          select: {
            id: true,
            order_number: true,
            status: true,
            party_id: true,
            no_of_parcels: true,
            transport_name: true,
            bill_draft_json: true,
            party: true,
          },
        }),
    preloaded?.settings !== undefined
      ? Promise.resolve(null)
      : db.shopSettings.findUnique({ where: { tenant_id: tenantId } }),
    db.orderItem.findMany({
      where: { order_id: orderId, tenant_id: tenantId },
      include: { variant: { include: variantInclude } },
      orderBy: { created_at: 'asc' },
    }),
    uniqueRequestedExtra.length > 0
      ? db.productVariant.findMany({
          where: { id: { in: uniqueRequestedExtra }, tenant_id: tenantId },
          include: variantInclude,
        })
      : Promise.resolve([] as VariantWithProduct[]),
  ]);

  const order = preloaded?.order ?? fetchedOrder;
  if (!order) throw new HttpError(404, 'Order not found');

  const settings = preloaded?.settings !== undefined ? preloaded.settings : fetchedSettings;
  const embeddedParty = (order as { party?: PreloadedBillContext['party'] }).party;
  const party =
    preloaded?.party ??
    embeddedParty ??
    (await db.party.findFirst({ where: { id: order.party_id, tenant_id: tenantId } }));
  if (!party) throw new HttpError(400, 'Party record is missing for this order');

  const savedDraftParse = order.bill_draft_json
    ? billDraftSchema.safeParse(order.bill_draft_json)
    : null;
  const savedDraft = savedDraftParse?.success ? savedDraftParse.data : null;

  const inOrder = new Set(orderItems.map((it) => it.variant_id));
  const prefetchedSet = new Set(uniqueRequestedExtra);
  const missingSavedExtraIds = (savedDraft?.lines.map((l) => l.variant_id) ?? []).filter(
    (id) => !inOrder.has(id) && !prefetchedSet.has(id)
  );
  const uniqueMissingExtraIds = [...new Set(missingSavedExtraIds)];
  const savedExtraVariants =
    uniqueMissingExtraIds.length > 0
      ? await db.productVariant.findMany({
          where: { id: { in: uniqueMissingExtraIds }, tenant_id: tenantId },
          include: variantInclude,
        })
      : [];

  const extraVariants = [
    ...prefetchedExtras.filter((v) => !inOrder.has(v.id)),
    ...savedExtraVariants,
  ];

  const s = (settings ?? {}) as Record<string, unknown>;
  return {
    order: {
      id: order.id,
      order_number: order.order_number,
      status: order.status,
      party_id: order.party_id,
      no_of_parcels: order.no_of_parcels ?? null,
      transport_name: order.transport_name ?? null,
    },
    seller_state: String(s.state ?? 'Maharashtra'),
    gst_slab: readGstSlab(s),
    terms_of_payment: String(s.terms_of_payment ?? 'Immediate / UPI'),
    buyer: {
      shop_name: party.firm_name,
      owner_name: party.owner_name,
      gstin: party.gstin ?? '',
      mobile: party.mobile,
      email: party.email ?? '',
      bill_address: party.bill_address,
      ship_address: party.ship_address,
      state: party.state,
      shop_id_opt: party.shop_id_opt ?? null,
    },
    items: [
      ...orderItems.map((it) =>
        contextItemFromVariant(it.variant, {
          ordered_packs: it.ordered_packs,
          billed_packs: it.billed_packs,
          pieces_per_pack: it.pieces_per_pack,
        })
      ),
      ...extraVariants.map((v) => contextItemFromVariant(v, null)),
    ],
    saved_draft: savedDraft,
  };
}

export function readGstSlab(settings: Record<string, unknown> | null | undefined): GstSlabConfig {
  const s = settings ?? {};
  const threshold = num(s.gst_slab_threshold);
  const low = num(s.gst_rate_low);
  const high = num(s.gst_rate_high);
  return {
    threshold: threshold ?? DEFAULT_GST_SLAB.threshold,
    low: low ?? DEFAULT_GST_SLAB.low,
    high: high ?? DEFAULT_GST_SLAB.high,
  };
}

/**
 * Draft that reproduces the order as it stands: ordered packs (limited to stock on hand),
 * product rates and automatic GST. Any shortfall goes to the Pending queue on finalize.
 */
export function buildDefaultDraft(ctx: BillContext): BillDraft {
  return {
    lines: ctx.items
      .filter((it) => it.in_order)
      .map((it) => {
        const packs = Math.max(0, Math.min(it.ordered_packs, it.available_packs));
        return {
          variant_id: it.variant_id,
          ordered_packs: it.ordered_packs,
          packs,
          pieces_per_pack: it.pieces_per_pack,
          qty_pcs: packs * it.pieces_per_pack,
          rate: it.default_rate ?? 0,
          mrp: it.mrp,
          markdown_pct: it.markdown_pct,
          discount_type: null,
          discount_value: null,
          gst_pct: null,
          hsn_code: it.hsn_code,
        };
      }),
    discounts: [],
    charges: [],
    place_of_supply_state: canonicalStateName(ctx.buyer.state),
    buyer: null,
    payment: null,
    no_of_parcels: ctx.order.no_of_parcels,
    transport_name: ctx.order.transport_name,
    terms_of_payment: null,
  };
}

export interface ResolvedBillLine extends BillContextItem {
  /** Packs the party ordered for this line after billing (drives the Pending shortfall) */
  line_ordered_packs: number;
  packs: number;
  line_pieces_per_pack: number;
  qty_pcs: number;
  rate: number;
  bill_mrp: number | null;
  bill_markdown_pct: number | null;
  gst_pct: number;
  hsn: string;
  discount_type: 'PERCENT' | 'AMOUNT' | null;
  discount_value: number;
}

export interface BillEvaluation {
  draft: BillDraft;
  /** Every row on the bill (including rows billed at 0 that only feed the Pending queue) */
  all_lines: ResolvedBillLine[];
  /** Rows with pieces > 0 that appear on the invoice */
  lines: ResolvedBillLine[];
  calc: BillCalcResult;
  buyer: BuyerDetails;
  place_of_supply_state: string;
  place_of_supply: string;
  customer_edited: boolean;
  errors: string[];
  is_valid: boolean;
}

/**
 * Validates and prices a bill draft. Money is always recalculated here; the client preview is
 * never trusted. Stock is checked against the live figure (re-checked under lock on finalize).
 */
export function evaluateBillDraft(ctx: BillContext, rawDraft: unknown): BillEvaluation {
  const draft = billDraftSchema.parse(rawDraft);
  const errors: string[] = [];
  const itemsById = new Map(ctx.items.map((it) => [it.variant_id, it]));
  const seen = new Set<string>();
  const allLines: ResolvedBillLine[] = [];

  for (const dl of draft.lines) {
    const item = itemsById.get(dl.variant_id);
    if (!item) {
      errors.push('Bill contains a product that no longer exists');
      continue;
    }
    const label = `${item.item_style} ${item.color}/${item.size_label}`;
    if (seen.has(dl.variant_id)) {
      errors.push(`${label} appears twice on the bill. Merge the quantities into one row.`);
      continue;
    }
    seen.add(dl.variant_id);
    if (!item.in_order && !item.is_active) {
      errors.push(`${label} is inactive and cannot be added to a bill`);
      continue;
    }
    if (dl.packs > item.available_packs) {
      errors.push(
        `Insufficient stock for ${item.product_name} — ${label}: available ${item.available_packs} pkts, billing ${dl.packs} pkts`
      );
    }

    const qtyPcs = dl.qty_pcs;
    const discountValue = Number(dl.discount_value ?? 0);
    const discountPerPiece =
      dl.discount_type === 'PERCENT'
        ? (dl.rate * Math.min(100, discountValue)) / 100
        : dl.discount_type === 'AMOUNT' && qtyPcs > 0
          ? discountValue / qtyPcs
          : 0;
    const gstPct =
      dl.gst_pct !== null && dl.gst_pct !== undefined
        ? Number(dl.gst_pct)
        : resolveGarmentGstPct(
            Math.max(0, dl.rate - discountPerPiece),
            ctx.gst_slab,
            item.gst_override
          );

    allLines.push({
      ...item,
      line_ordered_packs:
        dl.ordered_packs !== null && dl.ordered_packs !== undefined
          ? dl.ordered_packs
          : item.in_order
            ? item.ordered_packs
            : dl.packs,
      packs: dl.packs,
      line_pieces_per_pack: dl.pieces_per_pack,
      qty_pcs: qtyPcs,
      rate: dl.rate,
      bill_mrp: dl.mrp === undefined ? item.mrp : dl.mrp,
      bill_markdown_pct: dl.markdown_pct === undefined ? item.markdown_pct : dl.markdown_pct,
      gst_pct: gstPct,
      hsn: dl.hsn_code ?? item.hsn_code,
      discount_type: dl.discount_type ?? null,
      discount_value: discountValue,
    });
  }

  const lines = allLines.filter((l) => l.qty_pcs > 0);
  if (lines.length === 0 && errors.length === 0) {
    errors.push('At least one product must have Total Pcs above 0 to generate a bill');
  }
  for (const l of lines) {
    if (l.rate <= 0) {
      errors.push(`${l.item_style} ${l.color}/${l.size_label}: enter a rate per piece`);
    }
  }

  const posState = canonicalStateName(draft.place_of_supply_state);
  if (!isKnownGstState(posState)) {
    errors.push(`"${draft.place_of_supply_state}" is not a valid Indian state / UT for place of supply`);
  }

  const calc = calculateBill({
    lines: lines.map((l) => ({
      key: l.variant_id,
      qty_pcs: l.qty_pcs,
      rate: l.rate,
      mrp: l.bill_mrp,
      discount_type: l.discount_type,
      discount_value: l.discount_value,
      gst_pct: l.gst_pct,
    })),
    discounts: draft.discounts,
    charges: draft.charges,
    seller_state: ctx.seller_state,
    place_of_supply_state: posState,
  });

  const buyerOverride = draft.buyer ?? {};
  const buyer: BuyerDetails = { ...ctx.buyer, ...stripUndefined(buyerOverride), state: posState };
  const customerEdited =
    Object.entries(buyerOverride).some(
      ([k, v]) => v !== undefined && v !== (ctx.buyer as unknown as Record<string, unknown>)[k]
    ) || canonicalStateName(ctx.buyer.state) !== posState;

  const allErrors = [...new Set([...errors, ...calc.errors])];
  return {
    draft,
    all_lines: allLines,
    lines,
    calc,
    buyer,
    place_of_supply_state: posState,
    place_of_supply: formatPlaceOfSupply(posState),
    customer_edited: customerEdited,
    errors: allErrors,
    is_valid: allErrors.length === 0,
  };
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export async function assertCanEditCustomer(
  tenantId: string,
  role: Role,
  evaluation: BillEvaluation
) {
  if (
    evaluation.customer_edited &&
    !(await roleHasPermission(role, 'billing.edit_customer', tenantId))
  ) {
    throw new HttpError(
      403,
      'You do not have permission to change buyer details or place of supply on a bill'
    );
  }
}

/** Public shape returned to the bill editor. */
export function serializeBillWorkspace(ctx: BillContext, evaluation: BillEvaluation) {
  return {
    order: ctx.order,
    seller_state: ctx.seller_state,
    gst_slab: ctx.gst_slab,
    terms_of_payment: ctx.terms_of_payment,
    party_buyer: ctx.buyer,
    items: ctx.items,
    draft: evaluation.draft,
    has_saved_draft: Boolean(ctx.saved_draft),
    evaluation: serializeEvaluation(evaluation),
  };
}

export function serializeEvaluation(evaluation: BillEvaluation) {
  const calcByKey = new Map(evaluation.calc.lines.map((l) => [l.key, l]));
  return {
    tax_type: evaluation.calc.tax_type,
    place_of_supply: evaluation.place_of_supply,
    customer_edited: evaluation.customer_edited,
    lines: evaluation.lines.map((l) => ({
      variant_id: l.variant_id,
      ...calcByKey.get(l.variant_id)!,
    })),
    discounts: evaluation.calc.discounts,
    charges: evaluation.calc.charges,
    tax_slabs: evaluation.calc.tax_slabs,
    summary: evaluation.calc.summary,
    errors: evaluation.errors,
    is_valid: evaluation.is_valid,
  };
}

function assertBillableOrder(ctx: BillContext) {
  if (ctx.order.status !== OrderStatus.TO_BILL) {
    throw new HttpError(
      409,
      `Order ${ctx.order.order_number} cannot be billed because it is already ${ctx.order.status}`
    );
  }
}

function draftVariantIds(rawDraft: unknown): string[] {
  const lines = (rawDraft as { lines?: Array<{ variant_id?: unknown }> } | null)?.lines;
  if (!Array.isArray(lines)) return [];
  return lines
    .map((l) => (typeof l?.variant_id === 'string' ? l.variant_id : null))
    .filter((v): v is string => Boolean(v));
}

export function workspaceFromContext(ctx: BillContext) {
  assertBillableOrder(ctx);
  let evaluation: BillEvaluation;
  try {
    evaluation = evaluateBillDraft(ctx, ctx.saved_draft ?? buildDefaultDraft(ctx));
  } catch {
    // A saved draft that no longer fits the order falls back to the default draft
    evaluation = evaluateBillDraft(ctx, buildDefaultDraft(ctx));
  }
  return serializeBillWorkspace(ctx, evaluation);
}

export async function getBillWorkspace(tenantId: string, orderId: string) {
  const ctx = await loadBillContext(tenantId, prisma, orderId);
  return workspaceFromContext(ctx);
}

export async function previewBill(tenantId: string, orderId: string, rawDraft: unknown) {
  const ctx = await loadBillContext(tenantId, prisma, orderId, draftVariantIds(rawDraft));
  assertBillableOrder(ctx);
  return serializeEvaluation(evaluateBillDraft(ctx, rawDraft));
}

/** Product details for a row added while billing (so the editor can show name, stock and rate). */
export async function getBillableVariant(tenantId: string, orderId: string, variantId: string) {
  const [order, variants] = await Promise.all([
    prisma.order.findFirst({
      where: { id: orderId, tenant_id: tenantId },
      select: { id: true, order_number: true, status: true },
    }),
    prisma.productVariant.findMany({
      where: { id: { in: [variantId] }, tenant_id: tenantId },
      include: variantInclude,
    }),
  ]);
  if (!order) throw new HttpError(404, 'Order not found');
  if (order.status !== OrderStatus.TO_BILL) {
    throw new HttpError(
      409,
      `Order ${order.order_number} cannot be billed because it is already ${order.status}`
    );
  }
  const variant = variants[0];
  if (!variant) throw new HttpError(404, 'Product variant not found');
  return contextItemFromVariant(variant, null);
}

export async function saveBillDraft(
  tenantId: string,
  orderId: string,
  rawDraft: unknown,
  actorId: string,
  actorRole: Role
) {
  const ctx = await loadBillContext(tenantId, prisma, orderId, draftVariantIds(rawDraft));
  assertBillableOrder(ctx);
  const evaluation = evaluateBillDraft(ctx, rawDraft);
  await assertCanEditCustomer(tenantId, actorRole, evaluation);
  await Promise.all([
    prisma.order.update({
      where: { id: orderId },
      data: { bill_draft_json: evaluation.draft as unknown as Prisma.InputJsonValue },
    }),
    prisma.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'SAVE_BILL_DRAFT',
        entity_type: 'ORDER',
        entity_id: orderId,
        details_json: {
          order_number: ctx.order.order_number,
          grand_total: evaluation.calc.summary.grand_total,
        },
      },
    }),
  ]);
  return serializeEvaluation(evaluation);
}

export async function discardBillDraft(tenantId: string, orderId: string) {
  const ctx = await loadBillContext(tenantId, prisma, orderId);
  assertBillableOrder(ctx);
  await prisma.order.update({ where: { id: orderId }, data: { bill_draft_json: Prisma.DbNull } });
  return getBillWorkspace(tenantId, orderId);
}
