-- AlterTable: parties (Opening Balance, City & Credit Days for Miracle Party-Wise Ledger & Ageing)
ALTER TABLE "parties"
  ADD COLUMN IF NOT EXISTS "city" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "opening_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "opening_balance_type" TEXT NOT NULL DEFAULT 'DR',
  ADD COLUMN IF NOT EXISTS "credit_days" INTEGER NOT NULL DEFAULT 30;

-- AlterTable: shop_settings (Opening Cash/Bank & Debit Note numbering)
ALTER TABLE "shop_settings"
  ADD COLUMN IF NOT EXISTS "debit_note_prefix" TEXT NOT NULL DEFAULT 'DN',
  ADD COLUMN IF NOT EXISTS "debit_note_seq" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "opening_cash_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "opening_bank_balance" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable: suppliers
CREATE TABLE IF NOT EXISTS "suppliers" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "firm_name" TEXT NOT NULL,
    "contact_person" TEXT,
    "mobile" TEXT,
    "email" TEXT,
    "gstin" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT '',
    "state" TEXT NOT NULL DEFAULT 'Maharashtra',
    "opening_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "opening_balance_type" TEXT NOT NULL DEFAULT 'CR',
    "credit_days" INTEGER NOT NULL DEFAULT 30,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_tenant_id_firm_name_key" ON "suppliers"("tenant_id", "firm_name");
CREATE INDEX IF NOT EXISTS "suppliers_tenant_id_idx" ON "suppliers"("tenant_id");
CREATE INDEX IF NOT EXISTS "suppliers_is_active_idx" ON "suppliers"("is_active");
ALTER TABLE "suppliers" DROP CONSTRAINT IF EXISTS "suppliers_tenant_id_fkey";
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: purchase_invoices (upgrade to full tax/itemized purchase bill)
ALTER TABLE "purchase_invoices"
  ADD COLUMN IF NOT EXISTS "supplier_id" TEXT,
  ADD COLUMN IF NOT EXISTS "supplier_gstin" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "supplier_state" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "due_date" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "tax_type" "TaxType" NOT NULL DEFAULT 'CGST_SGST',
  ADD COLUMN IF NOT EXISTS "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "discount_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "charges_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "round_off" DECIMAL(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "grand_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "itc_eligible" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "stock_synced" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "source_file_type" TEXT,
  ADD COLUMN IF NOT EXISTS "source_file_name" TEXT,
  ADD COLUMN IF NOT EXISTS "raw_parsed_json" JSONB,
  ADD COLUMN IF NOT EXISTS "notes" TEXT,
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'POSTED',
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'purchase_invoices' AND column_name = 'amount'
  ) THEN
    EXECUTE 'UPDATE "purchase_invoices" SET "grand_total" = COALESCE("amount", 0), "subtotal" = COALESCE("amount", 0) WHERE "grand_total" = 0';
    ALTER TABLE "purchase_invoices" DROP COLUMN "amount";
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "purchase_invoices_supplier_id_idx" ON "purchase_invoices"("supplier_id");
CREATE INDEX IF NOT EXISTS "purchase_invoices_invoice_date_idx" ON "purchase_invoices"("invoice_date");
ALTER TABLE "purchase_invoices" DROP CONSTRAINT IF EXISTS "purchase_invoices_supplier_id_fkey";
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: purchase_invoice_items
CREATE TABLE IF NOT EXISTS "purchase_invoice_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "purchase_invoice_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "product_name" TEXT NOT NULL,
    "item_style" TEXT NOT NULL DEFAULT '',
    "hsn_code" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '',
    "size_label" TEXT NOT NULL DEFAULT '',
    "packs" INTEGER NOT NULL DEFAULT 0,
    "pieces_per_pack" INTEGER NOT NULL DEFAULT 1,
    "qty_pcs" INTEGER NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "gst_pct" DECIMAL(5,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_invoice_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "purchase_invoice_items_tenant_id_idx" ON "purchase_invoice_items"("tenant_id");
CREATE INDEX IF NOT EXISTS "purchase_invoice_items_purchase_invoice_id_idx" ON "purchase_invoice_items"("purchase_invoice_id");
CREATE INDEX IF NOT EXISTS "purchase_invoice_items_variant_id_idx" ON "purchase_invoice_items"("variant_id");
ALTER TABLE "purchase_invoice_items" DROP CONSTRAINT IF EXISTS "purchase_invoice_items_tenant_id_fkey";
ALTER TABLE "purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purchase_invoice_items" DROP CONSTRAINT IF EXISTS "purchase_invoice_items_purchase_invoice_id_fkey";
ALTER TABLE "purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_purchase_invoice_id_fkey" FOREIGN KEY ("purchase_invoice_id") REFERENCES "purchase_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purchase_invoice_items" DROP CONSTRAINT IF EXISTS "purchase_invoice_items_variant_id_fkey";
ALTER TABLE "purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: debit_notes
CREATE TABLE IF NOT EXISTS "debit_notes" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "debit_note_no" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "purchase_invoice_id" TEXT,
    "note_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL DEFAULT 'PURCHASE_RETURN',
    "remarks" TEXT,
    "tax_type" "TaxType" NOT NULL DEFAULT 'CGST_SGST',
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "deduct_stock" BOOLEAN NOT NULL DEFAULT true,
    "status" "CreditNoteStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by" TEXT NOT NULL,
    "cancelled_by" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "debit_notes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "debit_notes_tenant_id_debit_note_no_key" ON "debit_notes"("tenant_id", "debit_note_no");
CREATE INDEX IF NOT EXISTS "debit_notes_tenant_id_idx" ON "debit_notes"("tenant_id");
CREATE INDEX IF NOT EXISTS "debit_notes_supplier_id_note_date_idx" ON "debit_notes"("supplier_id", "note_date");
CREATE INDEX IF NOT EXISTS "debit_notes_note_date_idx" ON "debit_notes"("note_date");
ALTER TABLE "debit_notes" DROP CONSTRAINT IF EXISTS "debit_notes_tenant_id_fkey";
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "debit_notes" DROP CONSTRAINT IF EXISTS "debit_notes_supplier_id_fkey";
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "debit_notes" DROP CONSTRAINT IF EXISTS "debit_notes_purchase_invoice_id_fkey";
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_purchase_invoice_id_fkey" FOREIGN KEY ("purchase_invoice_id") REFERENCES "purchase_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "debit_notes" DROP CONSTRAINT IF EXISTS "debit_notes_created_by_fkey";
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: debit_note_items
CREATE TABLE IF NOT EXISTS "debit_note_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "debit_note_id" TEXT NOT NULL,
    "purchase_invoice_item_id" TEXT,
    "variant_id" TEXT,
    "product_name" TEXT NOT NULL,
    "hsn_code" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '',
    "size_label" TEXT NOT NULL DEFAULT '',
    "packs" INTEGER NOT NULL DEFAULT 0,
    "qty_pcs" INTEGER NOT NULL DEFAULT 0,
    "rate" DECIMAL(10,2) NOT NULL,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "gst_pct" DECIMAL(5,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "debit_note_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "debit_note_items_tenant_id_idx" ON "debit_note_items"("tenant_id");
CREATE INDEX IF NOT EXISTS "debit_note_items_debit_note_id_idx" ON "debit_note_items"("debit_note_id");
CREATE INDEX IF NOT EXISTS "debit_note_items_variant_id_idx" ON "debit_note_items"("variant_id");
ALTER TABLE "debit_note_items" DROP CONSTRAINT IF EXISTS "debit_note_items_tenant_id_fkey";
ALTER TABLE "debit_note_items" ADD CONSTRAINT "debit_note_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "debit_note_items" DROP CONSTRAINT IF EXISTS "debit_note_items_debit_note_id_fkey";
ALTER TABLE "debit_note_items" ADD CONSTRAINT "debit_note_items_debit_note_id_fkey" FOREIGN KEY ("debit_note_id") REFERENCES "debit_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "debit_note_items" DROP CONSTRAINT IF EXISTS "debit_note_items_purchase_invoice_item_id_fkey";
ALTER TABLE "debit_note_items" ADD CONSTRAINT "debit_note_items_purchase_invoice_item_id_fkey" FOREIGN KEY ("purchase_invoice_item_id") REFERENCES "purchase_invoice_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "debit_note_items" DROP CONSTRAINT IF EXISTS "debit_note_items_variant_id_fkey";
ALTER TABLE "debit_note_items" ADD CONSTRAINT "debit_note_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: supplier_payments
CREATE TABLE IF NOT EXISTS "supplier_payments" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "purchase_invoice_id" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "mode" TEXT NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "paid_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "supplier_payments_tenant_id_idx" ON "supplier_payments"("tenant_id");
CREATE INDEX IF NOT EXISTS "supplier_payments_supplier_id_paid_at_idx" ON "supplier_payments"("supplier_id", "paid_at");
CREATE INDEX IF NOT EXISTS "supplier_payments_paid_at_idx" ON "supplier_payments"("paid_at");
ALTER TABLE "supplier_payments" DROP CONSTRAINT IF EXISTS "supplier_payments_tenant_id_fkey";
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" DROP CONSTRAINT IF EXISTS "supplier_payments_supplier_id_fkey";
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" DROP CONSTRAINT IF EXISTS "supplier_payments_purchase_invoice_id_fkey";
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_purchase_invoice_id_fkey" FOREIGN KEY ("purchase_invoice_id") REFERENCES "purchase_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" DROP CONSTRAINT IF EXISTS "supplier_payments_created_by_fkey";
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: expense_vouchers
CREATE TABLE IF NOT EXISTS "expense_vouchers" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "voucher_no" TEXT NOT NULL,
    "expense_date" TIMESTAMP(3) NOT NULL,
    "category" TEXT NOT NULL,
    "vendor_name" TEXT,
    "vendor_gstin" TEXT,
    "payment_mode" TEXT NOT NULL,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "gst_pct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "itc_eligible" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_vouchers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "expense_vouchers_tenant_id_voucher_no_key" ON "expense_vouchers"("tenant_id", "voucher_no");
CREATE INDEX IF NOT EXISTS "expense_vouchers_tenant_id_idx" ON "expense_vouchers"("tenant_id");
CREATE INDEX IF NOT EXISTS "expense_vouchers_expense_date_idx" ON "expense_vouchers"("expense_date");
ALTER TABLE "expense_vouchers" DROP CONSTRAINT IF EXISTS "expense_vouchers_tenant_id_fkey";
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_vouchers" DROP CONSTRAINT IF EXISTS "expense_vouchers_created_by_fkey";
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
