-- CreateTable: companies
CREATE TABLE "companies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "image_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "companies_name_key" ON "companies"("name");

-- Migrate old brand-level "products" rows into "companies"
INSERT INTO "companies" ("id", "name", "image_url", "created_at", "updated_at")
SELECT DISTINCT ON ("product_name")
    "id",
    "product_name",
    "image_url",
    "created_at",
    "updated_at"
FROM "products"
ORDER BY "product_name", "created_at" ASC;

-- CreateTable: new flattened products table
CREATE TABLE "products_new" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mrp" DECIMAL(10,2) NOT NULL,
    "markdown_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pieces_per_pack" INTEGER NOT NULL,
    "hsn_code" TEXT NOT NULL DEFAULT '6212',
    "image_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "products_new_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "products_pieces_per_pack_check" CHECK ("pieces_per_pack" > 0),
    CONSTRAINT "products_mrp_check" CHECK ("mrp" >= 0),
    CONSTRAINT "products_markdown_pct_check" CHECK ("markdown_pct" >= 0 AND "markdown_pct" <= 100)
);

-- Migrate existing item_styles into products_new preserving item_styles.id
-- so product_variants references and existing order_items stay intact
INSERT INTO "products_new" (
    "id",
    "company_id",
    "category_id",
    "name",
    "mrp",
    "markdown_pct",
    "pieces_per_pack",
    "hsn_code",
    "image_urls",
    "created_at",
    "updated_at"
)
SELECT
    s."id",
    c."id" AS "company_id",
    old_p."category_id",
    CASE
        WHEN ROW_NUMBER() OVER (PARTITION BY c."id", s."style_name" ORDER BY s."created_at" ASC, s."id" ASC) = 1
        THEN s."style_name"
        ELSE s."style_name" || ' (' || ROW_NUMBER() OVER (PARTITION BY c."id", s."style_name" ORDER BY s."created_at" ASC, s."id" ASC)::TEXT || ')'
    END AS "name",
    s."mrp",
    0 AS "markdown_pct",
    s."pieces_per_pack",
    s."hsn_code",
    COALESCE(s."image_urls", ARRAY[]::TEXT[]),
    s."created_at",
    s."updated_at"
FROM "item_styles" s
JOIN "products" old_p ON old_p."id" = s."product_id"
JOIN "companies" c ON c."name" = old_p."product_name";

-- Re-point product_variants from item_style_id -> product_id
ALTER TABLE "product_variants" DROP CONSTRAINT IF EXISTS "product_variants_item_style_id_fkey";
DROP INDEX IF EXISTS "product_variants_item_style_id_idx";
DROP INDEX IF EXISTS "product_variants_item_style_id_color_size_key";

ALTER TABLE "product_variants" RENAME COLUMN "item_style_id" TO "product_id";

-- Drop old item_styles & old products tables
DROP TABLE "item_styles";
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_category_id_fkey";
DROP TABLE "products";

-- Swap products_new -> products and add constraints/indexes
ALTER TABLE "products_new" RENAME TO "products";
ALTER TABLE "products" RENAME CONSTRAINT "products_new_pkey" TO "products_pkey";

CREATE INDEX "products_company_id_category_id_idx" ON "products"("company_id", "category_id");
CREATE INDEX "products_name_idx" ON "products"("name");
CREATE UNIQUE INDEX "products_company_id_name_key" ON "products"("company_id", "name");

ALTER TABLE "products"
    ADD CONSTRAINT "products_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "products"
    ADD CONSTRAINT "products_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "product_variants_product_id_idx" ON "product_variants"("product_id");
CREATE UNIQUE INDEX "product_variants_product_id_color_size_key" ON "product_variants"("product_id", "color", "size");

ALTER TABLE "product_variants"
    ADD CONSTRAINT "product_variants_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
