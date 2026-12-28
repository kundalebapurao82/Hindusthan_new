import path from 'node:path';
import ExcelJS from 'exceljs';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';
import { prisma } from '../lib/prisma';
import { GST_STATE_CODES, canonicalStateName } from '../utils/gstStates';
import { HttpError } from '../utils/httpError';

const GSTIN_GLOBAL_REGEX = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g;

const STATE_BY_CODE = new Map<string, string>(
  Object.entries(GST_STATE_CODES).map(([name, code]) => [code, name])
);

const MONTHS_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export interface ParsedPurchaseLine {
  product_name: string;
  item_style: string;
  hsn_code: string;
  color: string;
  size_label: string;
  packs: number;
  pieces_per_pack: number;
  qty_pcs: number;
  rate: number;
  discount_amount: number;
  taxable_amount: number;
  gst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  line_total: number;
  suggested_variant_id: string | null;
  suggested_variant_label: string | null;
}

export interface DuplicatePurchaseBillInfo {
  id: string;
  invoice_no: string;
  invoice_date: string;
  grand_total: number;
  supplier_name: string;
}

export interface ParsedPurchaseDocument {
  source_file_type: 'PT' | 'PDF' | 'IMAGE' | 'EXCEL';
  source_file_name: string;
  matched_supplier_id: string | null;
  supplier_name: string;
  supplier_gstin: string;
  supplier_state: string;
  invoice_no: string;
  invoice_date: string; // YYYY-MM-DD
  tax_type: 'CGST_SGST' | 'IGST';
  subtotal: number;
  discount_total: number;
  charges_total: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  grand_total: number;
  items: ParsedPurchaseLine[];
  raw_text: string;
  warnings: string[];
  duplicate_bill: DuplicatePurchaseBillInfo | null;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function stripPrinterControls(rawText: string): string {
  // Remove ESC/P dot-matrix control codes, form feeds, null bytes, and box-drawing rules
  return rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\x1b(?:[@EGM0-9A-Za-z!]|\[[0-9;]*[A-Za-z])?/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g, '')
    .replace(/[│┃║|]/g, '|')
    .replace(/[┌┐└┘├┤┬┴┼═╔╗╚╝─━]/g, '-');
}

function decodeTextBuffer(buf: Buffer): string {
  // Strip UTF-8 BOM if present, validate UTF-8 fallback to latin1 cleanly
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8 = buf.toString('utf8');
  if (utf8.includes('\uFFFD')) {
    return buf.toString('latin1');
  }
  return utf8;
}

function parseFlexibleDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  m = /^(\d{1,2})[\s/-]([A-Za-z]{3,9})[\s/-](\d{2,4})$/.exec(s);
  if (m) {
    const mon = MONTHS_MAP[m[2].slice(0, 3).toLowerCase()];
    if (mon) {
      const year = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${year}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    }
  }
  return null;
}

function todayIstYmd(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

function parseNumber(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw ?? '')
    .replace(/[₹,\s]/g, '')
    .replace(/Rs\.?/gi, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function detectColorAndSize(desc: string): { color: string; size_label: string } {
  const sizeMatch = /\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|FREE|[2-4][0-9][A-D]?)\b/i.exec(desc);
  const colorMatch = /\b(BLACK|WHITE|SKIN|NUDE|RED|MAROON|NAVY|BLUE|PINK|PEACH|CREAM|GREY|BEIGE|GREEN|BROWN|WINE|MIX|ASSORTED)\b/i.exec(
    desc
  );
  return {
    color: colorMatch ? colorMatch[1].charAt(0).toUpperCase() + colorMatch[1].slice(1).toLowerCase() : '',
    size_label: sizeMatch ? sizeMatch[1].toUpperCase() : '',
  };
}

function parseDelimitedPtOrJson(
  text: string,
  shopState: string,
  shopGstin: string,
  warnings: string[]
): Partial<ParsedPurchaseDocument> | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rec = Array.isArray(obj) ? (obj[0] as Record<string, unknown>) : obj;
      if (rec && typeof rec === 'object') {
        const rawItems = Array.isArray(rec.items) ? rec.items : [];
        const supplierGstin = String(rec.supplier_gstin ?? rec.gstin ?? '').toUpperCase();
        const stateCode = supplierGstin.slice(0, 2);
        const supplierState = canonicalStateName(
          String(rec.supplier_state ?? rec.state ?? STATE_BY_CODE.get(stateCode) ?? shopState)
        );
        const taxType: 'CGST_SGST' | 'IGST' =
          canonicalStateName(supplierState) !== canonicalStateName(shopState) ? 'IGST' : 'CGST_SGST';

        const items: ParsedPurchaseLine[] = rawItems.map((raw) => {
          const r = raw as Record<string, unknown>;
          const qty = Math.max(1, Math.round(parseNumber(r.qty_pcs ?? r.qty ?? 1)));
          const rate = r2(parseNumber(r.rate ?? 0));
          const discount = r2(parseNumber(r.discount_amount ?? r.discount ?? 0));
          const gstPct = r2(parseNumber(r.gst_pct ?? r.gst ?? 5));
          const taxable = r2(parseNumber(r.taxable_amount ?? r.taxable ?? qty * rate - discount));
          const cgst = taxType === 'CGST_SGST' ? r2(parseNumber(r.cgst_amount ?? (taxable * gstPct) / 200)) : 0;
          const sgst = taxType === 'CGST_SGST' ? r2(parseNumber(r.sgst_amount ?? (taxable * gstPct) / 200)) : 0;
          const igst = taxType === 'IGST' ? r2(parseNumber(r.igst_amount ?? (taxable * gstPct) / 100)) : 0;
          return {
            product_name: String(r.product_name ?? r.description ?? r.item ?? 'Parsed Item').trim(),
            item_style: String(r.item_style ?? r.style ?? ''),
            hsn_code: String(r.hsn_code ?? r.hsn ?? ''),
            color: String(r.color ?? ''),
            size_label: String(r.size_label ?? r.size ?? ''),
            packs: Math.round(parseNumber(r.packs ?? 0)),
            pieces_per_pack: Math.max(1, Math.round(parseNumber(r.pieces_per_pack ?? 1))),
            qty_pcs: qty,
            rate,
            discount_amount: discount,
            taxable_amount: taxable,
            gst_pct: gstPct,
            cgst_amount: cgst,
            sgst_amount: sgst,
            igst_amount: igst,
            line_total: r2(parseNumber(r.line_total ?? r.total ?? taxable + cgst + sgst + igst)),
            suggested_variant_id: null,
            suggested_variant_label: null,
          };
        });

        return {
          supplier_name: String(rec.supplier_name ?? rec.supplier ?? ''),
          supplier_gstin: supplierGstin === shopGstin ? '' : supplierGstin,
          supplier_state: supplierState,
          invoice_no: String(rec.invoice_no ?? rec.bill_no ?? ''),
          invoice_date: parseFlexibleDate(String(rec.invoice_date ?? rec.date ?? '')) ?? todayIstYmd(),
          tax_type: taxType,
          charges_total: r2(parseNumber(rec.charges_total ?? rec.freight ?? 0)),
          round_off: r2(parseNumber(rec.round_off ?? 0)),
          grand_total: r2(parseNumber(rec.grand_total ?? rec.total ?? 0)),
          items,
        };
      }
    } catch {
      warnings.push('File started with JSON syntax but could not be parsed as JSON; fell back to text parser.');
    }
  }
  return null;
}

export function extractStructuredPurchaseFromText(
  rawInput: string,
  shopState: string,
  shopGstin: string
): Omit<
  ParsedPurchaseDocument,
  'source_file_type' | 'source_file_name' | 'matched_supplier_id' | 'duplicate_bill'
> {
  const cleanText = stripPrinterControls(rawInput);
  const warnings: string[] = [];

  const jsonParsed = parseDelimitedPtOrJson(cleanText, shopState, shopGstin, warnings);
  if (jsonParsed && jsonParsed.items && jsonParsed.items.length > 0) {
    const subtotal = r2(jsonParsed.items.reduce((s, i) => s + i.taxable_amount, 0));
    const discount_total = r2(jsonParsed.items.reduce((s, i) => s + i.discount_amount, 0));
    const cgst_amount = r2(jsonParsed.items.reduce((s, i) => s + i.cgst_amount, 0));
    const sgst_amount = r2(jsonParsed.items.reduce((s, i) => s + i.sgst_amount, 0));
    const igst_amount = r2(jsonParsed.items.reduce((s, i) => s + i.igst_amount, 0));
    const charges_total = jsonParsed.charges_total ?? 0;
    const round_off = jsonParsed.round_off ?? 0;
    const computedGrand = r2(subtotal + charges_total + cgst_amount + sgst_amount + igst_amount + round_off);
    return {
      supplier_name: jsonParsed.supplier_name || 'Unknown Supplier',
      supplier_gstin: jsonParsed.supplier_gstin || '',
      supplier_state: jsonParsed.supplier_state || shopState,
      invoice_no: jsonParsed.invoice_no || '',
      invoice_date: jsonParsed.invoice_date || todayIstYmd(),
      tax_type: jsonParsed.tax_type || 'CGST_SGST',
      subtotal,
      discount_total,
      charges_total,
      cgst_amount,
      sgst_amount,
      igst_amount,
      round_off,
      grand_total: jsonParsed.grand_total && jsonParsed.grand_total > 0 ? jsonParsed.grand_total : computedGrand,
      items: jsonParsed.items,
      raw_text: cleanText,
      warnings,
    };
  }

  const lines = cleanText
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !/^[-=_*|\s]{4,}$/.test(l.trim()));

  // 1. Extract GSTINs (exclude shop's own GSTIN)
  const foundGstins = new Set<string>();
  const upperFull = cleanText.toUpperCase();
  for (const m of upperFull.matchAll(GSTIN_GLOBAL_REGEX)) {
    if (m[1] && m[1] !== shopGstin.toUpperCase()) {
      foundGstins.add(m[1]);
    }
  }
  const supplierGstin = [...foundGstins][0] ?? '';

  // 2. Supplier State from GSTIN prefix or explicit "State:" line
  let supplierState = supplierGstin ? STATE_BY_CODE.get(supplierGstin.slice(0, 2)) ?? '' : '';
  if (!supplierState) {
    const stMatch = /\b(?:State|Place\s*of\s*Supply)\s*[:=-]\s*([A-Za-z\s]{3,35})/i.exec(cleanText);
    if (stMatch) supplierState = canonicalStateName(stMatch[1].trim());
  }
  if (!supplierState) supplierState = canonicalStateName(shopState);

  const taxType: 'CGST_SGST' | 'IGST' =
    canonicalStateName(supplierState).toLowerCase() !== canonicalStateName(shopState).toLowerCase()
      ? 'IGST'
      : 'CGST_SGST';

  // 3. Extract Supplier Name
  let supplierName = '';
  const supLabelMatch = /\b(?:Supplier|Vendor|Mill|Factory|M\/s\.?|From|Seller)\s*[:=-]?\s*([^\n|]{3,80})/i.exec(
    cleanText
  );
  if (supLabelMatch) {
    supplierName = supLabelMatch[1].replace(/\s{2,}.*$/, '').trim();
  }
  if (!supplierName) {
    for (const line of lines.slice(0, 8)) {
      const candidate = line.replace(/\|/g, ' ').trim();
      if (
        candidate.length >= 4 &&
        !/^(tax\s+invoice|invoice|bill|gstin|date|original|duplicate|page)/i.test(candidate)
      ) {
        supplierName = candidate.slice(0, 100);
        break;
      }
    }
  }

  // 4. Invoice No
  let invoiceNo = '';
  const invNoMatch =
    /\b(?:Inv(?:oice)?\s*(?:No\.?|#|Number)|Bill\s*(?:No\.?|#)|Voucher\s*No\.?)\s*[:=-]?\s*([A-Za-z0-9/-]{2,30})/i.exec(
      cleanText
    );
  if (invNoMatch) {
    invoiceNo = invNoMatch[1].trim();
  }

  // 5. Invoice Date
  let invoiceDate = '';
  const dateLabelMatch =
    /\b(?:Inv(?:oice)?\s*Date|Bill\s*Date|Dated|Date)\s*[:=-]?\s*(\d{1,4}[/-](?:\d{1,2}|[A-Za-z]{3})[/-]\d{2,4})/i.exec(
      cleanText
    );
  if (dateLabelMatch) {
    invoiceDate = parseFlexibleDate(dateLabelMatch[1]) ?? '';
  }
  if (!invoiceDate) {
    const anyDateMatch = /\b(\d{1,2}[/-](?:\d{1,2}|[A-Za-z]{3})[/-](?:20)?\d{2})\b/.exec(cleanText);
    if (anyDateMatch) invoiceDate = parseFlexibleDate(anyDateMatch[1]) ?? '';
  }
  if (!invoiceDate) {
    invoiceDate = todayIstYmd();
    warnings.push('Could not find invoice date in file — defaulted to today.');
  }

  // 6. Summary amounts
  const pickSummaryAmount = (regex: RegExp): number | null => {
    const flags = `${regex.flags.replace(/[gi]/g, '')}gi`;
    const matches = [...cleanText.matchAll(new RegExp(regex.source, flags))];
    if (matches.length === 0) return null;
    const last = matches[matches.length - 1];
    return parseNumber(last[1]);
  };

  const parsedCgst = pickSummaryAmount(/\bCGST(?:\s*@?\s*[\d.]+%?)?\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi);
  const parsedSgst = pickSummaryAmount(/\bSGST(?:\s*@?\s*[\d.]+%?)?\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi);
  const parsedIgst = pickSummaryAmount(/\bIGST(?:\s*@?\s*[\d.]+%?)?\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi);
  const parsedCharges =
    pickSummaryAmount(/\b(?:Freight|Transport|Packing|Other\s*Charges?)\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi) ??
    0;
  const parsedDiscount =
    pickSummaryAmount(/\b(?:Total\s*)?Discount\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi) ?? 0;
  const parsedRoundOffMatch = /\bRound\s*Off\s*[:=-]?\s*([+-]?\s*[\d,]+\.\d{1,2})/i.exec(cleanText);
  const parsedRoundOff = parsedRoundOffMatch ? parseNumber(parsedRoundOffMatch[1]) : 0;
  const parsedGrandTotal = pickSummaryAmount(
    /\b(?:Grand\s*Total|Net\s*(?:Amount|Payable|Total)|Bill\s*Amount|Invoice\s*Total|Total\s*Amount)\s*[:=-]?\s*(?:Rs\.?|₹)?\s*([\d,]+\.\d{1,2}|[\d,]+)/gi
  );

  // 7. Parse Line Items (supports pipe/tab delimited tables AND fixed-width spaced rows)
  const items: ParsedPurchaseLine[] = [];
  let inTable = false;
  let headerCols: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Skip footer/summary lines once inside table
    if (
      inTable &&
      /^(sub\s*total|taxable\s*total|total\s+amount|grand\s*total|cgst|sgst|igst|round\s*off|bank\s*details|terms|authorized|signature)/i.test(
        trimmed
      )
    ) {
      inTable = false;
      continue;
    }

    // Detect table header row
    if (
      !inTable &&
      /(item|description|product|particulars|goods)/i.test(trimmed) &&
      /(qty|pcs|pack|rate|amount|total|hsn)/i.test(trimmed)
    ) {
      inTable = true;
      if (trimmed.includes('|')) {
        headerCols = trimmed.split('|').map((c) => c.trim().toLowerCase());
      } else if (trimmed.includes('\t')) {
        headerCols = trimmed.split('\t').map((c) => c.trim().toLowerCase());
      } else {
        headerCols = [];
      }
      continue;
    }

    // Delimited row (pipe or tab) with >= 4 columns
    if ((trimmed.includes('|') || trimmed.includes('\t')) && (inTable || /[0-9]+\.[0-9]{2}/.test(trimmed))) {
      const sep = trimmed.includes('|') ? '|' : '\t';
      const cols = trimmed
        .split(sep)
        .map((c) => c.trim())
        .filter((c, idx, arr) => !(idx === 0 && c === '') && !(idx === arr.length - 1 && c === ''));
      if (cols.length >= 4 && !/^(sr|s\.no|item|description|total|sub\s*total)/i.test(cols[0])) {
        const parsed = parseDelimitedRowCols(cols, headerCols, taxType);
        if (parsed) {
          items.push(parsed);
          continue;
        }
      }
    }

    // Fixed-width / whitespace line item detection
    if (inTable || /^\d{1,3}[.)]?\s+[A-Za-z]/.test(trimmed)) {
      const parsed = parseSpacedItemLine(trimmed, taxType);
      if (parsed) items.push(parsed);
    }
  }

  if (items.length === 0) {
    warnings.push('No structured line items were auto-detected. Please add or verify line items manually.');
  }

  const itemsSubtotal = r2(items.reduce((s, i) => s + i.taxable_amount, 0));
  const itemsDiscount = r2(items.reduce((s, i) => s + i.discount_amount, 0));
  const itemsCgst = r2(items.reduce((s, i) => s + i.cgst_amount, 0));
  const itemsSgst = r2(items.reduce((s, i) => s + i.sgst_amount, 0));
  const itemsIgst = r2(items.reduce((s, i) => s + i.igst_amount, 0));

  const cgstFinal = items.length > 0 ? itemsCgst : parsedCgst ?? 0;
  const sgstFinal = items.length > 0 ? itemsSgst : parsedSgst ?? 0;
  const igstFinal = items.length > 0 ? itemsIgst : parsedIgst ?? 0;
  const subtotalFinal = items.length > 0 ? itemsSubtotal : Math.max(0, (parsedGrandTotal ?? 0) - cgstFinal - sgstFinal - igstFinal - parsedCharges - parsedRoundOff);
  const grandFinal =
    parsedGrandTotal && parsedGrandTotal > 0
      ? r2(parsedGrandTotal)
      : r2(subtotalFinal + parsedCharges + cgstFinal + sgstFinal + igstFinal + parsedRoundOff);

  return {
    supplier_name: supplierName || 'Unknown Supplier',
    supplier_gstin: supplierGstin,
    supplier_state: supplierState,
    invoice_no: invoiceNo,
    invoice_date: invoiceDate,
    tax_type: taxType,
    subtotal: subtotalFinal,
    discount_total: itemsDiscount > 0 ? itemsDiscount : parsedDiscount,
    charges_total: r2(parsedCharges),
    cgst_amount: r2(cgstFinal),
    sgst_amount: r2(sgstFinal),
    igst_amount: r2(igstFinal),
    round_off: r2(parsedRoundOff),
    grand_total: grandFinal,
    items,
    raw_text: cleanText,
    warnings,
  };
}

function parseDelimitedRowCols(
  cols: string[],
  headerCols: string[],
  taxType: 'CGST_SGST' | 'IGST'
): ParsedPurchaseLine | null {
  const findIdx = (patterns: RegExp[]) =>
    headerCols.findIndex((h) => patterns.some((p) => p.test(h)));

  let descIdx = findIdx([/desc/, /item/, /product/, /particular/, /name/]);
  let hsnIdx = findIdx([/hsn/]);
  let qtyIdx = findIdx([/qty/, /pcs/, /quantity/, /pack/]);
  let rateIdx = findIdx([/rate/, /price/]);
  let discIdx = findIdx([/disc/]);
  let gstIdx = findIdx([/gst\s*%/, /gst/, /tax\s*%/]);
  let taxableIdx = findIdx([/taxable/]);
  let totalIdx = findIdx([/total/, /net/, /amt/, /amount/]);

  // Heuristic fallback when headerCols unavailable or incomplete
  if (descIdx < 0) {
    descIdx = /^\d{1,3}[.)]?$/.test(cols[0]) ? 1 : 0;
  }
  const productName = cols[descIdx]?.trim();
  if (!productName || /^\d+(\.\d+)?$/.test(productName)) return null;

  let hsn = hsnIdx >= 0 ? cols[hsnIdx]?.replace(/\D/g, '') : '';
  if (!hsn) {
    const hsnCol = cols.find((c, i) => i !== descIdx && /^\d{4,8}$/.test(c.trim()));
    if (hsnCol) hsn = hsnCol.trim();
  }

  // Extract trailing numbers when indices weren't mapped
  const numCols = cols
    .map((c, idx) => ({ idx, val: parseNumber(c), raw: c.trim() }))
    .filter((x) => x.idx > descIdx && /^-?[\d,]+(\.\d+)?%?$/.test(x.raw.replace(/[₹,\s]/g, '')));

  if (numCols.length < 2) return null;

  const qty = qtyIdx >= 0 ? Math.max(1, Math.round(parseNumber(cols[qtyIdx]))) : Math.max(1, Math.round(numCols[0].val));
  const rate = rateIdx >= 0 ? r2(parseNumber(cols[rateIdx])) : r2(numCols[1]?.val ?? 0);
  const disc = discIdx >= 0 ? r2(parseNumber(cols[discIdx])) : 0;
  const gstPctRaw = gstIdx >= 0 ? parseNumber(cols[gstIdx].replace('%', '')) : 5;
  const gstPct = gstPctRaw >= 0 && gstPctRaw <= 40 ? r2(gstPctRaw) : 5;

  const lastNum = numCols[numCols.length - 1]?.val ?? qty * rate;
  const taxable =
    taxableIdx >= 0 && cols[taxableIdx]
      ? r2(parseNumber(cols[taxableIdx]))
      : r2(Math.max(0, qty * rate - disc));

  const cgst = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
  const sgst = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
  const igst = taxType === 'IGST' ? r2((taxable * gstPct) / 100) : 0;
  const lineTotal = totalIdx >= 0 ? r2(parseNumber(cols[totalIdx])) : r2(lastNum > taxable ? lastNum : taxable + cgst + sgst + igst);
  const { color, size_label } = detectColorAndSize(productName);

  return {
    product_name: productName,
    item_style: '',
    hsn_code: hsn,
    color,
    size_label,
    packs: 0,
    pieces_per_pack: 1,
    qty_pcs: qty,
    rate,
    discount_amount: disc,
    taxable_amount: taxable,
    gst_pct: gstPct,
    cgst_amount: cgst,
    sgst_amount: sgst,
    igst_amount: igst,
    line_total: lineTotal > 0 ? lineTotal : r2(taxable + cgst + sgst + igst),
    suggested_variant_id: null,
    suggested_variant_label: null,
  };
}

function parseSpacedItemLine(
  line: string,
  taxType: 'CGST_SGST' | 'IGST'
): ParsedPurchaseLine | null {
  // Pattern: optional sr no, text description (optional 4-8 digit HSN), followed by 2+ space-separated numbers
  const stripped = line.replace(/^\d{1,3}[.)]?\s+/, '').trim();
  const match = /^([A-Za-z][A-Za-z0-9\s/()._-]{2,80}?)\s{2,}(.+)$/.exec(stripped);
  if (!match) return null;

  let productName = match[1].trim();
  let rest = match[2].trim();

  // Check if HSN code sits right after productName or at start of rest
  let hsn = '';
  const hsnMatch = /\b(\d{4,8})\b/.exec(rest);
  if (hsnMatch && !rest.startsWith(hsnMatch[1] + '.')) {
    hsn = hsnMatch[1];
    rest = rest.replace(hsnMatch[1], ' ').trim();
  } else {
    const prodHsn = /\b(\d{4,8})\b$/.exec(productName);
    if (prodHsn) {
      hsn = prodHsn[1];
      productName = productName.slice(0, -hsn.length).trim();
    }
  }

  const tokens = rest
    .split(/\s+/)
    .map((t) => t.replace(/[₹,]/g, '').trim())
    .filter((t) => /^-?\d+(\.\d+)?%?$/.test(t));

  if (tokens.length < 2) return null;

  const nums = tokens.map((t) => ({ raw: t, val: parseNumber(t.replace('%', '')) }));
  const qty = Math.max(1, Math.round(nums[0].val));
  const rate = r2(nums[1].val);

  let gstPct = 5;
  const pctTok = nums.find((n, idx) => idx >= 2 && (n.raw.endsWith('%') || [0, 5, 12, 18, 28].includes(n.val)));
  if (pctTok) gstPct = r2(pctTok.val);

  const taxable = r2(qty * rate);
  const cgst = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
  const sgst = taxType === 'CGST_SGST' ? r2((taxable * gstPct) / 200) : 0;
  const igst = taxType === 'IGST' ? r2((taxable * gstPct) / 100) : 0;
  const lastVal = r2(nums[nums.length - 1].val);
  const { color, size_label } = detectColorAndSize(productName);

  return {
    product_name: productName,
    item_style: '',
    hsn_code: hsn,
    color,
    size_label,
    packs: 0,
    pieces_per_pack: 1,
    qty_pcs: qty,
    rate,
    discount_amount: 0,
    taxable_amount: taxable,
    gst_pct: gstPct,
    cgst_amount: cgst,
    sgst_amount: sgst,
    igst_amount: igst,
    line_total: lastVal >= taxable ? lastVal : r2(taxable + cgst + sgst + igst),
    suggested_variant_id: null,
    suggested_variant_label: null,
  };
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function parseSpreadsheetBuffer(
  buffer: Buffer,
  ext: string,
  shopState: string,
  shopGstin: string
): Promise<
  Omit<
    ParsedPurchaseDocument,
    'source_file_type' | 'source_file_name' | 'matched_supplier_id' | 'duplicate_bill'
  >
> {
  let rowsAsText: string[] = [];

  if (ext === '.csv') {
    const raw = decodeTextBuffer(buffer);
    rowsAsText = raw
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => parseCsvLine(l).join(' | '));
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new HttpError(400, 'Excel file has no worksheets');
    ws.eachRow((row) => {
      const vals = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return '';
        if (v instanceof Date) {
          return `${String(v.getDate()).padStart(2, '0')}/${String(v.getMonth() + 1).padStart(2, '0')}/${v.getFullYear()}`;
        }
        if (typeof v === 'object' && 'result' in (v as Record<string, unknown>)) {
          return String((v as { result: unknown }).result ?? '');
        }
        return String(v).trim();
      });
      if (vals.some((v) => v !== '')) {
        rowsAsText.push(vals.join(' | '));
      }
    });
  }

  return extractStructuredPurchaseFromText(rowsAsText.join('\n'), shopState, shopGstin);
}

async function runOcrOnBuffer(imageBuffer: Buffer): Promise<string> {
  const worker = await createWorker('eng');
  try {
    const { data } = await worker.recognize(imageBuffer);
    return data.text ?? '';
  } finally {
    await worker.terminate();
  }
}

export async function parseFactoryPurchaseFile(
  tenantId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string }
): Promise<ParsedPurchaseDocument> {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  const [settings, suppliers, variants] = await Promise.all([
    prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: { state: true, gstin: true },
    }),
    prisma.supplier.findMany({
      where: { tenant_id: tenantId, is_active: true },
      select: { id: true, firm_name: true, gstin: true, state: true },
    }),
    prisma.productVariant.findMany({
      where: { tenant_id: tenantId, is_active: true },
      include: {
        product: { select: { name: true, hsn_code: true, pieces_per_pack: true } },
      },
      take: 1000,
    }),
  ]);

  const shopState = settings?.state ?? 'Maharashtra';
  const shopGstin = settings?.gstin ?? '';

  let sourceType: 'PT' | 'PDF' | 'IMAGE' | 'EXCEL' = 'PT';
  let parsedCore: Omit<
    ParsedPurchaseDocument,
    'source_file_type' | 'source_file_name' | 'matched_supplier_id' | 'duplicate_bill'
  >;

  if (ext === '.pt' || ext === '.prn' || ext === '.txt' || mime.startsWith('text/')) {
    sourceType = 'PT';
    const text = decodeTextBuffer(file.buffer);
    parsedCore = extractStructuredPurchaseFromText(text, shopState, shopGstin);
  } else if (ext === '.xlsx' || ext === '.csv' || mime.includes('spreadsheet') || mime.includes('excel')) {
    sourceType = 'EXCEL';
    parsedCore = await parseSpreadsheetBuffer(file.buffer, ext || '.xlsx', shopState, shopGstin);
  } else if (ext === '.pdf' || mime === 'application/pdf') {
    sourceType = 'PDF';
    const pdfParser = new PDFParse({ data: file.buffer });
    let extractedText = '';
    const extraWarnings: string[] = [];
    try {
      const textRes = await pdfParser.getText();
      extractedText = textRes.text ?? '';
      if (extractedText.replace(/\s+/g, '').length < 40) {
        try {
          const shots = await pdfParser.getScreenshot({ first: 2, scale: 1.5, imageBuffer: true });
          const ocrParts: string[] = [];
          for (const page of shots.pages) {
            if (page.data) {
              ocrParts.push(await runOcrOnBuffer(Buffer.from(page.data)));
            }
          }
          if (ocrParts.join('\n').trim()) {
            extractedText = ocrParts.join('\n');
          } else {
            extraWarnings.push('Scanned PDF detected but OCR returned no readable text.');
          }
        } catch {
          extraWarnings.push('Scanned PDF detected; OCR fallback failed. Please enter line items manually.');
        }
      }
    } finally {
      await pdfParser.destroy().catch(() => undefined);
    }
    parsedCore = extractStructuredPurchaseFromText(extractedText, shopState, shopGstin);
    parsedCore.warnings.push(...extraWarnings);
  } else if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || mime.startsWith('image/')) {
    sourceType = 'IMAGE';
    let ocrText = '';
    const extraWarnings: string[] = [];
    try {
      ocrText = await runOcrOnBuffer(file.buffer);
    } catch {
      extraWarnings.push('Image OCR could not extract text cleanly. Please review/enter line items manually.');
    }
    parsedCore = extractStructuredPurchaseFromText(ocrText, shopState, shopGstin);
    parsedCore.warnings.push(...extraWarnings);
  } else {
    throw new HttpError(
      400,
      'Unsupported file format. Upload .pt, .prn, .txt, .pdf, .png, .jpg, .webp, .xlsx, or .csv.'
    );
  }

  // Auto-match existing Supplier by GSTIN or normalized firm name
  let matchedSupplierId: string | null = null;
  if (parsedCore.supplier_gstin) {
    const byGstin = suppliers.find(
      (s) => s.gstin.trim().toUpperCase() === parsedCore.supplier_gstin.toUpperCase()
    );
    if (byGstin) {
      matchedSupplierId = byGstin.id;
      parsedCore.supplier_name = byGstin.firm_name;
      parsedCore.supplier_state = byGstin.state;
    }
  }
  if (!matchedSupplierId && parsedCore.supplier_name) {
    const normTarget = parsedCore.supplier_name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const byName = suppliers.find((s) => {
      const n = s.firm_name.toLowerCase().replace(/[^a-z0-9]/g, '');
      return n === normTarget || (normTarget.length >= 5 && (n.includes(normTarget) || normTarget.includes(n)));
    });
    if (byName) {
      matchedSupplierId = byName.id;
      parsedCore.supplier_name = byName.firm_name;
      if (!parsedCore.supplier_gstin && byName.gstin) parsedCore.supplier_gstin = byName.gstin;
      parsedCore.supplier_state = byName.state;
    }
  }

  // Re-evaluate tax type if supplier state matched cleanly
  parsedCore.tax_type =
    canonicalStateName(parsedCore.supplier_state).toLowerCase() !==
    canonicalStateName(shopState).toLowerCase()
      ? 'IGST'
      : 'CGST_SGST';

  // Suggest Inventory Variant matches and auto-compute pack counts for each parsed line
  const itemsWithSuggestions = parsedCore.items.map((item) => {
    const normName = item.product_name.toLowerCase().replace(/[^a-z0-9]/g, '');
    let bestVariant: (typeof variants)[number] | undefined;
    let bestScore = 0;

    for (const v of variants) {
      let score = 0;
      const pNorm = v.product.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (pNorm && normName.includes(pNorm)) score += 3;
      else if (item.hsn_code && v.product.hsn_code === item.hsn_code) score += 1;

      if (item.color && v.color.toLowerCase() === item.color.toLowerCase()) score += 2;
      if (item.size_label && v.size.toLowerCase() === item.size_label.toLowerCase()) score += 2;

      if (score > bestScore && score >= 3) {
        bestScore = score;
        bestVariant = v;
      }
    }

    let piecesPerPack = bestVariant?.product.pieces_per_pack ?? (item.pieces_per_pack > 0 ? item.pieces_per_pack : 1);
    let packs = Number(item.packs) || 0;
    let qtyPcs = Number(item.qty_pcs) || 0;

    // Secondary hint from description e.g. "(2 Packs x 6)" or "3 pack x 12"
    if (packs <= 0) {
      const descPackMatch = /(\d+)\s*(?:packs?|pkts?|boxes?|sets?)\s*[xX×*]\s*(\d+)/i.exec(
        item.product_name
      );
      if (descPackMatch) {
        const hintPacks = Number(descPackMatch[1]);
        const hintPpp = Number(descPackMatch[2]);
        if (hintPacks > 0 && hintPpp > 0) {
          packs = hintPacks;
          if (!bestVariant) {
            piecesPerPack = hintPpp;
          }
          if (qtyPcs <= 0) {
            qtyPcs = packs * piecesPerPack;
          }
        }
      }
    }

    if (packs <= 0 && qtyPcs > 0 && piecesPerPack > 0) {
      if (qtyPcs % piecesPerPack === 0) {
        packs = qtyPcs / piecesPerPack;
      } else {
        packs = Math.floor(qtyPcs / piecesPerPack);
        parsedCore.warnings.push(
          `"${item.product_name}": qty (${qtyPcs} pcs) is not an exact multiple of ${piecesPerPack} pcs/pack — auto-set to ${packs} pack(s). Please verify.`
        );
      }
    }

    return {
      ...item,
      packs,
      qty_pcs: qtyPcs,
      pieces_per_pack: piecesPerPack,
      suggested_variant_id: bestVariant?.id ?? null,
      suggested_variant_label: bestVariant
        ? `${bestVariant.product.name} (${bestVariant.color} / ${bestVariant.size})`
        : null,
    };
  });

  // Early duplicate detection (non-CANCELLED bill with same normalized invoice_no for same supplier)
  let duplicateBill: DuplicatePurchaseBillInfo | null = null;
  const trimmedInvNo = (parsedCore.invoice_no || '').trim();
  const trimmedSupName = (parsedCore.supplier_name || '').trim();
  if (trimmedInvNo && (matchedSupplierId || trimmedSupName)) {
    const existing = await prisma.purchaseInvoice.findFirst({
      where: {
        tenant_id: tenantId,
        status: { not: 'CANCELLED' },
        invoice_no: { equals: trimmedInvNo, mode: 'insensitive' },
        ...(matchedSupplierId
          ? { supplier_id: matchedSupplierId }
          : {
              supplier_id: null,
              supplier_name: { equals: trimmedSupName, mode: 'insensitive' },
            }),
      },
      select: {
        id: true,
        invoice_no: true,
        invoice_date: true,
        grand_total: true,
        supplier_name: true,
      },
    });
    if (existing) {
      const d = existing.invoice_date;
      const ymd = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
        d.getUTCDate()
      ).padStart(2, '0')}`;
      duplicateBill = {
        id: existing.id,
        invoice_no: existing.invoice_no,
        invoice_date: ymd,
        grand_total: Number(existing.grand_total),
        supplier_name: existing.supplier_name,
      };
      parsedCore.warnings.unshift(
        `Duplicate bill detected: "${existing.invoice_no}" for "${existing.supplier_name}" was already posted on ${ymd} (₹${Number(
          existing.grand_total
        ).toFixed(2)}).`
      );
    }
  }

  return {
    source_file_type: sourceType,
    source_file_name: file.originalname,
    matched_supplier_id: matchedSupplierId,
    ...parsedCore,
    items: itemsWithSuggestions,
    duplicate_bill: duplicateBill,
  };
}
