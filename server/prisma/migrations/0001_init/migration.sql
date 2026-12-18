-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'WORKER', 'RETAILER');

-- CreateEnum
CREATE TYPE "SizeCode" AS ENUM ('30/S', '32/M', '34/L', '36/XL', '38/XXL', '40/3XL', '42/4XL', '44', 'Oth');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('FRESH', 'ADDITIONAL');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PLACED', 'CANCELLED', 'REJECTED', 'ACCEPTED', 'DISPATCHED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "TaxType" AS ENUM ('CGST_SGST', 'IGST');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "mobile" TEXT,
    "profile_completed" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "otp_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retailer_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "owner_name" TEXT NOT NULL,
    "shop_name" TEXT NOT NULL,
    "gstin" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "bill_address" TEXT NOT NULL,
    "ship_address" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "shop_id_opt" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retailer_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "worker_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "firm_name" TEXT NOT NULL DEFAULT 'M/S Hindustan-Brassiers',
    "logo_url" TEXT,
    "address" TEXT NOT NULL DEFAULT 'Shop No. 1, Station Road, Opp. Gurunanak Market, Gandhinagar (Kolhapur), Maharashtra',
    "state" TEXT NOT NULL DEFAULT 'Maharashtra',
    "gstin" TEXT NOT NULL DEFAULT '27ABNPV4430D1ZJ',
    "email" TEXT,
    "mobile" TEXT,
    "payment_qr_url" TEXT,
    "markdown_formula_json" JSONB NOT NULL,
    "gst_rules_json" JSONB NOT NULL,
    "invoice_seq" INTEGER NOT NULL DEFAULT 401,
    "invoice_fy" TEXT NOT NULL DEFAULT '26-27',
    "terms_of_payment" TEXT NOT NULL DEFAULT 'Immediate / UPI',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "item_style" TEXT NOT NULL,
    "hsn_code" TEXT NOT NULL,
    "pieces_per_pack" INTEGER NOT NULL,
    "mrp" DECIMAL(10,2) NOT NULL,
    "image_url" TEXT,
    "markdown_override" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "products_pieces_per_pack_check" CHECK ("pieces_per_pack" > 0),
    CONSTRAINT "products_mrp_check" CHECK ("mrp" >= 0)
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "size_code" "SizeCode" NOT NULL,
    "stock_packs" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_variants_stock_packs_check" CHECK ("stock_packs" >= 0)
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "retailer_id" TEXT NOT NULL,
    "order_type" "OrderType" NOT NULL,
    "parent_order_id" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
    "shipping_date" TIMESTAMP(3),
    "no_of_parcels" INTEGER,
    "transport_name" TEXT,
    "processed_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "ordered_packs" INTEGER NOT NULL,
    "accepted_packs" INTEGER NOT NULL DEFAULT 0,
    "mrp_snapshot" DECIMAL(10,2) NOT NULL,
    "computed_rate" DECIMAL(10,2),
    "discount_pct" DECIMAL(5,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_items_ordered_packs_check" CHECK ("ordered_packs" > 0),
    CONSTRAINT "order_items_accepted_packs_check" CHECK ("accepted_packs" >= 0)
);

-- CreateTable
CREATE TABLE "pending_order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "retailer_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "unfulfilled_packs" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pending_order_items_unfulfilled_packs_check" CHECK ("unfulfilled_packs" > 0)
);

-- CreateTable
CREATE TABLE "sales_invoices" (
    "id" TEXT NOT NULL,
    "invoice_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "snapshot_json" JSONB NOT NULL,
    "tax_type" "TaxType" NOT NULL,
    "grand_total" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_invoices" (
    "id" TEXT NOT NULL,
    "supplier_name" TEXT NOT NULL,
    "invoice_no" TEXT NOT NULL,
    "invoice_date" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "scan_url" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_logs" (
    "id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action_type" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "details_json" JSONB,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");
CREATE INDEX "users_mobile_idx" ON "users"("mobile");
CREATE INDEX "otp_tokens_user_id_created_at_idx" ON "otp_tokens"("user_id", "created_at");
CREATE UNIQUE INDEX "retailer_profiles_user_id_key" ON "retailer_profiles"("user_id");
CREATE UNIQUE INDEX "worker_profiles_user_id_key" ON "worker_profiles"("user_id");
CREATE INDEX "products_product_name_idx" ON "products"("product_name");
CREATE INDEX "products_item_style_idx" ON "products"("item_style");
CREATE UNIQUE INDEX "products_product_name_item_style_key" ON "products"("product_name", "item_style");
CREATE INDEX "product_variants_color_idx" ON "product_variants"("color");
CREATE UNIQUE INDEX "product_variants_product_id_color_size_code_key" ON "product_variants"("product_id", "color", "size_code");
CREATE UNIQUE INDEX "orders_order_number_key" ON "orders"("order_number");
CREATE INDEX "orders_retailer_id_status_idx" ON "orders"("retailer_id", "status");
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");
CREATE INDEX "orders_parent_order_id_idx" ON "orders"("parent_order_id");
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");
CREATE INDEX "order_items_variant_id_idx" ON "order_items"("variant_id");
CREATE INDEX "pending_order_items_retailer_id_idx" ON "pending_order_items"("retailer_id");
CREATE INDEX "pending_order_items_order_id_idx" ON "pending_order_items"("order_id");
CREATE UNIQUE INDEX "sales_invoices_invoice_no_key" ON "sales_invoices"("invoice_no");
CREATE UNIQUE INDEX "sales_invoices_order_id_key" ON "sales_invoices"("order_id");
CREATE INDEX "purchase_invoices_invoice_no_idx" ON "purchase_invoices"("invoice_no");
CREATE INDEX "purchase_invoices_supplier_name_idx" ON "purchase_invoices"("supplier_name");
CREATE INDEX "activity_logs_actor_id_timestamp_idx" ON "activity_logs"("actor_id", "timestamp");
CREATE INDEX "activity_logs_timestamp_idx" ON "activity_logs"("timestamp");

-- AddForeignKey
ALTER TABLE "otp_tokens" ADD CONSTRAINT "otp_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "retailer_profiles" ADD CONSTRAINT "retailer_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "worker_profiles" ADD CONSTRAINT "worker_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_retailer_id_fkey" FOREIGN KEY ("retailer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_processed_by_fkey" FOREIGN KEY ("processed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pending_order_items" ADD CONSTRAINT "pending_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pending_order_items" ADD CONSTRAINT "pending_order_items_retailer_id_fkey" FOREIGN KEY ("retailer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pending_order_items" ADD CONSTRAINT "pending_order_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
