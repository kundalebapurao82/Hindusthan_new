-- CreateTable: parties & backup_logs
CREATE TABLE "parties" (
    "id" TEXT NOT NULL,
    "firm_name" TEXT NOT NULL,
    "owner_name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "gstin" TEXT NOT NULL DEFAULT '',
    "bill_address" TEXT NOT NULL,
    "ship_address" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "shop_id_opt" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parties_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "backup_logs" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_logs_pkey" PRIMARY KEY ("id")
);

-- Migrate existing RetailerProfile records into Party Master preserving user_id as Party.id
INSERT INTO "parties" (
    "id",
    "firm_name",
    "owner_name",
    "mobile",
    "email",
    "gstin",
    "bill_address",
    "ship_address",
    "state",
    "shop_id_opt",
    "is_active",
    "created_at",
    "updated_at"
)
SELECT
    u."id",
    COALESCE(NULLIF(TRIM(rp."shop_name"), ''), u."username"),
    COALESCE(NULLIF(TRIM(rp."owner_name"), ''), u."username"),
    COALESCE(NULLIF(TRIM(rp."mobile"), ''), COALESCE(u."mobile", '')),
    rp."email",
    COALESCE(rp."gstin", ''),
    COALESCE(rp."bill_address", ''),
    COALESCE(rp."ship_address", ''),
    COALESCE(NULLIF(TRIM(rp."state"), ''), 'Maharashtra'),
    rp."shop_id_opt",
    u."is_active",
    COALESCE(rp."created_at", u."created_at"),
    COALESCE(rp."updated_at", u."updated_at")
FROM "users" u
LEFT JOIN "retailer_profiles" rp ON rp."user_id" = u."id"
WHERE u."role"::text = 'RETAILER'
   OR u."id" IN (SELECT DISTINCT "retailer_id" FROM "orders")
   OR u."id" IN (SELECT DISTINCT "retailer_id" FROM "pending_order_items");

-- Drop obsolete foreign keys and indexes
ALTER TABLE "broadcast_messages" DROP CONSTRAINT IF EXISTS "broadcast_messages_created_by_fkey";
ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_retailer_id_fkey";
ALTER TABLE "pending_order_items" DROP CONSTRAINT IF EXISTS "pending_order_items_retailer_id_fkey";
ALTER TABLE "retailer_profiles" DROP CONSTRAINT IF EXISTS "retailer_profiles_user_id_fkey";

DROP INDEX IF EXISTS "orders_retailer_id_status_idx";
DROP INDEX IF EXISTS "pending_order_items_retailer_id_idx";

-- Remove non-invoiceable cancelled/rejected orders cleanly before narrowing OrderStatus
DELETE FROM "pending_order_items"
WHERE "order_id" IN (
    SELECT "id" FROM "orders"
    WHERE "status"::text IN ('CANCELLED', 'REJECTED')
      AND "id" NOT IN (SELECT "order_id" FROM "sales_invoices")
);

DELETE FROM "order_items"
WHERE "order_id" IN (
    SELECT "id" FROM "orders"
    WHERE "status"::text IN ('CANCELLED', 'REJECTED')
      AND "id" NOT IN (SELECT "order_id" FROM "sales_invoices")
);

DELETE FROM "orders"
WHERE "status"::text IN ('CANCELLED', 'REJECTED')
  AND "id" NOT IN (SELECT "order_id" FROM "sales_invoices");

-- Alter orders: add party_id, backfill from retailer_id, narrow OrderStatus enum
ALTER TABLE "orders" ADD COLUMN "party_id" TEXT;
UPDATE "orders" SET "party_id" = "retailer_id";
ALTER TABLE "orders" ALTER COLUMN "party_id" SET NOT NULL;

CREATE TYPE "OrderStatus_new" AS ENUM ('TO_BILL', 'BILLED', 'DISPATCHED');
ALTER TABLE "orders" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "orders" ALTER COLUMN "status" TYPE "OrderStatus_new" USING (
    CASE "status"::text
        WHEN 'BILLED' THEN 'BILLED'::"OrderStatus_new"
        WHEN 'DISPATCHED' THEN 'DISPATCHED'::"OrderStatus_new"
        WHEN 'COMPLETED' THEN 'DISPATCHED'::"OrderStatus_new"
        ELSE 'TO_BILL'::"OrderStatus_new"
    END
);
ALTER TYPE "OrderStatus" RENAME TO "OrderStatus_old";
ALTER TYPE "OrderStatus_new" RENAME TO "OrderStatus";
DROP TYPE "OrderStatus_old";

ALTER TABLE "orders"
    DROP COLUMN "accepted_at",
    DROP COLUMN "cancelled_at",
    DROP COLUMN "completed_at",
    DROP COLUMN "rejected_at",
    DROP COLUMN "retailer_id",
    ALTER COLUMN "order_type" SET DEFAULT 'FRESH',
    ALTER COLUMN "status" SET DEFAULT 'TO_BILL';

-- Alter order_items: add editable billing fields and backfill from accepted_packs & products
ALTER TABLE "order_items"
    ADD COLUMN "billed_packs" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "markdown_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN "pieces_per_pack" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "total_pcs" INTEGER NOT NULL DEFAULT 0;

UPDATE "order_items" oi
SET
    "billed_packs" = COALESCE(oi."accepted_packs", 0),
    "pieces_per_pack" = COALESCE(p."pieces_per_pack", 1),
    "markdown_pct" = COALESCE(p."markdown_pct", 0),
    "total_pcs" = CASE
        WHEN COALESCE(oi."accepted_packs", 0) > 0
            THEN COALESCE(oi."accepted_packs", 0) * COALESCE(p."pieces_per_pack", 1)
        ELSE oi."ordered_packs" * COALESCE(p."pieces_per_pack", 1)
    END
FROM "product_variants" pv
JOIN "products" p ON p."id" = pv."product_id"
WHERE oi."variant_id" = pv."id";

ALTER TABLE "order_items" DROP COLUMN "accepted_packs";

-- Alter pending_order_items: switch retailer_id to party_id
ALTER TABLE "pending_order_items" ADD COLUMN "party_id" TEXT;
UPDATE "pending_order_items" SET "party_id" = "retailer_id";
ALTER TABLE "pending_order_items" ALTER COLUMN "party_id" SET NOT NULL;
ALTER TABLE "pending_order_items" DROP COLUMN "retailer_id";

-- Remove Retailer users, broadcast notifications, and old tables
DELETE FROM "notifications"
WHERE "type" = 'BROADCAST_MESSAGE'
   OR "user_id" IN (SELECT "id" FROM "users" WHERE "role"::text = 'RETAILER');

DELETE FROM "activity_logs"
WHERE "actor_id" IN (SELECT "id" FROM "users" WHERE "role"::text = 'RETAILER');

DELETE FROM "users" WHERE "role"::text = 'RETAILER';

DROP TABLE IF EXISTS "broadcast_messages";
DROP TABLE IF EXISTS "retailer_profiles";

-- Narrow Role enum to ADMIN | WORKER
CREATE TYPE "Role_new" AS ENUM ('ADMIN', 'WORKER');
ALTER TABLE "users" ALTER COLUMN "role" TYPE "Role_new" USING ("role"::text::"Role_new");
ALTER TYPE "Role" RENAME TO "Role_old";
ALTER TYPE "Role_new" RENAME TO "Role";
DROP TYPE "Role_old";

-- Indexes & ForeignKeys
CREATE INDEX "parties_firm_name_idx" ON "parties"("firm_name");
CREATE INDEX "parties_is_active_idx" ON "parties"("is_active");
CREATE INDEX "backup_logs_created_at_idx" ON "backup_logs"("created_at");
CREATE INDEX "orders_party_id_status_idx" ON "orders"("party_id", "status");
CREATE INDEX "pending_order_items_party_id_idx" ON "pending_order_items"("party_id");
CREATE INDEX "sales_invoices_created_at_idx" ON "sales_invoices"("created_at");
CREATE INDEX "sales_invoices_tax_type_idx" ON "sales_invoices"("tax_type");

ALTER TABLE "orders" ADD CONSTRAINT "orders_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pending_order_items" ADD CONSTRAINT "pending_order_items_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
