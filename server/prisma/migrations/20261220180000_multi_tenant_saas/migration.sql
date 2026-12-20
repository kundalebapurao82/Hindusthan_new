-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED');

-- CreateTable
CREATE TABLE "tenants" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "shop_name" TEXT NOT NULL,
    "owner_name" TEXT NOT NULL,
    "owner_mobile" TEXT,
    "owner_email" TEXT,
    "plan" TEXT NOT NULL DEFAULT 'FREE_TRIAL',
    "status" "TenantStatus" NOT NULL DEFAULT 'TRIAL',
    "trial_ends_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- Insert default tenant for backfilling any existing single-tenant records
INSERT INTO "tenants" ("id", "slug", "shop_name", "owner_name", "plan", "status", "updated_at")
SELECT
    'default-tenant',
    'default-shop',
    COALESCE((SELECT "firm_name" FROM "shop_settings" LIMIT 1), 'Default Wholesale Shop'),
    'Shop Owner',
    'STANDARD',
    'ACTIVE',
    CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "tenants" WHERE "id" = 'default-tenant');

-- Add nullable tenant_id to users (platform SUPER_ADMIN keeps NULL; shop ADMIN/WORKER backfill to default-tenant)
ALTER TABLE "users" ADD COLUMN "tenant_id" TEXT;
UPDATE "users" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL AND "role" <> 'SUPER_ADMIN';
CREATE INDEX "users_tenant_id_idx" ON "users"("tenant_id");
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Convert shop_settings id INT -> TEXT and bind to tenant_id
ALTER TABLE "shop_settings" DROP CONSTRAINT IF EXISTS "shop_settings_pkey";
ALTER TABLE "shop_settings" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "shop_settings" ALTER COLUMN "id" TYPE TEXT USING "id"::TEXT;
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_pkey" PRIMARY KEY ("id");
ALTER TABLE "shop_settings" ALTER COLUMN "firm_name" SET DEFAULT 'My Wholesale Shop';
ALTER TABLE "shop_settings" ALTER COLUMN "address" SET DEFAULT '';
ALTER TABLE "shop_settings" ALTER COLUMN "gstin" SET DEFAULT '';
ALTER TABLE "shop_settings" ALTER COLUMN "invoice_seq" SET DEFAULT 0;
ALTER TABLE "shop_settings" ADD COLUMN IF NOT EXISTS "accounting_config_json" JSONB;
ALTER TABLE "shop_settings" ADD COLUMN "tenant_id" TEXT;
UPDATE "shop_settings" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "shop_settings" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "shop_settings_tenant_id_key" ON "shop_settings"("tenant_id");
CREATE INDEX "shop_settings_tenant_id_idx" ON "shop_settings"("tenant_id");
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Add & backfill tenant_id across business tables
ALTER TABLE "otp_tokens" ADD COLUMN "tenant_id" TEXT;
UPDATE "otp_tokens" o SET "tenant_id" = COALESCE((SELECT u."tenant_id" FROM "users" u WHERE u."id" = o."user_id"), 'default-tenant') WHERE o."tenant_id" IS NULL;
ALTER TABLE "otp_tokens" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "otp_tokens_tenant_id_idx" ON "otp_tokens"("tenant_id");
ALTER TABLE "otp_tokens" ADD CONSTRAINT "otp_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "parties" ADD COLUMN "tenant_id" TEXT;
UPDATE "parties" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "parties" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "parties_tenant_id_idx" ON "parties"("tenant_id");
ALTER TABLE "parties" ADD CONSTRAINT "parties_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "worker_profiles" ADD COLUMN "tenant_id" TEXT;
UPDATE "worker_profiles" w SET "tenant_id" = COALESCE((SELECT u."tenant_id" FROM "users" u WHERE u."id" = w."user_id"), 'default-tenant') WHERE w."tenant_id" IS NULL;
ALTER TABLE "worker_profiles" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "worker_profiles_tenant_id_idx" ON "worker_profiles"("tenant_id");
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "companies_name_key";
ALTER TABLE "companies" ADD COLUMN "tenant_id" TEXT;
UPDATE "companies" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "companies" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "companies_tenant_id_name_key" ON "companies"("tenant_id", "name");
CREATE INDEX "companies_tenant_id_idx" ON "companies"("tenant_id");
ALTER TABLE "companies" ADD CONSTRAINT "companies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "categories_name_key";
ALTER TABLE "categories" ADD COLUMN "tenant_id" TEXT;
UPDATE "categories" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "categories" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "categories_tenant_id_name_key" ON "categories"("tenant_id", "name");
CREATE INDEX "categories_tenant_id_idx" ON "categories"("tenant_id");
ALTER TABLE "categories" ADD CONSTRAINT "categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "products_company_id_name_key";
ALTER TABLE "products" ADD COLUMN "tenant_id" TEXT;
UPDATE "products" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "products" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "products_tenant_id_company_id_name_key" ON "products"("tenant_id", "company_id", "name");
CREATE INDEX "products_tenant_id_idx" ON "products"("tenant_id");
ALTER TABLE "products" ADD CONSTRAINT "products_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "product_variants" ADD COLUMN "tenant_id" TEXT;
UPDATE "product_variants" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "product_variants" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "product_variants_tenant_id_idx" ON "product_variants"("tenant_id");
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "orders_order_number_key";
ALTER TABLE "orders" ADD COLUMN "tenant_id" TEXT;
UPDATE "orders" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "orders" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "orders_tenant_id_order_number_key" ON "orders"("tenant_id", "order_number");
CREATE INDEX "orders_tenant_id_idx" ON "orders"("tenant_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "order_items" ADD COLUMN "tenant_id" TEXT;
UPDATE "order_items" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "order_items" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "order_items_tenant_id_idx" ON "order_items"("tenant_id");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pending_order_items" ADD COLUMN "tenant_id" TEXT;
UPDATE "pending_order_items" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "pending_order_items" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "pending_order_items_tenant_id_idx" ON "pending_order_items"("tenant_id");
ALTER TABLE "pending_order_items" ADD CONSTRAINT "pending_order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "sales_invoices_invoice_no_key";
ALTER TABLE "sales_invoices" ADD COLUMN "tenant_id" TEXT;
UPDATE "sales_invoices" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "sales_invoices" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "sales_invoices_tenant_id_invoice_no_key" ON "sales_invoices"("tenant_id", "invoice_no");
CREATE INDEX "sales_invoices_tenant_id_idx" ON "sales_invoices"("tenant_id");
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sales_invoice_items" ADD COLUMN "tenant_id" TEXT;
UPDATE "sales_invoice_items" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "sales_invoice_items" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "sales_invoice_items_tenant_id_idx" ON "sales_invoice_items"("tenant_id");
ALTER TABLE "sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payments" ADD COLUMN "tenant_id" TEXT;
UPDATE "payments" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "payments" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "payments_tenant_id_idx" ON "payments"("tenant_id");
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "credit_notes_credit_note_no_key";
ALTER TABLE "credit_notes" ADD COLUMN "tenant_id" TEXT;
UPDATE "credit_notes" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "credit_notes" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "credit_notes_tenant_id_credit_note_no_key" ON "credit_notes"("tenant_id", "credit_note_no");
CREATE INDEX "credit_notes_tenant_id_idx" ON "credit_notes"("tenant_id");
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "credit_note_items" ADD COLUMN "tenant_id" TEXT;
UPDATE "credit_note_items" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "credit_note_items" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "credit_note_items_tenant_id_idx" ON "credit_note_items"("tenant_id");
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "role_permissions" DROP CONSTRAINT IF EXISTS "role_permissions_pkey";
ALTER TABLE "role_permissions" ADD COLUMN "tenant_id" TEXT;
UPDATE "role_permissions" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "role_permissions" ALTER COLUMN "tenant_id" SET NOT NULL;
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("tenant_id", "role", "permission");
CREATE INDEX "role_permissions_tenant_id_idx" ON "role_permissions"("tenant_id");
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "purchase_invoices" ADD COLUMN "tenant_id" TEXT;
UPDATE "purchase_invoices" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "purchase_invoices" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "purchase_invoices_tenant_id_idx" ON "purchase_invoices"("tenant_id");
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "activity_logs" ADD COLUMN "tenant_id" TEXT;
UPDATE "activity_logs" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "activity_logs" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "activity_logs_tenant_id_idx" ON "activity_logs"("tenant_id");
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notifications" ADD COLUMN "tenant_id" TEXT;
UPDATE "notifications" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "notifications" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "notifications_tenant_id_idx" ON "notifications"("tenant_id");
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "uploaded_assets_folder_filename_key";
ALTER TABLE "uploaded_assets" ADD COLUMN "tenant_id" TEXT;
UPDATE "uploaded_assets" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "uploaded_assets" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE UNIQUE INDEX "uploaded_assets_tenant_id_folder_filename_key" ON "uploaded_assets"("tenant_id", "folder", "filename");
CREATE INDEX "uploaded_assets_tenant_id_idx" ON "uploaded_assets"("tenant_id");
ALTER TABLE "uploaded_assets" ADD CONSTRAINT "uploaded_assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "backup_logs" ADD COLUMN "tenant_id" TEXT;
UPDATE "backup_logs" SET "tenant_id" = 'default-tenant' WHERE "tenant_id" IS NULL;
ALTER TABLE "backup_logs" ALTER COLUMN "tenant_id" SET NOT NULL;
CREATE INDEX "backup_logs_tenant_id_idx" ON "backup_logs"("tenant_id");
ALTER TABLE "backup_logs" ADD CONSTRAINT "backup_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
