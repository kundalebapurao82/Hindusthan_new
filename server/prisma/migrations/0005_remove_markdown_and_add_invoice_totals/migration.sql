-- Drop obsolete markdown & custom GST rule columns
ALTER TABLE "shop_settings"
    DROP COLUMN IF EXISTS "markdown_formula_json",
    DROP COLUMN IF EXISTS "gst_rules_json";

ALTER TABLE "item_styles"
    DROP COLUMN IF EXISTS "markdown_override";

-- Persist unit line_amount on order_items
ALTER TABLE "order_items"
    ADD COLUMN "line_amount" DECIMAL(12,2);

-- Persist structured invoice totals on sales_invoices
ALTER TABLE "sales_invoices"
    ADD COLUMN "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "amount_with_gst" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "discount_pct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN "round_off" DECIMAL(10,2) NOT NULL DEFAULT 0;
