import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Prisma, Role, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { loadAccountingDataset } from '../src/services/accountingNormalizer';
import { buildReceiptVouchersSheet } from '../src/services/accountingExportService';
import {
  buildCashOrBankBookSheet,
  buildDayBookSheet,
  buildOutstandingReceivableSheet,
  buildPartyLedgerSheet,
  loadExtendedAccountingData,
} from '../src/services/miracleReportsService';
import {
  getInvoiceBalances,
  getPartyAccountSummary,
} from '../src/services/paymentService';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';
import { accountingFiltersSchema } from '../src/validators/accountingSchemas';

interface StoreInvoice {
  id: string;
  tenant_id: string;
  invoice_no: string;
  order_id: string;
  party_id: string;
  grand_total: number;
  created_at: Date;
}

interface StorePayment {
  id: string;
  tenant_id: string;
  receipt_no: string | null;
  invoice_id: string | null;
  party_id: string;
  amount: number;
  unallocated_amount: number;
  mode: string;
  reference: string | null;
  notes: string | null;
  paid_at: Date;
  created_by: string;
  created_at: Date;
}

interface StoreAllocation {
  id: string;
  tenant_id: string;
  payment_id: string;
  invoice_id: string;
  allocated_amount: number;
  created_at: Date;
}

describe('Party Payments (FIFO Lump-Sum, Excel Exports & Full Audit Reconciliation)', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_A = 'tenant-a';
  const TENANT_B = 'tenant-b';
  const ADMIN_A = '11111111-1111-4111-8111-111111111101';
  const WORKER_A = '11111111-1111-4111-8111-111111111102';
  const PARTY_A = '22222222-2222-4222-8222-222222222201';
  const PARTY_B = '22222222-2222-4222-8222-222222222202';

  const partiesStore = [
    {
      id: PARTY_A,
      tenant_id: TENANT_A,
      firm_name: 'Shree Ganesh Textiles',
      owner_name: 'Mahesh Shah',
      city: 'Pune',
      state: 'Maharashtra',
      mobile: '9822112233',
      gstin: '27ABCDE1234F1Z5',
      opening_balance: 0,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
    {
      id: PARTY_B,
      tenant_id: TENANT_B,
      firm_name: 'Other Tenant Shop',
      owner_name: 'Other',
      city: 'Surat',
      state: 'Gujarat',
      mobile: '9999999999',
      gstin: '',
      opening_balance: 0,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
  ];

  // 3 sales invoices for Party A: ₹20,000 + ₹25,000 + ₹30,000 = ₹75,000 total
  const invoicesStore: StoreInvoice[] = [
    {
      id: 'inv-001',
      tenant_id: TENANT_A,
      invoice_no: 'INV-001',
      order_id: 'ord-001',
      party_id: PARTY_A,
      grand_total: 20000,
      created_at: new Date('2026-12-01T06:00:00.000Z'),
    },
    {
      id: 'inv-002',
      tenant_id: TENANT_A,
      invoice_no: 'INV-002',
      order_id: 'ord-002',
      party_id: PARTY_A,
      grand_total: 25000,
      created_at: new Date('2026-12-05T06:00:00.000Z'),
    },
    {
      id: 'inv-003',
      tenant_id: TENANT_A,
      invoice_no: 'INV-003',
      order_id: 'ord-003',
      party_id: PARTY_A,
      grand_total: 30000,
      created_at: new Date('2026-12-10T06:00:00.000Z'),
    },
    {
      id: 'inv-tenant-b',
      tenant_id: TENANT_B,
      invoice_no: 'INV-B01',
      order_id: 'ord-b01',
      party_id: PARTY_B,
      grand_total: 99999,
      created_at: new Date('2026-12-10T06:00:00.000Z'),
    },
  ];

  const paymentsStore: StorePayment[] = [];
  const allocationsStore: StoreAllocation[] = [];
  const settingsSeq = new Map<string, number>([
    [TENANT_A, 0],
    [TENANT_B, 0],
  ]);

  const enrichInvoice = (inv: StoreInvoice) => {
    const party = partiesStore.find((p) => p.id === inv.party_id)!;
    return {
      ...inv,
      calc_version: 2,
      tax_type: TaxType.CGST_SGST,
      place_of_supply: party.state,
      subtotal: inv.grand_total,
      taxable_amount: inv.grand_total,
      gross_amount: inv.grand_total,
      item_discount_total: 0,
      bill_discount_total: 0,
      total_discount: 0,
      charges_total: 0,
      discount_amount: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      round_off: 0,
      charges_json: [],
      snapshot_json: {
        calc_version: 2,
        place_of_supply: party.state,
        buyer: { shop_name: party.firm_name, gstin: party.gstin, state: party.state },
      },
      order: {
        order_number: inv.order_id.toUpperCase(),
        party_id: inv.party_id,
        shipping_date: null,
        dispatched_at: null,
        transport_name: null,
        no_of_parcels: null,
        party,
      },
      items: [],
    };
  };

  const enrichPayment = (pay: StorePayment) => {
    const party = partiesStore.find((p) => p.id === pay.party_id)!;
    const inv = pay.invoice_id ? invoicesStore.find((i) => i.id === pay.invoice_id) ?? null : null;
    const allocs = allocationsStore
      .filter((a) => a.payment_id === pay.id)
      .map((a) => ({
        ...a,
        invoice: invoicesStore.find((i) => i.id === a.invoice_id)!,
      }));
    return {
      ...pay,
      party,
      invoice: inv,
      allocations: allocs,
      creator: { username: 'admin', worker_profile: { full_name: 'Shop Owner' } },
    };
  };

  function matchDate(d: Date, filter: unknown): boolean {
    if (!filter || typeof filter !== 'object') return true;
    const f = filter as { gte?: Date; lte?: Date; lt?: Date };
    if (f.gte && d < f.gte) return false;
    if (f.lte && d > f.lte) return false;
    if (f.lt && d >= f.lt) return false;
    return true;
  }

  // Save originals so we restore cleanly after tests
  const savedFns: Array<() => void> = [];
  function patch<T extends object, K extends keyof T>(obj: T, key: K, impl: unknown) {
    const prev = obj[key];
    (obj as Record<string, unknown>)[key as string] = impl;
    savedFns.push(() => {
      (obj as Record<string, unknown>)[key as string] = prev;
    });
  }

  before(async () => {
    invalidatePermissionCache();

    // $transaction executes callback directly against mocked prisma
    patch(prisma, '$transaction', async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));

    // $queryRaw handles SELECT ... FROM "parties" ... FOR UPDATE
    patch(prisma, '$queryRaw', async (sqlObj: { values?: unknown[] }) => {
      const vals = sqlObj.values ?? [];
      const partyId = String(vals[0] ?? '');
      const tenantId = String(vals[1] ?? '');
      const p = partiesStore.find((x) => x.id === partyId && x.tenant_id === tenantId);
      return p ? [{ id: p.id, firm_name: p.firm_name }] : [];
    });

    patch(prisma.user, 'findUnique', async ({ where }: { where: { id?: string } }) => {
      const tenant = {
        id: TENANT_A,
        slug: 'shop-a',
        shop_name: 'Alpha Wholesale',
        status: 'ACTIVE',
        plan: 'FREE_TRIAL',
        trial_ends_at: null,
        shop_settings: null,
      };
      if (where.id === ADMIN_A) {
        return {
          id: ADMIN_A,
          tenant_id: TENANT_A,
          tenant,
          username: 'admin',
          role: Role.ADMIN,
          profile_completed: true,
          is_active: true,
          token_version: 0,
        };
      }
      if (where.id === WORKER_A) {
        return {
          id: WORKER_A,
          tenant_id: TENANT_A,
          tenant,
          username: 'worker',
          role: Role.WORKER,
          profile_completed: true,
          is_active: true,
          token_version: 0,
        };
      }
      return null;
    });

    patch(prisma.rolePermission, 'findMany', async () => []);
    patch(prisma.bankAccount, 'findFirst', async () => null);
    patch(prisma.bankAccount, 'findMany', async () => []);

    patch(prisma.shopSettings, 'findUnique', async ({ where }: { where: { tenant_id?: string } }) => ({
      id: 'settings-1',
      tenant_id: where.tenant_id ?? TENANT_A,
      firm_name: 'Alpha Wholesale',
      address: 'Market Road, Pune',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      gst_slab_threshold: 2500,
      gst_rate_low: 5,
      gst_rate_high: 18,
      receipt_prefix: 'RCPT',
      receipt_seq: settingsSeq.get(where.tenant_id ?? TENANT_A) ?? 0,
      opening_cash_balance: 0,
      opening_bank_balance: 0,
      accounting_config_json: null,
    }));

    patch(prisma.shopSettings, 'upsert', async ({ where }: { where: { tenant_id: string } }) => {
      const next = (settingsSeq.get(where.tenant_id) ?? 0) + 1;
      settingsSeq.set(where.tenant_id, next);
      return { receipt_prefix: 'RCPT', receipt_seq: next };
    });

    patch(prisma.party, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      return partiesStore.find((p) => p.id === where.id && p.tenant_id === where.tenant_id) ?? null;
    });

    patch(prisma.party, 'findMany', async ({ where }: { where?: { tenant_id?: string; is_active?: boolean } }) => {
      return partiesStore.filter((p) => {
        if (where?.tenant_id && p.tenant_id !== where.tenant_id) return false;
        if (where?.is_active !== undefined && p.is_active !== where.is_active) return false;
        return true;
      });
    });

    patch(prisma.salesInvoice, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string; order?: { party_id?: string } } }) => {
      const inv = invoicesStore.find((i) => {
        if (where.id && i.id !== where.id) return false;
        if (where.tenant_id && i.tenant_id !== where.tenant_id) return false;
        if (where.order?.party_id && i.party_id !== where.order.party_id) return false;
        return true;
      });
      return inv ? enrichInvoice(inv) : null;
    });

    patch(prisma.salesInvoice, 'findMany', async ({ where }: { where?: { tenant_id?: string; id?: { in?: string[] }; order?: { party_id?: string }; created_at?: unknown } }) => {
      return invoicesStore
        .filter((i) => {
          if (where?.tenant_id && i.tenant_id !== where.tenant_id) return false;
          if (where?.id?.in && !where.id.in.includes(i.id)) return false;
          if (where?.order?.party_id && i.party_id !== where.order.party_id) return false;
          if (!matchDate(i.created_at, where?.created_at)) return false;
          return true;
        })
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
        .map(enrichInvoice);
    });

    patch(prisma.creditNote, 'findMany', async () => []);
    patch(prisma.creditNote, 'groupBy', async () => []);

    patch(prisma.payment, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      const found = paymentsStore.find((p) => p.id === where.id && p.tenant_id === where.tenant_id);
      return found ? enrichPayment(found) : null;
    });

    patch(prisma.payment, 'findMany', async ({ where }: { where?: { tenant_id?: string; party_id?: string; invoice_id?: unknown; paid_at?: unknown; allocations?: { none?: unknown }; AND?: Array<Record<string, unknown>> } }) => {
      const checkCond = (p: StorePayment, cond: Record<string, unknown>): boolean => {
        if (cond.tenant_id && p.tenant_id !== cond.tenant_id) return false;
        if (cond.party_id && p.party_id !== cond.party_id) return false;
        if (!matchDate(p.paid_at, cond.paid_at)) return false;
        if (cond.invoice_id && typeof cond.invoice_id === 'object' && 'not' in (cond.invoice_id as object)) {
          if (p.invoice_id === null) return false;
        }
        if (cond.allocations && typeof cond.allocations === 'object' && 'none' in (cond.allocations as object)) {
          if (allocationsStore.some((a) => a.payment_id === p.id)) return false;
        }
        if (cond.mode && typeof cond.mode === 'object') {
          const mf = cond.mode as { equals?: string; in?: string[] };
          if (mf.equals && p.mode.toUpperCase() !== mf.equals.toUpperCase()) return false;
          if (mf.in && !mf.in.map((x) => x.toUpperCase()).includes(p.mode.toUpperCase())) return false;
        }
        return true;
      };
      return paymentsStore
        .filter((p) => {
          if (where?.AND) {
            return where.AND.every((c) => checkCond(p, c));
          }
          return checkCond(p, (where ?? {}) as Record<string, unknown>);
        })
        .map(enrichPayment);
    });

    patch(prisma.payment, 'groupBy', async ({ where }: { where?: { tenant_id?: string; invoice_id?: { in?: string[] }; allocations?: { none?: unknown } } }) => {
      const sums = new Map<string, number>();
      for (const p of paymentsStore) {
        if (where?.tenant_id && p.tenant_id !== where.tenant_id) continue;
        if (!p.invoice_id) continue;
        if (where?.invoice_id?.in && !where.invoice_id.in.includes(p.invoice_id)) continue;
        if (where?.allocations && 'none' in where.allocations) {
          if (allocationsStore.some((a) => a.payment_id === p.id)) continue;
        }
        sums.set(p.invoice_id, (sums.get(p.invoice_id) ?? 0) + p.amount);
      }
      return [...sums.entries()].map(([invoice_id, amt]) => ({
        invoice_id,
        _sum: { amount: new Prisma.Decimal(amt.toFixed(2)) },
      }));
    });

    patch(prisma.payment, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: StorePayment = {
        id: crypto.randomUUID(),
        tenant_id: String(data.tenant_id),
        receipt_no: data.receipt_no ? String(data.receipt_no) : null,
        invoice_id: data.invoice_id ? String(data.invoice_id) : null,
        party_id: String(data.party_id),
        amount: Number(data.amount),
        unallocated_amount: Number(data.unallocated_amount ?? 0),
        mode: String(data.mode),
        reference: data.reference ? String(data.reference) : null,
        notes: data.notes ? String(data.notes) : null,
        paid_at: data.paid_at instanceof Date ? data.paid_at : new Date(String(data.paid_at)),
        created_by: String(data.created_by),
        created_at: new Date(),
      };
      paymentsStore.push(row);
      return row;
    });

    patch(prisma.payment, 'delete', async ({ where }: { where: { id: string } }) => {
      const idx = paymentsStore.findIndex((p) => p.id === where.id);
      if (idx === -1) throw new Error('Payment not found');
      const [removed] = paymentsStore.splice(idx, 1);
      // Cascade delete PaymentAllocation rows
      for (let i = allocationsStore.length - 1; i >= 0; i--) {
        if (allocationsStore[i].payment_id === removed.id) {
          allocationsStore.splice(i, 1);
        }
      }
      return removed;
    });

    patch(prisma.paymentAllocation, 'findMany', async ({ where }: { where?: { tenant_id?: string; payment?: { party_id?: string } } }) => {
      return allocationsStore.filter((a) => {
        if (where?.tenant_id && a.tenant_id !== where.tenant_id) return false;
        if (where?.payment?.party_id) {
          const pay = paymentsStore.find((p) => p.id === a.payment_id);
          if (!pay || pay.party_id !== where.payment.party_id) return false;
        }
        return true;
      });
    });

    patch(prisma.paymentAllocation, 'groupBy', async ({ where }: { where?: { tenant_id?: string; invoice_id?: { in?: string[] } } }) => {
      const sums = new Map<string, number>();
      for (const a of allocationsStore) {
        if (where?.tenant_id && a.tenant_id !== where.tenant_id) continue;
        if (where?.invoice_id?.in && !where.invoice_id.in.includes(a.invoice_id)) continue;
        sums.set(a.invoice_id, (sums.get(a.invoice_id) ?? 0) + a.allocated_amount);
      }
      return [...sums.entries()].map(([invoice_id, amt]) => ({
        invoice_id,
        _sum: { allocated_amount: new Prisma.Decimal(amt.toFixed(2)) },
      }));
    });

    patch(prisma.paymentAllocation, 'createMany', async ({ data }: { data: Array<Record<string, unknown>> }) => {
      for (const d of data) {
        allocationsStore.push({
          id: crypto.randomUUID(),
          tenant_id: String(d.tenant_id),
          payment_id: String(d.payment_id),
          invoice_id: String(d.invoice_id),
          allocated_amount: Number(d.allocated_amount),
          created_at: new Date(),
        });
      }
      return { count: data.length };
    });

    patch(prisma.activityLog, 'create', async ({ data }: { data: Record<string, unknown> }) => ({
      id: crypto.randomUUID(),
      timestamp: new Date(),
      ...data,
    }));

    // Empty extended accounting tables for reconciliation checks
    patch(prisma.supplier, 'findMany', async () => []);
    patch(prisma.purchaseInvoice, 'findMany', async () => []);
    patch(prisma.debitNote, 'findMany', async () => []);
    patch(prisma.supplierPayment, 'findMany', async () => []);
    patch(prisma.expenseVoucher, 'findMany', async () => []);

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    for (const restore of savedFns.reverse()) restore();
    invalidatePermissionCache();
  });

  it('auto-settles FIFO across 3 bills, handles advance overpayment, reconciles to ₹0.00 across all Miracle reports, reverses cleanly, and exports valid Excel files', async () => {
    const adminCookie = `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: ADMIN_A, role: Role.ADMIN, tv: 0, tid: TENANT_A })}`;
    const workerCookie = `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: WORKER_A, role: Role.WORKER, tv: 0, tid: TENANT_A })}`;

    // 1. Record ONE lump-sum ₹50,000 payment via UPI
    const res1 = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        party_id: PARTY_A,
        amount: 50000,
        mode: 'UPI',
        paid_at: '2026-12-15',
        reference: 'UTR50000UPI',
        notes: 'Lump sum via PhonePe',
      }),
    });
    assert.equal(res1.status, 201);
    const body1 = await res1.json();
    assert.equal(body1.payment.receipt_no, 'RCPT-0001');
    assert.equal(body1.payment.unallocated_amount, 0);
    assert.equal(paymentsStore.length, 1);

    // Check FIFO allocations: INV-001 (20k PAID), INV-002 (25k PAID), INV-003 (5k PARTIAL)
    assert.equal(body1.settled_bills.length, 3);
    assert.deepEqual(body1.settled_bills[0], {
      invoice_id: 'inv-001',
      invoice_no: 'INV-001',
      allocated_amount: 20000,
      remaining_balance: 0,
      status: 'PAID',
    });
    assert.deepEqual(body1.settled_bills[1], {
      invoice_id: 'inv-002',
      invoice_no: 'INV-002',
      allocated_amount: 25000,
      remaining_balance: 0,
      status: 'PAID',
    });
    assert.deepEqual(body1.settled_bills[2], {
      invoice_id: 'inv-003',
      invoice_no: 'INV-003',
      allocated_amount: 5000,
      remaining_balance: 25000,
      status: 'PARTIAL',
    });

    const summaryAfter1 = await getPartyAccountSummary(TENANT_A, PARTY_A);
    assert.equal(summaryAfter1.total_billed, 75000);
    assert.equal(summaryAfter1.total_paid, 50000);
    assert.equal(summaryAfter1.remaining_due, 25000);
    assert.equal(summaryAfter1.advance_credit, 0);
    assert.equal(summaryAfter1.unpaid_invoices_count, 1);

    const balAfter1 = await getInvoiceBalances(TENANT_A, ['inv-001', 'inv-002', 'inv-003']);
    assert.equal(balAfter1.get('inv-001')!.status, 'PAID');
    assert.equal(balAfter1.get('inv-002')!.status, 'PAID');
    assert.equal(balAfter1.get('inv-003')!.status, 'PARTIAL');
    assert.equal(balAfter1.get('inv-003')!.balance, 25000);

    // 2. Record second ₹30,000 payment via NET_BANKING -> settles INV-003 & creates ₹5,000 Advance Credit
    const res2 = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        party_id: PARTY_A,
        amount: 30000,
        mode: 'NET_BANKING',
        paid_at: '2026-12-20',
        reference: 'NEFT30000REF',
      }),
    });
    assert.equal(res2.status, 201);
    const body2 = await res2.json();
    assert.equal(body2.payment.receipt_no, 'RCPT-0002');
    assert.equal(body2.payment.unallocated_amount, 5000);
    assert.equal(body2.settled_bills.length, 1);
    assert.equal(body2.settled_bills[0].invoice_no, 'INV-003');
    assert.equal(body2.settled_bills[0].allocated_amount, 25000);
    assert.equal(body2.settled_bills[0].status, 'PAID');

    const summaryAfter2 = await getPartyAccountSummary(TENANT_A, PARTY_A);
    assert.equal(summaryAfter2.total_paid, 80000);
    assert.equal(summaryAfter2.remaining_due, 0);
    assert.equal(summaryAfter2.advance_credit, 5000);
    assert.equal(summaryAfter2.net_balance, -5000);
    assert.equal(summaryAfter2.status, 'ADVANCE');

    // 3. Audit Reconciliation Check across ALL accounting & Miracle reports (₹0.00 discrepancy!)
    const filters = accountingFiltersSchema.parse({ from: '2026-12-01', to: '2026-12-31' });
    const ds = await loadAccountingDataset(TENANT_A, filters);
    const ext = await loadExtendedAccountingData(ds, filters);

    // 3a. Receipt Vouchers shows both lump-sum payments once with Receipt No & Adjusted Bills
    const receiptSheet = buildReceiptVouchersSheet(ds);
    assert.equal(receiptSheet.rows.length, 2);
    assert.equal(receiptSheet.totalsRow?.Amount_Received, 80000);
    assert.equal(receiptSheet.rows[0].Receipt_No, 'RCPT-0001');
    assert.equal(receiptSheet.rows[0].Adjusted_Against_Bills, 'INV-001, INV-002, INV-003');
    assert.equal(receiptSheet.rows[1].Receipt_No, 'RCPT-0002');
    assert.match(String(receiptSheet.rows[1].Adjusted_Against_Bills), /INV-003/);
    assert.match(String(receiptSheet.rows[1].Adjusted_Against_Bills), /5000\.00/);

    // 3b. Day Book, Bank Book & Cash Book
    const dayBook = buildDayBookSheet(ds, ext, filters);
    const dayBookReceipts = dayBook.rows.filter((r) => r.Voucher_Type === 'Receipt');
    assert.equal(dayBookReceipts.length, 2);
    assert.equal(dayBookReceipts[0].Debit_Dr, 50000);
    assert.equal(dayBookReceipts[1].Debit_Dr, 30000);

    const bankBook = buildCashOrBankBookSheet(ds, ext, 'BANK');
    assert.equal(bankBook.totalsRow?.Receipt_Dr, 80000);
    assert.equal(bankBook.totalsRow?.Running_Balance, 80000);

    const cashBook = buildCashOrBankBookSheet(ds, ext, 'CASH');
    assert.equal(cashBook.totalsRow?.Receipt_Dr, 0);

    // 3c. Party-Wise Ledger Closing Balance === Outstanding Receivable Total === getPartyAccountSummary().net_balance
    const partyLedger = buildPartyLedgerSheet(ds, ext, filters);
    const closingRow = partyLedger.rows.find(
      (r) => r.Account_Name === 'Shree Ganesh Textiles' && r.Voucher_Type === 'Closing Balance'
    );
    assert.ok(closingRow);
    assert.equal(closingRow.Running_Balance, '5000.00 Cr'); // net_balance = -5000

    const receivableSheet = await buildOutstandingReceivableSheet(ds, ext, filters);
    const receivableTotal = Number(receivableSheet.totalsRow?.Balance_Due);
    assert.equal(receivableTotal, summaryAfter2.net_balance); // exact -5000 === -5000 (₹0.00 discrepancy!)

    // 4. Multi-tenant isolation check
    const summariesRes = await fetch(`${baseUrl}/api/payments/party-summaries`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(summariesRes.status, 200);
    const summariesJson = await summariesRes.json();
    assert.equal(summariesJson.parties.length, 1);
    assert.equal(summariesJson.parties[0].party_id, PARTY_A);

    // 5. Excel export endpoints return valid .xlsx files with accurate totals
    const sumXlsxRes = await fetch(`${baseUrl}/api/payments/export/party-summaries`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(sumXlsxRes.status, 200);
    assert.match(sumXlsxRes.headers.get('content-disposition') ?? '', /Party_Wise_Payments_Summary\.xlsx/);
    const sumWb = new ExcelJS.Workbook();
    await sumWb.xlsx.load(Buffer.from(await sumXlsxRes.arrayBuffer()) as unknown as Parameters<typeof sumWb.xlsx.load>[0]);
    const sumWs = sumWb.worksheets[0];
    assert.equal(sumWs.getRow(2).getCell(1).value, 'Shree Ganesh Textiles');
    assert.equal(sumWs.getRow(3).getCell(5).value, 75000); // Total Billed
    assert.equal(sumWs.getRow(3).getCell(7).value, 80000); // Total Paid
    assert.equal(sumWs.getRow(3).getCell(9).value, 5000); // Advance Credit

    const histXlsxRes = await fetch(`${baseUrl}/api/payments/export/history`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(histXlsxRes.status, 200);
    assert.match(histXlsxRes.headers.get('content-disposition') ?? '', /Received_Payments_Register\.xlsx/);
    const histWb = new ExcelJS.Workbook();
    await histWb.xlsx.load(Buffer.from(await histXlsxRes.arrayBuffer()) as unknown as Parameters<typeof histWb.xlsx.load>[0]);
    const histWs = histWb.worksheets[0];
    assert.equal(histWs.getRow(4).getCell(4).value, 80000); // Totals Row Amount Received
    assert.equal(histWs.getRow(4).getCell(9).value, 5000); // Totals Row Unallocated Advance (shifted +1 for Bank Account column)

    // 6. RBAC: Worker cannot delete payment; Admin delete reverses cleanly and reopens invoices
    const workerDel = await fetch(`${baseUrl}/api/payments/${body2.payment.id}`, {
      method: 'DELETE',
      headers: { Cookie: workerCookie },
    });
    assert.equal(workerDel.status, 403);

    const adminDel2 = await fetch(`${baseUrl}/api/payments/${body2.payment.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminDel2.status, 200);

    const afterRev2 = await getPartyAccountSummary(TENANT_A, PARTY_A);
    assert.equal(afterRev2.remaining_due, 25000);
    assert.equal(afterRev2.advance_credit, 0);
    const balRev2 = await getInvoiceBalances(TENANT_A, ['inv-003']);
    assert.equal(balRev2.get('inv-003')!.status, 'PARTIAL');
    assert.equal(balRev2.get('inv-003')!.balance, 25000);

    // Re-check Outstanding Receivable matches Party-Wise Ledger to ₹0.00 after reversal
    const dsAfter = await loadAccountingDataset(TENANT_A, filters);
    const extAfter = await loadExtendedAccountingData(dsAfter, filters);
    const recAfter = await buildOutstandingReceivableSheet(dsAfter, extAfter, filters);
    assert.equal(Number(recAfter.totalsRow?.Balance_Due), 25000);
  });
});
