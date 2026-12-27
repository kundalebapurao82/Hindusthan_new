import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Prisma, Role, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { loadAccountingDataset } from '../src/services/accountingNormalizer';
import {
  buildCashOrBankBookSheet,
  buildFinalAccountsSheets,
  loadExtendedAccountingData,
} from '../src/services/miracleReportsService';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';
import { accountingFiltersSchema } from '../src/validators/accountingSchemas';

interface StoreBank {
  id: string;
  tenant_id: string;
  bank_name: string;
  account_holder_name: string;
  account_number: string;
  ifsc_code: string;
  branch_name: string;
  account_type: string;
  opening_balance: number;
  is_default: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

describe('Multi-Bank Accounts, Factory Purchase Payments & Audit-Clean Report Sync', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_A = 'tenant-bank-a';
  const TENANT_B = 'tenant-bank-b';
  const ADMIN_A = '11111111-1111-4111-8111-1111111111aa';
  const ADMIN_B = '22222222-2222-4222-8222-2222222222bb';
  const PARTY_A = '33333333-3333-4333-8333-3333333333aa';
  const SUPPLIER_A = '44444444-4444-4444-8444-4444444444aa';
  const PURCHASE_INV_1 = '55555555-5555-4555-8555-555555555501';
  const SALES_INV_1 = '66666666-6666-4666-8666-666666666601';

  const banksStore: StoreBank[] = [];
  const paymentsStore: Array<Record<string, unknown>> = [];
  const allocationsStore: Array<Record<string, unknown>> = [];
  const supplierPaymentsStore: Array<Record<string, unknown>> = [];
  const expensesStore: Array<Record<string, unknown>> = [];
  const activityLogs: Array<Record<string, unknown>> = [];

  const shopSettingsStore = new Map<string, Record<string, unknown>>([
    [
      TENANT_A,
      {
        id: 'settings-a',
        tenant_id: TENANT_A,
        firm_name: 'Hindusthan Textiles Test',
        address: 'Ring Road',
        state: 'Maharashtra',
        gstin: '27AABCH1234F1Z5',
        mobile: '9822000001',
        email: 'admin@test.com',
        receipt_prefix: 'RCPT',
        receipt_seq: 0,
        supplier_payment_prefix: 'PAY',
        supplier_payment_seq: 0,
        opening_cash_balance: 10000,
        opening_bank_balance: 999999, // Must NOT be double-counted once BankAccount rows exist!
        accounting_config_json: null,
      },
    ],
    [
      TENANT_B,
      {
        id: 'settings-b',
        tenant_id: TENANT_B,
        firm_name: 'Other Tenant Shop',
        address: 'Main St',
        state: 'Gujarat',
        gstin: '',
        mobile: '9822000002',
        email: null,
        receipt_prefix: 'RCPT',
        receipt_seq: 0,
        supplier_payment_prefix: 'PAY',
        supplier_payment_seq: 0,
        opening_cash_balance: 0,
        opening_bank_balance: 0,
        accounting_config_json: null,
      },
    ],
  ]);

  const partiesStore: Array<Record<string, unknown>> = [
    {
      id: PARTY_A,
      tenant_id: TENANT_A,
      firm_name: 'Shree Ganesh Garments',
      owner_name: 'Mahesh',
      city: 'Pune',
      state: 'Maharashtra',
      mobile: '9822112233',
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'MG Road',
      ship_address: 'MG Road',
      opening_balance: 0,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
  ];

  const suppliersStore: Array<Record<string, unknown>> = [
    {
      id: SUPPLIER_A,
      tenant_id: TENANT_A,
      firm_name: 'Surat Cotton Mill Pvt Ltd',
      contact_person: 'Ramesh',
      city: 'Surat',
      state: 'Gujarat',
      mobile: '9825012345',
      gstin: '24AABCS1429B1Z5',
      address: 'Ring Road',
      opening_balance: 0,
      opening_balance_type: 'CR',
      credit_days: 30,
      is_active: true,
      created_at: new Date('2026-04-01T00:00:00Z'),
    },
  ];

  const salesInvoicesStore: Array<Record<string, unknown>> = [
    {
      id: SALES_INV_1,
      tenant_id: TENANT_A,
      invoice_no: 'INV-26-0001',
      order_id: 'ord-1',
      party_id: PARTY_A,
      tax_type: TaxType.CGST_SGST,
      subtotal: 50000,
      discount_total: 0,
      charges_total: 0,
      cgst_amount: 1250,
      sgst_amount: 1250,
      igst_amount: 0,
      round_off: 0,
      grand_total: 52500,
      order_no: 'ORD-1',
      created_at: new Date('2026-12-02T06:00:00Z'),
      order: {
        id: 'ord-1',
        order_number: 'ORD-1',
        party_id: PARTY_A,
        party: partiesStore[0],
        dispatches: [],
      },
      items: [
        {
          id: 'si-item-1',
          variant_id: 'var-1',
          product_name: 'Cotton Kurti Set',
          hsn_code: '6204',
          color: 'Blue',
          size: 'L',
          packs: 10,
          pieces_per_pack: 6,
          qty_pcs: 60,
          rate: 833.33,
          discount_amount: 0,
          taxable_amount: 50000,
          gst_pct: 5,
          cgst_amount: 1250,
          sgst_amount: 1250,
          igst_amount: 0,
          line_total: 52500,
          variant: {
            id: 'var-1',
            product: { id: 'prod-1', name: 'Cotton Kurti Set', hsn_code: '6204', company: { name: 'Mill' } },
          },
        },
      ],
      payments: [],
    },
  ];

  const purchaseInvoicesStore: Array<Record<string, unknown>> = [
    {
      id: PURCHASE_INV_1,
      tenant_id: TENANT_A,
      supplier_id: SUPPLIER_A,
      supplier_name: 'Surat Cotton Mill Pvt Ltd',
      supplier_gstin: '24AABCS1429B1Z5',
      supplier_state: 'Gujarat',
      invoice_no: 'MILL-204',
      invoice_date: new Date('2026-12-01T06:00:00Z'),
      due_date: new Date('2026-12-31T06:00:00Z'),
      tax_type: TaxType.IGST,
      subtotal: 60000,
      discount_total: 0,
      charges_total: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 3000,
      round_off: 0,
      grand_total: 63000,
      itc_eligible: true,
      sync_stock: true,
      status: 'POSTED',
      notes: null,
      created_at: new Date('2026-12-01T06:00:00Z'),
      supplier: suppliersStore[0],
      items: [],
      payments: [],
    },
  ];

  const usersById = new Map<string, Record<string, unknown>>([
    [
      ADMIN_A,
      {
        id: ADMIN_A,
        tenant_id: TENANT_A,
        username: 'admin_a',
        role: Role.ADMIN,
        is_active: true,
        profile_completed: true,
        token_version: 1,
        tenant: { id: TENANT_A, shop_name: 'Hindusthan Textiles Test', status: 'ACTIVE', trial_ends_at: null },
        profile: { full_name: 'Admin A' },
      },
    ],
    [
      ADMIN_B,
      {
        id: ADMIN_B,
        tenant_id: TENANT_B,
        username: 'admin_b',
        role: Role.ADMIN,
        is_active: true,
        profile_completed: true,
        token_version: 1,
        tenant: { id: TENANT_B, shop_name: 'Other Tenant Shop', status: 'ACTIVE', trial_ends_at: null },
        profile: { full_name: 'Admin B' },
      },
    ],
  ]);

  const tokenA = signAuthToken({ sub: ADMIN_A, role: Role.ADMIN, tv: 1, tid: TENANT_A });
  const tokenB = signAuthToken({ sub: ADMIN_B, role: Role.ADMIN, tv: 1, tid: TENANT_B });

  const originals: Record<string, unknown> = {};
  const saveAndMock = (obj: Record<string, unknown>, key: string, fn: unknown) => {
    const k = `${obj === prisma ? 'root' : 'sub'}_${Math.random()}`;
    originals[k] = { obj, key, orig: obj[key] };
    obj[key] = fn;
  };

  const bankRefOf = (id: unknown) => {
    if (!id) return null;
    const b = banksStore.find((x) => x.id === id);
    if (!b) return null;
    return {
      id: b.id,
      bank_name: b.bank_name,
      account_number: b.account_number,
      branch_name: b.branch_name,
      ifsc_code: b.ifsc_code,
    };
  };

  const toDec = (n: number) => new Prisma.Decimal(Number(n).toFixed(2));

  before(async () => {
    invalidatePermissionCache();

    const makeBankRow = (b: StoreBank) => ({
      ...b,
      opening_balance: toDec(b.opening_balance),
    });

    const prismaMock = prisma as unknown as Record<string, Record<string, unknown>>;

    saveAndMock(prismaMock.user, 'findUnique', async ({ where }: { where: { id?: string } }) => {
      if (where.id) return usersById.get(where.id) ?? null;
      return null;
    });

    saveAndMock(prismaMock.rolePermission, 'findMany', async () => []);

    saveAndMock(prismaMock.shopSettings, 'findUnique', async ({ where }: { where: { tenant_id: string } }) => {
      return shopSettingsStore.get(where.tenant_id) ?? null;
    });

    saveAndMock(prismaMock.shopSettings, 'upsert', async ({ where, update }: { where: { tenant_id: string }; update: Record<string, unknown> }) => {
      const s = shopSettingsStore.get(where.tenant_id)!;
      if ((update.receipt_seq as { increment?: number })?.increment) {
        s.receipt_seq = Number(s.receipt_seq ?? 0) + Number((update.receipt_seq as { increment: number }).increment);
      }
      if ((update.supplier_payment_seq as { increment?: number })?.increment) {
        s.supplier_payment_seq =
          Number(s.supplier_payment_seq ?? 0) + Number((update.supplier_payment_seq as { increment: number }).increment);
      }
      return s;
    });

    saveAndMock(prismaMock.bankAccount, 'findMany', async ({ where }: { where: { tenant_id: string; is_active?: boolean } }) => {
      return banksStore
        .filter((b) => b.tenant_id === where.tenant_id && (where.is_active === undefined || b.is_active === where.is_active))
        .map(makeBankRow);
    });

    saveAndMock(prismaMock.bankAccount, 'findFirst', async ({ where }: { where: Record<string, unknown> }) => {
      const hit = banksStore.find((b) => {
        if (where.tenant_id && b.tenant_id !== where.tenant_id) return false;
        if (where.id && b.id !== where.id) return false;
        if (where.account_number && b.account_number !== where.account_number) return false;
        if (where.is_active !== undefined && b.is_active !== where.is_active) return false;
        if (where.is_default !== undefined && b.is_default !== where.is_default) return false;
        return true;
      });
      return hit ? makeBankRow(hit) : null;
    });

    saveAndMock(prismaMock.bankAccount, 'count', async ({ where }: { where: { tenant_id: string; is_active?: boolean } }) => {
      return banksStore.filter(
        (b) => b.tenant_id === where.tenant_id && (where.is_active === undefined || b.is_active === where.is_active)
      ).length;
    });

    saveAndMock(prismaMock.bankAccount, 'updateMany', async ({ where, data }: { where: { tenant_id: string; is_default?: boolean }; data: Partial<StoreBank> }) => {
      let count = 0;
      for (const b of banksStore) {
        if (b.tenant_id === where.tenant_id && (where.is_default === undefined || b.is_default === where.is_default)) {
          Object.assign(b, data);
          count++;
        }
      }
      return { count };
    });

    saveAndMock(prismaMock.bankAccount, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: StoreBank = {
        id: crypto.randomUUID(),
        tenant_id: String(data.tenant_id),
        bank_name: String(data.bank_name),
        account_holder_name: String(data.account_holder_name ?? ''),
        account_number: String(data.account_number),
        ifsc_code: String(data.ifsc_code ?? ''),
        branch_name: String(data.branch_name ?? ''),
        account_type: String(data.account_type ?? 'CURRENT'),
        opening_balance: Number(data.opening_balance ?? 0),
        is_default: Boolean(data.is_default),
        is_active: true,
        created_at: new Date(),
        updated_at: new Date(),
      };
      banksStore.push(row);
      return makeBankRow(row);
    });

    saveAndMock(prismaMock.bankAccount, 'update', async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = banksStore.find((b) => b.id === where.id)!;
      if (data.is_active !== undefined) row.is_active = Boolean(data.is_active);
      if (data.is_default !== undefined) row.is_default = Boolean(data.is_default);
      if (data.bank_name !== undefined) row.bank_name = String(data.bank_name);
      if (data.opening_balance !== undefined) row.opening_balance = Number(data.opening_balance);
      row.updated_at = new Date();
      return makeBankRow(row);
    });

    saveAndMock(prismaMock.party, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      return partiesStore.find((p) => p.id === where.id && p.tenant_id === where.tenant_id) ?? null;
    });

    saveAndMock(prismaMock.party, 'findMany', async ({ where }: { where: { tenant_id?: string } }) => {
      return partiesStore.filter((p) => !where?.tenant_id || p.tenant_id === where.tenant_id);
    });

    saveAndMock(prismaMock.supplier, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      return suppliersStore.find((s) => s.id === where.id && s.tenant_id === where.tenant_id) ?? null;
    });

    saveAndMock(prismaMock.supplier, 'findMany', async ({ where }: { where: { tenant_id?: string } }) => {
      return suppliersStore.filter((s) => !where?.tenant_id || s.tenant_id === where.tenant_id);
    });

    saveAndMock(prismaMock.salesInvoice, 'findMany', async ({ where }: { where: Record<string, unknown> }) => {
      return salesInvoicesStore
        .filter((inv) => {
          if (where.tenant_id && inv.tenant_id !== where.tenant_id) return false;
          if (where.order && (where.order as { party_id?: string }).party_id && inv.party_id !== (where.order as { party_id: string }).party_id) {
            return false;
          }
          const createdFilter = where.created_at as { gte?: Date; lt?: Date; lte?: Date } | undefined;
          if (createdFilter) {
            const t = (inv.created_at as Date).getTime();
            if (createdFilter.gte && t < createdFilter.gte.getTime()) return false;
            if (createdFilter.lt && t >= createdFilter.lt.getTime()) return false;
            if (createdFilter.lte && t > createdFilter.lte.getTime()) return false;
          }
          return true;
        })
        .map((inv) => ({
          ...inv,
          subtotal: toDec(Number(inv.subtotal)),
          discount_total: toDec(Number(inv.discount_total)),
          charges_total: toDec(Number(inv.charges_total)),
          cgst_amount: toDec(Number(inv.cgst_amount)),
          sgst_amount: toDec(Number(inv.sgst_amount)),
          igst_amount: toDec(Number(inv.igst_amount)),
          round_off: toDec(Number(inv.round_off)),
          grand_total: toDec(Number(inv.grand_total)),
        }));
    });

    saveAndMock(prismaMock.purchaseInvoice, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      const hit = purchaseInvoicesStore.find((p) => p.id === where.id && p.tenant_id === where.tenant_id);
      if (!hit) return null;
      return { ...hit, grand_total: toDec(Number(hit.grand_total)) };
    });

    saveAndMock(prismaMock.purchaseInvoice, 'findMany', async ({ where }: { where: Record<string, unknown> }) => {
      return purchaseInvoicesStore
        .filter((p) => {
          if (where.tenant_id && p.tenant_id !== where.tenant_id) return false;
          if (where.supplier_id && p.supplier_id !== where.supplier_id) return false;
          const dateFilter = where.invoice_date as { gte?: Date; lt?: Date; lte?: Date } | undefined;
          if (dateFilter) {
            const t = (p.invoice_date as Date).getTime();
            if (dateFilter.gte && t < dateFilter.gte.getTime()) return false;
            if (dateFilter.lt && t >= dateFilter.lt.getTime()) return false;
            if (dateFilter.lte && t > dateFilter.lte.getTime()) return false;
          }
          return true;
        })
        .map((p) => ({
          ...p,
          subtotal: toDec(Number(p.subtotal)),
          discount_total: toDec(Number(p.discount_total)),
          charges_total: toDec(Number(p.charges_total)),
          cgst_amount: toDec(Number(p.cgst_amount)),
          sgst_amount: toDec(Number(p.sgst_amount)),
          igst_amount: toDec(Number(p.igst_amount)),
          round_off: toDec(Number(p.round_off)),
          grand_total: toDec(Number(p.grand_total)),
        }));
    });

    saveAndMock(prismaMock.creditNote, 'findMany', async () => []);
    saveAndMock(prismaMock.creditNote, 'aggregate', async () => ({ _sum: { total_amount: null } }));
    saveAndMock(prismaMock.debitNote, 'findMany', async () => []);
    saveAndMock(prismaMock.debitNote, 'aggregate', async () => ({ _sum: { total_amount: null } }));
    saveAndMock(prismaMock.debitNote, 'groupBy', async () => []);
    saveAndMock(prismaMock.purchaseInvoice, 'groupBy', async ({ where }: { where: { tenant_id?: string } }) => {
      const map = new Map<string, { sum: number; count: number }>();
      for (const p of purchaseInvoicesStore) {
        if (where.tenant_id && p.tenant_id !== where.tenant_id) continue;
        const sid = String(p.supplier_id);
        const prev = map.get(sid) ?? { sum: 0, count: 0 };
        prev.sum += Number(p.grand_total);
        prev.count += 1;
        map.set(sid, prev);
      }
      return [...map.entries()].map(([supplier_id, v]) => ({
        supplier_id,
        _sum: { grand_total: toDec(v.sum) },
        _count: { id: v.count },
      }));
    });
    saveAndMock(prismaMock.productVariant, 'findMany', async () => []);

    saveAndMock(prismaMock.payment, 'count', async ({ where }: { where: { bank_account_id?: string; tenant_id?: string } }) => {
      return paymentsStore.filter(
        (p) =>
          (!where.tenant_id || p.tenant_id === where.tenant_id) &&
          (!where.bank_account_id || p.bank_account_id === where.bank_account_id)
      ).length;
    });

    saveAndMock(prismaMock.payment, 'groupBy', async ({ by, where }: { by: string[]; where: Record<string, unknown> }) => {
      const key = by[0];
      const map = new Map<string, number>();
      for (const p of paymentsStore) {
        if (where.tenant_id && p.tenant_id !== where.tenant_id) continue;
        const val = p[key] as string | null;
        if (!val) continue;
        if (where.bank_account_id && typeof where.bank_account_id === 'object') {
          const ids = (where.bank_account_id as { in: string[] }).in;
          if (!ids.includes(val)) continue;
        }
        map.set(val, (map.get(val) ?? 0) + Number(p.amount));
      }
      return [...map.entries()].map(([k, sum]) => ({ [key]: k, _sum: { amount: toDec(sum) } }));
    });

    saveAndMock(prismaMock.payment, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: crypto.randomUUID(),
        ...data,
        amount: Number(data.amount),
        unallocated_amount: Number(data.unallocated_amount ?? 0),
        created_at: new Date(),
      };
      paymentsStore.push(row);
      return {
        ...row,
        amount: toDec(row.amount),
        unallocated_amount: toDec(row.unallocated_amount),
        bank_account: bankRefOf(row.bank_account_id),
      };
    });

    saveAndMock(prismaMock.payment, 'aggregate', async ({ where }: { where: Record<string, unknown> }) => {
      let sum = 0;
      for (const p of paymentsStore) {
        if (where.tenant_id && p.tenant_id !== where.tenant_id) continue;
        if (where.party_id && p.party_id !== where.party_id) continue;
        sum += Number(p.amount);
      }
      return { _sum: { amount: toDec(sum) } };
    });

    saveAndMock(prismaMock.payment, 'findMany', async ({ where }: { where: Record<string, unknown> }) => {
      return paymentsStore
        .filter((p) => {
          if (where.tenant_id && p.tenant_id !== where.tenant_id) return false;
          if (where.party_id && p.party_id !== where.party_id) return false;
          if (where.bank_account_id && p.bank_account_id !== where.bank_account_id) return false;
          const paidFilter = where.paid_at as { gte?: Date; lt?: Date; lte?: Date } | undefined;
          if (paidFilter) {
            const t = (p.paid_at as Date).getTime();
            if (paidFilter.gte && t < paidFilter.gte.getTime()) return false;
            if (paidFilter.lt && t >= paidFilter.lt.getTime()) return false;
            if (paidFilter.lte && t > paidFilter.lte.getTime()) return false;
          }
          return true;
        })
        .map((p) => ({
          ...p,
          amount: toDec(Number(p.amount)),
          unallocated_amount: toDec(Number(p.unallocated_amount ?? 0)),
          party: partiesStore.find((pt) => pt.id === p.party_id) ?? null,
          invoice: salesInvoicesStore.find((inv) => inv.id === p.invoice_id) ?? null,
          bank_account: bankRefOf(p.bank_account_id),
          allocations: allocationsStore
            .filter((a) => a.payment_id === p.id)
            .map((a) => ({
              ...a,
              allocated_amount: toDec(Number(a.allocated_amount)),
              invoice: {
                id: a.invoice_id,
                invoice_no: salesInvoicesStore.find((inv) => inv.id === a.invoice_id)?.invoice_no ?? '',
              },
            })),
        }));
    });

    saveAndMock(prismaMock.paymentAllocation, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: crypto.randomUUID(), ...data, allocated_amount: Number(data.allocated_amount), created_at: new Date() };
      allocationsStore.push(row);
      return { ...row, allocated_amount: toDec(row.allocated_amount) };
    });

    saveAndMock(prismaMock.paymentAllocation, 'createMany', async ({ data }: { data: Array<Record<string, unknown>> }) => {
      for (const item of data) {
        allocationsStore.push({
          id: crypto.randomUUID(),
          ...item,
          allocated_amount: Number(item.allocated_amount),
          created_at: new Date(),
        });
      }
      return { count: data.length };
    });

    saveAndMock(prismaMock.paymentAllocation, 'findMany', async ({ where }: { where?: { tenant_id?: string; invoice_id?: { in: string[] } } }) => {
      return allocationsStore
        .filter((a) => {
          if (where?.tenant_id && a.tenant_id !== where.tenant_id) return false;
          if (where?.invoice_id?.in && !where.invoice_id.in.includes(String(a.invoice_id))) return false;
          return true;
        })
        .map((a) => ({
          ...a,
          allocated_amount: toDec(Number(a.allocated_amount)),
        }));
    });

    saveAndMock(prismaMock.paymentAllocation, 'groupBy', async ({ where }: { where: { tenant_id?: string; invoice_id?: { in: string[] } } }) => {
      const map = new Map<string, number>();
      for (const a of allocationsStore) {
        if (where.tenant_id && a.tenant_id !== where.tenant_id) continue;
        if (where.invoice_id?.in && !where.invoice_id.in.includes(String(a.invoice_id))) continue;
        const id = String(a.invoice_id);
        map.set(id, (map.get(id) ?? 0) + Number(a.allocated_amount));
      }
      return [...map.entries()].map(([invoice_id, sum]) => ({
        invoice_id,
        _sum: { allocated_amount: toDec(sum) },
      }));
    });

    saveAndMock(prismaMock.supplierPayment, 'count', async ({ where }: { where: { bank_account_id?: string; tenant_id?: string } }) => {
      return supplierPaymentsStore.filter(
        (sp) =>
          (!where.tenant_id || sp.tenant_id === where.tenant_id) &&
          (!where.bank_account_id || sp.bank_account_id === where.bank_account_id)
      ).length;
    });

    saveAndMock(prismaMock.supplierPayment, 'groupBy', async ({ by, where }: { by: string[]; where: Record<string, unknown> }) => {
      const key = by[0];
      const map = new Map<string, number>();
      for (const sp of supplierPaymentsStore) {
        if (where.tenant_id && sp.tenant_id !== where.tenant_id) continue;
        const val = sp[key] as string | null;
        if (!val) continue;
        if (where.bank_account_id && typeof where.bank_account_id === 'object') {
          const ids = (where.bank_account_id as { in: string[] }).in;
          if (!ids.includes(val)) continue;
        }
        map.set(val, (map.get(val) ?? 0) + Number(sp.amount));
      }
      return [...map.entries()].map(([k, sum]) => ({ [key]: k, _sum: { amount: toDec(sum) } }));
    });

    saveAndMock(prismaMock.supplierPayment, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: crypto.randomUUID(),
        ...data,
        amount: Number(data.amount),
        created_at: new Date(),
      };
      supplierPaymentsStore.push(row);
      return {
        ...row,
        amount: toDec(row.amount),
        supplier: suppliersStore.find((s) => s.id === row.supplier_id) ?? null,
        purchase_invoice: purchaseInvoicesStore.find((pi) => pi.id === row.purchase_invoice_id) ?? null,
        bank_account: bankRefOf(row.bank_account_id),
      };
    });

    saveAndMock(prismaMock.supplierPayment, 'findMany', async ({ where }: { where: Record<string, unknown> }) => {
      const andClauses = Array.isArray(where.AND) ? (where.AND as Array<Record<string, unknown>>) : [where];
      return supplierPaymentsStore
        .filter((sp) => {
          for (const clause of andClauses) {
            if (clause.tenant_id && sp.tenant_id !== clause.tenant_id) return false;
            if (clause.supplier_id && sp.supplier_id !== clause.supplier_id) return false;
            if (clause.bank_account_id && sp.bank_account_id !== clause.bank_account_id) return false;
            const paidFilter = clause.paid_at as { gte?: Date; lt?: Date; lte?: Date } | undefined;
            if (paidFilter) {
              const t = (sp.paid_at as Date).getTime();
              if (paidFilter.gte && t < paidFilter.gte.getTime()) return false;
              if (paidFilter.lt && t >= paidFilter.lt.getTime()) return false;
              if (paidFilter.lte && t > paidFilter.lte.getTime()) return false;
            }
          }
          return true;
        })
        .map((sp) => {
          const pi = purchaseInvoicesStore.find((x) => x.id === sp.purchase_invoice_id) ?? null;
          return {
            ...sp,
            amount: toDec(Number(sp.amount)),
            supplier: suppliersStore.find((s) => s.id === sp.supplier_id) ?? null,
            purchase_invoice: pi
              ? {
                  id: pi.id,
                  invoice_no: pi.invoice_no,
                  grand_total: toDec(Number(pi.grand_total)),
                  invoice_date: pi.invoice_date,
                }
              : null,
            bank_account: bankRefOf(sp.bank_account_id),
            creator: { username: 'admin_a', worker_profile: { full_name: 'Admin A' } },
          };
        });
    });

    saveAndMock(prismaMock.supplierPayment, 'aggregate', async ({ where }: { where: Record<string, unknown> }) => {
      let sum = 0;
      for (const sp of supplierPaymentsStore) {
        if (where.tenant_id && sp.tenant_id !== where.tenant_id) continue;
        if (where.supplier_id && sp.supplier_id !== where.supplier_id) continue;
        if (where.purchase_invoice_id && sp.purchase_invoice_id !== where.purchase_invoice_id) continue;
        sum += Number(sp.amount);
      }
      return { _sum: { amount: toDec(sum) } };
    });

    saveAndMock(prismaMock.expenseVoucher, 'count', async ({ where }: { where: { bank_account_id?: string; tenant_id?: string } }) => {
      return expensesStore.filter(
        (e) =>
          (!where.tenant_id || e.tenant_id === where.tenant_id) &&
          (!where.bank_account_id || e.bank_account_id === where.bank_account_id)
      ).length;
    });

    saveAndMock(prismaMock.expenseVoucher, 'groupBy', async ({ by, where }: { by: string[]; where: Record<string, unknown> }) => {
      const key = by[0];
      const map = new Map<string, number>();
      for (const e of expensesStore) {
        if (where.tenant_id && e.tenant_id !== where.tenant_id) continue;
        const val = e[key] as string | null;
        if (!val) continue;
        if (where.bank_account_id && typeof where.bank_account_id === 'object') {
          const ids = (where.bank_account_id as { in: string[] }).in;
          if (!ids.includes(val)) continue;
        }
        map.set(val, (map.get(val) ?? 0) + Number(e.total_amount));
      }
      return [...map.entries()].map(([k, sum]) => ({ [key]: k, _sum: { total_amount: toDec(sum) } }));
    });

    saveAndMock(prismaMock.expenseVoucher, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: crypto.randomUUID(),
        ...data,
        taxable_amount: Number(data.taxable_amount),
        gst_pct: Number(data.gst_pct ?? 0),
        cgst_amount: Number(data.cgst_amount ?? 0),
        sgst_amount: Number(data.sgst_amount ?? 0),
        igst_amount: Number(data.igst_amount ?? 0),
        total_amount: Number(data.total_amount),
        created_at: new Date(),
      };
      expensesStore.push(row);
      return {
        ...row,
        taxable_amount: toDec(row.taxable_amount),
        gst_pct: toDec(row.gst_pct),
        cgst_amount: toDec(row.cgst_amount),
        sgst_amount: toDec(row.sgst_amount),
        igst_amount: toDec(row.igst_amount),
        total_amount: toDec(row.total_amount),
        bank_account: bankRefOf(row.bank_account_id),
      };
    });

    saveAndMock(prismaMock.expenseVoucher, 'findMany', async ({ where }: { where: Record<string, unknown> }) => {
      return expensesStore
        .filter((e) => {
          if (where.tenant_id && e.tenant_id !== where.tenant_id) return false;
          if (where.bank_account_id && e.bank_account_id !== where.bank_account_id) return false;
          const dateFilter = where.expense_date as { gte?: Date; lt?: Date; lte?: Date } | undefined;
          if (dateFilter) {
            const t = (e.expense_date as Date).getTime();
            if (dateFilter.gte && t < dateFilter.gte.getTime()) return false;
            if (dateFilter.lt && t >= dateFilter.lt.getTime()) return false;
            if (dateFilter.lte && t > dateFilter.lte.getTime()) return false;
          }
          return true;
        })
        .map((e) => ({
          ...e,
          taxable_amount: toDec(Number(e.taxable_amount)),
          gst_pct: toDec(Number(e.gst_pct)),
          cgst_amount: toDec(Number(e.cgst_amount)),
          sgst_amount: toDec(Number(e.sgst_amount)),
          igst_amount: toDec(Number(e.igst_amount)),
          total_amount: toDec(Number(e.total_amount)),
          bank_account: bankRefOf(e.bank_account_id),
        }));
    });

    saveAndMock(prismaMock.activityLog, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const log = { id: crypto.randomUUID(), ...data, timestamp: new Date() };
      activityLogs.push(log);
      return log;
    });

    saveAndMock(
      prisma as unknown as Record<string, unknown>,
      '$queryRaw',
      async (sqlObj: { values?: unknown[] }) => {
        const vals = sqlObj.values ?? [];
        const partyId = String(vals[0] ?? '');
        const tenantId = String(vals[1] ?? '');
        const p = partiesStore.find((x) => x.id === partyId && x.tenant_id === tenantId);
        return p ? [{ id: p.id, firm_name: p.firm_name }] : [];
      }
    );

    saveAndMock(
      prisma as unknown as Record<string, unknown>,
      '$transaction',
      async (arg: ((tx: unknown) => Promise<unknown>) | Promise<unknown>[]) => {
        if (typeof arg === 'function') return arg(prisma);
        return Promise.all(arg);
      }
    );

    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const entry of Object.values(originals) as Array<{ obj: Record<string, unknown>; key: string; orig: unknown }>) {
      entry.obj[entry.key] = entry.orig;
    }
  });

  const api = async (path: string, init: RequestInit = {}, token = tokenA) => {
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${token}`,
        ...(init.headers || {}),
      },
    });
  };

  let hdfcId = '';
  let sbiId = '';

  it('creates HDFC (₹1,00,000) and SBI (₹50,000) bank accounts with strict tenant isolation', async () => {
    const r1 = await api('/api/bank-accounts', {
      method: 'POST',
      body: JSON.stringify({
        bank_name: 'HDFC Bank',
        account_holder_name: 'Hindusthan Textiles Test',
        account_number: '50200012344512',
        ifsc_code: 'HDFC0004512',
        branch_name: 'Ring Road Branch',
        account_type: 'CURRENT',
        opening_balance: 100000,
        is_default: true,
      }),
    });
    assert.equal(r1.status, 201);
    const b1 = (await r1.json()) as { bank_account: { id: string; label: string; is_default: boolean } };
    hdfcId = b1.bank_account.id;
    assert.equal(b1.bank_account.label, 'HDFC Bank (4512)');
    assert.equal(b1.bank_account.is_default, true);

    const r2 = await api('/api/bank-accounts', {
      method: 'POST',
      body: JSON.stringify({
        bank_name: 'SBI Bank',
        account_number: '309876548890',
        ifsc_code: 'SBIN0008890',
        branch_name: 'Main Market',
        account_type: 'CC_OD',
        opening_balance: 50000,
        is_default: false,
      }),
    });
    assert.equal(r2.status, 201);
    const b2 = (await r2.json()) as { bank_account: { id: string; label: string } };
    sbiId = b2.bank_account.id;
    assert.equal(b2.bank_account.label, 'SBI Bank (8890)');

    // Tenant B MUST NOT see Tenant A's bank accounts
    const bList = await api('/api/bank-accounts?includeBalances=true', {}, tokenB);
    assert.equal(bList.status, 200);
    const bData = (await bList.json()) as { bank_accounts: unknown[] };
    assert.equal(bData.bank_accounts.length, 0);
  });

  it('tracks live bank balances across retailer receipt (+40k HDFC), factory payment (-30k HDFC), and light bill (-2.5k SBI)', async () => {
    // 1. Retailer A pays ₹40,000 via UPI into HDFC
    const recRes = await api('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        party_id: PARTY_A,
        amount: 40000,
        mode: 'UPI',
        bank_account_id: hdfcId,
        paid_at: '2026-12-05',
        reference: 'UTR-RETAIL-40K',
      }),
    });
    assert.equal(recRes.status, 201);

    // 2. Pay ₹30,000 for Factory Purchase Invoice MILL-204 from HDFC
    const supPayRes = await api('/api/purchases/payments', {
      method: 'POST',
      body: JSON.stringify({
        supplier_id: SUPPLIER_A,
        purchase_invoice_id: PURCHASE_INV_1,
        amount: 30000,
        mode: 'NEFT',
        bank_account_id: hdfcId,
        paid_at: '2026-12-06',
        reference: 'NEFT-MILL-30K',
      }),
    });
    assert.equal(supPayRes.status, 201);
    const supPayJson = (await supPayRes.json()) as {
      payment: {
        voucher_no: string;
        bank_account: { label: string };
        supplier_closing_payable: number;
      };
    };
    assert.equal(supPayJson.payment.voucher_no, 'PAY-0001');
    assert.equal(supPayJson.payment.bank_account.label, 'HDFC Bank (4512)');
    // Purchase bill was ₹63,000 - ₹30,000 paid = ₹33,000 payable
    assert.equal(supPayJson.payment.supplier_closing_payable, 33000);

    // Tenant B trying to pay using Tenant A's bank account fails (404)
    const crossTenant = await api(
      '/api/purchases/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: SUPPLIER_A,
          amount: 100,
          mode: 'NEFT',
          bank_account_id: hdfcId,
        }),
      },
      tokenB
    );
    assert.ok(crossTenant.status === 404 || crossTenant.status === 400);

    // 3. Record ₹2,500 Light Bill (ELECTRICITY) from SBI
    const expRes = await api('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        expense_date: '2026-12-07',
        category: 'ELECTRICITY',
        vendor_name: 'MSEDCL',
        payment_mode: 'BANK',
        bank_account_id: sbiId,
        taxable_amount: 2500,
        gst_pct: 0,
        supply_type: 'INTRA',
        itc_eligible: false,
        notes: 'December shop light bill',
      }),
    });
    assert.equal(expRes.status, 201);

    // Verify live balances via GET /api/bank-accounts?includeBalances=true
    const listRes = await api('/api/bank-accounts?includeBalances=true');
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      bank_accounts: Array<{ id: string; current_balance: number; receipts_in: number; supplier_payments_out: number; expenses_out: number }>;
    };
    const hdfc = listJson.bank_accounts.find((b) => b.id === hdfcId)!;
    const sbi = listJson.bank_accounts.find((b) => b.id === sbiId)!;

    assert.equal(hdfc.receipts_in, 40000);
    assert.equal(hdfc.supplier_payments_out, 30000);
    assert.equal(hdfc.expenses_out, 0);
    assert.equal(hdfc.current_balance, 110000); // 100,000 + 40,000 - 30,000

    assert.equal(sbi.receipts_in, 0);
    assert.equal(sbi.supplier_payments_out, 0);
    assert.equal(sbi.expenses_out, 2500);
    assert.equal(sbi.current_balance, 47500); // 50,000 - 2,500
  });

  it('produces exact Bank Book statements per bank, zero double-counting of purchase payments, and a balanced Trial Balance', async () => {
    const filters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      preset: 'UNIVERSAL',
    });

    const ds = await loadAccountingDataset(TENANT_A, filters);
    const ext = await loadExtendedAccountingData(ds, filters);

    // HDFC Bank Book
    const hdfcBook = buildCashOrBankBookSheet(ds, ext, 'BANK', hdfcId);
    assert.equal(Number(hdfcBook.totalsRow?.Receipt_Dr), 40000);
    assert.equal(Number(hdfcBook.totalsRow?.Payment_Cr), 30000);
    assert.equal(Number(hdfcBook.totalsRow?.Running_Balance), 110000);

    // SBI Bank Book
    const sbiBook = buildCashOrBankBookSheet(ds, ext, 'BANK', sbiId);
    assert.equal(Number(sbiBook.totalsRow?.Receipt_Dr), 0);
    assert.equal(Number(sbiBook.totalsRow?.Payment_Cr), 2500);
    assert.equal(Number(sbiBook.totalsRow?.Running_Balance), 47500);

    // Combined Bank Book uses sum of active bank openings (150,000) — does NOT double-count ShopSettings.opening_bank_balance (999,999)!
    const allBankBook = buildCashOrBankBookSheet(ds, ext, 'BANK');
    assert.equal(Number(allBankBook.totalsRow?.Running_Balance), 157500); // 110,000 + 47,500

    // Final Accounts: Trial Balance & Trading/P&L
    const { trialBalance, tradingPl } = await buildFinalAccountsSheets(ds, ext);
    const tbRows = trialBalance.rows as Array<{ Ledger: string; Closing_Dr: number; Closing_Cr: number }>;

    const tbHdfc = tbRows.find((r) => r.Ledger === 'HDFC Bank — A/c 4512');
    const tbSbi = tbRows.find((r) => r.Ledger === 'SBI Bank — A/c 8890');
    assert.ok(tbHdfc, 'HDFC should appear as a separate ledger row in Trial Balance');
    assert.ok(tbSbi, 'SBI should appear as a separate ledger row in Trial Balance');
    assert.equal(tbHdfc.Closing_Dr, 110000);
    assert.equal(tbSbi.Closing_Dr, 47500);

    // Trial Balance Debit === Credit to the exact rupee
    assert.equal(
      Number(trialBalance.totalsRow?.Closing_Dr),
      Number(trialBalance.totalsRow?.Closing_Cr),
      'Trial Balance must balance (Total Debit === Total Credit)'
    );

    // Verify Factory Purchase Payment (₹30,000) is NOT double-counted in Trading/P&L Expenses, while ₹2,500 Light Bill IS!
    const plRows = tradingPl.rows as Array<{ Particulars: string; Dr_Expense: number; Cr_Income: number }>;
    const indirectExpRow = plRows.find((r) => String(r.Particulars).startsWith('Indirect Expenses'));
    assert.ok(indirectExpRow, 'P&L should show Indirect Expenses row');
    assert.equal(indirectExpRow.Dr_Expense, 2500, 'Indirect Expenses must be exactly ₹2,500 (excluding ₹30,000 factory payment)');
    const directFreightRow = plRows.find((r) => String(r.Particulars).startsWith('Direct Freight'));
    assert.equal(directFreightRow?.Dr_Expense ?? 0, 0, 'Factory purchase payment must not hit Direct Freight either');
  });

  it('exports valid Factory_Purchase_Payments.xlsx and soft-deactivates banks linked to transactions', async () => {
    const expRes = await api('/api/purchases/payments/export.xlsx');
    assert.equal(expRes.status, 200);
    assert.ok(expRes.headers.get('content-type')?.includes('spreadsheetml'));
    const buf = Buffer.from(await expRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    const ws = wb.worksheets[0];
    assert.ok(ws, 'Workbook should contain a worksheet');
    assert.ok(ws.rowCount >= 3, 'Worksheet should have header, payment row, and totals row');

    // Deleting a bank with linked transactions soft-deactivates it instead of hard-deleting
    const delRes = await api(`/api/bank-accounts/${hdfcId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { mode: string };
    assert.equal(delJson.mode, 'deactivated');
    assert.equal(banksStore.find((b) => b.id === hdfcId)?.is_active, false);
  });
});
