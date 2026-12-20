import { CreditNoteStatus, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';
import { getInvoiceBalances } from './paymentService';

/**
 * Sales reporting from finalized invoices only (invoices exist only once a bill is finalized).
 * Credit notes (ACTIVE) dated inside the period are subtracted so returns never overstate sales.
 * All period boundaries are in India Standard Time.
 */

const IST_OFFSET_MIN = 330;
const toPaise = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const toRupees = (p: number) => Math.round(p) / 100;

export type ReportPreset = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'custom';

export interface ReportFilters {
  preset?: string;
  from?: string;
  to?: string;
  productId?: string;
  categoryId?: string;
  partyId?: string;
}

export interface ReportRange {
  preset: ReportPreset;
  from: Date;
  to: Date; // exclusive
  label: string;
  fromDate: string; // YYYY-MM-DD (IST)
  toDate: string; // YYYY-MM-DD (IST), inclusive
}

function istParts(d: Date) {
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth(), d: ist.getUTCDate(), dow: ist.getUTCDay() };
}

function istMidnight(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m, d) - IST_OFFSET_MIN * 60_000);
}

export function istDateKey(d: Date): string {
  const p = istParts(d);
  return `${p.y}-${String(p.m + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function istMonthKey(d: Date): string {
  return istDateKey(d).slice(0, 7);
}

function parseDateOnly(value: string, label: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) throw new HttpError(400, `${label} must be a date in YYYY-MM-DD format`);
  const date = istMidnight(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${label} is not a valid date`);
  return date;
}

export function resolveReportRange(filters: ReportFilters, now: Date = new Date()): ReportRange {
  const preset = (filters.preset ?? 'this_month') as ReportPreset;
  const t = istParts(now);
  const today = istMidnight(t.y, t.m, t.d);
  const day = 86_400_000;
  let from: Date;
  let to: Date;
  let label: string;
  switch (preset) {
    case 'today':
      from = today;
      to = new Date(today.getTime() + day);
      label = 'Today';
      break;
    case 'yesterday':
      from = new Date(today.getTime() - day);
      to = today;
      label = 'Yesterday';
      break;
    case 'this_week': {
      const sinceMonday = (t.dow + 6) % 7;
      from = new Date(today.getTime() - sinceMonday * day);
      to = new Date(today.getTime() + day);
      label = 'This Week';
      break;
    }
    case 'this_month':
      from = istMidnight(t.y, t.m, 1);
      to = new Date(today.getTime() + day);
      label = 'This Month';
      break;
    case 'last_month':
      from = istMidnight(t.m === 0 ? t.y - 1 : t.y, (t.m + 11) % 12, 1);
      to = istMidnight(t.y, t.m, 1);
      label = 'Last Month';
      break;
    case 'custom': {
      if (!filters.from || !filters.to) throw new HttpError(400, 'Select both From and To dates');
      from = parseDateOnly(filters.from, 'From date');
      to = new Date(parseDateOnly(filters.to, 'To date').getTime() + day);
      if (to <= from) throw new HttpError(400, 'To date must be on or after From date');
      if (to.getTime() - from.getTime() > 366 * 3 * day) {
        throw new HttpError(400, 'Custom range cannot exceed 3 years');
      }
      label = 'Custom Range';
      break;
    }
    default:
      throw new HttpError(400, 'Unknown report period');
  }
  return {
    preset,
    from,
    to,
    label,
    fromDate: istDateKey(from),
    toDate: istDateKey(new Date(to.getTime() - 1)),
  };
}

interface Bucket {
  key: string;
  label: string;
  bills: Set<string>;
  qty: number;
  gross: number; // paise
  discount: number;
  taxable: number;
  tax: number;
  total: number;
  credit_taxable: number;
  credit_tax: number;
  credit_total: number;
  credit_qty: number;
}

function newBucket(key: string, label: string): Bucket {
  return {
    key,
    label,
    bills: new Set(),
    qty: 0,
    gross: 0,
    discount: 0,
    taxable: 0,
    tax: 0,
    total: 0,
    credit_taxable: 0,
    credit_tax: 0,
    credit_total: 0,
    credit_qty: 0,
  };
}

function serializeBucket(b: Bucket) {
  return {
    key: b.key,
    label: b.label,
    bills: b.bills.size,
    quantity: b.qty - b.credit_qty,
    gross_amount: toRupees(b.gross),
    discount: toRupees(b.discount),
    taxable_amount: toRupees(b.taxable),
    gst: toRupees(b.tax),
    sales: toRupees(b.total),
    credit_notes: toRupees(b.credit_total),
    net_sales: toRupees(b.taxable - b.credit_taxable),
    net_total: toRupees(b.total - b.credit_total),
  };
}

async function loadPeriodData(tenantId: string, range: ReportRange, filters: ReportFilters) {
  const itemFilter: Prisma.SalesInvoiceItemWhereInput = {
    tenant_id: tenantId,
    ...(filters.productId ? { product_id: filters.productId } : {}),
    ...(filters.categoryId ? { category_id: filters.categoryId } : {}),
  };
  const invoiceWhere: Prisma.SalesInvoiceWhereInput = {
    tenant_id: tenantId,
    created_at: { gte: range.from, lt: range.to },
    ...(filters.partyId ? { order: { party_id: filters.partyId } } : {}),
  };

  const [invoices, creditNotes] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: invoiceWhere,
      select: {
        id: true,
        invoice_no: true,
        created_at: true,
        grand_total: true,
        total_discount: true,
        taxable_amount: true,
        cgst_amount: true,
        sgst_amount: true,
        igst_amount: true,
        order: {
          select: {
            party_id: true,
            party: { select: { firm_name: true } },
          },
        },
        items: {
          where: itemFilter,
          select: {
            product_id: true,
            category_id: true,
            product_name: true,
            item_style: true,
            qty_pcs: true,
            gross_amount: true,
            item_discount_amount: true,
            bill_discount_amount: true,
            taxable_amount: true,
            cgst_amount: true,
            sgst_amount: true,
            igst_amount: true,
            line_total: true,
            category: { select: { name: true } },
          },
        },
      },
      orderBy: { created_at: 'asc' },
    }),
    prisma.creditNote.findMany({
      where: {
        tenant_id: tenantId,
        status: CreditNoteStatus.ACTIVE,
        note_date: { gte: range.from, lt: range.to },
        ...(filters.partyId ? { party_id: filters.partyId } : {}),
      },
      select: {
        id: true,
        note_date: true,
        party_id: true,
        taxable_amount: true,
        total_tax: true,
        total_amount: true,
        party: { select: { firm_name: true } },
        items: {
          where:
            filters.productId || filters.categoryId
              ? {
                  OR: [
                    { invoice_item: itemFilter },
                    {
                      variant: {
                        ...(filters.productId ? { product_id: filters.productId } : {}),
                        ...(filters.categoryId ? { product: { category_id: filters.categoryId } } : {}),
                      },
                    },
                  ],
                }
              : {},
          select: {
            qty_pcs: true,
            taxable_amount: true,
            cgst_amount: true,
            sgst_amount: true,
            igst_amount: true,
            line_total: true,
            invoice_item: {
              select: {
                product_id: true,
                category_id: true,
                product_name: true,
                item_style: true,
                category: { select: { name: true } },
              },
            },
            variant: {
              select: {
                product_id: true,
                product: {
                  select: {
                    name: true,
                    category_id: true,
                    company: { select: { name: true } },
                    category: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
  ]);
  return { invoices, creditNotes };
}

export async function buildSalesReport(tenantId: string, filters: ReportFilters, now: Date = new Date()) {
  const range = resolveReportRange(filters, now);
  const { invoices, creditNotes } = await loadPeriodData(tenantId, range, filters);
  const itemScoped = Boolean(filters.productId || filters.categoryId);

  const byProduct = new Map<string, Bucket>();
  const byParty = new Map<string, Bucket>();
  const byCategory = new Map<string, Bucket>();
  const byDate = new Map<string, Bucket>();
  const get = (m: Map<string, Bucket>, key: string, label: string) => {
    let b = m.get(key);
    if (!b) {
      b = newBucket(key, label);
      m.set(key, b);
    }
    return b;
  };

  const totals = newBucket('total', 'Total');
  const productIds = new Set<string>();
  const billIds = new Set<string>();

  for (const inv of invoices) {
    if (itemScoped && inv.items.length === 0) continue;
    billIds.add(inv.id);
    const partyName = inv.order.party.firm_name;
    const partyBucket = get(byParty, inv.order.party_id, partyName);
    const dateKey = istDateKey(inv.created_at);
    const dateBucket = get(byDate, dateKey, dateKey);

    // Invoice-level figures (exact header totals when not filtering by product/category)
    const invTax = toPaise(inv.cgst_amount) + toPaise(inv.sgst_amount) + toPaise(inv.igst_amount);
    const invFig = itemScoped
      ? inv.items.reduce(
          (acc, it) => {
            acc.qty += it.qty_pcs;
            acc.gross += toPaise(it.gross_amount);
            acc.discount += toPaise(it.item_discount_amount) + toPaise(it.bill_discount_amount);
            acc.taxable += toPaise(it.taxable_amount);
            acc.tax += toPaise(it.cgst_amount) + toPaise(it.sgst_amount) + toPaise(it.igst_amount);
            acc.total += toPaise(it.line_total);
            return acc;
          },
          { qty: 0, gross: 0, discount: 0, taxable: 0, tax: 0, total: 0 }
        )
      : {
          qty: inv.items.reduce((s, it) => s + it.qty_pcs, 0),
          gross: inv.items.reduce((s, it) => s + toPaise(it.gross_amount), 0),
          discount: toPaise(inv.total_discount),
          taxable: toPaise(inv.taxable_amount),
          tax: invTax,
          total: toPaise(inv.grand_total),
        };

    for (const b of [totals, partyBucket, dateBucket]) {
      b.bills.add(inv.id);
      b.qty += invFig.qty;
      b.gross += invFig.gross;
      b.discount += invFig.discount;
      b.taxable += invFig.taxable;
      b.tax += invFig.tax;
      b.total += invFig.total;
    }

    for (const it of inv.items) {
      const pKey = it.product_id ?? `${it.product_name}::${it.item_style}`;
      productIds.add(pKey);
      const pb = get(byProduct, pKey, `${it.item_style} (${it.product_name})`);
      const cb = get(byCategory, it.category_id ?? 'uncategorised', it.category?.name ?? 'Uncategorised');
      const tax = toPaise(it.cgst_amount) + toPaise(it.sgst_amount) + toPaise(it.igst_amount);
      for (const b of [pb, cb]) {
        b.bills.add(inv.id);
        b.qty += it.qty_pcs;
        b.gross += toPaise(it.gross_amount);
        b.discount += toPaise(it.item_discount_amount) + toPaise(it.bill_discount_amount);
        b.taxable += toPaise(it.taxable_amount);
        b.tax += tax;
        b.total += toPaise(it.line_total);
      }
    }
  }

  let creditCount = 0;
  for (const cn of creditNotes) {
    if (itemScoped && cn.items.length === 0) continue;
    creditCount += 1;
    const partyName = cn.party.firm_name;
    const fig = itemScoped
      ? cn.items.reduce(
          (acc, it) => {
            acc.qty += it.qty_pcs;
            acc.taxable += toPaise(it.taxable_amount);
            acc.tax += toPaise(it.cgst_amount) + toPaise(it.sgst_amount) + toPaise(it.igst_amount);
            acc.total += toPaise(it.line_total);
            return acc;
          },
          { qty: 0, taxable: 0, tax: 0, total: 0 }
        )
      : {
          qty: cn.items.reduce((s, it) => s + it.qty_pcs, 0),
          taxable: toPaise(cn.taxable_amount),
          tax: toPaise(cn.total_tax),
          total: toPaise(cn.total_amount),
        };
    const dateKey = istDateKey(cn.note_date);
    for (const b of [totals, get(byParty, cn.party_id, partyName), get(byDate, dateKey, dateKey)]) {
      b.credit_qty += fig.qty;
      b.credit_taxable += fig.taxable;
      b.credit_tax += fig.tax;
      b.credit_total += fig.total;
    }
    for (const it of cn.items) {
      const ii = it.invoice_item ?? {
        product_id: it.variant?.product_id ?? null,
        category_id: it.variant?.product.category_id ?? null,
        product_name: it.variant?.product.company.name ?? 'Unknown',
        item_style: it.variant?.product.name ?? 'Unknown product',
        category: it.variant?.product.category ?? null,
      };
      const pKey = ii.product_id ?? `${ii.product_name}::${ii.item_style}`;
      const tax = toPaise(it.cgst_amount) + toPaise(it.sgst_amount) + toPaise(it.igst_amount);
      for (const b of [
        get(byProduct, pKey, `${ii.item_style} (${ii.product_name})`),
        get(byCategory, ii.category_id ?? 'uncategorised', ii.category?.name ?? 'Uncategorised'),
      ]) {
        b.credit_qty += it.qty_pcs;
        b.credit_taxable += toPaise(it.taxable_amount);
        b.credit_tax += tax;
        b.credit_total += toPaise(it.line_total);
      }
    }
  }

  // Payments received in the period & outstanding on the period's invoices
  let amountReceived: number | null = null;
  let outstanding: number | null = null;
  if (!itemScoped) {
    const paid = await prisma.payment.aggregate({
      where: {
        tenant_id: tenantId,
        paid_at: { gte: range.from, lt: range.to },
        ...(filters.partyId ? { party_id: filters.partyId } : {}),
      },
      _sum: { amount: true },
    });
    amountReceived = toRupees(toPaise(paid._sum.amount));
    const balances = await getInvoiceBalances(tenantId, [...billIds]);
    outstanding = toRupees([...balances.values()].reduce((s, b) => s + toPaise(b.balance), 0));
  }

  const sortDesc = (m: Map<string, Bucket>) =>
    [...m.values()].map(serializeBucket).sort((a, b) => b.net_total - a.net_total);

  return {
    range: {
      preset: range.preset,
      label: range.label,
      from: range.fromDate,
      to: range.toDate,
    },
    filters: {
      productId: filters.productId ?? null,
      categoryId: filters.categoryId ?? null,
      partyId: filters.partyId ?? null,
    },
    kpis: {
      total_sales: toRupees(totals.total),
      total_bills: totals.bills.size,
      total_products_sold: productIds.size,
      total_quantity_sold: totals.qty - totals.credit_qty,
      gross_amount: toRupees(totals.gross),
      total_discounts: toRupees(totals.discount),
      gst_collected: toRupees(totals.tax - totals.credit_tax),
      gst_on_sales: toRupees(totals.tax),
      gst_reversed: toRupees(totals.credit_tax),
      taxable_sales: toRupees(totals.taxable),
      credit_notes_count: creditCount,
      credit_notes_total: toRupees(totals.credit_total),
      net_sales: toRupees(totals.taxable - totals.credit_taxable),
      net_sales_incl_gst: toRupees(totals.total - totals.credit_total),
      amount_received: amountReceived,
      outstanding_amount: outstanding,
    },
    by_product: sortDesc(byProduct),
    by_party: sortDesc(byParty),
    by_category: sortDesc(byCategory),
    by_date: [...byDate.values()].map(serializeBucket).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

/** Chart series for the Graph Reports page. */
export async function buildChartData(tenantId: string, filters: ReportFilters, now: Date = new Date()) {
  const report = await buildSalesReport(tenantId, filters, now);
  const range = resolveReportRange(filters, now);

  // Daily series with every day in range present (zero-filled)
  const days: string[] = [];
  for (let t = range.from.getTime(); t < range.to.getTime(); t += 86_400_000) {
    days.push(istDateKey(new Date(t + 3_600_000)));
  }
  const dayMap = new Map(report.by_date.map((d) => [d.key, d]));
  const daily = days.map((d) => {
    const b = dayMap.get(d);
    return {
      date: d,
      sales: b?.net_total ?? 0,
      net_sales: b?.net_sales ?? 0,
      discount: b?.discount ?? 0,
      gst: b?.gst ?? 0,
      bills: b?.bills ?? 0,
    };
  });

  // Monthly: the 12 months ending with the range end, independent of the short preset
  const end = new Date(range.to.getTime() - 1);
  const endParts = { y: Number(istMonthKey(end).slice(0, 4)), m: Number(istMonthKey(end).slice(5, 7)) - 1 };
  const monthStart = istMidnight(endParts.m >= 11 ? endParts.y : endParts.y - 1, (endParts.m + 1) % 12, 1);
  const monthly = await monthlySeries(tenantId, monthStart, range.to, filters);

  // Sales growth: month-over-month % change of net sales
  const growth = monthly.map((m, i) => {
    const prev = i > 0 ? monthly[i - 1].net_sales : null;
    return {
      month: m.month,
      net_sales: m.net_sales,
      growth_pct: prev && prev !== 0 ? Math.round(((m.net_sales - prev) / Math.abs(prev)) * 1000) / 10 : null,
    };
  });

  return {
    range: report.range,
    kpis: report.kpis,
    daily,
    monthly,
    growth,
    by_product: report.by_product.slice(0, 10),
    by_category: report.by_category,
    by_party: report.by_party.slice(0, 10),
  };
}

async function monthlySeries(tenantId: string, from: Date, to: Date, filters: ReportFilters) {
  const months: string[] = [];
  const cursor = istParts(from);
  let y = cursor.y;
  let m = cursor.m;
  while (istMidnight(y, m, 1) < to) {
    months.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  const range: ReportRange = {
    preset: 'custom',
    from,
    to,
    label: '',
    fromDate: istDateKey(from),
    toDate: istDateKey(new Date(to.getTime() - 1)),
  };
  const { invoices, creditNotes } = await loadPeriodData(tenantId, range, filters);
  const itemScoped = Boolean(filters.productId || filters.categoryId);
  const acc = new Map(
    months.map((k) => [k, { sales: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, discount: 0, credit_total: 0, credit_taxable: 0, credit_tax: 0 }])
  );
  for (const inv of invoices) {
    if (itemScoped && inv.items.length === 0) continue;
    const a = acc.get(istMonthKey(inv.created_at));
    if (!a) continue;
    if (itemScoped) {
      for (const it of inv.items) {
        a.sales += toPaise(it.line_total);
        a.taxable += toPaise(it.taxable_amount);
        a.cgst += toPaise(it.cgst_amount);
        a.sgst += toPaise(it.sgst_amount);
        a.igst += toPaise(it.igst_amount);
        a.discount += toPaise(it.item_discount_amount) + toPaise(it.bill_discount_amount);
      }
    } else {
      a.sales += toPaise(inv.grand_total);
      a.taxable += toPaise(inv.taxable_amount);
      a.cgst += toPaise(inv.cgst_amount);
      a.sgst += toPaise(inv.sgst_amount);
      a.igst += toPaise(inv.igst_amount);
      a.discount += toPaise(inv.total_discount);
    }
  }
  for (const cn of creditNotes) {
    const a = acc.get(istMonthKey(cn.note_date));
    if (!a) continue;
    if (itemScoped) {
      for (const it of cn.items) {
        a.credit_total += toPaise(it.line_total);
        a.credit_taxable += toPaise(it.taxable_amount);
        a.credit_tax += toPaise(it.cgst_amount) + toPaise(it.sgst_amount) + toPaise(it.igst_amount);
      }
    } else {
      a.credit_total += toPaise(cn.total_amount);
      a.credit_taxable += toPaise(cn.taxable_amount);
      a.credit_tax += toPaise(cn.total_tax);
    }
  }
  return months.map((month) => {
    const a = acc.get(month)!;
    return {
      month,
      sales: toRupees(a.sales - a.credit_total),
      net_sales: toRupees(a.taxable - a.credit_taxable),
      discount: toRupees(a.discount),
      cgst: toRupees(a.cgst),
      sgst: toRupees(a.sgst),
      igst: toRupees(a.igst),
      gst_reversed: toRupees(a.credit_tax),
      credit_notes: toRupees(a.credit_total),
    };
  });
}

// ---------- Export ----------

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function salesReportToCsv(report: Awaited<ReturnType<typeof buildSalesReport>>): string {
  const lines: string[] = [];
  const row = (...cells: unknown[]) => lines.push(cells.map(csvCell).join(','));
  row('Sales Report', report.range.label, `${report.range.from} to ${report.range.to}`);
  row();
  row('Metric', 'Value');
  const k = report.kpis;
  row('Total Bills', k.total_bills);
  row('Total Amount', k.total_sales);
  const section = (title: string, rows: ReturnType<typeof serializeBucket>[]) => {
    row();
    row(title);
    row('Name', 'Total Bills', 'Total Amount');
    for (const r of rows) {
      row(r.label, r.bills, r.sales);
    }
  };
  section('Sales by Product', report.by_product);
  section('Sales by Party', report.by_party);
  section('Sales by Category', report.by_category);
  section('Sales by Date', report.by_date);
  // BOM so Excel opens the file as UTF-8 (₹ and Indian names)
  return `﻿${lines.join('\r\n')}\r\n`;
}
