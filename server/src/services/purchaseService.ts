import { CreditNoteStatus, Prisma, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../lib/prisma';
import { emitAuditCreated, emitInventoryUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import {
  debitNoteCreateSchema,
  expenseCreateSchema,
  purchaseCreateSchema,
  supplierPaymentSchema,
  supplierUpsertSchema,
} from '../validators/purchaseSchemas';
import { formatBankAccountLabel, resolveBankAccountIdForMode } from './bankAccountService';

const IST_OFFSET_MIN = 330;
const dec = (v: number) => new Prisma.Decimal(v.toFixed(2));
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function parseIstDateInput(raw: string | undefined, fallbackNow = true): Date {
  if (!raw || !raw.trim()) {
    if (fallbackNow) return new Date();
    throw new HttpError(400, 'Date is required');
  }
  const s = raw.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ymd) {
    // Store noon IST so UTC conversion never shifts the calendar date
    return new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 6, 30, 0));
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, `Invalid date "${s}"`);
  }
  return parsed;
}

// ============================================================================
// SUPPLIERS (Sundry Creditors - Mills & Factories)
// ============================================================================

export async function listSuppliers(
  tenantId: string,
  options: { includeInactive?: boolean; search?: string } = {}
) {
  const q = options.search?.trim();
  const [suppliers, purchases, debitNotes, payments] = await Promise.all([
    prisma.supplier.findMany({
      where: {
        tenant_id: tenantId,
        ...(options.includeInactive ? {} : { is_active: true }),
        ...(q
          ? {
              OR: [
                { firm_name: { contains: q, mode: 'insensitive' } },
                { contact_person: { contains: q, mode: 'insensitive' } },
                { mobile: { contains: q, mode: 'insensitive' } },
                { gstin: { contains: q, mode: 'insensitive' } },
                { city: { contains: q, mode: 'insensitive' } },
                { state: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ is_active: 'desc' }, { firm_name: 'asc' }],
    }),
    prisma.purchaseInvoice.groupBy({
      by: ['supplier_id'],
      where: { tenant_id: tenantId, status: { not: 'CANCELLED' }, supplier_id: { not: null } },
      _sum: { grand_total: true },
      _count: { _all: true },
    }),
    prisma.debitNote.groupBy({
      by: ['supplier_id'],
      where: { tenant_id: tenantId, status: CreditNoteStatus.ACTIVE },
      _sum: { total_amount: true },
    }),
    prisma.supplierPayment.groupBy({
      by: ['supplier_id'],
      where: { tenant_id: tenantId },
      _sum: { amount: true },
    }),
  ]);

  const purMap = new Map(
    purchases
      .filter((p) => p.supplier_id)
      .map((p) => [
        p.supplier_id as string,
        { total: Number(p._sum.grand_total ?? 0), count: p._count._all },
      ])
  );
  const dnMap = new Map(
    debitNotes.map((d) => [d.supplier_id, Number(d._sum.total_amount ?? 0)])
  );
  const payMap = new Map(
    payments.map((p) => [p.supplier_id, Number(p._sum.amount ?? 0)])
  );

  return suppliers.map((s) => {
    const ob = Number(s.opening_balance);
    const signedObCr = s.opening_balance_type === 'DR' ? -ob : ob;
    const pur = purMap.get(s.id) ?? { total: 0, count: 0 };
    const dn = dnMap.get(s.id) ?? 0;
    const paid = payMap.get(s.id) ?? 0;
    const closingPayable = r2(signedObCr + pur.total - dn - paid);

    return {
      id: s.id,
      firm_name: s.firm_name,
      contact_person: s.contact_person,
      mobile: s.mobile,
      email: s.email,
      gstin: s.gstin,
      address: s.address,
      city: s.city,
      state: s.state,
      opening_balance: ob,
      opening_balance_type: s.opening_balance_type,
      credit_days: s.credit_days,
      is_active: s.is_active,
      purchase_count: pur.count,
      total_purchases: r2(pur.total),
      total_debit_notes: r2(dn),
      total_paid: r2(paid),
      closing_payable: closingPayable,
      created_at: s.created_at,
      updated_at: s.updated_at,
    };
  });
}

export async function createSupplierRecord(tenantId: string, rawBody: unknown, actorId: string) {
  const parsed = supplierUpsertSchema.parse(rawBody);

  const existing = await prisma.supplier.findFirst({
    where: { tenant_id: tenantId, firm_name: { equals: parsed.firm_name, mode: 'insensitive' } },
    select: { id: true },
  });
  if (existing) {
    throw new HttpError(409, `Supplier "${parsed.firm_name}" already exists`);
  }

  const created = await prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.create({
      data: {
        tenant_id: tenantId,
        firm_name: parsed.firm_name,
        contact_person: parsed.contact_person ?? null,
        mobile: parsed.mobile ?? null,
        email: parsed.email ?? null,
        gstin: parsed.gstin ?? '',
        address: parsed.address,
        city: parsed.city,
        state: parsed.state,
        opening_balance: dec(parsed.opening_balance),
        opening_balance_type: parsed.opening_balance_type,
        credit_days: parsed.credit_days,
        is_active: parsed.is_active ?? true,
      },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CREATE_SUPPLIER',
        entity_type: 'SUPPLIER',
        entity_id: supplier.id,
        details_json: {
          firm_name: supplier.firm_name,
          gstin: supplier.gstin,
          state: supplier.state,
        },
      },
    });

    return { supplier, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: created.logEntry.id,
    actor_id: actorId,
    action_type: 'CREATE_SUPPLIER',
    entity_type: 'SUPPLIER',
    entity_id: created.supplier.id,
    details_json: created.logEntry.details_json,
    timestamp: created.logEntry.timestamp.toISOString(),
  });

  return {
    ...created.supplier,
    opening_balance: Number(created.supplier.opening_balance),
    purchase_count: 0,
    total_purchases: 0,
    total_debit_notes: 0,
    total_paid: 0,
    closing_payable:
      created.supplier.opening_balance_type === 'DR'
        ? -Number(created.supplier.opening_balance)
        : Number(created.supplier.opening_balance),
  };
}

export async function updateSupplierRecord(
  tenantId: string,
  supplierId: string,
  rawBody: unknown,
  actorId: string
) {
  const existing = await prisma.supplier.findFirst({
    where: { id: supplierId, tenant_id: tenantId },
  });
  if (!existing) throw new HttpError(404, 'Supplier not found');

  const parsed = supplierUpsertSchema.parse(rawBody);
  const dup = await prisma.supplier.findFirst({
    where: {
      tenant_id: tenantId,
      firm_name: { equals: parsed.firm_name, mode: 'insensitive' },
      NOT: { id: supplierId },
    },
    select: { id: true },
  });
  if (dup) throw new HttpError(409, `Another supplier named "${parsed.firm_name}" already exists`);

  const updated = await prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.update({
      where: { id: supplierId },
      data: {
        firm_name: parsed.firm_name,
        contact_person: parsed.contact_person ?? null,
        mobile: parsed.mobile ?? null,
        email: parsed.email ?? null,
        gstin: parsed.gstin ?? '',
        address: parsed.address,
        city: parsed.city,
        state: parsed.state,
        opening_balance: dec(parsed.opening_balance),
        opening_balance_type: parsed.opening_balance_type,
        credit_days: parsed.credit_days,
        ...(parsed.is_active !== undefined ? { is_active: parsed.is_active } : {}),
      },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'UPDATE_SUPPLIER',
        entity_type: 'SUPPLIER',
        entity_id: supplier.id,
        details_json: { firm_name: supplier.firm_name, is_active: supplier.is_active },
      },
    });

    return { supplier, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: updated.logEntry.id,
    actor_id: actorId,
    action_type: 'UPDATE_SUPPLIER',
    entity_type: 'SUPPLIER',
    entity_id: supplierId,
    details_json: updated.logEntry.details_json,
    timestamp: updated.logEntry.timestamp.toISOString(),
  });

  return {
    ...updated.supplier,
    opening_balance: Number(updated.supplier.opening_balance),
  };
}

export async function deleteSupplierRecord(tenantId: string, supplierId: string, actorId: string) {
  const existing = await prisma.supplier.findFirst({
    where: { id: supplierId, tenant_id: tenantId },
    select: { id: true, firm_name: true },
  });
  if (!existing) throw new HttpError(404, 'Supplier not found');

  const [purchaseCount, paymentCount, dnCount] = await Promise.all([
    prisma.purchaseInvoice.count({ where: { tenant_id: tenantId, supplier_id: supplierId } }),
    prisma.supplierPayment.count({ where: { tenant_id: tenantId, supplier_id: supplierId } }),
    prisma.debitNote.count({ where: { tenant_id: tenantId, supplier_id: supplierId } }),
  ]);

  if (purchaseCount > 0 || paymentCount > 0 || dnCount > 0) {
    throw new HttpError(
      409,
      'Cannot delete supplier because it has purchase bills, payments, or debit notes. Deactivate it instead.'
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.supplier.delete({ where: { id: supplierId } });
    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_SUPPLIER',
        entity_type: 'SUPPLIER',
        entity_id: supplierId,
        details_json: { firm_name: existing.firm_name },
      },
    });
  });

  return { deleted_id: supplierId, firm_name: existing.firm_name };
}

// ============================================================================
// PURCHASES & SUPPLIER PAYMENTS
// ============================================================================

export async function listVariantOptionsForPurchase(tenantId: string, q?: string) {
  const search = q?.trim();
  const variants = await prisma.productVariant.findMany({
    where: {
      tenant_id: tenantId,
      is_active: true,
      ...(search
        ? {
            OR: [
              { product: { name: { contains: search, mode: 'insensitive' } } },
              { product: { company: { name: { contains: search, mode: 'insensitive' } } } },
              { color: { contains: search, mode: 'insensitive' } },
              { size: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    include: {
      product: {
        select: {
          name: true,
          hsn_code: true,
          pieces_per_pack: true,
          rate: true,
          gst_pct: true,
          company: { select: { name: true } },
        },
      },
    },
    orderBy: [{ product: { name: 'asc' } }, { color: 'asc' }, { size: 'asc' }],
    take: 400,
  });

  return variants.map((v) => ({
    id: v.id,
    label: `${v.product.company.name} — ${v.product.name} (${v.color} / ${v.size})`,
    product_name: v.product.name,
    hsn_code: v.product.hsn_code,
    color: v.color,
    size_label: v.size,
    pieces_per_pack: v.product.pieces_per_pack,
    stock_packs: v.stock_packs,
    default_rate: v.product.rate !== null ? Number(v.product.rate) : 0,
    gst_pct: v.product.gst_pct !== null ? Number(v.product.gst_pct) : 5,
  }));
}

export async function listPurchases(
  tenantId: string,
  filters: { q?: string; supplierId?: string; status?: string; from?: string; to?: string } = {}
) {
  const q = filters.q?.trim();
  const fromDate = filters.from ? parseIstDateInput(filters.from) : undefined;
  const toDate = filters.to
    ? new Date(parseIstDateInput(filters.to).getTime() + 86_400_000)
    : undefined;

  const [rows, payGroups] = await Promise.all([
    prisma.purchaseInvoice.findMany({
      where: {
        tenant_id: tenantId,
        ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(fromDate || toDate
          ? {
              invoice_date: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lt: toDate } : {}),
              },
            }
          : {}),
        ...(q
          ? {
              OR: [
                { invoice_no: { contains: q, mode: 'insensitive' } },
                { supplier_name: { contains: q, mode: 'insensitive' } },
                { supplier_gstin: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: {
        _count: { select: { items: true } },
      },
      orderBy: [{ invoice_date: 'desc' }, { created_at: 'desc' }],
      take: 250,
    }),
    prisma.supplierPayment.groupBy({
      by: ['purchase_invoice_id'],
      where: { tenant_id: tenantId, purchase_invoice_id: { not: null } },
      _sum: { amount: true },
    }),
  ]);

  const paidByInv = new Map(
    payGroups
      .filter((p) => p.purchase_invoice_id)
      .map((p) => [p.purchase_invoice_id as string, Number(p._sum.amount ?? 0)])
  );

  return rows.map((p) => {
    const grandTotal = Number(p.grand_total);
    const paidAmount = paidByInv.get(p.id) ?? 0;
    return {
      id: p.id,
      supplier_id: p.supplier_id,
      supplier_name: p.supplier_name,
      supplier_gstin: p.supplier_gstin,
      supplier_state: p.supplier_state,
      invoice_no: p.invoice_no,
      invoice_date: p.invoice_date,
      due_date: p.due_date,
      tax_type: p.tax_type,
      subtotal: Number(p.subtotal),
      discount_total: Number(p.discount_total),
      charges_total: Number(p.charges_total),
      cgst_amount: Number(p.cgst_amount),
      sgst_amount: Number(p.sgst_amount),
      igst_amount: Number(p.igst_amount),
      round_off: Number(p.round_off),
      grand_total: grandTotal,
      paid_amount: r2(paidAmount),
      balance_due: r2(Math.max(0, grandTotal - paidAmount)),
      itc_eligible: p.itc_eligible,
      stock_synced: p.stock_synced,
      source_file_type: p.source_file_type,
      source_file_name: p.source_file_name,
      status: p.status,
      items_count: p._count.items,
      created_at: p.created_at,
    };
  });
}

export async function getPurchaseDetail(tenantId: string, purchaseId: string) {
  const row = await prisma.purchaseInvoice.findFirst({
    where: { id: purchaseId, tenant_id: tenantId },
    include: {
      supplier: true,
      items: {
        orderBy: { created_at: 'asc' },
        include: {
          variant: {
            select: {
              id: true,
              color: true,
              size: true,
              stock_packs: true,
              product: { select: { name: true, pieces_per_pack: true } },
            },
          },
        },
      },
      payments: { orderBy: { paid_at: 'desc' } },
      debit_notes: { orderBy: { note_date: 'desc' } },
    },
  });
  if (!row) throw new HttpError(404, 'Purchase bill not found');

  return {
    id: row.id,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    supplier_gstin: row.supplier_gstin,
    supplier_state: row.supplier_state,
    invoice_no: row.invoice_no,
    invoice_date: row.invoice_date,
    due_date: row.due_date,
    tax_type: row.tax_type,
    subtotal: Number(row.subtotal),
    discount_total: Number(row.discount_total),
    charges_total: Number(row.charges_total),
    cgst_amount: Number(row.cgst_amount),
    sgst_amount: Number(row.sgst_amount),
    igst_amount: Number(row.igst_amount),
    round_off: Number(row.round_off),
    grand_total: Number(row.grand_total),
    itc_eligible: row.itc_eligible,
    stock_synced: row.stock_synced,
    source_file_type: row.source_file_type,
    source_file_name: row.source_file_name,
    notes: row.notes,
    status: row.status,
    items: row.items.map((it) => ({
      id: it.id,
      variant_id: it.variant_id,
      product_name: it.product_name,
      item_style: it.item_style,
      hsn_code: it.hsn_code,
      color: it.color,
      size_label: it.size_label,
      packs: it.packs,
      pieces_per_pack: it.pieces_per_pack,
      qty_pcs: it.qty_pcs,
      rate: Number(it.rate),
      discount_amount: Number(it.discount_amount),
      taxable_amount: Number(it.taxable_amount),
      gst_pct: Number(it.gst_pct),
      cgst_amount: Number(it.cgst_amount),
      sgst_amount: Number(it.sgst_amount),
      igst_amount: Number(it.igst_amount),
      line_total: Number(it.line_total),
    })),
    payments: row.payments.map((p) => ({
      id: p.id,
      amount: Number(p.amount),
      mode: p.mode,
      reference: p.reference,
      notes: p.notes,
      paid_at: p.paid_at,
    })),
    debit_notes: row.debit_notes.map((d) => ({
      id: d.id,
      debit_note_no: d.debit_note_no,
      note_date: d.note_date,
      total_amount: Number(d.total_amount),
      status: d.status,
    })),
  };
}

export async function createPurchaseBill(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = purchaseCreateSchema.parse(rawBody);
  const normalizedInvoiceNo = parsed.invoice_no.trim();
  if (!normalizedInvoiceNo) {
    throw new HttpError(400, 'Invoice number is required');
  }
  const invDate = parseIstDateInput(parsed.invoice_date, false);
  const dueDate = parsed.due_date ? parseIstDateInput(parsed.due_date) : null;

  let result: {
    invoice: { id: string; invoice_no: string; supplier_name: string; grand_total: Prisma.Decimal };
    log: { id: string; details_json: unknown; timestamp: Date };
    stockUpdated: boolean;
    packsAdded: number;
    supplierName: string;
  };

  try {
    result = await prisma.$transaction(async (tx) => {
      let supplierId: string | null = parsed.supplier_id ?? null;
      let supplierName = parsed.supplier_name.trim();
      let supplierGstin = parsed.supplier_gstin;
      let supplierState = parsed.supplier_state;

      if (supplierId) {
        const sup = await tx.supplier.findFirst({
          where: { id: supplierId, tenant_id: tenantId },
        });
        if (!sup) throw new HttpError(404, 'Selected supplier not found');
        supplierName = sup.firm_name;
        if (!supplierGstin) supplierGstin = sup.gstin;
        if (!supplierState) supplierState = sup.state;
      }

      // Duplicate active bill check (same tenant + same supplier + same normalized invoice_no where status <> CANCELLED)
      const duplicate = await tx.purchaseInvoice.findFirst({
        where: {
          tenant_id: tenantId,
          status: { not: 'CANCELLED' },
          invoice_no: { equals: normalizedInvoiceNo, mode: 'insensitive' },
          ...(supplierId
            ? { supplier_id: supplierId }
            : {
                supplier_id: null,
                supplier_name: { equals: supplierName, mode: 'insensitive' },
              }),
        },
        select: { id: true, invoice_no: true },
      });
      if (duplicate) {
        throw new HttpError(
          409,
          `Purchase bill "${normalizedInvoiceNo}" for "${supplierName}" is already posted. Cancel the existing bill first if you need to re-post it.`
        );
      }

      // Verify any linked inventory variants belong to this tenant & load pieces_per_pack + name
      const variantIds = [
        ...new Set(parsed.items.map((i) => i.variant_id).filter((id): id is string => Boolean(id))),
      ];
      const variantMeta = new Map<string, { pieces_per_pack: number; name: string }>();
      if (variantIds.length > 0) {
        const foundVariants = await tx.productVariant.findMany({
          where: { tenant_id: tenantId, id: { in: variantIds } },
          select: {
            id: true,
            product: { select: { pieces_per_pack: true, name: true } },
          },
        });
        if (foundVariants.length !== variantIds.length) {
          throw new HttpError(400, 'One or more linked inventory SKUs are invalid for this shop');
        }
        for (const fv of foundVariants) {
          variantMeta.set(fv.id, {
            pieces_per_pack: Math.max(1, fv.product.pieces_per_pack || 1),
            name: fv.product.name,
          });
        }
      }

      // Resolve effective packs & pieces_per_pack BEFORE persisting & syncing stock
      const resolvedItems = parsed.items.map((item) => {
        const vInfo = item.variant_id ? variantMeta.get(item.variant_id) : undefined;
        const effectivePiecesPerPack =
          vInfo?.pieces_per_pack ?? (item.pieces_per_pack > 0 ? item.pieces_per_pack : 1);
        const effectivePacks =
          item.packs > 0
            ? item.packs
            : item.variant_id && item.qty_pcs > 0
              ? Math.floor(item.qty_pcs / effectivePiecesPerPack)
              : 0;
        return {
          ...item,
          effectivePiecesPerPack,
          effectivePacks,
          variantProductName: vInfo?.name ?? item.product_name,
        };
      });

      let stockUpdated = false;
      let packsAdded = 0;
      if (parsed.status === 'POSTED' && parsed.sync_stock) {
        for (const item of resolvedItems) {
          if (item.variant_id) {
            if (item.effectivePacks <= 0) {
              throw new HttpError(
                400,
                `Linked SKU "${item.variantProductName}" has 0 packs (check Packs / Qty Pcs vs ${item.effectivePiecesPerPack} pcs/pack) before posting with stock sync enabled.`
              );
            }
            await tx.productVariant.updateMany({
              where: { id: item.variant_id, tenant_id: tenantId },
              data: { stock_packs: { increment: item.effectivePacks } },
            });
            stockUpdated = true;
            packsAdded += item.effectivePacks;
          }
        }
      }

      const invoice = await tx.purchaseInvoice.create({
        data: {
          tenant_id: tenantId,
          supplier_id: supplierId,
          supplier_name: supplierName,
          supplier_gstin: supplierGstin,
          supplier_state: supplierState,
          invoice_no: normalizedInvoiceNo,
          invoice_date: invDate,
          due_date: dueDate,
          tax_type: parsed.tax_type as TaxType,
          subtotal: dec(parsed.subtotal),
          discount_total: dec(parsed.discount_total),
          charges_total: dec(parsed.charges_total),
          cgst_amount: dec(parsed.cgst_amount),
          sgst_amount: dec(parsed.sgst_amount),
          igst_amount: dec(parsed.igst_amount),
          round_off: dec(parsed.round_off),
          grand_total: dec(parsed.grand_total),
          itc_eligible: parsed.itc_eligible,
          stock_synced: stockUpdated,
          source_file_type: parsed.source_file_type ?? 'MANUAL',
          source_file_name: parsed.source_file_name ?? null,
          raw_parsed_json:
            parsed.raw_parsed_json !== undefined && parsed.raw_parsed_json !== null
              ? (parsed.raw_parsed_json as Prisma.InputJsonValue)
              : Prisma.DbNull,
          notes: parsed.notes ?? null,
          status: parsed.status,
          created_by: actorId,
          items: {
            create: resolvedItems.map((it) => ({
              tenant_id: tenantId,
              variant_id: it.variant_id ?? null,
              product_name: it.product_name,
              item_style: it.item_style,
              hsn_code: it.hsn_code,
              color: it.color,
              size_label: it.size_label,
              packs: it.effectivePacks,
              pieces_per_pack: it.effectivePiecesPerPack,
              qty_pcs: it.qty_pcs,
              rate: dec(it.rate),
              discount_amount: dec(it.discount_amount),
              taxable_amount: dec(it.taxable_amount),
              gst_pct: dec(it.gst_pct),
              cgst_amount: dec(it.cgst_amount),
              sgst_amount: dec(it.sgst_amount),
              igst_amount: dec(it.igst_amount),
              line_total: dec(it.line_total),
            })),
          },
        },
        include: { items: true },
      });

      const log = await tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'CREATE_PURCHASE_INVOICE',
          entity_type: 'PURCHASE_INVOICE',
          entity_id: invoice.id,
          details_json: {
            invoice_no: invoice.invoice_no,
            supplier_name: invoice.supplier_name,
            grand_total: Number(invoice.grand_total),
            stock_synced: stockUpdated,
            packs_added: packsAdded,
          },
        },
      });

      return { invoice, log, stockUpdated, packsAdded, supplierName };
    });
  } catch (err) {
    const e = err as { code?: string; meta?: { code?: string }; message?: string } | null;
    if (
      e?.code === 'P2002' ||
      e?.code === '23505' ||
      e?.meta?.code === '23505' ||
      (typeof e?.message === 'string' && e.message.includes('purchase_invoices_unique_active_bill_idx'))
    ) {
      throw new HttpError(
        409,
        `Purchase bill "${normalizedInvoiceNo}" for "${parsed.supplier_name.trim()}" is already posted. Cancel the existing bill first if you need to re-post it.`
      );
    }
    throw err;
  }

  emitAuditCreated(tenantId, {
    id: result.log.id,
    actor_id: actorId,
    action_type: 'CREATE_PURCHASE_INVOICE',
    entity_type: 'PURCHASE_INVOICE',
    entity_id: result.invoice.id,
    details_json: result.log.details_json,
    timestamp: result.log.timestamp.toISOString(),
  });
  if (result.stockUpdated) {
    emitInventoryUpdated(tenantId);
  }

  const detail = await getPurchaseDetail(tenantId, result.invoice.id);
  return {
    ...detail,
    packs_added: result.packsAdded,
  };
}

export async function cancelPurchaseBill(tenantId: string, purchaseId: string, actorId: string) {
  const existing = await prisma.purchaseInvoice.findFirst({
    where: { id: purchaseId, tenant_id: tenantId },
    include: { items: true },
  });
  if (!existing) throw new HttpError(404, 'Purchase bill not found');
  if (existing.status === 'CANCELLED') {
    throw new HttpError(409, 'Purchase bill is already cancelled');
  }

  await prisma.$transaction(async (tx) => {
    if (existing.stock_synced) {
      for (const it of existing.items) {
        if (it.variant_id && it.packs > 0) {
          const v = await tx.productVariant.findFirst({
            where: { id: it.variant_id, tenant_id: tenantId },
            select: { stock_packs: true },
          });
          if (v) {
            await tx.productVariant.updateMany({
              where: { id: it.variant_id, tenant_id: tenantId },
              data: { stock_packs: Math.max(0, v.stock_packs - it.packs) },
            });
          }
        }
      }
    }

    await tx.purchaseInvoice.updateMany({
      where: { id: purchaseId, tenant_id: tenantId },
      data: { status: 'CANCELLED', stock_synced: false },
    });

    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CANCEL_PURCHASE_INVOICE',
        entity_type: 'PURCHASE_INVOICE',
        entity_id: purchaseId,
        details_json: { invoice_no: existing.invoice_no, supplier_name: existing.supplier_name },
      },
    });
  });

  if (existing.stock_synced) {
    emitInventoryUpdated(tenantId);
  }

  return getPurchaseDetail(tenantId, purchaseId);
}

async function generateNextSupplierPaymentVoucherNo(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<string> {
  const settings = await tx.shopSettings.upsert({
    where: { tenant_id: tenantId },
    update: { supplier_payment_seq: { increment: 1 } },
    create: {
      tenant_id: tenantId,
      supplier_payment_prefix: 'PAY',
      supplier_payment_seq: 1,
    },
    select: { supplier_payment_prefix: true, supplier_payment_seq: true },
  });
  const prefix = (settings.supplier_payment_prefix || 'PAY').trim().toUpperCase();
  return `${prefix}-${String(settings.supplier_payment_seq).padStart(4, '0')}`;
}

export interface SupplierPaymentFilters {
  supplierId?: string;
  purchaseInvoiceId?: string;
  invoiceNo?: string;
  bankAccountId?: string;
  mode?: string;
  from?: string;
  to?: string;
  q?: string;
}

export async function listSupplierPayments(
  tenantId: string,
  filters: SupplierPaymentFilters = {}
) {
  const andWhere: Prisma.SupplierPaymentWhereInput[] = [{ tenant_id: tenantId }];

  if (filters.supplierId) andWhere.push({ supplier_id: filters.supplierId });
  if (filters.purchaseInvoiceId) andWhere.push({ purchase_invoice_id: filters.purchaseInvoiceId });
  if (filters.bankAccountId) andWhere.push({ bank_account_id: filters.bankAccountId });
  if (filters.invoiceNo?.trim()) {
    andWhere.push({
      purchase_invoice: { invoice_no: { contains: filters.invoiceNo.trim(), mode: 'insensitive' } },
    });
  }
  if (filters.mode && filters.mode.toUpperCase() !== 'ALL') {
    const modeU = filters.mode.trim().toUpperCase();
    if (modeU === 'NET_BANKING') {
      andWhere.push({
        mode: { in: ['NET_BANKING', 'NEFT', 'RTGS', 'IMPS', 'BANK'], mode: 'insensitive' },
      });
    } else {
      andWhere.push({ mode: { equals: modeU, mode: 'insensitive' } });
    }
  }
  const fromDate = filters.from ? parseIstDateInput(filters.from) : undefined;
  const toDate = filters.to
    ? new Date(parseIstDateInput(filters.to).getTime() + 86_400_000)
    : undefined;
  if (fromDate || toDate) {
    andWhere.push({
      paid_at: {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lt: toDate } : {}),
      },
    });
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    andWhere.push({
      OR: [
        { voucher_no: { contains: q, mode: 'insensitive' } },
        { reference: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
        { supplier: { firm_name: { contains: q, mode: 'insensitive' } } },
        { purchase_invoice: { invoice_no: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }

  const rows = await prisma.supplierPayment.findMany({
    where: { AND: andWhere },
    orderBy: [{ paid_at: 'desc' }, { created_at: 'desc' }],
    include: {
      supplier: { select: { id: true, firm_name: true, mobile: true, city: true, state: true } },
      purchase_invoice: { select: { id: true, invoice_no: true, grand_total: true, invoice_date: true } },
      bank_account: {
        select: {
          id: true,
          bank_name: true,
          account_number: true,
          branch_name: true,
          ifsc_code: true,
        },
      },
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
    },
    take: 500,
  });

  return rows.map((p) => ({
    id: p.id,
    voucher_no: p.voucher_no,
    supplier_id: p.supplier_id,
    supplier_name: p.supplier.firm_name,
    supplier_city: p.supplier.city,
    purchase_invoice_id: p.purchase_invoice_id,
    purchase_invoice: p.purchase_invoice
      ? {
          id: p.purchase_invoice.id,
          invoice_no: p.purchase_invoice.invoice_no,
          grand_total: Number(p.purchase_invoice.grand_total),
          invoice_date: p.purchase_invoice.invoice_date,
        }
      : null,
    bank_account_id: p.bank_account_id,
    bank_account: p.bank_account
      ? {
          ...p.bank_account,
          label: formatBankAccountLabel(p.bank_account),
        }
      : null,
    amount: Number(p.amount),
    mode: p.mode,
    reference: p.reference,
    notes: p.notes,
    paid_at: p.paid_at,
    recorded_by: p.creator.worker_profile?.full_name ?? p.creator.username,
    created_at: p.created_at,
  }));
}

export async function listFactoryPayableSummaries(
  tenantId: string,
  filters: { q?: string; status?: 'ALL' | 'DUE' | 'SETTLED' | 'ADVANCE' } = {}
) {
  const istNow = new Date(Date.now() + IST_OFFSET_MIN * 60_000);
  const startToday = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - IST_OFFSET_MIN * 60_000
  );
  const endToday = new Date(startToday.getTime() + 86_400_000);
  const startMonth = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), 1) - IST_OFFSET_MIN * 60_000
  );
  const endMonth = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() + 1, 1) - IST_OFFSET_MIN * 60_000
  );

  const [suppliers, allPayments] = await Promise.all([
    listSuppliers(tenantId, { includeInactive: false, search: filters.q }),
    prisma.supplierPayment.findMany({
      where: { tenant_id: tenantId },
      orderBy: [{ paid_at: 'desc' }, { created_at: 'desc' }],
      select: { supplier_id: true, amount: true, paid_at: true },
    }),
  ]);

  let paidToday = 0;
  let paidThisMonth = 0;
  const lastPaidBySup = new Map<string, { paid_at: Date; amount: number }>();

  for (const p of allPayments) {
    const amt = Number(p.amount);
    if (!lastPaidBySup.has(p.supplier_id)) {
      lastPaidBySup.set(p.supplier_id, { paid_at: p.paid_at, amount: amt });
    }
    if (p.paid_at >= startToday && p.paid_at < endToday) paidToday += amt;
    if (p.paid_at >= startMonth && p.paid_at < endMonth) paidThisMonth += amt;
  }

  let totalPayable = 0;
  let factoriesWithDue = 0;

  const enriched = suppliers.map((s) => {
    const status: 'DUE' | 'SETTLED' | 'ADVANCE' =
      s.closing_payable > 0.004 ? 'DUE' : s.closing_payable < -0.004 ? 'ADVANCE' : 'SETTLED';
    if (s.closing_payable > 0.004) {
      totalPayable += s.closing_payable;
      factoriesWithDue += 1;
    }
    const last = lastPaidBySup.get(s.id) ?? null;
    return {
      ...s,
      status,
      remaining_payable: s.closing_payable > 0 ? s.closing_payable : 0,
      advance_paid: s.closing_payable < 0 ? Math.abs(s.closing_payable) : 0,
      last_paid_date: last ? last.paid_at.toISOString() : null,
      last_paid_amount: last ? last.amount : null,
    };
  });

  const statusFilter = filters.status ?? 'ALL';
  const filtered =
    statusFilter === 'ALL' ? enriched : enriched.filter((s) => s.status === statusFilter);
  filtered.sort((a, b) => b.remaining_payable - a.remaining_payable || a.firm_name.localeCompare(b.firm_name));

  return {
    suppliers: filtered,
    kpis: {
      total_payable: r2(totalPayable),
      paid_today: r2(paidToday),
      paid_this_month: r2(paidThisMonth),
      factories_with_due: factoriesWithDue,
    },
  };
}

export async function recordSupplierPayment(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = supplierPaymentSchema.parse(rawBody);
  const paidAt = parseIstDateInput(parsed.paid_at, true);

  const created = await prisma.$transaction(async (tx) => {
    const sup = await tx.supplier.findFirst({
      where: { id: parsed.supplier_id, tenant_id: tenantId },
      select: { id: true, firm_name: true },
    });
    if (!sup) throw new HttpError(404, 'Supplier not found');

    if (parsed.purchase_invoice_id) {
      const bill = await tx.purchaseInvoice.findFirst({
        where: {
          id: parsed.purchase_invoice_id,
          tenant_id: tenantId,
          supplier_id: parsed.supplier_id,
        },
        select: { id: true, invoice_no: true },
      });
      if (!bill) throw new HttpError(404, 'Referenced purchase invoice not found for this supplier');
    }

    const voucherNo = await generateNextSupplierPaymentVoucherNo(tx, tenantId);
    const resolvedBankAccountId = await resolveBankAccountIdForMode(
      tx,
      tenantId,
      parsed.mode,
      parsed.bank_account_id
    );

    const payment = await tx.supplierPayment.create({
      data: {
        tenant_id: tenantId,
        voucher_no: voucherNo,
        supplier_id: parsed.supplier_id,
        purchase_invoice_id: parsed.purchase_invoice_id ?? null,
        bank_account_id: resolvedBankAccountId,
        amount: dec(parsed.amount),
        mode: parsed.mode,
        reference: parsed.reference ?? null,
        notes: parsed.notes ?? null,
        paid_at: paidAt,
        created_by: actorId,
      },
      include: {
        bank_account: {
          select: {
            id: true,
            bank_name: true,
            account_number: true,
            branch_name: true,
            ifsc_code: true,
          },
        },
        purchase_invoice: { select: { id: true, invoice_no: true, grand_total: true } },
      },
    });

    const log = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'RECORD_SUPPLIER_PAYMENT',
        entity_type: 'SUPPLIER_PAYMENT',
        entity_id: payment.id,
        details_json: {
          voucher_no: voucherNo,
          supplier_name: sup.firm_name,
          purchase_invoice_no: payment.purchase_invoice?.invoice_no ?? 'On Account',
          bank_account: payment.bank_account ? formatBankAccountLabel(payment.bank_account) : parsed.mode === 'CASH' ? 'Cash' : null,
          amount: parsed.amount,
          mode: parsed.mode,
          reference: parsed.reference ?? null,
        },
      },
    });

    return { payment, log, sup };
  });

  emitAuditCreated(tenantId, {
    id: created.log.id,
    actor_id: actorId,
    action_type: 'RECORD_SUPPLIER_PAYMENT',
    entity_type: 'SUPPLIER_PAYMENT',
    entity_id: created.payment.id,
    details_json: created.log.details_json,
    timestamp: created.log.timestamp.toISOString(),
  });

  const suppliersNow = await listSuppliers(tenantId, { includeInactive: true });
  const updatedSup = suppliersNow.find((s) => s.id === parsed.supplier_id) ?? null;

  return {
    ...created.payment,
    amount: Number(created.payment.amount),
    supplier_name: created.sup.firm_name,
    bank_account: created.payment.bank_account
      ? {
          ...created.payment.bank_account,
          label: formatBankAccountLabel(created.payment.bank_account),
        }
      : null,
    supplier_closing_payable: updatedSup?.closing_payable ?? null,
  };
}

export async function deleteSupplierPayment(
  tenantId: string,
  paymentId: string,
  actorId: string
) {
  const existing = await prisma.supplierPayment.findFirst({
    where: { id: paymentId, tenant_id: tenantId },
    include: { supplier: { select: { firm_name: true } } },
  });
  if (!existing) throw new HttpError(404, 'Supplier payment not found');

  await prisma.$transaction(async (tx) => {
    await tx.supplierPayment.delete({ where: { id: existing.id } });
    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_SUPPLIER_PAYMENT',
        entity_type: 'SUPPLIER_PAYMENT',
        entity_id: existing.id,
        details_json: {
          voucher_no: existing.voucher_no,
          supplier_name: existing.supplier.firm_name,
          amount: Number(existing.amount),
          mode: existing.mode,
        },
      },
    });
  });

  return { deleted_id: existing.id, voucher_no: existing.voucher_no };
}

export async function exportSupplierPaymentsExcel(
  tenantId: string,
  filters: SupplierPaymentFilters = {}
): Promise<{ buffer: Buffer; filename: string }> {
  const [payments, settings] = await Promise.all([
    listSupplierPayments(tenantId, filters),
    prisma.shopSettings.findUnique({ where: { tenant_id: tenantId }, select: { firm_name: true } }),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.creator = settings?.firm_name || 'Wholesale SaaS';
  wb.created = new Date();
  const ws = wb.addWorksheet('Factory Purchase Payments');

  ws.columns = [
    { header: 'Date', key: 'date', width: 13 },
    { header: 'Voucher No', key: 'voucher_no', width: 14 },
    { header: 'Factory / Supplier', key: 'supplier', width: 26 },
    { header: 'Purchase Invoice No.', key: 'invoice_no', width: 20 },
    { header: 'Amount Paid (₹)', key: 'amount', width: 17 },
    { header: 'Payment Mode', key: 'mode', width: 15 },
    { header: 'Paid From Bank', key: 'bank', width: 22 },
    { header: 'IFSC / Branch', key: 'ifsc_branch', width: 22 },
    { header: 'Reference / UTR', key: 'reference', width: 20 },
    { header: 'Notes', key: 'notes', width: 26 },
    { header: 'Recorded By', key: 'recorded_by', width: 16 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  headerRow.height = 24;
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  let totalAmt = 0;
  for (const p of payments) {
    totalAmt += p.amount;
    const d = new Date(p.paid_at);
    const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
    const dateStr = `${String(ist.getUTCDate()).padStart(2, '0')}/${String(ist.getUTCMonth() + 1).padStart(2, '0')}/${ist.getUTCFullYear()}`;
    const isCash = p.mode.toUpperCase() === 'CASH';
    const bankText = isCash
      ? 'Cash'
      : p.bank_account
        ? p.bank_account.label
        : 'Bank / UPI';
    const ifscBranch = p.bank_account
      ? [p.bank_account.ifsc_code, p.bank_account.branch_name].filter(Boolean).join(' / ')
      : '-';

    const row = ws.addRow({
      date: dateStr,
      voucher_no: p.voucher_no || '-',
      supplier: p.supplier_name,
      invoice_no: p.purchase_invoice?.invoice_no ?? 'On Account',
      amount: p.amount,
      mode: p.mode,
      bank: bankText,
      ifsc_branch: ifscBranch || '-',
      reference: p.reference || '-',
      notes: p.notes || '',
      recorded_by: p.recorded_by,
    });
    row.getCell('amount').numFmt = '₹#,##0.00';
    row.getCell('amount').alignment = { horizontal: 'right' };
    row.getCell('voucher_no').numFmt = '@';
    row.getCell('invoice_no').numFmt = '@';
    row.getCell('reference').numFmt = '@';
  }

  const totalRow = ws.addRow({
    date: 'TOTAL',
    voucher_no: `${payments.length} Payments`,
    supplier: '',
    invoice_no: '',
    amount: r2(totalAmt),
    mode: '',
    bank: '',
    ifsc_branch: '',
    reference: '',
    notes: '',
    recorded_by: '',
  });
  totalRow.font = { bold: true, color: { argb: 'FF0F172A' }, size: 10 };
  totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  totalRow.getCell('amount').numFmt = '₹#,##0.00';
  totalRow.getCell('amount').alignment = { horizontal: 'right' };

  const raw = await wb.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(raw as ArrayBuffer),
    filename: 'Factory_Purchase_Payments.xlsx',
  };
}

// ============================================================================
// DEBIT NOTES (Purchase Returns to Factories)
// ============================================================================

export async function listDebitNotes(
  tenantId: string,
  filters: { q?: string; supplierId?: string; status?: string; dateFrom?: string; dateTo?: string } = {}
) {
  const q = filters.q?.trim();
  const fromDate = filters.dateFrom ? parseIstDateInput(filters.dateFrom) : undefined;
  const toDate = filters.dateTo
    ? new Date(parseIstDateInput(filters.dateTo).getTime() + 86_400_000)
    : undefined;

  const rows = await prisma.debitNote.findMany({
    where: {
      tenant_id: tenantId,
      ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
      ...(filters.status ? { status: filters.status as CreditNoteStatus } : {}),
      ...(fromDate || toDate
        ? {
            note_date: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lt: toDate } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { debit_note_no: { contains: q, mode: 'insensitive' } },
              { supplier: { firm_name: { contains: q, mode: 'insensitive' } } },
              { purchase_invoice: { invoice_no: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    include: {
      supplier: { select: { id: true, firm_name: true, gstin: true, state: true } },
      purchase_invoice: { select: { id: true, invoice_no: true, invoice_date: true } },
      items: true,
    },
    orderBy: [{ note_date: 'desc' }, { created_at: 'desc' }],
    take: 250,
  });

  return rows.map((d) => ({
    id: d.id,
    debit_note_no: d.debit_note_no,
    supplier_id: d.supplier_id,
    supplier_name: d.supplier.firm_name,
    supplier_gstin: d.supplier.gstin,
    purchase_invoice_id: d.purchase_invoice_id,
    purchase_invoice_no: d.purchase_invoice?.invoice_no ?? null,
    note_date: d.note_date,
    reason: d.reason,
    remarks: d.remarks,
    tax_type: d.tax_type,
    taxable_amount: Number(d.taxable_amount),
    cgst_amount: Number(d.cgst_amount),
    sgst_amount: Number(d.sgst_amount),
    igst_amount: Number(d.igst_amount),
    total_amount: Number(d.total_amount),
    deduct_stock: d.deduct_stock,
    status: d.status,
    cancel_reason: d.cancel_reason,
    items: d.items.map((it) => ({
      id: it.id,
      variant_id: it.variant_id,
      product_name: it.product_name,
      hsn_code: it.hsn_code,
      color: it.color,
      size_label: it.size_label,
      packs: it.packs,
      qty_pcs: it.qty_pcs,
      rate: Number(it.rate),
      taxable_amount: Number(it.taxable_amount),
      gst_pct: Number(it.gst_pct),
      line_total: Number(it.line_total),
    })),
  }));
}

async function allocateDebitNoteNumber(tx: Prisma.TransactionClient, tenantId: string): Promise<string> {
  const settings = await tx.shopSettings.findUnique({
    where: { tenant_id: tenantId },
    select: { debit_note_prefix: true, debit_note_seq: true, invoice_fy: true },
  });
  const prefix = settings?.debit_note_prefix || 'DN';
  const fy = settings?.invoice_fy || '26-27';

  if (settings) {
    const seq = settings.debit_note_seq ?? 1;
    await tx.shopSettings.update({
      where: { tenant_id: tenantId },
      data: { debit_note_seq: { increment: 1 } },
    });
    return `${prefix}/${seq}/${fy}`;
  }
  return `${prefix}/${Date.now().toString().slice(-4)}/${fy}`;
}

export async function createDebitNote(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = debitNoteCreateSchema.parse(rawBody);
  const noteDate = parseIstDateInput(parsed.note_date, true);

  const created = await prisma.$transaction(async (tx) => {
    const sup = await tx.supplier.findFirst({
      where: { id: parsed.supplier_id, tenant_id: tenantId },
      select: { id: true, firm_name: true },
    });
    if (!sup) throw new HttpError(404, 'Supplier not found');

    if (parsed.purchase_invoice_id) {
      const bill = await tx.purchaseInvoice.findFirst({
        where: { id: parsed.purchase_invoice_id, tenant_id: tenantId },
        select: { id: true },
      });
      if (!bill) throw new HttpError(404, 'Referenced purchase invoice not found');
    }

    const debitNoteNo = await allocateDebitNoteNumber(tx, tenantId);

    let taxableTotal = 0;
    let cgstTotal = 0;
    let sgstTotal = 0;
    let igstTotal = 0;

    const itemRows = parsed.items.map((it) => {
      const taxable = r2(it.qty_pcs * it.rate);
      const cgst = parsed.tax_type === 'CGST_SGST' ? r2((taxable * it.gst_pct) / 200) : 0;
      const sgst = parsed.tax_type === 'CGST_SGST' ? r2((taxable * it.gst_pct) / 200) : 0;
      const igst = parsed.tax_type === 'IGST' ? r2((taxable * it.gst_pct) / 100) : 0;
      const lineTotal = r2(taxable + cgst + sgst + igst);
      taxableTotal = r2(taxableTotal + taxable);
      cgstTotal = r2(cgstTotal + cgst);
      sgstTotal = r2(sgstTotal + sgst);
      igstTotal = r2(igstTotal + igst);
      return { ...it, taxable, cgst, sgst, igst, lineTotal };
    });

    if (parsed.deduct_stock) {
      for (const it of itemRows) {
        if (it.variant_id && it.packs > 0) {
          const decRes = await tx.productVariant.updateMany({
            where: {
              id: it.variant_id,
              tenant_id: tenantId,
              stock_packs: { gte: it.packs },
            },
            data: { stock_packs: { decrement: it.packs } },
          });
          if (decRes.count === 0) {
            throw new HttpError(
              409,
              `Insufficient stock on "${it.product_name}" to deduct ${it.packs} pack(s)`
            );
          }
        }
      }
    }

    const totalAmount = r2(taxableTotal + cgstTotal + sgstTotal + igstTotal);

    const dn = await tx.debitNote.create({
      data: {
        tenant_id: tenantId,
        debit_note_no: debitNoteNo,
        supplier_id: parsed.supplier_id,
        purchase_invoice_id: parsed.purchase_invoice_id ?? null,
        note_date: noteDate,
        reason: parsed.reason,
        remarks: parsed.remarks ?? null,
        tax_type: parsed.tax_type as TaxType,
        taxable_amount: dec(taxableTotal),
        cgst_amount: dec(cgstTotal),
        sgst_amount: dec(sgstTotal),
        igst_amount: dec(igstTotal),
        total_amount: dec(totalAmount),
        deduct_stock: parsed.deduct_stock,
        created_by: actorId,
        items: {
          create: itemRows.map((it) => ({
            tenant_id: tenantId,
            purchase_invoice_item_id: it.purchase_invoice_item_id ?? null,
            variant_id: it.variant_id ?? null,
            product_name: it.product_name,
            hsn_code: it.hsn_code,
            color: it.color,
            size_label: it.size_label,
            packs: it.packs,
            qty_pcs: it.qty_pcs,
            rate: dec(it.rate),
            taxable_amount: dec(it.taxable),
            gst_pct: dec(it.gst_pct),
            cgst_amount: dec(it.cgst),
            sgst_amount: dec(it.sgst),
            igst_amount: dec(it.igst),
            line_total: dec(it.lineTotal),
          })),
        },
      },
    });

    const log = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CREATE_DEBIT_NOTE',
        entity_type: 'DEBIT_NOTE',
        entity_id: dn.id,
        details_json: {
          debit_note_no: dn.debit_note_no,
          supplier_name: sup.firm_name,
          total_amount: totalAmount,
        },
      },
    });

    return { dn, log };
  });

  emitAuditCreated(tenantId, {
    id: created.log.id,
    actor_id: actorId,
    action_type: 'CREATE_DEBIT_NOTE',
    entity_type: 'DEBIT_NOTE',
    entity_id: created.dn.id,
    details_json: created.log.details_json,
    timestamp: created.log.timestamp.toISOString(),
  });
  if (parsed.deduct_stock) {
    emitInventoryUpdated(tenantId);
  }

  return created.dn;
}

export async function cancelDebitNote(
  tenantId: string,
  debitNoteId: string,
  actorId: string,
  reason = 'Cancelled'
) {
  const existing = await prisma.debitNote.findFirst({
    where: { id: debitNoteId, tenant_id: tenantId },
    include: { items: true },
  });
  if (!existing) throw new HttpError(404, 'Debit note not found');
  if (existing.status === CreditNoteStatus.CANCELLED) {
    throw new HttpError(409, 'Debit note is already cancelled');
  }

  await prisma.$transaction(async (tx) => {
    if (existing.deduct_stock) {
      for (const it of existing.items) {
        if (it.variant_id && it.packs > 0) {
          await tx.productVariant.updateMany({
            where: { id: it.variant_id, tenant_id: tenantId },
            data: { stock_packs: { increment: it.packs } },
          });
        }
      }
    }

    await tx.debitNote.updateMany({
      where: { id: debitNoteId, tenant_id: tenantId },
      data: {
        status: CreditNoteStatus.CANCELLED,
        cancelled_by: actorId,
        cancelled_at: new Date(),
        cancel_reason: reason,
      },
    });

    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CANCEL_DEBIT_NOTE',
        entity_type: 'DEBIT_NOTE',
        entity_id: debitNoteId,
        details_json: { debit_note_no: existing.debit_note_no, reason },
      },
    });
  });

  if (existing.deduct_stock) {
    emitInventoryUpdated(tenantId);
  }
  return { cancelled: true, id: debitNoteId };
}

// ============================================================================
// EXPENSE VOUCHERS
// ============================================================================

export async function listExpenses(
  tenantId: string,
  filters: { category?: string; from?: string; to?: string; q?: string } = {}
) {
  const q = filters.q?.trim();
  const fromDate = filters.from ? parseIstDateInput(filters.from) : undefined;
  const toDate = filters.to
    ? new Date(parseIstDateInput(filters.to).getTime() + 86_400_000)
    : undefined;

  const rows = await prisma.expenseVoucher.findMany({
    where: {
      tenant_id: tenantId,
      ...(filters.category ? { category: filters.category } : {}),
      ...(fromDate || toDate
        ? {
            expense_date: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lt: toDate } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { voucher_no: { contains: q, mode: 'insensitive' } },
              { vendor_name: { contains: q, mode: 'insensitive' } },
              { notes: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    include: {
      bank_account: {
        select: {
          id: true,
          bank_name: true,
          account_number: true,
          branch_name: true,
          ifsc_code: true,
        },
      },
    },
    orderBy: [{ expense_date: 'desc' }, { created_at: 'desc' }],
    take: 300,
  });

  return rows.map((e) => ({
    id: e.id,
    voucher_no: e.voucher_no,
    expense_date: e.expense_date,
    category: e.category,
    vendor_name: e.vendor_name,
    vendor_gstin: e.vendor_gstin,
    payment_mode: e.payment_mode,
    bank_account_id: e.bank_account_id ?? null,
    bank_account: e.bank_account
      ? { ...e.bank_account, label: formatBankAccountLabel(e.bank_account) }
      : null,
    taxable_amount: Number(e.taxable_amount),
    gst_pct: Number(e.gst_pct),
    cgst_amount: Number(e.cgst_amount),
    sgst_amount: Number(e.sgst_amount),
    igst_amount: Number(e.igst_amount),
    total_amount: Number(e.total_amount),
    itc_eligible: e.itc_eligible,
    notes: e.notes,
    created_at: e.created_at,
  }));
}

export async function createExpense(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = expenseCreateSchema.parse(rawBody);
  const expDate = parseIstDateInput(parsed.expense_date, false);
  const cgst = parsed.supply_type === 'INTRA' ? r2((parsed.taxable_amount * parsed.gst_pct) / 200) : 0;
  const sgst = parsed.supply_type === 'INTRA' ? r2((parsed.taxable_amount * parsed.gst_pct) / 200) : 0;
  const igst = parsed.supply_type === 'INTER' ? r2((parsed.taxable_amount * parsed.gst_pct) / 100) : 0;
  const total = r2(parsed.taxable_amount + cgst + sgst + igst);

  const created = await prisma.$transaction(async (tx) => {
    const count = await tx.expenseVoucher.count({ where: { tenant_id: tenantId } });
    const ist = new Date(Date.now() + IST_OFFSET_MIN * 60_000);
    const yr = String(ist.getUTCFullYear()).slice(-2);
    const voucherNo = `EXP-${yr}-${String(count + 1).padStart(4, '0')}`;

    const resolvedBankAccountId = await resolveBankAccountIdForMode(
      tx,
      tenantId,
      parsed.payment_mode,
      parsed.bank_account_id
    );

    const expense = await tx.expenseVoucher.create({
      data: {
        tenant_id: tenantId,
        voucher_no: voucherNo,
        expense_date: expDate,
        category: parsed.category,
        vendor_name: parsed.vendor_name ?? null,
        vendor_gstin: parsed.vendor_gstin ?? null,
        payment_mode: parsed.payment_mode,
        bank_account_id: resolvedBankAccountId,
        taxable_amount: dec(parsed.taxable_amount),
        gst_pct: dec(parsed.gst_pct),
        cgst_amount: dec(cgst),
        sgst_amount: dec(sgst),
        igst_amount: dec(igst),
        total_amount: dec(total),
        itc_eligible: parsed.itc_eligible,
        notes: parsed.notes ?? null,
        created_by: actorId,
      },
      include: {
        bank_account: {
          select: {
            id: true,
            bank_name: true,
            account_number: true,
            branch_name: true,
            ifsc_code: true,
          },
        },
      },
    });

    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CREATE_EXPENSE',
        entity_type: 'EXPENSE_VOUCHER',
        entity_id: expense.id,
        details_json: {
          voucher_no: expense.voucher_no,
          category: expense.category,
          total_amount: total,
        },
      },
    });

    return expense;
  });

  return {
    ...created,
    taxable_amount: Number(created.taxable_amount),
    gst_pct: Number(created.gst_pct),
    cgst_amount: Number(created.cgst_amount),
    sgst_amount: Number(created.sgst_amount),
    igst_amount: Number(created.igst_amount),
    total_amount: Number(created.total_amount),
  };
}

export async function deleteExpense(tenantId: string, expenseId: string, actorId: string) {
  const existing = await prisma.expenseVoucher.findFirst({
    where: { id: expenseId, tenant_id: tenantId },
    select: { id: true, voucher_no: true },
  });
  if (!existing) throw new HttpError(404, 'Expense voucher not found');

  await prisma.$transaction(async (tx) => {
    await tx.expenseVoucher.deleteMany({ where: { id: expenseId, tenant_id: tenantId } });
    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_EXPENSE',
        entity_type: 'EXPENSE_VOUCHER',
        entity_id: expenseId,
        details_json: { voucher_no: existing.voucher_no },
      },
    });
  });

  return { deleted_id: expenseId };
}
