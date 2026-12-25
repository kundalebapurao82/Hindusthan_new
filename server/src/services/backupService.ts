import { Prisma, PrismaClient } from '@prisma/client';
import cron from 'node-cron';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';

/** Nullable JSON columns must be written back as Prisma.DbNull, not a plain null. */
const jsonOrDbNull = (v: Prisma.JsonValue | null) =>
  v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue);

let scheduledTask: ReturnType<typeof cron.schedule> | null = null;
let backupInFlight = false;

export async function getBackupStatus(tenantId?: string) {
  const logWhere = tenantId ? { tenant_id: tenantId } : undefined;
  const [logs, lastSuccess] = await Promise.all([
    prisma.backupLog.findMany({
      where: logWhere,
      orderBy: { created_at: 'desc' },
      take: 20,
    }),
    prisma.backupLog.findFirst({
      where: {
        ...(tenantId ? { tenant_id: tenantId } : {}),
        type: 'SUPABASE_SYNC',
        status: 'SUCCESS',
      },
      orderBy: { created_at: 'desc' },
    }),
  ]);

  return {
    supabase_configured: Boolean(env.SUPABASE_BACKUP_DATABASE_URL),
    daily_schedule: '20:30 IST',
    last_supabase_success_at: lastSuccess?.created_at ?? null,
    logs,
  };
}

async function recordBackupLog(
  tenantId: string | undefined,
  type: string,
  status: string,
  message: string
): Promise<void> {
  const resolvedTenantId =
    tenantId ??
    (await prisma.tenant.findFirst({ select: { id: true }, orderBy: { created_at: 'asc' } }))?.id;
  if (!resolvedTenantId) return;
  await prisma.backupLog.create({
    data: {
      tenant_id: resolvedTenantId,
      type,
      status,
      message,
    },
  });
}

export async function runSupabaseBackup(
  trigger: 'MANUAL' | 'SCHEDULED' = 'MANUAL',
  tenantId?: string
): Promise<{
  ok: boolean;
  offline: boolean;
  message: string;
  counts?: Record<string, number>;
}> {
  if (!env.SUPABASE_BACKUP_DATABASE_URL) {
    const msg =
      'SUPABASE_BACKUP_DATABASE_URL is not configured in server/.env. Local database is running safely.';
    await recordBackupLog(tenantId, 'SUPABASE_SYNC', 'FAILED', `[${trigger}] ${msg}`);
    return { ok: false, offline: false, message: msg };
  }

  if (backupInFlight) {
    return { ok: false, offline: false, message: 'A Supabase backup is already in progress.' };
  }

  backupInFlight = true;
  const remote = new PrismaClient({
    datasources: {
      db: { url: env.SUPABASE_BACKUP_DATABASE_URL },
    },
  });

  try {
    await remote.$connect();

    const [
      tenants,
      shopSettings,
      users,
      workerProfiles,
      parties,
      companies,
      categories,
      products,
      variants,
      orders,
      orderItems,
      salesInvoices,
      pendingItems,
      activityLogs,
      uploadedAssets,
      invoiceItems,
      payments,
      paymentAllocations,
      creditNotes,
      creditNoteItems,
      rolePermissions,
    ] = await Promise.all([
      prisma.tenant.findMany(),
      prisma.shopSettings.findMany(),
      prisma.user.findMany(),
      prisma.workerProfile.findMany(),
      prisma.party.findMany(),
      prisma.company.findMany(),
      prisma.category.findMany(),
      prisma.product.findMany(),
      prisma.productVariant.findMany(),
      prisma.order.findMany(),
      prisma.orderItem.findMany(),
      prisma.salesInvoice.findMany(),
      prisma.pendingOrderItem.findMany(),
      prisma.activityLog.findMany(),
      prisma.uploadedAsset.findMany(),
      prisma.salesInvoiceItem.findMany(),
      prisma.payment.findMany(),
      prisma.paymentAllocation.findMany(),
      prisma.creditNote.findMany(),
      prisma.creditNoteItem.findMany(),
      prisma.rolePermission.findMany(),
    ]);

    const upsertInBatches = async <T>(
      items: T[],
      fn: (item: T) => Promise<unknown>,
      batchSize = 10
    ) => {
      for (let i = 0; i < items.length; i += batchSize) {
        await Promise.all(items.slice(i, i + batchSize).map(fn));
      }
    };

    // Sync in strict foreign-key dependency order using batched idempotent upserts
    await upsertInBatches(tenants, (t) =>
      remote.tenant.upsert({ where: { id: t.id }, create: t, update: t })
    );
    await upsertInBatches(shopSettings, (s) => {
      const data = { ...s, accounting_config_json: jsonOrDbNull(s.accounting_config_json) };
      return remote.shopSettings.upsert({ where: { id: s.id }, create: data, update: data });
    });
    await upsertInBatches(users, (u) =>
      remote.user.upsert({ where: { id: u.id }, create: u, update: u })
    );
    await upsertInBatches(workerProfiles, (wp) =>
      remote.workerProfile.upsert({ where: { id: wp.id }, create: wp, update: wp })
    );
    await upsertInBatches(parties, (party) =>
      remote.party.upsert({ where: { id: party.id }, create: party, update: party })
    );
    await upsertInBatches(companies, (c) =>
      remote.company.upsert({ where: { id: c.id }, create: c, update: c })
    );
    await upsertInBatches(categories, (cat) =>
      remote.category.upsert({ where: { id: cat.id }, create: cat, update: cat })
    );
    await upsertInBatches(products, (prod) =>
      remote.product.upsert({ where: { id: prod.id }, create: prod, update: prod })
    );
    await upsertInBatches(variants, (v) =>
      remote.productVariant.upsert({ where: { id: v.id }, create: v, update: v })
    );

    const rootOrders = orders.filter((o) => !o.parent_order_id);
    const childOrders = orders.filter((o) => Boolean(o.parent_order_id));
    const upsertOrder = (o: (typeof orders)[number]) => {
      const data = { ...o, bill_draft_json: jsonOrDbNull(o.bill_draft_json) };
      return remote.order.upsert({ where: { id: o.id }, create: data, update: data });
    };
    await upsertInBatches(rootOrders, upsertOrder);
    await upsertInBatches(childOrders, upsertOrder);

    await upsertInBatches(orderItems, (oi) =>
      remote.orderItem.upsert({ where: { id: oi.id }, create: oi, update: oi })
    );
    await upsertInBatches(salesInvoices, (inv) => {
      const data = {
        ...inv,
        snapshot_json: inv.snapshot_json as Prisma.InputJsonValue,
        discounts_json: jsonOrDbNull(inv.discounts_json),
        charges_json: jsonOrDbNull(inv.charges_json),
      };
      return remote.salesInvoice.upsert({ where: { id: inv.id }, create: data, update: data });
    });
    await upsertInBatches(invoiceItems, (item) =>
      remote.salesInvoiceItem.upsert({ where: { id: item.id }, create: item, update: item })
    );
    await upsertInBatches(payments, (pay) =>
      remote.payment.upsert({ where: { id: pay.id }, create: pay, update: pay })
    );
    await upsertInBatches(paymentAllocations, (pa) =>
      remote.paymentAllocation.upsert({ where: { id: pa.id }, create: pa, update: pa })
    );
    await upsertInBatches(creditNotes, (cn) => {
      const data = { ...cn, snapshot_json: cn.snapshot_json as Prisma.InputJsonValue };
      return remote.creditNote.upsert({ where: { id: cn.id }, create: data, update: data });
    });
    await upsertInBatches(creditNoteItems, (cni) =>
      remote.creditNoteItem.upsert({ where: { id: cni.id }, create: cni, update: cni })
    );
    await upsertInBatches(rolePermissions, (rp) =>
      remote.rolePermission.upsert({
        where: {
          tenant_id_role_permission: {
            tenant_id: rp.tenant_id,
            role: rp.role,
            permission: rp.permission,
          },
        },
        create: rp,
        update: rp,
      })
    );
    await upsertInBatches(pendingItems, (pi) =>
      remote.pendingOrderItem.upsert({ where: { id: pi.id }, create: pi, update: pi })
    );
    await upsertInBatches(activityLogs, (al) => {
      const data = {
        ...al,
        details_json:
          al.details_json === null ? Prisma.JsonNull : (al.details_json as Prisma.InputJsonValue),
      };
      return remote.activityLog.upsert({ where: { id: al.id }, create: data, update: data });
    });
    await upsertInBatches(uploadedAssets, (asset) =>
      remote.uploadedAsset.upsert({ where: { id: asset.id }, create: asset, update: asset })
    );

    const counts = {
      parties: parties.length,
      products: products.length,
      variants: variants.length,
      orders: orders.length,
      invoices: salesInvoices.length,
      payments: payments.length,
      credit_notes: creditNotes.length,
    };

    const msg = `[${trigger}] Synced ${parties.length} parties, ${products.length} products, ${orders.length} orders, ${salesInvoices.length} invoices (${payments.length} payments, ${creditNotes.length} credit notes) to Supabase.`;
    await recordBackupLog(tenantId ?? tenants[0]?.id, 'SUPABASE_SYNC', 'SUCCESS', msg);

    return { ok: true, offline: false, message: msg, counts };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isOffline =
      /P1001|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|Can't reach database/i.test(rawMsg);
    const msg = isOffline
      ? 'Offline — Supabase backup skipped, local data is safe'
      : `Supabase backup failed: ${rawMsg.slice(0, 220)}`;

    if (isOffline) {
      console.warn(`[Backup] ${msg}`);
    } else {
      console.error(`[Backup] ${msg}`);
    }

    await recordBackupLog(tenantId, 'SUPABASE_SYNC', 'FAILED', `[${trigger}] ${msg}`);

    return { ok: false, offline: isOffline, message: msg };
  } finally {
    backupInFlight = false;
    await remote.$disconnect().catch(() => undefined);
  }
}

export async function generateLocalSnapshotExport(tenantId: string) {
  const [
    shopSettings,
    users,
    workerProfiles,
    parties,
    companies,
    categories,
    products,
    variants,
    orders,
    orderItems,
    salesInvoices,
    pendingItems,
    activityLogs,
    uploadedAssets,
    invoiceItems,
    payments,
    creditNotes,
    creditNoteItems,
    rolePermissions,
    suppliers,
    purchaseInvoices,
    purchaseInvoiceItems,
    debitNotes,
    debitNoteItems,
    supplierPayments,
    expenseVouchers,
  ] = await Promise.all([
    prisma.shopSettings.findMany({ where: { tenant_id: tenantId } }),
    prisma.user.findMany({
      where: { tenant_id: tenantId },
      select: {
        id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
        is_active: true,
        created_at: true,
        updated_at: true,
      },
    }),
    prisma.workerProfile.findMany({ where: { tenant_id: tenantId } }),
    prisma.party.findMany({ where: { tenant_id: tenantId } }),
    prisma.company.findMany({ where: { tenant_id: tenantId } }),
    prisma.category.findMany({ where: { tenant_id: tenantId } }),
    prisma.product.findMany({ where: { tenant_id: tenantId } }),
    prisma.productVariant.findMany({ where: { tenant_id: tenantId } }),
    prisma.order.findMany({ where: { tenant_id: tenantId } }),
    prisma.orderItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.salesInvoice.findMany({ where: { tenant_id: tenantId } }),
    prisma.pendingOrderItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.activityLog.findMany({ where: { tenant_id: tenantId } }),
    prisma.uploadedAsset.findMany({
      where: { tenant_id: tenantId },
      select: { id: true, folder: true, filename: true, mime_type: true, created_at: true },
    }),
    prisma.salesInvoiceItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.payment.findMany({ where: { tenant_id: tenantId } }),
    prisma.creditNote.findMany({ where: { tenant_id: tenantId } }),
    prisma.creditNoteItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.rolePermission.findMany({ where: { tenant_id: tenantId } }),
    prisma.supplier.findMany({ where: { tenant_id: tenantId } }),
    prisma.purchaseInvoice.findMany({ where: { tenant_id: tenantId } }),
    prisma.purchaseInvoiceItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.debitNote.findMany({ where: { tenant_id: tenantId } }),
    prisma.debitNoteItem.findMany({ where: { tenant_id: tenantId } }),
    prisma.supplierPayment.findMany({ where: { tenant_id: tenantId } }),
    prisma.expenseVoucher.findMany({ where: { tenant_id: tenantId } }),
  ]);

  const firmName = shopSettings[0]?.firm_name ?? 'My Wholesale Shop';
  const safeFirm = firmName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'Wholesale-Shop';

  const snapshot = {
    exported_at: new Date().toISOString(),
    firm: firmName,
    counts: {
      parties: parties.length,
      companies: companies.length,
      categories: categories.length,
      products: products.length,
      variants: variants.length,
      orders: orders.length,
      sales_invoices: salesInvoices.length,
      pending_items: pendingItems.length,
      payments: payments.length,
      credit_notes: creditNotes.length,
    },
    tables: {
      shop_settings: shopSettings,
      users,
      worker_profiles: workerProfiles,
      parties,
      companies,
      categories,
      products,
      product_variants: variants,
      orders,
      order_items: orderItems,
      sales_invoices: salesInvoices,
      pending_order_items: pendingItems,
      activity_logs: activityLogs,
      uploaded_assets_index: uploadedAssets,
      sales_invoice_items: invoiceItems,
      payments,
      credit_notes: creditNotes,
      credit_note_items: creditNoteItems,
      role_permissions: rolePermissions,
      suppliers,
      purchase_invoices: purchaseInvoices,
      purchase_invoice_items: purchaseInvoiceItems,
      debit_notes: debitNotes,
      debit_note_items: debitNoteItems,
      supplier_payments: supplierPayments,
      expense_vouchers: expenseVouchers,
    },
  };

  await prisma.backupLog.create({
    data: {
      tenant_id: tenantId,
      type: 'LOCAL_EXPORT',
      status: 'SUCCESS',
      message: `Exported local snapshot (${parties.length} parties, ${products.length} products, ${orders.length} orders, ${salesInvoices.length} invoices).`,
    },
  });

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return {
    filename: `${safeFirm}-Backup-${stamp}.json`,
    jsonBuffer: Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8'),
  };
}

export function startScheduledBackups(): void {
  if (env.NODE_ENV === 'test' || scheduledTask) return;
  if (!env.SUPABASE_BACKUP_DATABASE_URL) {
    console.log('[Backup] Daily Supabase sync disabled (SUPABASE_BACKUP_DATABASE_URL not set).');
    return;
  }

  scheduledTask = cron.schedule(
    '30 20 * * *',
    () => {
      void runSupabaseBackup('SCHEDULED');
    },
    { timezone: 'Asia/Kolkata' }
  );
  console.log('[Backup] Scheduled automatic daily Supabase backup at 20:30 IST.');
}
