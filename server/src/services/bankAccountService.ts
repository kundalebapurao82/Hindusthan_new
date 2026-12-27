import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';

const toPaise = (v: unknown) => Math.round((Number(v ?? 0) || 0) * 100);
const toRupees = (p: number) => Math.round(p) / 100;

export const BANK_ACCOUNT_TYPES = ['CURRENT', 'SAVINGS', 'CC_OD'] as const;

const ifscSchema = z
  .string()
  .nullish()
  .transform((v) => (v ?? '').trim().toUpperCase())
  .refine(
    (v) => v === '' || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v),
    'Enter a valid 11-character IFSC code (e.g., HDFC0001234) or leave blank'
  );

export const createBankAccountSchema = z.object({
  bank_name: z.string().trim().min(2, 'Bank name is required').max(120),
  account_holder_name: z.string().trim().max(150).optional().default(''),
  account_number: z.string().trim().min(4, 'Account number is required').max(40),
  ifsc_code: ifscSchema.default(''),
  branch_name: z.string().trim().max(120).optional().default(''),
  account_type: z.enum(BANK_ACCOUNT_TYPES).default('CURRENT'),
  opening_balance: z.coerce
    .number({ invalid_type_error: 'Opening balance must be a valid number' })
    .finite()
    .min(-100_000_000)
    .max(100_000_000)
    .default(0),
  is_default: z.boolean().optional().default(false),
});

export const updateBankAccountSchema = z.object({
  bank_name: z.string().trim().min(2).max(120).optional(),
  account_holder_name: z.string().trim().max(150).optional(),
  account_number: z.string().trim().min(4).max(40).optional(),
  ifsc_code: ifscSchema.optional(),
  branch_name: z.string().trim().max(120).optional(),
  account_type: z.enum(BANK_ACCOUNT_TYPES).optional(),
  opening_balance: z.coerce.number().finite().min(-100_000_000).max(100_000_000).optional(),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export function last4OfAccount(accountNumber: string): string {
  const clean = (accountNumber || '').trim();
  return clean.length <= 4 ? clean : clean.slice(-4);
}

/** Audit-clean bank label e.g. "HDFC Bank (4512)". */
export function formatBankAccountLabel(bank: { bank_name: string; account_number: string } | null | undefined): string {
  if (!bank) return '';
  return `${bank.bank_name.trim()} (${last4OfAccount(bank.account_number)})`;
}

/**
 * Resolves bank_account_id for any receipt, supplier payment, or expense.
 * - CASH -> always null.
 * - Non-CASH -> validates requested bank belongs to tenant and is active;
 *   if omitted, falls back to the tenant's active default bank account if one exists.
 */
export async function resolveBankAccountIdForMode(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mode: string,
  requestedBankAccountId?: string | null
): Promise<string | null> {
  if (mode.trim().toUpperCase() === 'CASH') {
    return null;
  }

  const trimmedId = requestedBankAccountId?.trim() || null;
  if (trimmedId) {
    const bank = await tx.bankAccount.findFirst({
      where: { id: trimmedId, tenant_id: tenantId },
      select: { id: true, is_active: true, bank_name: true },
    });
    if (!bank) {
      throw new HttpError(404, 'Selected bank account was not found');
    }
    if (!bank.is_active) {
      throw new HttpError(400, `Bank account "${bank.bank_name}" is deactivated`);
    }
    return bank.id;
  }

  // Fallback to default active bank account if configured
  const defaultBank = await tx.bankAccount.findFirst({
    where: { tenant_id: tenantId, is_active: true, is_default: true },
    select: { id: true },
  });
  return defaultBank?.id ?? null;
}

export async function listBankAccounts(
  tenantId: string,
  options: { includeBalances?: boolean; includeInactive?: boolean } = {}
) {
  const accounts = await prisma.bankAccount.findMany({
    where: {
      tenant_id: tenantId,
      ...(options.includeInactive ? {} : { is_active: true }),
    },
    orderBy: [{ is_active: 'desc' }, { is_default: 'desc' }, { bank_name: 'asc' }],
  });

  if (!options.includeBalances || accounts.length === 0) {
    return accounts.map((a) => ({
      ...a,
      last4: last4OfAccount(a.account_number),
      label: formatBankAccountLabel(a),
      opening_balance: Number(a.opening_balance),
    }));
  }

  const accountIds = accounts.map((a) => a.id);
  const [receiptsIn, supplierOut, expensesOut] = await Promise.all([
    prisma.payment.groupBy({
      by: ['bank_account_id'],
      where: { tenant_id: tenantId, bank_account_id: { in: accountIds } },
      _sum: { amount: true },
    }),
    prisma.supplierPayment.groupBy({
      by: ['bank_account_id'],
      where: { tenant_id: tenantId, bank_account_id: { in: accountIds } },
      _sum: { amount: true },
    }),
    prisma.expenseVoucher.groupBy({
      by: ['bank_account_id'],
      where: { tenant_id: tenantId, bank_account_id: { in: accountIds } },
      _sum: { total_amount: true },
    }),
  ]);

  const inBy = new Map(
    receiptsIn.filter((r) => r.bank_account_id).map((r) => [r.bank_account_id!, toPaise(r._sum.amount)])
  );
  const supOutBy = new Map(
    supplierOut.filter((r) => r.bank_account_id).map((r) => [r.bank_account_id!, toPaise(r._sum.amount)])
  );
  const expOutBy = new Map(
    expensesOut.filter((r) => r.bank_account_id).map((r) => [r.bank_account_id!, toPaise(r._sum.total_amount)])
  );

  return accounts.map((a) => {
    const openP = toPaise(a.opening_balance);
    const inP = inBy.get(a.id) ?? 0;
    const supP = supOutBy.get(a.id) ?? 0;
    const expP = expOutBy.get(a.id) ?? 0;
    const currentP = openP + inP - supP - expP;
    return {
      ...a,
      last4: last4OfAccount(a.account_number),
      label: formatBankAccountLabel(a),
      opening_balance: toRupees(openP),
      receipts_in: toRupees(inP),
      supplier_payments_out: toRupees(supP),
      expenses_out: toRupees(expP),
      current_balance: toRupees(currentP),
    };
  });
}

export async function createBankAccount(tenantId: string, actorId: string, rawBody: unknown) {
  const parsed = createBankAccountSchema.parse(rawBody);

  const duplicate = await prisma.bankAccount.findFirst({
    where: { tenant_id: tenantId, account_number: parsed.account_number },
    select: { id: true },
  });
  if (duplicate) {
    throw new HttpError(409, 'A bank account with this account number already exists');
  }

  const res = await prisma.$transaction(async (tx) => {
    const existingCount = await tx.bankAccount.count({ where: { tenant_id: tenantId, is_active: true } });
    const shouldBeDefault = parsed.is_default || existingCount === 0;

    if (shouldBeDefault) {
      await tx.bankAccount.updateMany({
        where: { tenant_id: tenantId, is_default: true },
        data: { is_default: false },
      });
    }

    const account = await tx.bankAccount.create({
      data: {
        tenant_id: tenantId,
        bank_name: parsed.bank_name,
        account_holder_name: parsed.account_holder_name,
        account_number: parsed.account_number,
        ifsc_code: parsed.ifsc_code,
        branch_name: parsed.branch_name,
        account_type: parsed.account_type,
        opening_balance: new Prisma.Decimal(parsed.opening_balance.toFixed(2)),
        is_default: shouldBeDefault,
        is_active: true,
      },
    });

    const log = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CREATE_BANK_ACCOUNT',
        entity_type: 'BANK_ACCOUNT',
        entity_id: account.id,
        details_json: {
          bank_name: account.bank_name,
          account_number_last4: last4OfAccount(account.account_number),
          opening_balance: parsed.opening_balance,
          is_default: shouldBeDefault,
        },
      },
    });

    return { account, log };
  });

  emitAuditCreated(tenantId, {
    id: res.log.id,
    actor_id: actorId,
    action_type: res.log.action_type,
    entity_type: res.log.entity_type,
    entity_id: res.log.entity_id,
    details_json: res.log.details_json,
    timestamp: res.log.timestamp.toISOString(),
  });

  return {
    ...res.account,
    last4: last4OfAccount(res.account.account_number),
    label: formatBankAccountLabel(res.account),
    opening_balance: Number(res.account.opening_balance),
  };
}

export async function updateBankAccount(
  tenantId: string,
  accountId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = updateBankAccountSchema.parse(rawBody);

  const existing = await prisma.bankAccount.findFirst({
    where: { id: accountId, tenant_id: tenantId },
  });
  if (!existing) throw new HttpError(404, 'Bank account not found');

  if (parsed.account_number && parsed.account_number !== existing.account_number) {
    const dup = await prisma.bankAccount.findFirst({
      where: {
        tenant_id: tenantId,
        account_number: parsed.account_number,
        NOT: { id: accountId },
      },
      select: { id: true },
    });
    if (dup) throw new HttpError(409, 'Another bank account already uses this account number');
  }

  const res = await prisma.$transaction(async (tx) => {
    if (parsed.is_default === true) {
      await tx.bankAccount.updateMany({
        where: { tenant_id: tenantId, is_default: true, NOT: { id: accountId } },
        data: { is_default: false },
      });
    }

    const updated = await tx.bankAccount.update({
      where: { id: accountId },
      data: {
        ...(parsed.bank_name !== undefined ? { bank_name: parsed.bank_name } : {}),
        ...(parsed.account_holder_name !== undefined
          ? { account_holder_name: parsed.account_holder_name }
          : {}),
        ...(parsed.account_number !== undefined ? { account_number: parsed.account_number } : {}),
        ...(parsed.ifsc_code !== undefined ? { ifsc_code: parsed.ifsc_code } : {}),
        ...(parsed.branch_name !== undefined ? { branch_name: parsed.branch_name } : {}),
        ...(parsed.account_type !== undefined ? { account_type: parsed.account_type } : {}),
        ...(parsed.opening_balance !== undefined
          ? { opening_balance: new Prisma.Decimal(parsed.opening_balance.toFixed(2)) }
          : {}),
        ...(parsed.is_default !== undefined ? { is_default: parsed.is_default } : {}),
        ...(parsed.is_active !== undefined ? { is_active: parsed.is_active } : {}),
      },
    });

    const log = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'UPDATE_BANK_ACCOUNT',
        entity_type: 'BANK_ACCOUNT',
        entity_id: updated.id,
        details_json: {
          bank_name: updated.bank_name,
          account_number_last4: last4OfAccount(updated.account_number),
          is_default: updated.is_default,
          is_active: updated.is_active,
        },
      },
    });

    return { updated, log };
  });

  emitAuditCreated(tenantId, {
    id: res.log.id,
    actor_id: actorId,
    action_type: res.log.action_type,
    entity_type: res.log.entity_type,
    entity_id: res.log.entity_id,
    details_json: res.log.details_json,
    timestamp: res.log.timestamp.toISOString(),
  });

  return {
    ...res.updated,
    last4: last4OfAccount(res.updated.account_number),
    label: formatBankAccountLabel(res.updated),
    opening_balance: Number(res.updated.opening_balance),
  };
}

export async function deleteOrDeactivateBankAccount(
  tenantId: string,
  accountId: string,
  actorId: string
) {
  const existing = await prisma.bankAccount.findFirst({
    where: { id: accountId, tenant_id: tenantId },
    select: { id: true, bank_name: true, account_number: true },
  });
  if (!existing) throw new HttpError(404, 'Bank account not found');

  const [payCount, supPayCount, expCount] = await Promise.all([
    prisma.payment.count({ where: { tenant_id: tenantId, bank_account_id: accountId } }),
    prisma.supplierPayment.count({ where: { tenant_id: tenantId, bank_account_id: accountId } }),
    prisma.expenseVoucher.count({ where: { tenant_id: tenantId, bank_account_id: accountId } }),
  ]);

  const linkedCount = payCount + supPayCount + expCount;

  if (linkedCount > 0) {
    await prisma.$transaction(async (tx) => {
      await tx.bankAccount.update({
        where: { id: accountId },
        data: { is_active: false, is_default: false },
      });
      await tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'DEACTIVATE_BANK_ACCOUNT',
          entity_type: 'BANK_ACCOUNT',
          entity_id: accountId,
          details_json: {
            bank_name: existing.bank_name,
            linked_transactions: linkedCount,
          },
        },
      });
    });
    return { mode: 'deactivated' as const, linked_transactions: linkedCount, id: accountId };
  }

  await prisma.$transaction(async (tx) => {
    await tx.bankAccount.delete({ where: { id: accountId } });
    await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_BANK_ACCOUNT',
        entity_type: 'BANK_ACCOUNT',
        entity_id: accountId,
        details_json: { bank_name: existing.bank_name },
      },
    });
  });

  return { mode: 'deleted' as const, linked_transactions: 0, id: accountId };
}
