-- 1. Safely auto-cancel any pre-existing duplicate active purchase bills
--    (keeps the earliest active row per tenant + supplier + normalized invoice_no).
WITH ranked_dups AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY
        tenant_id,
        COALESCE(supplier_id, LOWER(TRIM(supplier_name))),
        UPPER(TRIM(invoice_no))
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM purchase_invoices
  WHERE status <> 'CANCELLED'
)
UPDATE purchase_invoices AS pi
SET
  status = 'CANCELLED',
  stock_synced = false,
  notes = COALESCE(pi.notes, '') || ' [Auto-cancelled duplicate bill]',
  updated_at = NOW()
FROM ranked_dups AS rd
WHERE pi.id = rd.id
  AND rd.rn > 1;

-- 2. Enforce uniqueness for non-cancelled purchase bills per tenant + supplier + invoice_no
CREATE UNIQUE INDEX IF NOT EXISTS purchase_invoices_unique_active_bill_idx
ON purchase_invoices (
  tenant_id,
  COALESCE(supplier_id, LOWER(TRIM(supplier_name))),
  UPPER(TRIM(invoice_no))
)
WHERE status <> 'CANCELLED';
