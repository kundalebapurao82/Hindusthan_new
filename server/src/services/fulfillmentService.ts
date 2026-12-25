import crypto from 'node:crypto';
import { OrderStatus, Prisma, Role, TaxType } from '@prisma/client';
import { prisma } from '../lib/prisma';
import {
  emitAuditCreated,
  emitInventoryUpdated,
  emitOrderUpdated,
  emitPendingUpdated,
} from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { amountToIndianWords } from '../utils/indianWords';
import {
  createOrderSchema,
  dispatchOrderSchema,
  moveOrderToPendingSchema,
} from '../validators/fulfillmentSchemas';
import {
  billDraftSchema,
  billFinalizeSchema,
  type BillDraft,
} from '../validators/billingSchemas';
import {
  assertCanEditCustomer,
  buildDefaultDraft,
  evaluateBillDraft,
  loadBillContext,
  readGstSlab,
  workspaceFromContext,
  type BillContext,
} from './billingService';
import { summariesMatch } from './billingCalc';
import { computeSellingRate, resolveBillingRate, round2 } from './pricingService';
import { generateNextReceiptNo } from './paymentService';

type BillFinalizeInput = ReturnType<typeof billFinalizeSchema.parse>;
import {
  markNotificationsSeenByContext,
  notifyOrderBilled,
  notifyOrderCreated,
  notifyOrderDispatched,
} from './notificationService';

function generateOrderNumber(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${y}${m}${d}-${rand}`;
}

export async function createWholesalerOrder(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = createOrderSchema.parse(rawBody);

  const mergedPacks = new Map<string, number>();
  for (const item of parsed.items) {
    mergedPacks.set(
      item.variant_id,
      (mergedPacks.get(item.variant_id) ?? 0) + item.ordered_packs
    );
  }
  const variantIds = Array.from(mergedPacks.keys());

  const [party, variants] = await Promise.all([
    prisma.party.findFirst({
      where: { id: parsed.party_id, tenant_id: tenantId },
    }),
    prisma.productVariant.findMany({
      where: { id: { in: variantIds }, is_active: true, tenant_id: tenantId },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            mrp: true,
            markdown_pct: true,
            rate: true,
            pieces_per_pack: true,
          },
        },
      },
    }),
  ]);

  if (!party) {
    throw new HttpError(404, 'Selected Party (Retailer) not found');
  }
  if (!party.is_active) {
    throw new HttpError(400, 'Selected Party is deactivated. Activate it before creating orders.');
  }

  if (variants.length !== variantIds.length) {
    throw new HttpError(400, 'One or more selected product variants do not exist or are inactive');
  }

  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const totalPacks = Array.from(mergedPacks.values()).reduce((sum, p) => sum + p, 0);

  const sendAllToPending = Boolean(parsed.send_all_to_pending);

  const res = await prisma.$transaction(async (tx) => {
    const orderNumber = generateOrderNumber();

    const createdOrder = await tx.order.create({
      data: {
        tenant_id: tenantId,
        order_number: orderNumber,
        party_id: party.id,
        order_type: parsed.order_type,
        status: sendAllToPending ? OrderStatus.PENDING : OrderStatus.TO_BILL,
        processed_by: actorId,
        items: {
          create: variantIds.map((vid) => {
            const v = variantMap.get(vid)!;
            const packs = mergedPacks.get(vid)!;
            const pcsPerPack = v.product.pieces_per_pack;
            const mrp = v.product.mrp === null ? null : Number(v.product.mrp);
            const mdPct = Number(v.product.markdown_pct ?? 0);
            // Optional pricing: stored rate, else MRP less mark down; 0 until a rate is typed on the bill
            const rate =
              resolveBillingRate({ rate: v.product.rate, mrp, markdown_pct: v.product.markdown_pct }) ?? 0;
            const totalPcs = packs * pcsPerPack;
            return {
              tenant_id: tenantId,
              variant_id: vid,
              ordered_packs: packs,
              billed_packs: sendAllToPending ? 0 : packs,
              pieces_per_pack: pcsPerPack,
              total_pcs: totalPcs,
              mrp_snapshot: mrp === null ? null : new Prisma.Decimal(mrp.toFixed(2)),
              markdown_pct: mdPct,
              computed_rate: new Prisma.Decimal(rate.toFixed(2)),
              line_amount: new Prisma.Decimal(round2(totalPcs * rate).toFixed(2)),
            };
          }),
        },
      },
      include: {
        items: true,
      },
    });

    if (sendAllToPending) {
      await tx.pendingOrderItem.createMany({
        data: variantIds.map((vid) => ({
          tenant_id: tenantId,
          order_id: createdOrder.id,
          party_id: party.id,
          variant_id: vid,
          unfulfilled_packs: mergedPacks.get(vid)!,
        })),
      });
    }

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: sendAllToPending ? 'MOVE_ORDER_TO_PENDING' : 'CREATE_ORDER',
        entity_type: 'ORDER',
        entity_id: createdOrder.id,
        details_json: sendAllToPending
          ? {
              order_number: createdOrder.order_number,
              party_firm_name: party.firm_name,
              item_count: createdOrder.items.length,
              total_pending_packs: totalPacks,
              created_directly_as_pending: true,
            }
          : {
              order_number: createdOrder.order_number,
              party_firm_name: party.firm_name,
              items_count: createdOrder.items.length,
              total_packs: totalPacks,
            },
      },
    });

    return { order: createdOrder, logEntry };
  });

  emitOrderUpdated(tenantId, {
    order_id: res.order.id,
    order_number: res.order.order_number,
    party_id: party.id,
    status: res.order.status,
    order_type: res.order.order_type,
  });
  if (sendAllToPending) {
    emitPendingUpdated(tenantId);
  }
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: sendAllToPending ? 'MOVE_ORDER_TO_PENDING' : 'CREATE_ORDER',
    entity_type: 'ORDER',
    entity_id: res.order.id,
    details_json: res.logEntry.details_json,
    timestamp: res.logEntry.timestamp.toISOString(),
  });
  if (!sendAllToPending) {
    void notifyOrderCreated({
      tenantId,
      orderId: res.order.id,
      orderNumber: res.order.order_number,
      partyId: party.id,
      firmName: party.firm_name,
      totalPacks,
      actorId,
    }).catch((err) => {
      console.error('Failed to send order-created notifications:', err);
    });
  }

  return {
    id: res.order.id,
    order_number: res.order.order_number,
    party_id: party.id,
    status: res.order.status,
    order_type: res.order.order_type,
    total_items: res.order.items.length,
    total_packs: totalPacks,
    pending_count: sendAllToPending ? res.order.items.length : 0,
    created_at: res.order.created_at,
  };
}

export async function listFulfillmentOrders(tenantId: string, statusFilter?: string, search?: string) {
  const validStatus =
    statusFilter && statusFilter in OrderStatus
      ? (statusFilter as OrderStatus)
      : undefined;
  const q = search?.trim();

  const orders = await prisma.order.findMany({
    where: {
      tenant_id: tenantId,
      ...(validStatus ? { status: validStatus } : {}),
      ...(q
        ? {
            OR: [
              { order_number: { contains: q, mode: 'insensitive' } },
              {
                party: {
                  OR: [
                    { firm_name: { contains: q, mode: 'insensitive' } },
                    { owner_name: { contains: q, mode: 'insensitive' } },
                    { gstin: { contains: q, mode: 'insensitive' } },
                  ],
                },
              },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      order_number: true,
      order_type: true,
      status: true,
      created_at: true,
      billed_at: true,
      dispatched_at: true,
      party: {
        select: {
          id: true,
          firm_name: true,
          owner_name: true,
          state: true,
          gstin: true,
        },
      },
      items: {
        select: {
          ordered_packs: true,
          billed_packs: true,
        },
      },
      sales_invoice: {
        select: {
          id: true,
          invoice_no: true,
          grand_total: true,
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });

  return orders.map((order) => ({
    id: order.id,
    order_number: order.order_number,
    order_type: order.order_type,
    status: order.status,
    created_at: order.created_at,
    billed_at: order.billed_at,
    dispatched_at: order.dispatched_at,
    party: {
      id: order.party.id,
      firm_name: order.party.firm_name,
      owner_name: order.party.owner_name,
      state: order.party.state,
      gstin: order.party.gstin,
    },
    total_items: order.items.length,
    total_packs: order.items.reduce(
      (sum, it) =>
        sum +
        (order.status === OrderStatus.TO_BILL || order.status === OrderStatus.PENDING
          ? it.ordered_packs
          : it.billed_packs),
      0
    ),
    sales_invoice: order.sales_invoice
      ? {
          id: order.sales_invoice.id,
          invoice_no: order.sales_invoice.invoice_no,
          grand_total: Number(order.sales_invoice.grand_total),
        }
      : null,
  }));
}

export async function getOrderDetailById(
  tenantId: string,
  orderId: string,
  requester: { id: string },
  options: { includeWorkspace?: boolean } = {}
) {
  const [order, shopSettingsRow] = await Promise.all([
    prisma.order.findFirst({
      where: { id: orderId, tenant_id: tenantId },
      select: {
        id: true,
        order_number: true,
        party_id: true,
        order_type: true,
        status: true,
        shipping_date: true,
        no_of_parcels: true,
        transport_name: true,
        bill_draft_json: true,
        created_at: true,
        billed_at: true,
        dispatched_at: true,
        party: {
          select: {
            id: true,
            firm_name: true,
            owner_name: true,
            gstin: true,
            mobile: true,
            email: true,
            bill_address: true,
            ship_address: true,
            state: true,
            shop_id_opt: true,
          },
        },
        processor: {
          select: {
            id: true,
            username: true,
            worker_profile: {
              select: {
                full_name: true,
              },
            },
          },
        },
        items: {
          select: {
            id: true,
            variant_id: true,
            ordered_packs: true,
            billed_packs: true,
            pieces_per_pack: true,
            total_pcs: true,
            mrp_snapshot: true,
            markdown_pct: true,
            computed_rate: true,
            discount_pct: true,
            line_amount: true,
            variant: {
              select: {
                id: true,
                color: true,
                size: true,
                stock_packs: true,
                is_active: true,
                product: {
                  select: {
                    id: true,
                    category_id: true,
                    name: true,
                    hsn_code: true,
                    pieces_per_pack: true,
                    mrp: true,
                    markdown_pct: true,
                    rate: true,
                    rate_is_manual: true,
                    gst_pct: true,
                    image_urls: true,
                    company: {
                      select: {
                        id: true,
                        name: true,
                      },
                    },
                  },
                },
              },
            },
          },
          orderBy: { created_at: 'asc' },
        },
        pending_items: {
          where: { unfulfilled_packs: { gt: 0 } },
          select: { id: true, variant_id: true, unfulfilled_packs: true },
        },
        sales_invoice: {
          select: {
            id: true,
            invoice_no: true,
            tax_type: true,
            subtotal: true,
            cgst_amount: true,
            sgst_amount: true,
            igst_amount: true,
            amount_with_gst: true,
            discount_pct: true,
            discount_amount: true,
            round_off: true,
            grand_total: true,
            snapshot_json: true,
            created_at: true,
          },
        },
      },
    }),
    typeof prisma.shopSettings?.findUnique === 'function'
      ? prisma.shopSettings.findUnique({
          where: { tenant_id: tenantId },
          select: {
            state: true,
            terms_of_payment: true,
            gst_slab_threshold: true,
            gst_rate_low: true,
            gst_rate_high: true,
          },
        })
      : Promise.resolve(null),
  ]);

  if (!order) {
    throw new HttpError(404, 'Order not found');
  }

  void markNotificationsSeenByContext(tenantId, requester.id, {
    orderId: order.id,
  }).catch((err) => {
    console.error('Failed to mark order notifications seen:', err);
  });

  const pendingByVariant = new Map<string, number>();
  for (const p of order.pending_items) {
    pendingByVariant.set(
      p.variant_id,
      (pendingByVariant.get(p.variant_id) ?? 0) + p.unfulfilled_packs
    );
  }

  const isToBill = order.status === OrderStatus.TO_BILL;

  let billWorkspace: ReturnType<typeof workspaceFromContext> | undefined;
  if (options.includeWorkspace && isToBill) {
    const rawDraft = (order as { bill_draft_json?: unknown }).bill_draft_json;
    const savedDraftParse = rawDraft ? billDraftSchema.safeParse(rawDraft) : null;
    const savedDraft = savedDraftParse?.success ? savedDraftParse.data : null;

    const inOrder = new Set(order.items.map((it) => it.variant_id));
    const extraIds = [
      ...new Set(savedDraft?.lines.map((l) => l.variant_id) ?? []),
    ].filter((id) => !inOrder.has(id));
    const extraVariants =
      extraIds.length > 0
        ? await prisma.productVariant.findMany({
            where: { id: { in: extraIds }, tenant_id: tenantId },
            include: { product: { include: { company: true } } },
          })
        : [];

    const s = (shopSettingsRow ?? {}) as Record<string, unknown>;
    const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const ctx: BillContext = {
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
        shop_name: order.party.firm_name,
        owner_name: order.party.owner_name,
        gstin: order.party.gstin ?? '',
        mobile: order.party.mobile,
        email: order.party.email ?? '',
        bill_address: order.party.bill_address,
        ship_address: order.party.ship_address,
        state: order.party.state,
        shop_id_opt: (order.party as { shop_id_opt?: string | null }).shop_id_opt ?? null,
      },
      items: [
        ...order.items.map((it) => {
          const p = it.variant.product;
          const mrp = toNum(p.mrp);
          const md = p.markdown_pct === null || p.markdown_pct === undefined ? null : Number(p.markdown_pct);
          return {
            variant_id: it.variant.id,
            product_id: p.id,
            category_id: (p as { category_id?: string | null }).category_id ?? null,
            product_name: p.company.name,
            item_style: p.name,
            hsn_code: p.hsn_code,
            color: it.variant.color,
            size_label: it.variant.size,
            image_urls: p.image_urls ?? [],
            pieces_per_pack: it.pieces_per_pack > 0 ? it.pieces_per_pack : p.pieces_per_pack,
            ordered_packs: it.ordered_packs,
            billed_packs: it.billed_packs > 0 ? it.billed_packs : it.ordered_packs,
            available_packs: Number(it.variant.stock_packs ?? 0),
            in_order: true,
            is_active: (it.variant as { is_active?: boolean }).is_active ?? true,
            mrp,
            markdown_pct: md,
            default_rate: resolveBillingRate({ rate: p.rate, mrp, markdown_pct: md }),
            rate_is_manual: Boolean((p as { rate_is_manual?: boolean }).rate_is_manual),
            gst_override: toNum((p as { gst_pct?: unknown }).gst_pct),
          };
        }),
        ...extraVariants.map((v) => {
          const p = v.product;
          const mrp = toNum(p.mrp);
          const md = p.markdown_pct === null || p.markdown_pct === undefined ? null : Number(p.markdown_pct);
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
            pieces_per_pack: p.pieces_per_pack,
            ordered_packs: 0,
            billed_packs: 0,
            available_packs: Number(v.stock_packs ?? 0),
            in_order: false,
            is_active: v.is_active,
            mrp,
            markdown_pct: md,
            default_rate: resolveBillingRate({ rate: p.rate, mrp, markdown_pct: md }),
            rate_is_manual: Boolean(p.rate_is_manual),
            gst_override: toNum(p.gst_pct),
          };
        }),
      ],
      saved_draft: savedDraft,
    };
    billWorkspace = workspaceFromContext(ctx);
  }

  return {
    id: order.id,
    order_number: order.order_number,
    order_type: order.order_type,
    status: order.status,
    shipping_date: order.shipping_date,
    no_of_parcels: order.no_of_parcels,
    transport_name: order.transport_name,
    processed_by_name:
      order.processor?.worker_profile?.full_name ?? order.processor?.username ?? null,
    shop_state: shopSettingsRow?.state ?? null,
    created_at: order.created_at,
    billed_at: order.billed_at,
    dispatched_at: order.dispatched_at,
    party: order.party,
    items: order.items.map((item) => {
      const defaultPcsPerPack = item.variant.product.pieces_per_pack;
      const piecesPerPack = item.pieces_per_pack > 0 ? item.pieces_per_pack : defaultPcsPerPack;
      const orderedPacks = item.ordered_packs;
      const billedPacks = isToBill
        ? item.billed_packs > 0
          ? item.billed_packs
          : orderedPacks
        : item.billed_packs;
      const totalPcs =
        item.total_pcs > 0 || !isToBill ? item.total_pcs : billedPacks * piecesPerPack;

      const available = Number(item.variant.stock_packs ?? 0);
      const rawMrp = isToBill ? item.variant.product.mrp : item.mrp_snapshot;
      const mrp = rawMrp === null || rawMrp === undefined ? null : Number(rawMrp);
      const markdownPct = isToBill
        ? Number(item.variant.product.markdown_pct ?? 0)
        : Number(item.markdown_pct ?? 0);
      const sellingRate = isToBill
        ? (resolveBillingRate({
            rate: item.variant.product.rate,
            mrp,
            markdown_pct: item.variant.product.markdown_pct,
          }) ?? 0)
        : computeSellingRate(mrp ?? 0, markdownPct);
      const savedRate = item.computed_rate !== null ? Number(item.computed_rate) : null;
      const ratePerPiece = isToBill ? sellingRate : (savedRate ?? sellingRate);
      const lineAmount = isToBill
        ? round2(totalPcs * ratePerPiece)
        : item.line_amount !== null && item.line_amount !== undefined
          ? Number(item.line_amount)
          : round2(totalPcs * ratePerPiece);

      const pendingPacks = isToBill
        ? Math.max(0, orderedPacks - billedPacks)
        : (pendingByVariant.get(item.variant_id) ?? Math.max(0, orderedPacks - billedPacks));

      return {
        id: item.id,
        variant_id: item.variant_id,
        company_name: item.variant.product.company.name,
        productName: item.variant.product.name,
        product_name: item.variant.product.name,
        item_style: item.variant.product.name,
        hsn_code: item.variant.product.hsn_code,
        piecesPerPack,
        pieces_per_pack: piecesPerPack,
        imageUrls: item.variant.product.image_urls ?? [],
        image_urls: item.variant.product.image_urls ?? [],
        color: item.variant.color,
        size: item.variant.size,
        size_label: item.variant.size,
        orderedPacks,
        ordered_packs: orderedPacks,
        billedPacks,
        billed_packs: billedPacks,
        pendingPacks,
        pending_packs: pendingPacks,
        totalPcs,
        total_pcs: totalPcs,
        availableStock: available,
        available_packs: available,
        mrp,
        mrp_snapshot: mrp,
        markdown_pct: markdownPct,
        sellingRate,
        ratePerPiece,
        rate_per_pc: ratePerPiece,
        computed_rate: savedRate,
        discount_pct: item.discount_pct !== null ? Number(item.discount_pct) : null,
        lineAmount,
        line_amount: lineAmount,
      };
    }),
    pending_count: order.pending_items.length,
    ...(billWorkspace ? { bill_workspace: billWorkspace } : {}),
    sales_invoice: order.sales_invoice
      ? {
          id: order.sales_invoice.id,
          invoice_no: order.sales_invoice.invoice_no,
          tax_type: order.sales_invoice.tax_type,
          subtotal: Number(order.sales_invoice.subtotal),
          cgst_amount: Number(order.sales_invoice.cgst_amount),
          sgst_amount: Number(order.sales_invoice.sgst_amount),
          igst_amount: Number(order.sales_invoice.igst_amount),
          amount_with_gst: Number(order.sales_invoice.amount_with_gst),
          discount_pct: Number(order.sales_invoice.discount_pct),
          discount_amount: Number(order.sales_invoice.discount_amount),
          round_off: Number(order.sales_invoice.round_off),
          grand_total: Number(order.sales_invoice.grand_total),
          created_at: order.sales_invoice.created_at,
          // Totals box shown in the order view (same rules as the PDF)
          snapshot: order.sales_invoice.snapshot_json ?? null,
        }
      : null,
  };
}

export async function billOrderAtomically(
  tenantId: string,
  orderId: string,
  actorId: string,
  rawBody?: unknown,
  actorRole: Role = Role.ADMIN
) {
  const parsedOpts = billFinalizeSchema.parse(rawBody ?? {});
  if (parsedOpts.draft && !parsedOpts.confirmed_summary) {
    throw new HttpError(400, 'Review the billing summary before finalizing the bill', {
      code: 'SUMMARY_REQUIRED',
    });
  }

  return prisma.$transaction(
    async (tx) => {
      // 1. Lock the order row (prevents duplicate bills for the same order)
      const lockedOrders = await tx.$queryRaw<
        Array<{
          id: string;
          status: OrderStatus;
          party_id: string;
          order_number: string;
          no_of_parcels?: number | null;
          transport_name?: string | null;
          bill_draft_json?: unknown;
        }>
      >(
        Prisma.sql`SELECT id, status, party_id, order_number, no_of_parcels, transport_name, bill_draft_json FROM "orders" WHERE id = ${orderId} AND tenant_id = ${tenantId} FOR UPDATE`
      );
      const lockedOrder = lockedOrders[0];
      if (!lockedOrder) {
        throw new HttpError(404, 'Order not found');
      }
      if (lockedOrder.status !== OrderStatus.TO_BILL) {
        throw new HttpError(
          409,
          `Order ${lockedOrder.order_number} cannot be billed because it is already ${lockedOrder.status}`
        );
      }
      const [existingInvoice, orderItemVariantRows] = await Promise.all([
        tx.salesInvoice.findFirst({
          where: { order_id: orderId, tenant_id: tenantId },
          select: { id: true },
        }),
        tx.orderItem.findMany({
          where: { order_id: orderId, tenant_id: tenantId },
          select: { variant_id: true },
        }),
      ]);
      if (existingInvoice) {
        throw new HttpError(409, `Order ${lockedOrder.order_number} already has a tax invoice`);
      }

      // 2. Lock every product variant on the bill in sorted order (no deadlocks, no overselling)
      const requestedVariantIds = parsedOpts.draft
        ? parsedOpts.draft.lines.map((l) => l.variant_id)
        : (parsedOpts.items ?? []).map((i) => i.variant_id);
      const orderVariantIds = orderItemVariantRows.map((r) => r.variant_id);
      const lockIds = [...new Set([...requestedVariantIds, ...orderVariantIds])].sort();
      if (lockIds.length > 0) {
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM "product_variants" WHERE tenant_id = ${tenantId} AND id IN (${Prisma.join(lockIds)}) ORDER BY id FOR UPDATE`
        );
      }

      // 3. Lock shop_settings (for invoice_seq) and load the bill context (with live stock) in parallel
      const [settingsRows, partialCtx] = await Promise.all([
        tx.$queryRaw<
          Array<{
            id: string;
            firm_name: string;
            logo_url: string | null;
            address: string;
            state: string;
            gstin: string;
            email: string | null;
            mobile: string | null;
            payment_qr_url: string | null;
            invoice_seq: number;
            invoice_fy: string;
            terms_of_payment: string;
            gst_slab_threshold?: unknown;
            gst_rate_low?: unknown;
            gst_rate_high?: unknown;
          }>
        >(Prisma.sql`SELECT * FROM "shop_settings" WHERE tenant_id = ${tenantId} FOR UPDATE`),
        loadBillContext(tenantId, tx, orderId, requestedVariantIds, {
          order: {
            id: lockedOrder.id,
            order_number: lockedOrder.order_number,
            status: lockedOrder.status,
            party_id: lockedOrder.party_id,
            no_of_parcels: lockedOrder.no_of_parcels ?? null,
            transport_name: lockedOrder.transport_name ?? null,
            bill_draft_json: lockedOrder.bill_draft_json ?? null,
          },
          settings: null,
        }),
      ]);
      const settings = settingsRows[0];
      if (!settings) {
        throw new HttpError(500, 'Shop settings not configured');
      }
      const settingsRecord = settings as unknown as Record<string, unknown>;
      const ctx: BillContext = {
        ...partialCtx,
        seller_state: String(settingsRecord.state ?? 'Maharashtra'),
        gst_slab: readGstSlab(settingsRecord),
        terms_of_payment: String(settingsRecord.terms_of_payment ?? 'Immediate / UPI'),
      };
      const draft = parsedOpts.draft ?? legacyDraftFrom(ctx, parsedOpts);

      // 4. Backend recalculates independently; the client preview is never trusted
      const evaluation = evaluateBillDraft(ctx, draft);
      await assertCanEditCustomer(tenantId, actorRole, evaluation);
      if (!evaluation.is_valid) {
        const stockError = evaluation.errors.find((e) => e.startsWith('Insufficient stock'));
        throw new HttpError(stockError ? 409 : 400, stockError ?? evaluation.errors[0] ?? 'Bill is not valid', {
          code: 'BILL_INVALID',
          details: { errors: evaluation.errors },
        });
      }
      const summary = evaluation.calc.summary;
      if (parsedOpts.confirmed_summary && !summariesMatch(parsedOpts.confirmed_summary, summary)) {
        throw new HttpError(
          409,
          'Bill totals changed since the summary was reviewed. Please review the summary again.',
          { code: 'SUMMARY_MISMATCH', details: { summary } }
        );
      }

      // 5. Prepare all batched writes (O(1) DB round-trips regardless of line count)
      const calcLineByKey = new Map(evaluation.calc.lines.map((l) => [l.key, l]));
      const dec = (v: number) => new Prisma.Decimal(v.toFixed(2));

      const stockDeductions: Array<{ variant_id: string; packs: number }> = [];
      const pendingRows: Array<{
        tenant_id: string;
        order_id: string;
        party_id: string;
        variant_id: string;
        unfulfilled_packs: number;
      }> = [];
      let totalDeductedPacks = 0;

      for (const line of evaluation.all_lines) {
        if (line.packs > 0) {
          stockDeductions.push({ variant_id: line.variant_id, packs: line.packs });
          totalDeductedPacks += line.packs;
        }
        const shortfall = Math.max(0, line.line_ordered_packs - line.packs);
        if (shortfall > 0) {
          pendingRows.push({
            tenant_id: tenantId,
            order_id: orderId,
            party_id: lockedOrder.party_id,
            variant_id: line.variant_id,
            unfulfilled_packs: shortfall,
          });
        }
      }
      const pendingCreated = pendingRows.map((p) => ({
        variant_id: p.variant_id,
        unfulfilled_packs: p.unfulfilled_packs,
      }));

      const orderItemRows = evaluation.all_lines.map((line) => {
        const c = calcLineByKey.get(line.variant_id);
        return {
          id: crypto.randomUUID(),
          tenant_id: tenantId,
          order_id: orderId,
          variant_id: line.variant_id,
          ordered_packs: line.line_ordered_packs,
          billed_packs: line.packs,
          pieces_per_pack: line.line_pieces_per_pack,
          total_pcs: line.qty_pcs,
          mrp_snapshot: line.bill_mrp === null ? null : dec(line.bill_mrp),
          markdown_pct: line.bill_markdown_pct ?? 0,
          computed_rate: dec(line.rate),
          discount_pct: line.discount_type === 'PERCENT' ? dec(line.discount_value) : null,
          // line amount = after item discount, before bill-level discounts (shown separately)
          line_amount: dec(c ? c.net_amount : 0),
        };
      });
      const orderItemIdByVariant = new Map(orderItemRows.map((r) => [r.variant_id, r.id]));

      const billedAt = new Date();
      const invoiceNo = `${settings.invoice_seq}/${settings.invoice_fy}`;
      const noOfParcels = evaluation.draft.no_of_parcels ?? null;
      const transportName = evaluation.draft.transport_name ?? null;

      const taxType = evaluation.calc.tax_type === 'IGST' ? TaxType.IGST : TaxType.CGST_SGST;
      const isIntra = taxType === TaxType.CGST_SGST;

      // HSN-wise summary (taxable value per HSN + rate)
      const hsnMap = new Map<
        string,
        {
          hsn_code: string;
          taxable_value: number;
          cgst_pct: number;
          cgst_amount: number;
          sgst_pct: number;
          sgst_amount: number;
          igst_pct: number;
          igst_amount: number;
          total_tax: number;
        }
      >();
      const billedLines = evaluation.lines.map((line) => {
        const c = calcLineByKey.get(line.variant_id)!;
        const row = {
          order_item_id: orderItemIdByVariant.get(line.variant_id)!,
          product_id: line.product_id,
          product_name: line.product_name,
          item_style: line.item_style,
          hsn_code: line.hsn,
          color: line.color,
          size_label: line.size_label,
          pieces_per_pack: line.line_pieces_per_pack,
          packs: line.packs,
          qty_pcs: line.qty_pcs,
          mrp: line.bill_mrp,
          markdown_pct: line.bill_markdown_pct ?? 0,
          rate: line.rate,
          gross_amount: c.gross_amount,
          item_discount_type: line.discount_type,
          item_discount_value: line.discount_value,
          item_discount_amount: c.item_discount_amount,
          bill_discount_amount: c.bill_discount_amount,
          discount_pct: line.discount_type === 'PERCENT' ? line.discount_value : 0,
          taxable_amount: c.taxable_amount,
          gst_pct: line.gst_pct,
          cgst_pct: isIntra ? line.gst_pct / 2 : 0,
          sgst_pct: isIntra ? line.gst_pct / 2 : 0,
          igst_pct: isIntra ? 0 : line.gst_pct,
          cgst_amount: c.cgst_amount,
          sgst_amount: c.sgst_amount,
          igst_amount: c.igst_amount,
          total_tax: round2(c.cgst_amount + c.sgst_amount + c.igst_amount),
          line_total: c.line_total,
        };
        const key = `${row.hsn_code}::${row.gst_pct}`;
        const existing = hsnMap.get(key) ?? {
          hsn_code: row.hsn_code,
          taxable_value: 0,
          cgst_pct: row.cgst_pct,
          cgst_amount: 0,
          sgst_pct: row.sgst_pct,
          sgst_amount: 0,
          igst_pct: row.igst_pct,
          igst_amount: 0,
          total_tax: 0,
        };
        existing.taxable_value = round2(existing.taxable_value + row.taxable_amount);
        existing.cgst_amount = round2(existing.cgst_amount + row.cgst_amount);
        existing.sgst_amount = round2(existing.sgst_amount + row.sgst_amount);
        existing.igst_amount = round2(existing.igst_amount + row.igst_amount);
        existing.total_tax = round2(existing.total_tax + row.total_tax);
        hsnMap.set(key, existing);
        return row;
      });

      const payment = evaluation.draft.payment;
      const amountReceived = Math.min(
        round2(Number(payment?.amount_received ?? 0)),
        summary.grand_total
      );

      const snapshotJson = {
        calc_version: 2,
        invoice_no: invoiceNo,
        invoice_date: billedAt.toISOString(),
        order_id: orderId,
        order_number: lockedOrder.order_number,
        no_of_parcels: noOfParcels,
        transport_name: transportName,
        terms_of_payment: evaluation.draft.terms_of_payment ?? settings.terms_of_payment,
        place_of_supply: evaluation.place_of_supply,
        place_of_supply_state: evaluation.place_of_supply_state,
        seller: {
          firm_name: settings.firm_name,
          address: settings.address,
          state: settings.state,
          gstin: settings.gstin,
          email: settings.email,
          mobile: settings.mobile,
          logo_url: settings.logo_url,
          payment_qr_url: settings.payment_qr_url,
        },
        buyer: evaluation.buyer,
        tax_type: taxType,
        lines: billedLines,
        hsn_summary: Array.from(hsnMap.values()),
        tax_slabs: evaluation.calc.tax_slabs,
        discounts: evaluation.calc.discounts,
        charges: evaluation.calc.charges,
        payment: payment
          ? { amount_received: amountReceived, mode: payment.mode, reference: payment.reference ?? null }
          : null,
        totals: {
          total_products: summary.total_products,
          total_packs: billedLines.reduce((sum, l) => sum + l.packs, 0),
          total_pcs: summary.total_quantity,
          gross_subtotal: summary.gross_subtotal,
          item_discount_total: summary.item_discount_total,
          bill_discount_total: summary.bill_discount_total,
          total_discount: summary.total_discount,
          charges_total: summary.charges_total,
          subtotal_taxable: summary.taxable_amount,
          taxable_amount: summary.taxable_amount,
          total_cgst: summary.cgst_amount,
          total_sgst: summary.sgst_amount,
          total_igst: summary.igst_amount,
          total_tax: summary.total_tax,
          amount_with_gst: summary.amount_before_round_off,
          discount_pct: 0,
          discount_amount: 0,
          round_off: summary.round_off,
          grand_total: summary.grand_total,
          tax_in_words: amountToIndianWords(summary.total_tax),
          grand_total_in_words: amountToIndianWords(summary.grand_total),
        },
      };

      // 6. Phase 1 writes: clear old lines, deduct all variant stock in 1 query, update order & seq, create invoice
      const stockVariantIds = stockDeductions.map((d) => d.variant_id);
      const stockQuantities = stockDeductions.map((d) => d.packs);
      const [, , , updatedOrder, , createdInvoice] = await Promise.all([
        tx.pendingOrderItem.deleteMany({ where: { order_id: orderId, tenant_id: tenantId } }),
        tx.orderItem.deleteMany({ where: { order_id: orderId, tenant_id: tenantId } }),
        stockDeductions.length > 0
          ? tx.$executeRaw(
              Prisma.sql`UPDATE "product_variants" AS pv
                         SET "stock_packs" = pv."stock_packs" - v.qty,
                             "updated_at" = NOW()
                         FROM (
                           SELECT * FROM UNNEST(${stockVariantIds}::text[], ${stockQuantities}::int4[]) AS t(id, qty)
                         ) AS v
                         WHERE pv."id" = v.id AND pv."tenant_id" = ${tenantId}`
            )
          : Promise.resolve(0),
        tx.order.update({
          where: { id: orderId },
          data: {
            status: OrderStatus.BILLED,
            billed_at: billedAt,
            processed_by: actorId,
            bill_draft_json: Prisma.DbNull,
            no_of_parcels: noOfParcels,
            transport_name: transportName,
          },
        }),
        tx.shopSettings.update({
          where: { tenant_id: tenantId },
          data: { invoice_seq: { increment: 1 } },
        }),
        tx.salesInvoice.create({
          data: {
            tenant_id: tenantId,
            invoice_no: invoiceNo,
            order_id: orderId,
            snapshot_json: snapshotJson as unknown as Prisma.InputJsonValue,
            tax_type: taxType,
            calc_version: 2,
            place_of_supply: evaluation.place_of_supply_state,
            subtotal: dec(summary.taxable_amount),
            gross_amount: dec(summary.gross_subtotal),
            item_discount_total: dec(summary.item_discount_total),
            bill_discount_total: dec(summary.bill_discount_total),
            total_discount: dec(summary.total_discount),
            charges_total: dec(summary.charges_total),
            taxable_amount: dec(summary.taxable_amount),
            cgst_amount: dec(summary.cgst_amount),
            sgst_amount: dec(summary.sgst_amount),
            igst_amount: dec(summary.igst_amount),
            amount_with_gst: dec(summary.amount_before_round_off),
            discount_pct: dec(0),
            discount_amount: dec(summary.total_discount),
            round_off: dec(summary.round_off),
            grand_total: dec(summary.grand_total),
            discounts_json: evaluation.calc.discounts as unknown as Prisma.InputJsonValue,
            charges_json: evaluation.calc.charges as unknown as Prisma.InputJsonValue,
            created_by: actorId,
          },
        }),
      ]);

      const salesInvoice = {
        id: createdInvoice.id,
        invoice_no: createdInvoice.invoice_no,
        tax_type: createdInvoice.tax_type,
        subtotal: summary.taxable_amount,
        gross_amount: summary.gross_subtotal,
        total_discount: summary.total_discount,
        taxable_amount: summary.taxable_amount,
        cgst_amount: summary.cgst_amount,
        sgst_amount: summary.sgst_amount,
        igst_amount: summary.igst_amount,
        amount_with_gst: summary.amount_before_round_off,
        discount_pct: 0,
        discount_amount: summary.total_discount,
        round_off: summary.round_off,
        grand_total: Number(createdInvoice.grand_total),
        place_of_supply: evaluation.place_of_supply,
        created_at: createdInvoice.created_at,
        no_of_parcels: noOfParcels,
        transport_name: transportName,
        snapshot: snapshotJson,
      };

      // 7. Phase 2 writes: batch-create order items, pending items, invoice items, payment & audit log
      const inlineReceiptNo =
        payment && amountReceived > 0 ? await generateNextReceiptNo(tx, tenantId) : null;

      const [, , , , logEntry] = await Promise.all([
        orderItemRows.length > 0
          ? tx.orderItem.createMany({ data: orderItemRows })
          : Promise.resolve({ count: 0 }),
        pendingRows.length > 0
          ? tx.pendingOrderItem.createMany({ data: pendingRows })
          : Promise.resolve({ count: 0 }),
        tx.salesInvoiceItem.createMany({
          data: evaluation.lines.map((line, idx) => {
            const b = billedLines[idx];
            return {
              tenant_id: tenantId,
              invoice_id: createdInvoice.id,
              order_item_id: b.order_item_id,
              product_id: line.product_id,
              category_id: line.category_id,
              variant_id: line.variant_id,
              product_name: line.product_name,
              item_style: line.item_style,
              hsn_code: line.hsn,
              color: line.color,
              size_label: line.size_label,
              pieces_per_pack: line.line_pieces_per_pack,
              packs: line.packs,
              qty_pcs: line.qty_pcs,
              mrp: line.bill_mrp === null ? null : dec(line.bill_mrp),
              rate: dec(line.rate),
              gross_amount: dec(b.gross_amount),
              item_discount_amount: dec(b.item_discount_amount),
              bill_discount_amount: dec(b.bill_discount_amount),
              taxable_amount: dec(b.taxable_amount),
              gst_pct: dec(line.gst_pct),
              cgst_amount: dec(b.cgst_amount),
              sgst_amount: dec(b.sgst_amount),
              igst_amount: dec(b.igst_amount),
              line_total: dec(b.line_total),
            };
          }),
        }),
        payment && amountReceived > 0
          ? tx.payment.create({
              data: {
                tenant_id: tenantId,
                receipt_no: inlineReceiptNo,
                invoice_id: createdInvoice.id,
                party_id: lockedOrder.party_id,
                amount: dec(amountReceived),
                unallocated_amount: dec(0),
                mode: payment.mode,
                reference: payment.reference ?? null,
                created_by: actorId,
                allocations: {
                  create: {
                    tenant_id: tenantId,
                    invoice_id: createdInvoice.id,
                    allocated_amount: dec(amountReceived),
                  },
                },
              },
            })
          : Promise.resolve(null),
        tx.activityLog.create({
          data: {
            tenant_id: tenantId,
            actor_id: actorId,
            action_type: 'BILL_ORDER',
            entity_type: 'ORDER',
            entity_id: orderId,
            details_json: {
              order_number: lockedOrder.order_number,
              party_firm_name: ctx.buyer.shop_name,
              invoice_no: salesInvoice.invoice_no,
              grand_total: salesInvoice.grand_total,
              total_discount: summary.total_discount,
              discounts: evaluation.calc.discounts as unknown as Prisma.InputJsonValue,
              tax_type: taxType,
              place_of_supply: evaluation.place_of_supply,
              customer_edited: evaluation.customer_edited,
              amount_received: amountReceived,
              billed_items_count: billedLines.length,
              deducted_packs: totalDeductedPacks,
              pending_shortfalls: pendingCreated.length,
            },
          },
        }),
      ]);

      return {
        order: {
          id: updatedOrder.id,
          order_number: updatedOrder.order_number,
          party_id: lockedOrder.party_id,
          firm_name: ctx.buyer.shop_name,
          status: updatedOrder.status,
          billed_at: updatedOrder.billed_at,
        },
        sales_invoice: salesInvoice,
        billed_lines_count: billedLines.length,
        deducted_packs: totalDeductedPacks,
        pending_items: pendingCreated,
        logEntry,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
  ).then((res) => {
    emitOrderUpdated(tenantId, {
      order_id: res.order.id,
      order_number: res.order.order_number,
      party_id: res.order.party_id,
      status: res.order.status,
    });
    if (res.deducted_packs > 0) {
      emitInventoryUpdated(tenantId);
    }
    if (res.pending_items.length > 0) {
      emitPendingUpdated(tenantId);
    }
    emitAuditCreated(tenantId, {
      id: res.logEntry.id,
      actor_id: actorId,
      action_type: 'BILL_ORDER',
      entity_type: 'ORDER',
      entity_id: orderId,
      details_json: res.logEntry.details_json,
      timestamp: new Date().toISOString(),
    });
    void Promise.all([
      markNotificationsSeenByContext(tenantId, actorId, {
        orderId: res.order.id,
        types: ['ORDER_CREATED'],
      }),
      notifyOrderBilled({
        tenantId,
        orderId: res.order.id,
        orderNumber: res.order.order_number,
        partyId: res.order.party_id,
        firmName: res.order.firm_name,
        invoiceNo: res.sales_invoice.invoice_no,
        grandTotal: res.sales_invoice.grand_total,
        actorId,
      }),
    ]).catch((err) => {
      console.error('Failed to update notifications after billing:', err);
    });
    return {
      order: {
        id: res.order.id,
        order_number: res.order.order_number,
        status: res.order.status,
        billed_at: res.order.billed_at,
      },
      sales_invoice: res.sales_invoice,
      billed_lines_count: res.billed_lines_count,
      pending_items: res.pending_items,
    };
  });
}

/**
 * Converts the earlier `{ discountPct, items }` payload into a bill draft so older screens and
 * scripts keep working. The discount now applies before GST, like every new bill.
 */
function legacyDraftFrom(ctx: BillContext, opts: BillFinalizeInput): BillDraft {
  const base = ctx.saved_draft ?? buildDefaultDraft(ctx);
  const lines = opts.items
    ? opts.items.map((it) => ({
        variant_id: it.variant_id,
        ordered_packs: it.ordered_packs ?? null,
        packs: it.billed_packs,
        pieces_per_pack: it.pieces_per_pack,
        qty_pcs: it.total_pcs,
        rate: it.rate_per_pc,
        mrp: it.mrp,
        markdown_pct: it.markdown_pct,
        discount_type: null,
        discount_value: null,
        gst_pct: null,
      }))
    : ctx.saved_draft
      ? base.lines
      : // No edits sent: bill the packs saved on the order. Never silently bill less than that;
        // if stock ran out meanwhile the stock check rejects the bill (409).
        ctx.items
          .filter((it) => it.in_order)
          .map((it) => ({
            variant_id: it.variant_id,
            ordered_packs: it.ordered_packs,
            packs: it.billed_packs,
            pieces_per_pack: it.pieces_per_pack,
            qty_pcs: it.billed_packs * it.pieces_per_pack,
            rate: it.default_rate ?? 0,
            mrp: it.mrp,
            markdown_pct: it.markdown_pct,
            discount_type: null,
            discount_value: null,
            gst_pct: null,
          }));
  return {
    ...base,
    lines,
    ...(opts.discountPct !== undefined
      ? {
          discounts:
            opts.discountPct > 0
              ? [{ name: 'Discount', type: 'PERCENT' as const, value: opts.discountPct }]
              : [],
        }
      : {}),
    ...(opts.no_of_parcels !== undefined ? { no_of_parcels: opts.no_of_parcels } : {}),
    ...(opts.transport_name !== undefined ? { transport_name: opts.transport_name } : {}),
  };
}

/**
 * Moves an all-out-of-stock (0 billed items) TO_BILL order directly to Master Pending.
 * Strict accounting guarantee:
 *  - Creates NO SalesInvoice
 *  - Does NOT deduct stock
 *  - Does NOT increment ShopSettings.invoice_seq
 */
export async function moveOrderToPendingAtomically(
  tenantId: string,
  orderId: string,
  actorId: string,
  rawBody?: unknown
) {
  const parsedBody = moveOrderToPendingSchema.parse(rawBody ?? {});

  const result = await prisma.$transaction(async (tx) => {
    const lockedOrders = await tx.$queryRaw<
      Array<{ id: string; status: OrderStatus; party_id: string; order_number: string }>
    >(
      Prisma.sql`SELECT id, status, party_id, order_number FROM "orders" WHERE id = ${orderId} AND tenant_id = ${tenantId} FOR UPDATE`
    );
    const lockedOrder = lockedOrders[0];
    if (!lockedOrder) {
      throw new HttpError(404, 'Order not found');
    }
    if (lockedOrder.status !== OrderStatus.TO_BILL) {
      throw new HttpError(
        400,
        `Only TO_BILL orders can be moved to pending (current status: ${lockedOrder.status})`
      );
    }

    const existingItems = await tx.orderItem.findMany({
      where: { order_id: orderId, tenant_id: tenantId },
    });

    // Resolve final pending lines: optional override from billing modal, else existing order items
    const resolvedByVariant = new Map<string, number>();
    if (parsedBody?.lines && parsedBody.lines.length > 0) {
      for (const line of parsedBody.lines) {
        const packs = Math.max(0, Math.floor(line.ordered_packs));
        if (packs > 0) {
          resolvedByVariant.set(line.variant_id, (resolvedByVariant.get(line.variant_id) ?? 0) + packs);
        }
      }
      // Verify any extra variants belong to this tenant
      const existingVariantIds = new Set(existingItems.map((i) => i.variant_id));
      const extraVariantIds = [...resolvedByVariant.keys()].filter(
        (vid) => !existingVariantIds.has(vid)
      );
      if (extraVariantIds.length > 0) {
        const validExtras = await tx.productVariant.findMany({
          where: { id: { in: extraVariantIds }, tenant_id: tenantId },
          include: { product: { select: { pieces_per_pack: true, mrp: true, markdown_pct: true, rate: true } } },
        });
        if (validExtras.length !== extraVariantIds.length) {
          throw new HttpError(400, 'One or more selected variants were not found');
        }
        await tx.orderItem.createMany({
          data: validExtras.map((v) => {
            const packs = resolvedByVariant.get(v.id)!;
            const pcsPerPack = v.product.pieces_per_pack;
            const mrp = v.product.mrp === null ? null : Number(v.product.mrp);
            const mdPct = Number(v.product.markdown_pct ?? 0);
            const rate =
              resolveBillingRate({ rate: v.product.rate, mrp, markdown_pct: v.product.markdown_pct }) ?? 0;
            const totalPcs = packs * pcsPerPack;
            return {
              tenant_id: tenantId,
              order_id: orderId,
              variant_id: v.id,
              ordered_packs: packs,
              billed_packs: 0,
              pieces_per_pack: pcsPerPack,
              total_pcs: totalPcs,
              mrp_snapshot: mrp === null ? null : new Prisma.Decimal(mrp.toFixed(2)),
              markdown_pct: mdPct,
              computed_rate: new Prisma.Decimal(rate.toFixed(2)),
              line_amount: new Prisma.Decimal(round2(totalPcs * rate).toFixed(2)),
            };
          }),
        });
      }
    } else {
      for (const item of existingItems) {
        if (item.ordered_packs > 0) {
          resolvedByVariant.set(
            item.variant_id,
            (resolvedByVariant.get(item.variant_id) ?? 0) + item.ordered_packs
          );
        }
      }
    }

    if (resolvedByVariant.size === 0) {
      throw new HttpError(400, 'Order must have at least one item with packs greater than 0');
    }

    // Clear any stale pending items for this order to prevent duplicates
    await tx.pendingOrderItem.deleteMany({
      where: { order_id: orderId, tenant_id: tenantId },
    });

    // Update existing OrderItem rows (billed_packs = 0, reflect overridden ordered_packs if provided)
    for (const item of existingItems) {
      const nextOrdered = resolvedByVariant.get(item.variant_id);
      await tx.orderItem.update({
        where: { id: item.id },
        data: {
          billed_packs: 0,
          ...(nextOrdered !== undefined ? { ordered_packs: nextOrdered } : {}),
        },
      });
    }

    const pendingRows = Array.from(resolvedByVariant.entries()).map(([variantId, packs]) => ({
      tenant_id: tenantId,
      order_id: orderId,
      party_id: lockedOrder.party_id,
      variant_id: variantId,
      unfulfilled_packs: packs,
    }));

    await tx.pendingOrderItem.createMany({ data: pendingRows });

    const updatedOrder = await tx.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.PENDING,
        processed_by: actorId,
        bill_draft_json: Prisma.DbNull,
      },
      select: {
        id: true,
        order_number: true,
        party_id: true,
        order_type: true,
        status: true,
        updated_at: true,
      },
    });

    const totalPendingPacks = pendingRows.reduce((s, r) => s + r.unfulfilled_packs, 0);

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'MOVE_ORDER_TO_PENDING',
        entity_type: 'ORDER',
        entity_id: orderId,
        details_json: {
          order_number: lockedOrder.order_number,
          total_pending_packs: totalPendingPacks,
          item_count: pendingRows.length,
        },
      },
    });

    return {
      order: updatedOrder,
      pendingCount: pendingRows.length,
      totalPendingPacks,
      logEntry,
    };
  });

  emitOrderUpdated(tenantId, {
    order_id: result.order.id,
    order_number: result.order.order_number,
    party_id: result.order.party_id,
    status: result.order.status,
    order_type: result.order.order_type,
  });
  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: result.logEntry.id,
    actor_id: actorId,
    action_type: 'MOVE_ORDER_TO_PENDING',
    entity_type: 'ORDER',
    entity_id: orderId,
    details_json: result.logEntry.details_json,
    timestamp: result.logEntry.timestamp.toISOString(),
  });

  return {
    order: result.order,
    pendingCount: result.pendingCount,
    totalPendingPacks: result.totalPendingPacks,
  };
}

export async function dispatchOrderAtomically(
  tenantId: string,
  orderId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = dispatchOrderSchema.parse(rawBody);

  const res = await prisma.$transaction(async (tx) => {
    const lockedOrders = await tx.$queryRaw<
      Array<{ id: string; status: OrderStatus; party_id: string; order_number: string }>
    >(
      Prisma.sql`SELECT id, status, party_id, order_number FROM "orders" WHERE id = ${orderId} AND tenant_id = ${tenantId} FOR UPDATE`
    );

    const lockedOrder = lockedOrders[0];
    if (!lockedOrder) {
      throw new HttpError(404, 'Order not found');
    }
    if (lockedOrder.status !== OrderStatus.BILLED) {
      throw new HttpError(
        409,
        `Only BILLED orders can be dispatched (current status: ${lockedOrder.status})`
      );
    }

    const [updated, logEntry] = await Promise.all([
      tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.DISPATCHED,
          dispatched_at: new Date(),
          shipping_date: new Date(parsed.shipping_date),
          no_of_parcels: parsed.no_of_parcels ?? null,
          transport_name: parsed.transport_name ?? null,
          processed_by: actorId,
        },
      }),
      tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'DISPATCH_ORDER',
          entity_type: 'ORDER',
          entity_id: orderId,
          details_json: {
            order_number: lockedOrder.order_number,
            shipping_date: parsed.shipping_date,
            no_of_parcels: parsed.no_of_parcels ?? null,
            transport_name: parsed.transport_name ?? null,
          },
        },
      }),
    ]);

    return {
      order: {
        id: updated.id,
        order_number: updated.order_number,
        party_id: lockedOrder.party_id,
        status: updated.status,
        shipping_date: updated.shipping_date,
        no_of_parcels: updated.no_of_parcels,
        transport_name: updated.transport_name,
      },
      logEntry,
    };
  });

  emitOrderUpdated(tenantId, {
    order_id: res.order.id,
    order_number: res.order.order_number,
    party_id: res.order.party_id,
    status: res.order.status,
  });
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DISPATCH_ORDER',
    entity_type: 'ORDER',
    entity_id: orderId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });
  await Promise.all([
    markNotificationsSeenByContext(tenantId, actorId, {
      orderId: res.order.id,
      types: ['ORDER_BILLED'],
    }),
    notifyOrderDispatched({
      tenantId,
      orderId: res.order.id,
      orderNumber: res.order.order_number,
      partyId: res.order.party_id,
      noOfParcels: res.order.no_of_parcels,
      transportName: res.order.transport_name,
      actorId,
    }),
  ]);

  return {
    id: res.order.id,
    order_number: res.order.order_number,
    status: res.order.status,
    shipping_date: res.order.shipping_date,
    no_of_parcels: res.order.no_of_parcels,
    transport_name: res.order.transport_name,
  };
}

export async function listPendingQueue(tenantId: string) {
  const rows = await prisma.pendingOrderItem.findMany({
    where: { tenant_id: tenantId, unfulfilled_packs: { gt: 0 } },
    include: {
      order: { select: { id: true, order_number: true, status: true, created_at: true } },
      party: {
        select: {
          id: true,
          firm_name: true,
          owner_name: true,
          mobile: true,
        },
      },
      variant: {
        include: {
          product: {
            include: {
              company: true,
            },
          },
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });

  return rows.map((r) => ({
    id: r.id,
    order_id: r.order_id,
    order_number: r.order.order_number,
    order_status: r.order.status,
    party_id: r.party_id,
    party_firm_name: r.party.firm_name,
    party_owner_name: r.party.owner_name,
    variant_id: r.variant_id,
    company_name: r.variant.product.company.name,
    product_name: r.variant.product.name,
    item_style: r.variant.product.name,
    image_urls: r.variant.product.image_urls ?? [],
    color: r.variant.color,
    size_label: r.variant.size,
    pieces_per_pack: r.variant.product.pieces_per_pack,
    unfulfilled_packs: r.unfulfilled_packs,
    available_packs: r.variant.stock_packs,
    created_at: r.created_at,
  }));
}

export async function deletePendingQueueItem(tenantId: string, pendingItemId: string, actorId: string) {
  const res = await prisma.$transaction(async (tx) => {
    const existing = await tx.pendingOrderItem.findFirst({
      where: { id: pendingItemId, tenant_id: tenantId },
      include: {
        order: { select: { order_number: true } },
        variant: { include: { product: { select: { name: true } } } },
      },
    });

    if (!existing) {
      throw new HttpError(404, 'Pending item not found');
    }

    await tx.pendingOrderItem.delete({ where: { id: pendingItemId } });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'PENDING_ORDER_ITEM',
        entity_id: pendingItemId,
        details_json: {
          order_number: existing.order.order_number,
          item_style: existing.variant.product.name,
          color: existing.variant.color,
          size_label: existing.variant.size,
          unfulfilled_packs: existing.unfulfilled_packs,
        },
      },
    });

    return { logEntry };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'PENDING_ORDER_ITEM',
    entity_id: pendingItemId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });
}

export async function deletePendingOrder(tenantId: string, orderId: string, actorId: string) {
  const res = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: orderId, tenant_id: tenantId },
      select: { id: true, order_number: true },
    });

    if (!order) {
      throw new HttpError(404, 'Order not found');
    }

    const deleted = await tx.pendingOrderItem.deleteMany({
      where: { order_id: orderId, tenant_id: tenantId },
    });

    if (deleted.count === 0) {
      throw new HttpError(404, 'No pending items found for this order');
    }

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'ORDER',
        entity_id: orderId,
        details_json: {
          order_number: order.order_number,
          cleared_items_count: deleted.count,
        },
      },
    });

    return { deletedCount: deleted.count, logEntry };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'ORDER',
    entity_id: orderId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return { deletedCount: res.deletedCount };
}
