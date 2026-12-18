-- Module 12: credit notes against finalized invoices (never edits or deletes the invoice).
CREATE TYPE "CreditNoteReason" AS ENUM ('PRODUCT_RETURN', 'DAMAGED_PRODUCT', 'INCORRECT_BILLING', 'EXCESS_BILLING', 'RATE_ADJUSTMENT', 'ORDER_CANCELLATION', 'OTHER');
CREATE TYPE "CreditNoteStatus" AS ENUM ('ACTIVE', 'CANCELLED');

CREATE TABLE "credit_notes" (
    "id" TEXT NOT NULL,
    "credit_note_no" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "party_id" TEXT NOT NULL,
    "note_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" "CreditNoteReason" NOT NULL,
    "remarks" TEXT,
    "status" "CreditNoteStatus" NOT NULL DEFAULT 'ACTIVE',
    "tax_type" "TaxType" NOT NULL,
    "place_of_supply" TEXT,
    "restock" BOOLEAN NOT NULL DEFAULT false,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_tax" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "round_off" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "snapshot_json" JSONB NOT NULL,
    "created_by" TEXT NOT NULL,
    "cancelled_by" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_notes_amounts_non_negative" CHECK ("taxable_amount" >= 0 AND "total_amount" >= 0)
);

CREATE TABLE "credit_note_items" (
    "id" TEXT NOT NULL,
    "credit_note_id" TEXT NOT NULL,
    "invoice_item_id" TEXT NOT NULL,
    "packs" INTEGER NOT NULL DEFAULT 0,
    "qty_pcs" INTEGER NOT NULL DEFAULT 0,
    "rate" DECIMAL(10,2) NOT NULL,
    "taxable_amount" DECIMAL(12,2) NOT NULL,
    "gst_pct" DECIMAL(5,2) NOT NULL,
    "cgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(12,2) NOT NULL,
    CONSTRAINT "credit_note_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_note_items_non_negative" CHECK ("packs" >= 0 AND "qty_pcs" >= 0 AND "taxable_amount" >= 0)
);

CREATE UNIQUE INDEX "credit_notes_credit_note_no_key" ON "credit_notes"("credit_note_no");
CREATE INDEX "credit_notes_invoice_id_idx" ON "credit_notes"("invoice_id");
CREATE INDEX "credit_notes_party_id_note_date_idx" ON "credit_notes"("party_id", "note_date");
CREATE INDEX "credit_notes_note_date_idx" ON "credit_notes"("note_date");
CREATE INDEX "credit_note_items_credit_note_id_idx" ON "credit_note_items"("credit_note_id");
CREATE INDEX "credit_note_items_invoice_item_id_idx" ON "credit_note_items"("invoice_item_id");

ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_credit_note_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "credit_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "credit_note_items" ADD CONSTRAINT "credit_note_items_invoice_item_id_fkey" FOREIGN KEY ("invoice_item_id") REFERENCES "sales_invoice_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
