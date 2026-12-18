-- CreateTable: categories
CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sizes" TEXT[] NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "categories_name_key" ON "categories"("name");

-- CreateTable: item_styles
CREATE TABLE "item_styles" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "style_name" TEXT NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "pieces_per_pack" INTEGER NOT NULL,
    "mrp" DECIMAL(10,2) NOT NULL,
    "image_url" TEXT,
    "markdown_override" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_styles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_styles_pieces_per_pack_check" CHECK ("pieces_per_pack" > 0),
    CONSTRAINT "item_styles_mrp_check" CHECK ("mrp" >= 0)
);

-- Seed default Ladies category so existing products & variants migrate cleanly
INSERT INTO "categories" ("id", "name", "sizes", "updated_at")
VALUES (
    '11111111-1111-4111-8111-111111111111',
    'Ladies',
    ARRAY['30/S', '32/M', '34/L', '36/XL', '38/XXL', '40/3XL', '42/4XL', '44', 'Oth']::TEXT[],
    CURRENT_TIMESTAMP
)
ON CONFLICT ("name") DO NOTHING;

-- Migrate existing flat products into item_styles preserving old product.id as item_styles.id
-- so product_variants references remain exact.
WITH canonical_products AS (
    SELECT
        "product_name",
        MIN("id") AS canonical_id
    FROM "products"
    GROUP BY "product_name"
)
INSERT INTO "item_styles" (
    "id",
    "product_id",
    "style_name",
    "hsn_code",
    "pieces_per_pack",
    "mrp",
    "image_url",
    "markdown_override",
    "created_at",
    "updated_at"
)
SELECT
    p."id",
    cp.canonical_id,
    p."item_style",
    p."hsn_code",
    p."pieces_per_pack",
    p."mrp",
    p."image_url",
    p."markdown_override",
    p."created_at",
    p."updated_at"
FROM "products" p
JOIN canonical_products cp ON cp."product_name" = p."product_name";

-- Drop old FK on product_variants before deduplicating products table
ALTER TABLE "product_variants" DROP CONSTRAINT "product_variants_product_id_fkey";

-- Delete duplicate product rows that now live in item_styles
DELETE FROM "products" p
WHERE p."id" NOT IN (
    SELECT MIN("id") FROM "products" GROUP BY "product_name"
);

-- AlterTable products: attach category_id and drop style-level columns
DROP INDEX IF EXISTS "products_item_style_idx";
DROP INDEX IF EXISTS "products_product_name_item_style_key";

ALTER TABLE "products"
    ADD COLUMN "category_id" TEXT,
    DROP CONSTRAINT IF EXISTS "products_pieces_per_pack_check",
    DROP CONSTRAINT IF EXISTS "products_mrp_check",
    DROP COLUMN "item_style",
    DROP COLUMN "hsn_code",
    DROP COLUMN "pieces_per_pack",
    DROP COLUMN "mrp",
    DROP COLUMN "markdown_override";

UPDATE "products"
SET "category_id" = (SELECT "id" FROM "categories" WHERE "name" = 'Ladies' LIMIT 1)
WHERE "category_id" IS NULL;

ALTER TABLE "products" ALTER COLUMN "category_id" SET NOT NULL;

CREATE INDEX "products_category_id_idx" ON "products"("category_id");
CREATE UNIQUE INDEX "products_category_id_product_name_key" ON "products"("category_id", "product_name");

ALTER TABLE "products"
    ADD CONSTRAINT "products_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Indexes & FK for item_styles
CREATE INDEX "item_styles_product_id_idx" ON "item_styles"("product_id");
CREATE INDEX "item_styles_style_name_idx" ON "item_styles"("style_name");
CREATE UNIQUE INDEX "item_styles_product_id_style_name_key" ON "item_styles"("product_id", "style_name");

ALTER TABLE "item_styles"
    ADD CONSTRAINT "item_styles_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable product_variants: switch product_id/size_code -> item_style_id/size
DROP INDEX IF EXISTS "product_variants_product_id_color_size_code_key";

ALTER TABLE "product_variants"
    ADD COLUMN "item_style_id" TEXT,
    ADD COLUMN "size" TEXT;

UPDATE "product_variants"
SET
    "item_style_id" = "product_id",
    "size" = "size_code"::TEXT;

ALTER TABLE "product_variants"
    ALTER COLUMN "item_style_id" SET NOT NULL,
    ALTER COLUMN "size" SET NOT NULL,
    DROP COLUMN "product_id",
    DROP COLUMN "size_code";

CREATE INDEX "product_variants_item_style_id_idx" ON "product_variants"("item_style_id");
CREATE UNIQUE INDEX "product_variants_item_style_id_color_size_key" ON "product_variants"("item_style_id", "color", "size");

ALTER TABLE "product_variants"
    ADD CONSTRAINT "product_variants_item_style_id_fkey"
    FOREIGN KEY ("item_style_id") REFERENCES "item_styles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- DropEnum SizeCode
DROP TYPE IF EXISTS "SizeCode";
