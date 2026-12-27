-- CreateTable: bank_accounts (Multi-Bank Master per Tenant)
CREATE TABLE IF NOT EXISTS "bank_accounts" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_holder_name" TEXT NOT NULL DEFAULT '',
    "account_number" TEXT NOT NULL,
    "ifsc_code" TEXT NOT NULL DEFAULT '',
    "branch_name" TEXT NOT NULL DEFAULT '',
    "account_type" TEXT NOT NULL DEFAULT 'CURRENT',
    "opening_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "bank_accounts_tenant_id_account_number_key" ON "bank_accounts"("tenant_id", "account_number");
CREATE INDEX IF NOT EXISTS "bank_accounts_tenant_id_idx" ON "bank_accounts"("tenant_id");

ALTER TABLE "bank_accounts" DROP CONSTRAINT IF EXISTS "bank_accounts_tenant_id_fkey";
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: shop_settings (supplier payment voucher numbering)
ALTER TABLE "shop_settings"
  ADD COLUMN IF NOT EXISTS "supplier_payment_prefix" TEXT NOT NULL DEFAULT 'PAY',
  ADD COLUMN IF NOT EXISTS "supplier_payment_seq" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: payments (link to BankAccount)
ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "bank_account_id" TEXT;
CREATE INDEX IF NOT EXISTS "payments_bank_account_id_idx" ON "payments"("bank_account_id");
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_bank_account_id_fkey";
ALTER TABLE "payments" ADD CONSTRAINT "payments_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: supplier_payments (voucher_no + link to BankAccount)
ALTER TABLE "supplier_payments"
  ADD COLUMN IF NOT EXISTS "voucher_no" TEXT,
  ADD COLUMN IF NOT EXISTS "bank_account_id" TEXT;
CREATE INDEX IF NOT EXISTS "supplier_payments_bank_account_id_idx" ON "supplier_payments"("bank_account_id");
ALTER TABLE "supplier_payments" DROP CONSTRAINT IF EXISTS "supplier_payments_bank_account_id_fkey";
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: expense_vouchers (link to BankAccount)
ALTER TABLE "expense_vouchers"
  ADD COLUMN IF NOT EXISTS "bank_account_id" TEXT;
CREATE INDEX IF NOT EXISTS "expense_vouchers_bank_account_id_idx" ON "expense_vouchers"("bank_account_id");
ALTER TABLE "expense_vouchers" DROP CONSTRAINT IF EXISTS "expense_vouchers_bank_account_id_fkey";
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
