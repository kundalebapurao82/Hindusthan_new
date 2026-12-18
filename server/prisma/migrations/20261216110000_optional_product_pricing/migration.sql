-- Module 2: MRP, Mark Down (%) and Rate become optional; Rate is stored (auto or manual).
ALTER TABLE "products"
  ADD COLUMN "rate" DECIMAL(10,2),
  ADD COLUMN "rate_is_manual" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "gst_pct" DECIMAL(5,2),
  ALTER COLUMN "mrp" DROP NOT NULL,
  ALTER COLUMN "markdown_pct" DROP NOT NULL,
  ALTER COLUMN "markdown_pct" DROP DEFAULT;

-- Non-destructive back-fill: existing products keep exactly the rate they were billed at (MRP x (1 - markdown%)).
UPDATE "products"
SET "rate" = ROUND(("mrp" * (1 - COALESCE("markdown_pct", 0)::numeric / 100)), 2),
    "rate_is_manual" = false
WHERE "mrp" IS NOT NULL;

ALTER TABLE "products" ADD CONSTRAINT "products_pricing_non_negative"
  CHECK (("mrp" IS NULL OR "mrp" >= 0)
     AND ("rate" IS NULL OR "rate" >= 0)
     AND ("markdown_pct" IS NULL OR ("markdown_pct" >= 0 AND "markdown_pct" <= 100))
     AND ("gst_pct" IS NULL OR ("gst_pct" >= 0 AND "gst_pct" <= 28)));

-- Orders can contain products that have no MRP.
ALTER TABLE "order_items" ALTER COLUMN "mrp_snapshot" DROP NOT NULL;
