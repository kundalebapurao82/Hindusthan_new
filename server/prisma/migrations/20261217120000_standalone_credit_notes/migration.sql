-- Credit notes are now raised against a party and products (company / product / size / MRP),
-- without needing an original sales invoice. Existing invoice-linked credit notes are unchanged.
ALTER TABLE "credit_notes" ALTER COLUMN "invoice_id" DROP NOT NULL;
ALTER TABLE "credit_note_items" ALTER COLUMN "invoice_item_id" DROP NOT NULL;

ALTER TABLE "credit_note_items" ADD COLUMN "variant_id" TEXT;
ALTER TABLE "credit_note_items" ADD COLUMN "mrp" DECIMAL(10,2);
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "credit_note_items_variant_id_idx" ON "credit_note_items"("variant_id");
