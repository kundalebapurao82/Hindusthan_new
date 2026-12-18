/** Formats an optional MRP (products may have no MRP). */
export function formatMrp(mrp: number | null | undefined, digits = 2): string {
  return mrp === null || mrp === undefined ? 'MRP on request' : `MRP ₹${mrp.toFixed(digits)}`;
}

/** Billing rate shown to staff: stored rate, else MRP; null when no price is set. */
export function staffBillingRate(product: {
  rate?: number | null;
  mrp: number | null;
  markdown_pct?: number | null;
}): number | null {
  if (product.rate !== null && product.rate !== undefined) return product.rate;
  if (product.mrp === null) return null;
  return Math.round(product.mrp * (100 - (product.markdown_pct ?? 0))) / 100;
}
