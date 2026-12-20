-- AlterTable
ALTER TABLE "shop_settings" ADD COLUMN IF NOT EXISTS "accounting_config_json" JSONB;
