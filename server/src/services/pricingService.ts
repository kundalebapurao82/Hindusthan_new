import { TaxType } from '@prisma/client';

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function computeSellingRate(mrp: number, markdownPct: number): number {
  return Math.round(mrp * (100 - (markdownPct || 0))) / 100;
}

export interface GstSlabConfig {
  threshold: number;
  low: number;
  high: number;
}

/**
 * Default garment GST slab (GST rate rationalisation effective 22 Sep 2025):
 *   sale value per piece <= ₹2,500 -> 5%, above -> 18%.
 * The live values are configurable by Super Admin in Shop Settings.
 */
export const DEFAULT_GST_SLAB: GstSlabConfig = { threshold: 2500, low: 5, high: 18 };

export function resolveStatutoryGstPct(
  ratePerPiece: number,
  slab: GstSlabConfig = DEFAULT_GST_SLAB
): number {
  return ratePerPiece <= slab.threshold ? slab.low : slab.high;
}

export interface ProductPricingInput {
  mrp: number | null;
  markdown_pct: number | null;
  rate: number | null;
}

export interface ProductPricingResult extends ProductPricingInput {
  rate_is_manual: boolean;
}

/**
 * Optional product pricing:
 *  - MRP and Mark Down both present -> Rate = MRP - Mark Down% (auto, overrides any typed rate)
 *  - otherwise a typed Rate is kept as a manual rate
 *  - otherwise Rate stays empty (billing falls back to MRP, or a rate typed on the bill)
 */
export function resolveProductPricing(input: ProductPricingInput): ProductPricingResult {
  const { mrp, markdown_pct, rate } = input;
  if (mrp !== null && markdown_pct !== null) {
    return { mrp, markdown_pct, rate: computeSellingRate(mrp, markdown_pct), rate_is_manual: false };
  }
  if (rate !== null) {
    return { mrp, markdown_pct, rate: Math.round(rate * 100) / 100, rate_is_manual: true };
  }
  return { mrp, markdown_pct, rate: null, rate_is_manual: false };
}

/** Rate used for billing a product: stored rate, else MRP (no mark down), else null (must be typed on the bill). */
export function resolveBillingRate(product: {
  rate?: unknown;
  mrp?: unknown;
  markdown_pct?: unknown;
}): number | null {
  if (product.rate !== null && product.rate !== undefined) return Number(product.rate);
  if (product.mrp !== null && product.mrp !== undefined) {
    return computeSellingRate(Number(product.mrp), Number(product.markdown_pct ?? 0));
  }
  return null;
}

export function resolveTaxType(retailerState: string, homeState: string): TaxType {
  return retailerState.trim().toLowerCase() === homeState.trim().toLowerCase()
    ? TaxType.CGST_SGST
    : TaxType.IGST;
}

export function computeLineTax(
  ratePerPiece: number,
  lineAmount: number,
  retailerState: string,
  homeState: string
) {
  const taxType = resolveTaxType(retailerState, homeState);
  const gstPct = resolveStatutoryGstPct(ratePerPiece);

  if (taxType === TaxType.CGST_SGST) {
    const halfPct = round2(gstPct / 2);
    const cgstAmount = round2((lineAmount * halfPct) / 100);
    const sgstAmount = round2((lineAmount * halfPct) / 100);
    return {
      taxType,
      gstPct,
      cgstPct: halfPct,
      sgstPct: halfPct,
      igstPct: 0,
      cgstAmount,
      sgstAmount,
      igstAmount: 0,
      totalTax: round2(cgstAmount + sgstAmount),
    };
  }

  const igstAmount = round2((lineAmount * gstPct) / 100);
  return {
    taxType,
    gstPct,
    cgstPct: 0,
    sgstPct: 0,
    igstPct: gstPct,
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount,
    totalTax: igstAmount,
  };
}
