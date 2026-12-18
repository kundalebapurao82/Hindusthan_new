-- AlterTable: replace single image_url with ordered image_urls array on item_styles
ALTER TABLE "item_styles"
    ADD COLUMN "image_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "item_styles"
SET "image_urls" = ARRAY["image_url"]::TEXT[]
WHERE "image_url" IS NOT NULL AND BTRIM("image_url") <> '';

ALTER TABLE "item_styles"
    DROP COLUMN "image_url";
