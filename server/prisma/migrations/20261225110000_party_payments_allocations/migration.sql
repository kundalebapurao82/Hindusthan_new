-- AlterTable: shop_settings (receipt numbering for Party Payments)
ALTER TABLE "shop_settings"
  ADD COLUMN IF NOT EXISTS "receipt_prefix" TEXT NOT NULL DEFAULT 'RCPT',
  ADD COLUMN IF NOT EXISTS "receipt_seq" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: payments (receipt number & unallocated advance credit)
ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "receipt_no" TEXT,
  ADD COLUMN IF NOT EXISTS "unallocated_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "payments_tenant_id_receipt_no_idx" ON "payments"("tenant_id", "receipt_no");

-- CreateTable: payment_allocations (FIFO / bill-level payment settlement links)
CREATE TABLE IF NOT EXISTS "payment_allocations" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "allocated_amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "payment_allocations_tenant_id_idx" ON "payment_allocations"("tenant_id");
CREATE INDEX IF NOT EXISTS "payment_allocations_payment_id_idx" ON "payment_allocations"("payment_id");
CREATE INDEX IF NOT EXISTS "payment_allocations_invoice_id_idx" ON "payment_allocations"("invoice_id");

ALTER TABLE "payment_allocations" DROP CONSTRAINT IF EXISTS "payment_allocations_tenant_id_fkey";
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payment_allocations" DROP CONSTRAINT IF EXISTS "payment_allocations_payment_id_fkey";
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payment_allocations" DROP CONSTRAINT IF EXISTS "payment_allocations_invoice_id_fkey";
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Safe one-time backfill: create matching PaymentAllocation rows for existing direct invoice payments
-- (Only runs for payments with non-null invoice_id that have zero existing allocation rows, preventing double-counting)
INSERT INTO "payment_allocations" ("id", "tenant_id", "payment_id", "invoice_id", "allocated_amount", "created_at")
SELECT
  gen_random_uuid()::text,
  p."tenant_id",
  p."id",
  p."invoice_id",
  p."amount",
  p."created_at"
FROM "payments" p
WHERE p."invoice_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "payment_allocations" pa WHERE pa."payment_id" = p."id"
  );
