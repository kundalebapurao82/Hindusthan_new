-- Modules 3-8: editable bill drafts, multiple discounts, charges, place of supply,
-- normalised invoice lines (for reports & credit notes) and payments.

ALTER TABLE "orders" ADD COLUMN "bill_draft_json" JSONB;

ALTER TABLE "shop_settings"
  ADD COLUMN "gst_slab_threshold" DECIMAL(10,2) NOT NULL DEFAULT 2500,
  ADD COLUMN "gst_rate_low" DECIMAL(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN "gst_rate_high" DECIMAL(5,2) NOT NULL DEFAULT 18,
  ADD COLUMN "credit_note_prefix" TEXT NOT NULL DEFAULT 'CN',
  ADD COLUMN "credit_note_seq" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "sales_invoices"
  ADD COLUMN "calc_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "place_of_supply" TEXT,
  ADD COLUMN "gross_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "item_discount_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "bill_discount_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "total_discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "charges_total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "taxable_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "discounts_json" JSONB,
  ADD COLUMN "charges_json" JSONB,
  ADD COLUMN "created_by" TEXT;

-- Back-fill legacy (v1) invoices: taxable = subtotal, the single post-GST discount is kept as-is.
UPDATE "sales_invoices"
SET "gross_amount" = "subtotal",
    "taxable_amount" = "subtotal",
    "bill_discount_total" = "discount_amount",
    "total_discount" = "discount_amount",
    "place_of_supply" = "snapshot_json"->'buyer'->>'state';

-- "sales_invoices_created_at_idx" already exists (added by the parties redesign); kept idempotent.
CREATE INDEX IF NOT EXISTS "sales_invoices_created_at_idx" ON "sales_invoices"("created_at");

CREATE TABLE "sales_invoice_items" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "order_item_id" TEXT,
    "product_id" TEXT,
    "category_id" TEXT,
    "variant_id" TEXT,
    "product_name" TEXT NOT NULL,
    "item_style" TEXT NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "size_label" TEXT NOT NULL,
    "pieces_per_pack" INTEGER NOT NULL,
    "packs" INTEGER NOT NULL,
    "qty_pcs" INTEGER NOT NULL,
    "mrp" DECIMAL(10,2),
    "rate" DECIMAL(10,2) NOT NULL,
    "gross_amount" DECIMAL(12,2) NOT NULL,
    "item_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "bill_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "gst_pct" DECIMAL(5,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_invoice_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sales_invoice_items_invoice_id_idx" ON "sales_invoice_items"("invoice_id");
CREATE INDEX "sales_invoice_items_product_id_idx" ON "sales_invoice_items"("product_id");
CREATE INDEX "sales_invoice_items_category_id_idx" ON "sales_invoice_items"("category_id");
ALTER TABLE "sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Back-fill invoice lines from every existing immutable invoice snapshot (read-only on the snapshot).
INSERT INTO "sales_invoice_items" (
  "id", "invoice_id", "order_item_id", "product_id", "category_id", "variant_id",
  "product_name", "item_style", "hsn_code", "color", "size_label", "pieces_per_pack",
  "packs", "qty_pcs", "mrp", "rate", "gross_amount", "taxable_amount", "gst_pct",
  "cgst_amount", "sgst_amount", "igst_amount", "line_total", "created_at")
SELECT
  gen_random_uuid()::text,
  si."id",
  l->>'order_item_id',
  p."id",
  p."category_id",
  oi."variant_id",
  COALESCE(l->>'product_name', ''),
  COALESCE(l->>'item_style', ''),
  COALESCE(l->>'hsn_code', ''),
  COALESCE(l->>'color', ''),
  COALESCE(l->>'size_label', ''),
  COALESCE((l->>'pieces_per_pack')::int, 1),
  COALESCE((l->>'packs')::int, 0),
  COALESCE((l->>'qty_pcs')::int, 0),
  NULLIF(l->>'mrp', '')::numeric,
  COALESCE((l->>'rate')::numeric, 0),
  COALESCE((l->>'taxable_amount')::numeric, 0),
  COALESCE((l->>'taxable_amount')::numeric, 0),
  COALESCE((l->>'gst_pct')::numeric, 0),
  COALESCE((l->>'cgst_amount')::numeric, 0),
  COALESCE((l->>'sgst_amount')::numeric, 0),
  COALESCE((l->>'igst_amount')::numeric, 0),
  COALESCE((l->>'taxable_amount')::numeric, 0) + COALESCE((l->>'total_tax')::numeric, 0),
  si."created_at"
FROM "sales_invoices" si
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(si."snapshot_json"->'lines', '[]'::jsonb)) AS l
LEFT JOIN "order_items" oi ON oi."id" = l->>'order_item_id'
LEFT JOIN "products" p ON p."id" = l->>'product_id';

CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "party_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "mode" TEXT NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "paid_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payments_amount_positive" CHECK ("amount" > 0)
);
CREATE INDEX "payments_invoice_id_idx" ON "payments"("invoice_id");
CREATE INDEX "payments_party_id_paid_at_idx" ON "payments"("party_id", "paid_at");
CREATE INDEX "payments_paid_at_idx" ON "payments"("paid_at");
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
