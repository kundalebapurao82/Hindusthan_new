import { CreditNoteReason, CreditNoteStatus, Prisma, TaxType } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { emitAuditCreated, emitInventoryUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { amountToIndianWords } from '../utils/indianWords';
import {
  cancelCreditNoteSchema,
  createCreditNoteSchema,
  updateCreditNoteSchema,
} from '../validators/creditNoteSchemas';

const toPaise = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const toRupees = (p: number) => Math.round(p) / 100;
const dec = (v: number) => new Prisma.Decimal(v.toFixed(2));

export const CREDIT_NOTE_REASON_LABELS: Record<CreditNoteReason, string> = {
  PRODUCT_RETURN: 'Product Return',
  DAMAGED_PRODUCT: 'Damaged Product',
  INCORRECT_BILLING: 'Incorrect Billing',
  EXCESS_BILLING: 'Excess Billing',
  RATE_ADJUSTMENT: 'Rate Adjustment',
  ORDER_CANCELLATION: 'Order Cancellation',
  OTHER: 'Other',
};

/**
 * GST (Section 34 CGST Act): a credit note that reduces output tax must be issued by
 * 30 November following the end of the financial year of the original supply.
 */
export function gstCreditNoteDeadline(invoiceDate: Date): Date {
  const ist = new Date(invoiceDate.getTime() + 330 * 60_000);
  const fyStartYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  // 30 Nov (fyStartYear + 1), end of day IST
  return new Date(Date.UTC(fyStartYear + 1, 10, 30, 18, 29, 59, 999));
}

interface CreditedSoFar {
  qty_pcs: number;
  taxable_paise: number;
}

async function creditedByInvoiceItem(
  tx: Prisma.TransactionClient,
  tenantId: string,
  invoiceItemIds: string[]
): Promise<Map<string, CreditedSoFar>> {
  const rows = await tx.creditNoteItem.groupBy({
    by: ['invoice_item_id'],
    where: {
      tenant_id: tenantId,
      invoice_item_id: { in: invoiceItemIds },
      credit_note: { status: CreditNoteStatus.ACTIVE, tenant_id: tenantId },
    },
    _sum: { qty_pcs: true, taxable_amount: true },
  });
  return new Map(
    rows.filter((r) => r.invoice_item_id !== null).map((r) => [
      r.invoice_item_id as string,
      { qty_pcs: r._sum.qty_pcs ?? 0, taxable_paise: toPaise(r._sum.taxable_amount) },
    ])
  );
}

/** Remaining creditable quantity & value per invoice line (for the create form). */
export async function getCreditableInvoice(tenantId: string, invoiceId: string) {
  const invoice = await prisma.salesInvoice.findFirst({
    where: { id: invoiceId, tenant_id: tenantId },
    include: {
      items: { orderBy: { created_at: 'asc' } },
      order: {
        select: {
          order_number: true,
          party_id: true,
          party: { select: { firm_name: true } },
        },
      },
    },
  });
  if (!invoice) throw new HttpError(404, 'Sales invoice not found');
  const [credited, creditedTotals] = await Promise.all([
    creditedByInvoiceItem(
      prisma as unknown as Prisma.TransactionClient,
      tenantId,
      invoice.items.map((i) => i.id)
    ),
    prisma.creditNote.aggregate({
      where: { invoice_id: invoiceId, tenant_id: tenantId, status: CreditNoteStatus.ACTIVE },
      _sum: { total_amount: true },
    }),
  ]);
  return {
    invoice: {
      id: invoice.id,
      invoice_no: invoice.invoice_no,
      invoice_date: invoice.created_at,
      order_number: invoice.order.order_number,
      party_id: invoice.order.party_id,
      party_name:
        invoice.order.party.firm_name,
      tax_type: invoice.tax_type,
      place_of_supply: invoice.place_of_supply,
      grand_total: Number(invoice.grand_total),
      credited_total: Number(creditedTotals._sum.total_amount ?? 0),
      gst_deadline: gstCreditNoteDeadline(invoice.created_at),
    },
    items: invoice.items.map((it) => {
      const c = credited.get(it.id) ?? { qty_pcs: 0, taxable_paise: 0 };
      const remainingQty = Math.max(0, it.qty_pcs - c.qty_pcs);
      return {
        id: it.id,
        product_name: it.product_name,
        item_style: it.item_style,
        hsn_code: it.hsn_code,
        color: it.color,
        size_label: it.size_label,
        pieces_per_pack: it.pieces_per_pack,
        packs: it.packs,
        qty_pcs: it.qty_pcs,
        mrp: it.mrp === null ? null : Number(it.mrp),
        rate: Number(it.rate),
        item_discount_amount: Number(it.item_discount_amount),
        bill_discount_amount: Number(it.bill_discount_amount),
        taxable_amount: Number(it.taxable_amount),
        gst_pct: Number(it.gst_pct),
        credited_qty_pcs: c.qty_pcs,
        credited_taxable: toRupees(c.taxable_paise),
        remaining_packs: Math.floor(remainingQty / Math.max(1, it.pieces_per_pack)),
        remaining_taxable: toRupees(Math.max(0, toPaise(it.taxable_amount) - c.taxable_paise)),
      };
    }),
  };
}

const IST_OFFSET_MS = 330 * 60_000;

/** Calendar day (YYYY-MM-DD) in India time. */
function istDayKey(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * A date picked in the form ("2026-12-16") means that calendar day in India: today becomes
 * the current time, another day becomes noon IST of that day. Full timestamps are kept as sent.
 */
export function resolveNoteDate(raw: string | undefined, now: Date = new Date()): Date {
  if (!raw) return now;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (raw === istDayKey(now)) return now;
    return new Date(`${raw}T12:00:00+05:30`);
  }
  return new Date(raw);
}

export async function createCreditNote(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = createCreditNoteSchema.parse(rawBody);
  const noteDate = resolveNoteDate(parsed.note_date);

  const result = await prisma.$transaction(
    async (tx) => {
      const party = await tx.party.findFirst({
        where: { id: parsed.party_id, tenant_id: tenantId },
      });
      if (!party) throw new HttpError(404, 'Party not found');

      const seen = new Set<string>();
      for (const it of parsed.items) {
        if (seen.has(it.variant_id)) throw new HttpError(400, 'The same product and size is listed twice');
        seen.add(it.variant_id);
      }
      const variants = await tx.productVariant.findMany({
        where: { id: { in: [...seen] }, tenant_id: tenantId },
        include: { product: { include: { company: { select: { name: true } } } } },
      });
      const byId = new Map(variants.map((v) => [v.id, v]));

      const lines = parsed.items.map((req) => {
        const v = byId.get(req.variant_id);
        if (!v) throw new HttpError(400, 'A selected product no longer exists');
        const mrp = req.mrp ?? (v.product.mrp === null ? null : Number(v.product.mrp));
        if (mrp === null || mrp <= 0) {
          throw new HttpError(400, `${v.product.name} ${v.size}: enter the MRP to credit`);
        }
        const qtyPcs = req.packs * v.product.pieces_per_pack;
        const amountPaise = Math.round(qtyPcs * mrp * 100);
        return { v, packs: req.packs, qty_pcs: qtyPcs, mrp, amount_paise: amountPaise };
      });

      const totalPaise = lines.reduce((s, l) => s + l.amount_paise, 0);
      const roundedPaise = Math.round(totalPaise / 100) * 100;
      const roundOff = toRupees(roundedPaise - totalPaise);
      const total = toRupees(roundedPaise);
      const taxable = toRupees(totalPaise);

      // Number from its own series
      const settingsRows = await tx.$queryRaw<
        Array<{
          credit_note_prefix: string;
          credit_note_seq: number;
          invoice_fy: string;
          firm_name: string;
          address: string;
          state: string;
          gstin: string;
          mobile: string | null;
        }>
      >(
        Prisma.sql`SELECT credit_note_prefix, credit_note_seq, invoice_fy, firm_name, address, state, gstin, mobile FROM "shop_settings" WHERE tenant_id = ${tenantId} FOR UPDATE`
      );
      const settings = settingsRows[0];
      if (!settings) throw new HttpError(500, 'Shop settings not configured');
      const creditNoteNo = `${settings.credit_note_prefix}/${settings.credit_note_seq}/${settings.invoice_fy}`;
      const clash = await tx.creditNote.findUnique({
        where: { tenant_id_credit_note_no: { tenant_id: tenantId, credit_note_no: creditNoteNo } },
      });
      if (clash) {
        throw new HttpError(
          409,
          `Credit note number ${creditNoteNo} already exists. Update the credit note numbering in GST settings.`
        );
      }
      await tx.shopSettings.update({
        where: { tenant_id: tenantId },
        data: { credit_note_seq: { increment: 1 } },
      });

      const snapshot = {
        credit_note_no: creditNoteNo,
        note_date: noteDate.toISOString(),
        original_invoice_no: null,
        original_invoice_date: null,
        order_number: null,
        reason: CreditNoteReason.PRODUCT_RETURN,
        reason_label: CREDIT_NOTE_REASON_LABELS.PRODUCT_RETURN,
        remarks: parsed.remarks,
        restock: true,
        tax_type: TaxType.CGST_SGST,
        place_of_supply: party.state,
        seller: {
          firm_name: settings.firm_name,
          address: settings.address,
          state: settings.state,
          gstin: settings.gstin,
          mobile: settings.mobile,
        },
        buyer: {
          shop_name: party.firm_name,
          owner_name: party.owner_name,
          gstin: party.gstin,
          bill_address: party.bill_address,
          state: party.state,
        },
        gst_deadline: null,
        gst_time_limit_exceeded: false,
        lines: lines.map((l) => ({
          variant_id: l.v.id,
          product_name: l.v.product.company.name,
          item_style: l.v.product.name,
          hsn_code: l.v.product.hsn_code,
          color: l.v.color,
          size_label: l.v.size,
          packs: l.packs,
          qty_pcs: l.qty_pcs,
          mrp: l.mrp,
          rate: l.mrp,
          original_discount: 0,
          taxable_amount: toRupees(l.amount_paise),
          gst_pct: 0,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 0,
          line_total: toRupees(l.amount_paise),
        })),
        tax_slabs: [],
        totals: {
          taxable_amount: taxable,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 0,
          total_tax: 0,
          round_off: roundOff,
          total_amount: total,
          total_in_words: amountToIndianWords(total),
        },
      };

      const note = await tx.creditNote.create({
        data: {
          tenant_id: tenantId,
          credit_note_no: creditNoteNo,
          invoice_id: null,
          party_id: party.id,
          note_date: noteDate,
          reason: CreditNoteReason.PRODUCT_RETURN,
          remarks: parsed.remarks,
          tax_type: TaxType.CGST_SGST,
          place_of_supply: party.state,
          restock: true,
          taxable_amount: dec(taxable),
          round_off: dec(roundOff),
          total_amount: dec(total),
          snapshot_json: snapshot as unknown as Prisma.InputJsonValue,
          created_by: actorId,
          items: {
            create: lines.map((l) => ({
              tenant_id: tenantId,
              variant_id: l.v.id,
              packs: l.packs,
              qty_pcs: l.qty_pcs,
              mrp: dec(l.mrp),
              rate: dec(l.mrp),
              taxable_amount: dec(toRupees(l.amount_paise)),
              gst_pct: dec(0),
              line_total: dec(toRupees(l.amount_paise)),
            })),
          },
        },
      });

      // Returned packs go back into stock (shows on Stock Update / inventory)
      const restocked = lines.map((l) => ({ variant_id: l.v.id, packs: l.packs }));
      const [, logEntry] = await Promise.all([
        Promise.all(
          lines.map((l) =>
            tx.productVariant.update({
              where: { id: l.v.id },
              data: { stock_packs: { increment: l.packs } },
            })
          )
        ),
        tx.activityLog.create({
          data: {
            tenant_id: tenantId,
            actor_id: actorId,
            action_type: 'CREATE_CREDIT_NOTE',
            entity_type: 'CREDIT_NOTE',
            entity_id: note.id,
            details_json: {
              credit_note_no: creditNoteNo,
              party: party.firm_name,
              total_amount: total,
              restocked,
            },
          },
        }),
      ]);

      return { note, logEntry, restocked };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
  );

  emitAuditCreated(tenantId, {
    id: result.logEntry.id,
    actor_id: actorId,
    action_type: 'CREATE_CREDIT_NOTE',
    entity_type: 'CREDIT_NOTE',
    entity_id: result.note.id,
    details_json: result.logEntry.details_json,
    timestamp: result.logEntry.timestamp.toISOString(),
  });
  if (result.restocked.length > 0) emitInventoryUpdated(tenantId);

  return {
    credit_note: await getCreditNoteDetail(tenantId, result.note.id),
    warning: null,
  };
}

/** Party suggestions for the credit note form (type-ahead). */
export async function searchCreditNoteParties(tenantId: string, q: string | undefined) {
  const term = (q ?? '').trim();
  const parties = await prisma.party.findMany({
    where: {
      tenant_id: tenantId,
      is_active: true,
      ...(term
        ? {
            OR: [
              { firm_name: { contains: term, mode: 'insensitive' } },
              { owner_name: { contains: term, mode: 'insensitive' } },
              { mobile: { contains: term } },
            ],
          }
        : {}),
    },
    orderBy: { firm_name: 'asc' },
    take: 20,
    select: { id: true, firm_name: true, owner_name: true, state: true, mobile: true },
  });
  return parties;
}

/**
 * Product suggestions (company, product, size, MRP) for the credit note form. Every word typed
 * must match the company name, product name or size, e.g. "lacy xl".
 */
export async function searchCreditNoteProducts(tenantId: string, q: string | undefined) {
  const words = (q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  const variants = await prisma.productVariant.findMany({
    where: {
      tenant_id: tenantId,
      AND: words.map((w) => ({
        OR: [
          { product: { name: { contains: w, mode: 'insensitive' as const } } },
          { product: { company: { name: { contains: w, mode: 'insensitive' as const } } } },
          { size: { equals: w, mode: 'insensitive' as const } },
          { color: { contains: w, mode: 'insensitive' as const } },
        ],
      })),
    },
    orderBy: [{ product: { name: 'asc' } }, { size: 'asc' }],
    take: 40,
    include: { product: { include: { company: { select: { name: true } } } } },
  });
  return variants.map((v) => ({
    variant_id: v.id,
    company_name: v.product.company.name,
    product_name: v.product.name,
    size: v.size,
    color: v.color,
    mrp: v.product.mrp === null ? null : Number(v.product.mrp),
    pieces_per_pack: v.product.pieces_per_pack,
    stock_packs: v.stock_packs,
  }));
}

export async function cancelCreditNote(
  tenantId: string,
  noteId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = cancelCreditNoteSchema.parse(rawBody);
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string; status: CreditNoteStatus }>>(
      Prisma.sql`SELECT id, status FROM "credit_notes" WHERE id = ${noteId} AND tenant_id = ${tenantId} FOR UPDATE`
    );
    if (!locked[0]) throw new HttpError(404, 'Credit note not found');
    if (locked[0].status === CreditNoteStatus.CANCELLED) {
      throw new HttpError(409, 'Credit note is already cancelled');
    }
    const note = await tx.creditNote.findFirst({
      where: { id: noteId, tenant_id: tenantId },
      include: { items: { include: { invoice_item: true, variant: { include: { product: true } } } } },
    });
    if (!note) throw new HttpError(404, 'Credit note not found');

    // Reverse a restock, only if the stock is still there
    const restockItems = note.restock
      ? note.items
          .map((it) => ({
            variantId: it.variant_id ?? it.invoice_item?.variant_id ?? null,
            packs: it.packs,
            label: it.variant?.product.name ?? it.invoice_item?.item_style ?? 'a product',
          }))
          .filter((it): it is { variantId: string; packs: number; label: string } => Boolean(it.variantId) && it.packs > 0)
      : [];

    if (restockItems.length > 0) {
      const uniqueIds = Array.from(new Set(restockItems.map((it) => it.variantId)));
      const variants = await tx.productVariant.findMany({
        where: { id: { in: uniqueIds }, tenant_id: tenantId },
        select: { id: true, stock_packs: true },
      });
      const stockById = new Map(variants.map((v) => [v.id, v.stock_packs]));
      for (const it of restockItems) {
        const available = stockById.get(it.variantId);
        if (available === undefined || available < it.packs) {
          throw new HttpError(409, `Cannot cancel: returned stock for ${it.label} has already been used`);
        }
        stockById.set(it.variantId, available - it.packs);
      }
    }

    const [, updated, logEntry] = await Promise.all([
      Promise.all(
        restockItems.map((it) =>
          tx.productVariant.update({
            where: { id: it.variantId },
            data: { stock_packs: { decrement: it.packs } },
          })
        )
      ),
      tx.creditNote.update({
        where: { id: noteId },
        data: {
          status: CreditNoteStatus.CANCELLED,
          cancelled_by: actorId,
          cancelled_at: new Date(),
          cancel_reason: parsed.reason,
        },
      }),
      tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'CANCEL_CREDIT_NOTE',
          entity_type: 'CREDIT_NOTE',
          entity_id: noteId,
          details_json: { credit_note_no: note.credit_note_no, reason: parsed.reason },
        },
      }),
    ]);
    return { updated, logEntry, restocked: note.restock };
  });
  emitAuditCreated(tenantId, {
    id: result.logEntry.id,
    actor_id: actorId,
    action_type: 'CANCEL_CREDIT_NOTE',
    entity_type: 'CREDIT_NOTE',
    entity_id: noteId,
    details_json: result.logEntry.details_json,
    timestamp: result.logEntry.timestamp.toISOString(),
  });
  if (result.restocked) emitInventoryUpdated(tenantId);
  return getCreditNoteDetail(tenantId, noteId);
}

export async function updateCreditNoteRemarks(
  tenantId: string,
  noteId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = updateCreditNoteSchema.parse(rawBody);
  const note = await prisma.creditNote.findFirst({ where: { id: noteId, tenant_id: tenantId } });
  if (!note) throw new HttpError(404, 'Credit note not found');
  if (note.status === CreditNoteStatus.CANCELLED) {
    throw new HttpError(409, 'A cancelled credit note cannot be edited');
  }
  // Only remarks are editable; amounts are fixed once issued (cancel and re-issue instead)
  await prisma.creditNote.update({ where: { id: noteId }, data: { remarks: parsed.remarks } });
  await prisma.activityLog.create({
    data: {
      tenant_id: tenantId,
      actor_id: actorId,
      action_type: 'UPDATE_CREDIT_NOTE',
      entity_type: 'CREDIT_NOTE',
      entity_id: noteId,
      details_json: { credit_note_no: note.credit_note_no, from: note.remarks, to: parsed.remarks },
    },
  });
  return getCreditNoteDetail(tenantId, noteId);
}

export interface CreditNoteFilters {
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  partyId?: string;
  invoiceId?: string;
  status?: string;
}

export async function listCreditNotes(tenantId: string, filters: CreditNoteFilters) {
  const where: Prisma.CreditNoteWhereInput = { tenant_id: tenantId };
  const and: Prisma.CreditNoteWhereInput[] = [];
  if (filters.partyId) and.push({ party_id: filters.partyId });
  if (filters.invoiceId) and.push({ invoice_id: filters.invoiceId });
  if (filters.status === 'ACTIVE' || filters.status === 'CANCELLED') {
    and.push({ status: filters.status as CreditNoteStatus });
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    and.push({
      OR: [
        { credit_note_no: { contains: q, mode: 'insensitive' } },
        { invoice: { invoice_no: { contains: q, mode: 'insensitive' } } },
        { party: { firm_name: { contains: q, mode: 'insensitive' } } },
        { remarks: { contains: q, mode: 'insensitive' } },
      ],
    });
  }
  const range: Prisma.DateTimeFilter = {};
  if (filters.dateFrom) {
    const d = new Date(`${filters.dateFrom}T00:00:00+05:30`);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Invalid dateFrom filter');
    range.gte = d;
  }
  if (filters.dateTo) {
    const d = new Date(`${filters.dateTo}T23:59:59.999+05:30`);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Invalid dateTo filter');
    range.lte = d;
  }
  if (range.gte || range.lte) and.push({ note_date: range });
  if (and.length) where.AND = and;

  const notes = await prisma.creditNote.findMany({
    where,
    orderBy: { note_date: 'desc' },
    take: 500,
    include: {
      invoice: { select: { invoice_no: true } },
      party: { select: { firm_name: true } },
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
    },
  });
  return notes.map((n) => ({
    id: n.id,
    credit_note_no: n.credit_note_no,
    note_date: n.note_date,
    invoice_id: n.invoice_id,
    invoice_no: n.invoice?.invoice_no ?? null,
    party_id: n.party_id,
    party_name: n.party.firm_name,
    reason: n.reason,
    reason_label: CREDIT_NOTE_REASON_LABELS[n.reason],
    status: n.status,
    taxable_amount: Number(n.taxable_amount),
    total_tax: Number(n.total_tax),
    total_amount: Number(n.total_amount),
    created_by: n.creator.worker_profile?.full_name ?? n.creator.username,
  }));
}

export async function getCreditNoteDetail(tenantId: string, noteId: string) {
  const n = await prisma.creditNote.findFirst({
    where: { id: noteId, tenant_id: tenantId },
    include: {
      invoice: { select: { invoice_no: true, created_at: true } },
      party: { select: { firm_name: true } },
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
    },
  });
  if (!n) throw new HttpError(404, 'Credit note not found');
  let cancelledBy: string | null = null;
  if (n.cancelled_by) {
    const u = await prisma.user.findFirst({
      where: { id: n.cancelled_by, tenant_id: tenantId },
      select: { username: true, worker_profile: { select: { full_name: true } } },
    });
    cancelledBy = u?.worker_profile?.full_name ?? u?.username ?? null;
  }
  return {
    id: n.id,
    credit_note_no: n.credit_note_no,
    note_date: n.note_date,
    invoice_id: n.invoice_id,
    invoice_no: n.invoice?.invoice_no ?? null,
    invoice_date: n.invoice?.created_at ?? null,
    party_id: n.party_id,
    party_name: n.party.firm_name,
    reason: n.reason,
    reason_label: CREDIT_NOTE_REASON_LABELS[n.reason],
    remarks: n.remarks,
    status: n.status,
    restock: n.restock,
    tax_type: n.tax_type,
    place_of_supply: n.place_of_supply,
    taxable_amount: Number(n.taxable_amount),
    cgst_amount: Number(n.cgst_amount),
    sgst_amount: Number(n.sgst_amount),
    igst_amount: Number(n.igst_amount),
    total_tax: Number(n.total_tax),
    round_off: Number(n.round_off),
    total_amount: Number(n.total_amount),
    created_by: n.creator.worker_profile?.full_name ?? n.creator.username,
    created_at: n.created_at,
    cancelled_at: n.cancelled_at,
    cancelled_by: cancelledBy,
    cancel_reason: n.cancel_reason,
    snapshot: n.snapshot_json as unknown as CreditNoteSnapshot,
  };
}

export interface CreditNoteSnapshot {
  credit_note_no: string;
  note_date: string;
  original_invoice_no: string | null;
  original_invoice_date: string | null;
  order_number: string | null;
  reason: CreditNoteReason;
  reason_label: string;
  remarks: string | null;
  restock: boolean;
  tax_type: TaxType;
  place_of_supply: string | null;
  seller: { firm_name: string; address: string; state: string; gstin: string; mobile?: string | null } | null;
  buyer: {
    shop_name: string;
    owner_name?: string;
    gstin?: string;
    bill_address?: string;
    state?: string;
  } | null;
  gst_deadline: string | null;
  gst_time_limit_exceeded: boolean;
  lines: Array<{
    mrp?: number;
    product_name: string;
    item_style: string;
    hsn_code: string;
    color: string;
    size_label: string;
    packs: number;
    qty_pcs: number;
    rate: number;
    original_discount: number;
    taxable_amount: number;
    gst_pct: number;
    cgst_amount: number;
    sgst_amount: number;
    igst_amount: number;
    line_total: number;
  }>;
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
  totals: {
    taxable_amount: number;
    cgst_amount: number;
    sgst_amount: number;
    igst_amount: number;
    total_tax: number;
    round_off: number;
    total_amount: number;
    total_in_words: string;
  };
}
