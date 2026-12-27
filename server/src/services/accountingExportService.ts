import { CreditNoteStatus, Prisma, TaxType } from '@prisma/client';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { PassThrough } from 'node:stream';
import { prisma } from '../lib/prisma';
import { canonicalStateName, formatPlaceOfSupply, stateCodeOf } from '../utils/gstStates';
import { compareSizeLabels } from '../utils/sizeOrder';
import type { AccountingReportKey, AccountingFilterInput, SoftwarePreset } from '../validators/accountingSchemas';
import {
  formatPresetDate,
  getIstParts,
  loadAccountingDataset,
  resolveVariantStockValuation,
  toPaise,
  toRupees,
  type LoadedAccountingDataset,
} from './accountingNormalizer';
import {
  buildCashOrBankBookSheet,
  buildDayBookSheet,
  buildDebitNotesSheet,
  buildExpenseRegisterSheet,
  buildExtendedSalesSummarySheet,
  buildFinalAccountsSheets,
  buildGstr3bNetSheet,
  buildOutstandingPayableSheet,
  buildOutstandingReceivableSheet,
  buildPartyLedgerSheet,
  buildPurchaseItcSheet,
  buildPurchaseRegisterSheet,
  buildSalesVsPurchaseMarginSheet,
  buildSlowMovingStockSheet,
  buildStockLedgerSheet,
  buildSupplierPaymentsSheet,
  collectExtendedGstWarnings,
  loadExtendedAccountingData,
} from './miracleReportsService';
import {
  buildTallyWorkbookBuffer,
  renderTallyStatementPdf,
  type TallyStatement,
} from './tallyFinalAccountsRenderer';

export interface ColumnMeta {
  key: string;
  label: string;
  kind: 'text' | 'currency' | 'int' | 'rate';
  align?: 'left' | 'right' | 'center';
}

export interface TableSheetSpec {
  sheetName: string;
  columns: ColumnMeta[];
  rows: Array<Record<string, string | number>>;
  totalsRow?: Record<string, string | number>;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function istMidnightFromYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function istMidnightOfDate(dt: Date): number {
  const p = getIstParts(dt);
  return Date.UTC(p.year, p.month - 1, p.day);
}

// ---------- Sheet Builders (Shared by Preview, XLSX, PDF, and ZIP) ----------

export function buildSalesVoucherSheet(
  ds: LoadedAccountingDataset,
  mode: 'bill_wise' | 'item_wise'
): TableSheetSpec {
  if (mode === 'item_wise') {
    const columns: ColumnMeta[] = [
      { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
      { key: 'Bill_Date', label: 'Bill_Date', kind: 'text' },
      { key: 'Bill_No', label: 'Bill_No', kind: 'text' },
      { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
      { key: 'Party_GSTIN', label: 'Party_GSTIN', kind: 'text' },
      { key: 'Party_State', label: 'Party_State', kind: 'text' },
      { key: 'Place_of_Supply', label: 'Place_of_Supply', kind: 'text' },
      { key: 'Supply_Type', label: 'Supply_Type', kind: 'text' },
      { key: 'Customer_Type', label: 'Customer_Type', kind: 'text' },
      { key: 'Sales_Ledger_Name', label: 'Sales_Ledger_Name', kind: 'text' },
      { key: 'Company', label: 'Company', kind: 'text' },
      { key: 'Product_Name', label: 'Product_Name', kind: 'text' },
      { key: 'Item_Style', label: 'Item_Style', kind: 'text' },
      { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
      { key: 'Color', label: 'Color', kind: 'text' },
      { key: 'Size', label: 'Size', kind: 'text' },
      { key: 'Packs', label: 'Packs', kind: 'int' },
      { key: 'Pcs_Per_Pack', label: 'Pcs_Per_Pack', kind: 'int' },
      { key: 'Total_Pcs', label: 'Total_Pcs', kind: 'int' },
      { key: 'MRP', label: 'MRP', kind: 'currency' },
      { key: 'Rate_Per_Pc', label: 'Rate_Per_Pc', kind: 'currency' },
      { key: 'Gross_Amount', label: 'Gross_Amount', kind: 'currency' },
      { key: 'Item_Discount', label: 'Item_Discount', kind: 'currency' },
      { key: 'Bill_Discount', label: 'Bill_Discount', kind: 'currency' },
      { key: 'Charges_Amount', label: 'Charges_Amount', kind: 'currency' },
      { key: 'GST_Rate_Pct', label: 'GST_Rate_Pct', kind: 'rate' },
      { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
      { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
      { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
      { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
      { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
      { key: 'Round_Off', label: 'Round_Off', kind: 'currency' },
      { key: 'Row_Net_Amount', label: 'Row_Net_Amount', kind: 'currency' },
      { key: 'Invoice_Grand_Total', label: 'Invoice_Grand_Total', kind: 'currency' },
      { key: 'Order_No', label: 'Order_No', kind: 'text' },
      { key: 'Dispatch_Date', label: 'Dispatch_Date', kind: 'text' },
      { key: 'Transport_Name', label: 'Transport_Name', kind: 'text' },
      { key: 'Parcels', label: 'Parcels', kind: 'int' },
    ];

    const rows: Array<Record<string, string | number>> = [];
    let packs = 0,
      pcs = 0,
      grossP = 0,
      itemDiscP = 0,
      billDiscP = 0,
      chargesP = 0,
      taxableP = 0,
      cgstP = 0,
      sgstP = 0,
      igstP = 0,
      gstP = 0,
      roP = 0,
      netP = 0;

    for (const inv of ds.invoices) {
      for (const r of inv.itemRows) {
        packs += r.packs;
        pcs += r.totalPcs;
        grossP += r.grossAmountP;
        itemDiscP += r.itemDiscountP;
        billDiscP += r.billDiscountP;
        chargesP += r.chargesAmountP;
        taxableP += r.taxableValueP;
        cgstP += r.cgstAmountP;
        sgstP += r.sgstAmountP;
        igstP += r.igstAmountP;
        gstP += r.totalGstP;
        roP += r.roundOffP;
        netP += r.rowNetAmountP;

        rows.push({
          Voucher_Type: 'Sales',
          Bill_Date: formatPresetDate(r.createdAt, ds.preset),
          Bill_No: r.invoiceNo,
          Party_Name: r.partyName,
          Party_GSTIN: r.partyGstin,
          Party_State: r.partyState,
          Place_of_Supply: r.placeOfSupply,
          Supply_Type: r.supplyType,
          Customer_Type: r.customerType,
          Sales_Ledger_Name: r.salesLedgerName,
          Company: r.company,
          Product_Name: r.productName,
          Item_Style: r.itemStyle,
          HSN_Code: r.hsnCode,
          Color: r.color,
          Size: r.size,
          Packs: r.packs,
          Pcs_Per_Pack: r.pcsPerPack,
          Total_Pcs: r.totalPcs,
          MRP: r.mrp ?? 0,
          Rate_Per_Pc: r.ratePerPc,
          Gross_Amount: toRupees(r.grossAmountP),
          Item_Discount: toRupees(r.itemDiscountP),
          Bill_Discount: toRupees(r.billDiscountP),
          Charges_Amount: toRupees(r.chargesAmountP),
          GST_Rate_Pct: r.gstPct,
          Taxable_Value: toRupees(r.taxableValueP),
          CGST_Amount: toRupees(r.cgstAmountP),
          SGST_Amount: toRupees(r.sgstAmountP),
          IGST_Amount: toRupees(r.igstAmountP),
          Total_GST: toRupees(r.totalGstP),
          Round_Off: toRupees(r.roundOffP),
          Row_Net_Amount: toRupees(r.rowNetAmountP),
          Invoice_Grand_Total: toRupees(r.invoiceGrandTotalP),
          Order_No: r.orderNo,
          Dispatch_Date: r.dispatchDate ? formatPresetDate(r.dispatchDate, ds.preset) : '',
          Transport_Name: r.transportName,
          Parcels: r.parcels ?? 0,
        });
      }
    }

    return {
      sheetName: 'Sales_Vouchers_ItemWise',
      columns,
      rows,
      totalsRow: {
        Voucher_Type: 'GRAND TOTAL',
        Bill_No: `${ds.invoices.length} Bills`,
        Packs: packs,
        Total_Pcs: pcs,
        Gross_Amount: toRupees(grossP),
        Item_Discount: toRupees(itemDiscP),
        Bill_Discount: toRupees(billDiscP),
        Charges_Amount: toRupees(chargesP),
        Taxable_Value: toRupees(taxableP),
        CGST_Amount: toRupees(cgstP),
        SGST_Amount: toRupees(sgstP),
        IGST_Amount: toRupees(igstP),
        Total_GST: toRupees(gstP),
        Round_Off: toRupees(roP),
        Row_Net_Amount: toRupees(netP),
      },
    };
  }

  // Default: Bill-Wise / GST-Slab-Wise
  const columns: ColumnMeta[] = [
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Bill_Date', label: 'Bill_Date', kind: 'text' },
    { key: 'Bill_No', label: 'Bill_No', kind: 'text' },
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Party_GSTIN', label: 'Party_GSTIN', kind: 'text' },
    { key: 'Party_State', label: 'Party_State', kind: 'text' },
    { key: 'Place_of_Supply', label: 'Place_of_Supply', kind: 'text' },
    { key: 'Supply_Type', label: 'Supply_Type', kind: 'text' },
    { key: 'Customer_Type', label: 'Customer_Type', kind: 'text' },
    { key: 'Sales_Ledger_Name', label: 'Sales_Ledger_Name', kind: 'text' },
    { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
    { key: 'UQC', label: 'UQC', kind: 'text' },
    { key: 'Total_Pcs', label: 'Total_Pcs', kind: 'int' },
    { key: 'Gross_Amount', label: 'Gross_Amount', kind: 'currency' },
    { key: 'Item_Discount', label: 'Item_Discount', kind: 'currency' },
    { key: 'Bill_Discount', label: 'Bill_Discount', kind: 'currency' },
    { key: 'Charges_Amount', label: 'Charges_Amount', kind: 'currency' },
    { key: 'GST_Rate_Pct', label: 'GST_Rate_Pct', kind: 'rate' },
    { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
    { key: 'CGST_Rate', label: 'CGST_Rate', kind: 'rate' },
    { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
    { key: 'SGST_Rate', label: 'SGST_Rate', kind: 'rate' },
    { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
    { key: 'IGST_Rate', label: 'IGST_Rate', kind: 'rate' },
    { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
    { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
    { key: 'Round_Off', label: 'Round_Off', kind: 'currency' },
    { key: 'Row_Net_Amount', label: 'Row_Net_Amount', kind: 'currency' },
    { key: 'Invoice_Grand_Total', label: 'Invoice_Grand_Total', kind: 'currency' },
    { key: 'Order_No', label: 'Order_No', kind: 'text' },
    { key: 'Dispatch_Date', label: 'Dispatch_Date', kind: 'text' },
    { key: 'Transport_Name', label: 'Transport_Name', kind: 'text' },
    { key: 'Parcels', label: 'Parcels', kind: 'int' },
    { key: 'Narration', label: 'Narration', kind: 'text' },
  ];

  const rows: Array<Record<string, string | number>> = [];
  let pcs = 0,
    grossP = 0,
    itemDiscP = 0,
    billDiscP = 0,
    chargesP = 0,
    taxableP = 0,
    cgstP = 0,
    sgstP = 0,
    igstP = 0,
    gstP = 0,
    roP = 0,
    netP = 0;

  for (const inv of ds.invoices) {
    for (const r of inv.slabRows) {
      pcs += r.totalPcs;
      grossP += r.grossAmountP;
      itemDiscP += r.itemDiscountP;
      billDiscP += r.billDiscountP;
      chargesP += r.chargesAmountP;
      taxableP += r.taxableValueP;
      cgstP += r.cgstAmountP;
      sgstP += r.sgstAmountP;
      igstP += r.igstAmountP;
      gstP += r.totalGstP;
      roP += r.roundOffP;
      netP += r.rowNetAmountP;

      rows.push({
        Voucher_Type: 'Sales',
        Bill_Date: formatPresetDate(r.createdAt, ds.preset),
        Bill_No: r.invoiceNo,
        Party_Name: r.partyName,
        Party_GSTIN: r.partyGstin,
        Party_State: r.partyState,
        Place_of_Supply: r.placeOfSupply,
        Supply_Type: r.supplyType,
        Customer_Type: r.customerType,
        Sales_Ledger_Name: r.salesLedgerName,
        HSN_Code: r.hsnCode,
        UQC: r.uqc,
        Total_Pcs: r.totalPcs,
        Gross_Amount: toRupees(r.grossAmountP),
        Item_Discount: toRupees(r.itemDiscountP),
        Bill_Discount: toRupees(r.billDiscountP),
        Charges_Amount: toRupees(r.chargesAmountP),
        GST_Rate_Pct: r.gstPct,
        Taxable_Value: toRupees(r.taxableValueP),
        CGST_Rate: r.cgstPct,
        CGST_Amount: toRupees(r.cgstAmountP),
        SGST_Rate: r.sgstPct,
        SGST_Amount: toRupees(r.sgstAmountP),
        IGST_Rate: r.igstPct,
        IGST_Amount: toRupees(r.igstAmountP),
        Total_GST: toRupees(r.totalGstP),
        Round_Off: toRupees(r.roundOffP),
        Row_Net_Amount: toRupees(r.rowNetAmountP),
        Invoice_Grand_Total: toRupees(r.invoiceGrandTotalP),
        Order_No: r.orderNo,
        Dispatch_Date: r.dispatchDate ? formatPresetDate(r.dispatchDate, ds.preset) : '',
        Transport_Name: r.transportName,
        Parcels: r.parcels ?? 0,
        Narration: r.narration,
      });
    }
  }

  return {
    sheetName: 'Sales_Vouchers',
    columns,
    rows,
    totalsRow: {
      Voucher_Type: 'GRAND TOTAL',
      Bill_No: `${ds.invoices.length} Bills`,
      Total_Pcs: pcs,
      Gross_Amount: toRupees(grossP),
      Item_Discount: toRupees(itemDiscP),
      Bill_Discount: toRupees(billDiscP),
      Charges_Amount: toRupees(chargesP),
      Taxable_Value: toRupees(taxableP),
      CGST_Amount: toRupees(cgstP),
      SGST_Amount: toRupees(sgstP),
      IGST_Amount: toRupees(igstP),
      Total_GST: toRupees(gstP),
      Round_Off: toRupees(roP),
      Row_Net_Amount: toRupees(netP),
    },
  };
}

export function buildCreditNotesSheet(ds: LoadedAccountingDataset): TableSheetSpec {
  const columns: ColumnMeta[] = [
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Credit_Note_Date', label: 'Credit_Note_Date', kind: 'text' },
    { key: 'Credit_Note_No', label: 'Credit_Note_No', kind: 'text' },
    { key: 'Original_Invoice_No', label: 'Original_Invoice_No', kind: 'text' },
    { key: 'Original_Invoice_Date', label: 'Original_Invoice_Date', kind: 'text' },
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Party_GSTIN', label: 'Party_GSTIN', kind: 'text' },
    { key: 'Place_of_Supply', label: 'Place_of_Supply', kind: 'text' },
    { key: 'Supply_Type', label: 'Supply_Type', kind: 'text' },
    { key: 'Customer_Type', label: 'Customer_Type', kind: 'text' },
    { key: 'Return_Ledger_Name', label: 'Return_Ledger_Name', kind: 'text' },
    { key: 'Reason', label: 'Reason', kind: 'text' },
    { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
    { key: 'GST_Rate_Pct', label: 'GST_Rate_Pct', kind: 'rate' },
    { key: 'Return_Pcs', label: 'Return_Pcs', kind: 'int' },
    { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
    { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
    { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
    { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
    { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
    { key: 'Round_Off', label: 'Round_Off', kind: 'currency' },
    { key: 'Row_Net_Amount', label: 'Row_Net_Amount', kind: 'currency' },
    { key: 'Credit_Note_Total', label: 'Credit_Note_Total', kind: 'currency' },
    { key: 'Remarks', label: 'Remarks', kind: 'text' },
  ];

  const rows: Array<Record<string, string | number>> = [];
  let pcs = 0,
    taxableP = 0,
    cgstP = 0,
    sgstP = 0,
    igstP = 0,
    gstP = 0,
    roP = 0,
    netP = 0;

  for (const cn of ds.activeCreditNotes) {
    for (const r of cn.slabRows) {
      pcs += r.returnPcs;
      taxableP += r.taxableValueP;
      cgstP += r.cgstAmountP;
      sgstP += r.sgstAmountP;
      igstP += r.igstAmountP;
      gstP += r.totalGstP;
      roP += r.roundOffP;
      netP += r.rowNetAmountP;

      rows.push({
        Voucher_Type: 'Credit Note',
        Credit_Note_Date: formatPresetDate(r.noteDate, ds.preset),
        Credit_Note_No: r.creditNoteNo,
        Original_Invoice_No: r.originalInvoiceNo,
        Original_Invoice_Date: r.originalInvoiceDate
          ? formatPresetDate(r.originalInvoiceDate, ds.preset)
          : '',
        Party_Name: r.partyName,
        Party_GSTIN: r.partyGstin,
        Place_of_Supply: r.placeOfSupply,
        Supply_Type: r.supplyType,
        Customer_Type: r.customerType,
        Return_Ledger_Name: r.returnLedgerName,
        Reason: r.reason,
        HSN_Code: r.hsnCode,
        GST_Rate_Pct: r.gstPct,
        Return_Pcs: r.returnPcs,
        Taxable_Value: toRupees(r.taxableValueP),
        CGST_Amount: toRupees(r.cgstAmountP),
        SGST_Amount: toRupees(r.sgstAmountP),
        IGST_Amount: toRupees(r.igstAmountP),
        Total_GST: toRupees(r.totalGstP),
        Round_Off: toRupees(r.roundOffP),
        Row_Net_Amount: toRupees(r.rowNetAmountP),
        Credit_Note_Total: toRupees(r.creditNoteTotalP),
        Remarks: r.remarks,
      });
    }
  }

  return {
    sheetName: 'Credit_Notes',
    columns,
    rows,
    totalsRow: {
      Voucher_Type: 'GRAND TOTAL',
      Credit_Note_No: `${ds.activeCreditNotes.length} Notes`,
      Return_Pcs: pcs,
      Taxable_Value: toRupees(taxableP),
      CGST_Amount: toRupees(cgstP),
      SGST_Amount: toRupees(sgstP),
      IGST_Amount: toRupees(igstP),
      Total_GST: toRupees(gstP),
      Round_Off: toRupees(roP),
      Row_Net_Amount: toRupees(netP),
    },
  };
}

export function buildReceiptVouchersSheet(ds: LoadedAccountingDataset): TableSheetSpec {
  const columns: ColumnMeta[] = [
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Receipt_No', label: 'Receipt_No', kind: 'text' },
    { key: 'Receipt_Date', label: 'Receipt_Date', kind: 'text' },
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Adjusted_Against_Bills', label: 'Adjusted_Against_Bills', kind: 'text' },
    { key: 'Against_Invoice_No', label: 'Against_Invoice_No', kind: 'text' },
    { key: 'Payment_Mode', label: 'Payment_Mode', kind: 'text' },
    { key: 'Cash_Bank_Ledger', label: 'Cash_Bank_Ledger', kind: 'text' },
    { key: 'Bank_Account', label: 'Bank_Account', kind: 'text' },
    { key: 'Amount_Received', label: 'Amount_Received', kind: 'currency' },
    { key: 'Unallocated_Advance', label: 'Unallocated_Advance', kind: 'currency' },
    { key: 'Reference_UTR_Cheque', label: 'Reference_UTR_Cheque', kind: 'text' },
    { key: 'Narration', label: 'Narration', kind: 'text' },
  ];

  let totalP = 0;
  let totalAdvP = 0;
  const rows = ds.payments.map((p) => {
    totalP += p.amountP;
    totalAdvP += p.unallocatedAmountP;
    const adjusted = p.adjustedLabel || p.againstInvoiceNo || 'On-Account / Advance';
    const narr = [
      p.receiptNo ? `Rcpt ${p.receiptNo}` : '',
      p.againstInvoiceNo !== 'On Account' ? `Adj: ${adjusted}` : 'On-Account / Advance',
      p.reference ? `Ref: ${p.reference}` : '',
      p.notes,
    ]
      .filter(Boolean)
      .join(' | ');
    return {
      Voucher_Type: 'Receipt',
      Receipt_No: p.receiptNo || '-',
      Receipt_Date: formatPresetDate(p.paidAt, ds.preset),
      Party_Name: p.partyName,
      Adjusted_Against_Bills: adjusted,
      Against_Invoice_No: p.againstInvoiceNo,
      Payment_Mode: p.mode,
      Cash_Bank_Ledger: p.cashBankLedger,
      Bank_Account: p.bankAccountLabel || p.cashBankLedger,
      Amount_Received: toRupees(p.amountP),
      Unallocated_Advance: toRupees(p.unallocatedAmountP),
      Reference_UTR_Cheque: p.reference,
      Narration: narr,
    };
  });

  return {
    sheetName: 'Receipt_Vouchers',
    columns,
    rows,
    totalsRow: {
      Voucher_Type: 'GRAND TOTAL',
      Receipt_No: `${ds.payments.length} Receipts`,
      Amount_Received: toRupees(totalP),
      Unallocated_Advance: toRupees(totalAdvP),
    },
  };
}

export async function buildPartyMasterSheet(
  ds: LoadedAccountingDataset,
  filters: AccountingFilterInput
): Promise<TableSheetSpec> {
  const columns: ColumnMeta[] = [
    { key: 'Account_Name', label: 'Account_Name', kind: 'text' },
    { key: 'Account_Group', label: 'Account_Group', kind: 'text' },
    { key: 'Contact_Person', label: 'Contact_Person', kind: 'text' },
    { key: 'Billing_Address', label: 'Billing_Address', kind: 'text' },
    { key: 'Shipping_Address', label: 'Shipping_Address', kind: 'text' },
    { key: 'State', label: 'State', kind: 'text' },
    { key: 'State_Code', label: 'State_Code', kind: 'text' },
    { key: 'Place_of_Supply', label: 'Place_of_Supply', kind: 'text' },
    { key: 'Mobile_No', label: 'Mobile_No', kind: 'text' },
    { key: 'Email', label: 'Email', kind: 'text' },
    { key: 'GSTIN', label: 'GSTIN', kind: 'text' },
    { key: 'Registration_Type', label: 'Registration_Type', kind: 'text' },
    { key: 'Opening_Balance', label: 'Opening_Balance', kind: 'currency' },
    { key: 'Dr_Cr', label: 'Dr_Cr', kind: 'text' },
  ];

  const periodPartyIds = new Set<string>([
    ...ds.invoices.map((i) => i.partyId),
    ...ds.activeCreditNotes.map((c) => c.partyId),
    ...ds.payments.map((p) => p.partyId),
  ]);

  const where: Prisma.PartyWhereInput =
    filters.partyScope === 'active_in_period'
      ? { tenant_id: ds.tenantId, id: { in: [...periodPartyIds] } }
      : {
        tenant_id: ds.tenantId,
        is_active: true,
        ...(filters.partyId ? { id: filters.partyId } : {}),
      };

  const parties = await prisma.party.findMany({
    where,
    orderBy: { firm_name: 'asc' },
  });

  const filtered = parties.filter((p) => {
    const hasGstin = p.gstin.trim().length > 0;
    if (filters.customerType === 'B2B' && !hasGstin) return false;
    if (filters.customerType === 'B2C' && hasGstin) return false;
    if (filters.supplyType === 'INTRA' && canonicalStateName(p.state) !== canonicalStateName(ds.seller.state)) {
      return false;
    }
    if (filters.supplyType === 'INTER' && canonicalStateName(p.state) === canonicalStateName(ds.seller.state)) {
      return false;
    }
    return true;
  });

  const rows = filtered.map((p) => {
    const gstin = p.gstin.trim().toUpperCase();
    const state = canonicalStateName(p.state);
    return {
      Account_Name: p.firm_name,
      Account_Group: ds.config.partyAccountGroup,
      Contact_Person: p.owner_name,
      Billing_Address: p.bill_address,
      Shipping_Address: p.ship_address,
      State: state,
      State_Code: stateCodeOf(state) ?? '',
      Place_of_Supply: formatPlaceOfSupply(state),
      Mobile_No: p.mobile,
      Email: p.email ?? '',
      GSTIN: gstin,
      Registration_Type: gstin ? 'Regular' : 'Unregistered',
      Opening_Balance: 0,
      Dr_Cr: 'Dr',
    };
  });

  return {
    sheetName: 'Party_Master',
    columns,
    rows,
    totalsRow: {
      Account_Name: `TOTAL (${rows.length} Parties)`,
      Opening_Balance: 0,
    },
  };
}

export async function buildReconciliationSheets(
  ds: LoadedAccountingDataset,
  filters: AccountingFilterInput
): Promise<TableSheetSpec[]> {
  const partyMetaMap = new Map<
    string,
    { id: string; firmName: string; ownerName: string; mobile: string; state: string; gstin: string }
  >();

  const involvedIds = new Set<string>([
    ...ds.invoices.map((i) => i.partyId),
    ...ds.activeCreditNotes.map((c) => c.partyId),
    ...ds.payments.map((p) => p.partyId),
  ]);

  if (involvedIds.size > 0) {
    const partyRows = await prisma.party.findMany({
      where: { id: { in: [...involvedIds] }, tenant_id: ds.tenantId },
      select: { id: true, firm_name: true, owner_name: true, mobile: true, state: true, gstin: true },
    });
    for (const p of partyRows) {
      partyMetaMap.set(p.id, {
        id: p.id,
        firmName: p.firm_name,
        ownerName: p.owner_name,
        mobile: p.mobile,
        state: canonicalStateName(p.state),
        gstin: p.gstin.trim().toUpperCase(),
      });
    }
  }

  interface PartySummaryAcc {
    partyId: string;
    partyName: string;
    ownerName: string;
    mobile: string;
    state: string;
    gstin: string;
    invoices: number;
    creditNotes: number;
    grossSalesP: number;
    totalDiscountsP: number;
    addChargesP: number;
    salesTaxableP: number;
    salesCgstP: number;
    salesSgstP: number;
    salesIgstP: number;
    salesTotalP: number;
    creditTaxableP: number;
    creditCgstP: number;
    creditSgstP: number;
    creditIgstP: number;
    creditTotalP: number;
    paymentsP: number;
  }

  const accMap = new Map<string, PartySummaryAcc>();
  const ensureAcc = (partyId: string, fallbackName: string, fallbackState: string, fallbackGstin: string) => {
    let a = accMap.get(partyId);
    if (!a) {
      const m = partyMetaMap.get(partyId);
      a = {
        partyId,
        partyName: m?.firmName ?? fallbackName,
        ownerName: m?.ownerName ?? '',
        mobile: m?.mobile ?? '',
        state: m?.state ?? fallbackState,
        gstin: m?.gstin ?? fallbackGstin,
        invoices: 0,
        creditNotes: 0,
        grossSalesP: 0,
        totalDiscountsP: 0,
        addChargesP: 0,
        salesTaxableP: 0,
        salesCgstP: 0,
        salesSgstP: 0,
        salesIgstP: 0,
        salesTotalP: 0,
        creditTaxableP: 0,
        creditCgstP: 0,
        creditSgstP: 0,
        creditIgstP: 0,
        creditTotalP: 0,
        paymentsP: 0,
      };
      accMap.set(partyId, a);
    }
    return a;
  };

  for (const inv of ds.invoices) {
    const a = ensureAcc(inv.partyId, inv.partyName, inv.partyState, inv.partyGstin);
    a.invoices += 1;
    a.grossSalesP += inv.grossAmountP;
    a.totalDiscountsP += inv.totalDiscountP;
    a.addChargesP += inv.chargesTotalP;
    a.salesTaxableP += inv.taxableAmountP;
    a.salesCgstP += inv.cgstAmountP;
    a.salesSgstP += inv.sgstAmountP;
    a.salesIgstP += inv.igstAmountP;
    a.salesTotalP += inv.grandTotalP;
  }

  for (const cn of ds.activeCreditNotes) {
    const a = ensureAcc(cn.partyId, cn.partyName, cn.partyState, cn.partyGstin);
    a.creditNotes += 1;
    a.creditTaxableP += cn.taxableAmountP;
    a.creditCgstP += cn.cgstAmountP;
    a.creditSgstP += cn.sgstAmountP;
    a.creditIgstP += cn.igstAmountP;
    a.creditTotalP += cn.totalAmountP;
  }

  for (const pay of ds.payments) {
    const a = ensureAcc(pay.partyId, pay.partyName, pay.partyState, pay.partyGstin);
    a.paymentsP += pay.amountP;
  }

  const sortedParties = [...accMap.values()].sort((a, b) => a.partyName.localeCompare(b.partyName));

  const summaryCols: ColumnMeta[] = [
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Owner_Name', label: 'Owner_Name', kind: 'text' },
    { key: 'Mobile', label: 'Mobile', kind: 'text' },
    { key: 'State', label: 'State', kind: 'text' },
    { key: 'GSTIN', label: 'GSTIN', kind: 'text' },
    { key: 'Invoices', label: 'Invoices', kind: 'int' },
    { key: 'Credit_Notes', label: 'Credit_Notes', kind: 'int' },
    { key: 'Gross_Sales', label: 'Gross_Sales', kind: 'currency' },
    { key: 'Total_Discounts', label: 'Total_Discounts', kind: 'currency' },
    { key: 'Add_Charges', label: 'Add_Charges', kind: 'currency' },
    { key: 'Net_Taxable', label: 'Net_Taxable', kind: 'currency' },
    { key: 'Net_CGST', label: 'Net_CGST', kind: 'currency' },
    { key: 'Net_SGST', label: 'Net_SGST', kind: 'currency' },
    { key: 'Net_IGST', label: 'Net_IGST', kind: 'currency' },
    { key: 'Net_Billed_Total', label: 'Net_Billed_Total', kind: 'currency' },
    { key: 'Payments_Received', label: 'Payments_Received', kind: 'currency' },
    { key: 'Closing_Outstanding_Dr', label: 'Closing_Outstanding_Dr', kind: 'currency' },
  ];

  let totInv = 0,
    totCn = 0,
    totGrossP = 0,
    totDiscP = 0,
    totChP = 0,
    totTaxableP = 0,
    totCgstP = 0,
    totSgstP = 0,
    totIgstP = 0,
    totNetBilledP = 0,
    totPayP = 0,
    totCloseP = 0;

  const summaryRows = sortedParties.map((a) => {
    const netTaxableP = a.salesTaxableP - a.creditTaxableP;
    const netCgstP = a.salesCgstP - a.creditCgstP;
    const netSgstP = a.salesSgstP - a.creditSgstP;
    const netIgstP = a.salesIgstP - a.creditIgstP;
    const netBilledP = a.salesTotalP - a.creditTotalP;
    const closingP = netBilledP - a.paymentsP;

    totInv += a.invoices;
    totCn += a.creditNotes;
    totGrossP += a.grossSalesP;
    totDiscP += a.totalDiscountsP;
    totChP += a.addChargesP;
    totTaxableP += netTaxableP;
    totCgstP += netCgstP;
    totSgstP += netSgstP;
    totIgstP += netIgstP;
    totNetBilledP += netBilledP;
    totPayP += a.paymentsP;
    totCloseP += closingP;

    return {
      Party_Name: a.partyName,
      Owner_Name: a.ownerName,
      Mobile: a.mobile,
      State: a.state,
      GSTIN: a.gstin,
      Invoices: a.invoices,
      Credit_Notes: a.creditNotes,
      Gross_Sales: toRupees(a.grossSalesP),
      Total_Discounts: toRupees(a.totalDiscountsP),
      Add_Charges: toRupees(a.addChargesP),
      Net_Taxable: toRupees(netTaxableP),
      Net_CGST: toRupees(netCgstP),
      Net_SGST: toRupees(netSgstP),
      Net_IGST: toRupees(netIgstP),
      Net_Billed_Total: toRupees(netBilledP),
      Payments_Received: toRupees(a.paymentsP),
      Closing_Outstanding_Dr: toRupees(closingP),
    };
  });

  const summarySheet: TableSheetSpec = {
    sheetName: 'All_Parties_Summary',
    columns: summaryCols,
    rows: summaryRows,
    totalsRow: {
      Party_Name: `GRAND TOTAL (${summaryRows.length} Parties)`,
      Invoices: totInv,
      Credit_Notes: totCn,
      Gross_Sales: toRupees(totGrossP),
      Total_Discounts: toRupees(totDiscP),
      Add_Charges: toRupees(totChP),
      Net_Taxable: toRupees(totTaxableP),
      Net_CGST: toRupees(totCgstP),
      Net_SGST: toRupees(totSgstP),
      Net_IGST: toRupees(totIgstP),
      Net_Billed_Total: toRupees(totNetBilledP),
      Payments_Received: toRupees(totPayP),
      Closing_Outstanding_Dr: toRupees(totCloseP),
    },
  };

  // Sheet 2: Party_Ledger_Statement
  interface LedgerEvent {
    partyId: string;
    partyName: string;
    date: Date;
    order: number;
    voucherType: 'Sales' | 'Credit Note' | 'Receipt';
    voucherNo: string;
    taxableP: number;
    gstP: number;
    debitP: number;
    creditP: number;
  }

  const events: LedgerEvent[] = [
    ...ds.invoices.map((i) => ({
      partyId: i.partyId,
      partyName: i.partyName,
      date: i.createdAt,
      order: 1,
      voucherType: 'Sales' as const,
      voucherNo: i.invoiceNo,
      taxableP: i.taxableAmountP,
      gstP: i.totalTaxP,
      debitP: i.grandTotalP,
      creditP: 0,
    })),
    ...ds.activeCreditNotes.map((c) => ({
      partyId: c.partyId,
      partyName: c.partyName,
      date: c.noteDate,
      order: 2,
      voucherType: 'Credit Note' as const,
      voucherNo: c.creditNoteNo,
      taxableP: -c.taxableAmountP,
      gstP: -c.totalTaxP,
      debitP: 0,
      creditP: c.totalAmountP,
    })),
    ...ds.payments.map((p) => ({
      partyId: p.partyId,
      partyName: p.partyName,
      date: p.paidAt,
      order: 3,
      voucherType: 'Receipt' as const,
      voucherNo: p.receiptNo || (p.againstInvoiceNo === 'On Account' ? p.reference || 'On Account' : p.againstInvoiceNo),
      taxableP: 0,
      gstP: 0,
      debitP: 0,
      creditP: p.amountP,
    })),
  ];

  events.sort(
    (a, b) =>
      a.partyName.localeCompare(b.partyName) ||
      a.date.getTime() - b.date.getTime() ||
      a.order - b.order ||
      a.voucherNo.localeCompare(b.voucherNo)
  );

  const runningByParty = new Map<string, number>();
  let totDrP = 0,
    totCrP = 0,
    totLedTaxableP = 0,
    totLedGstP = 0;

  const ledgerRows = events.map((ev) => {
    const prev = runningByParty.get(ev.partyId) ?? 0;
    const nextBal = prev + ev.debitP - ev.creditP;
    runningByParty.set(ev.partyId, nextBal);
    totDrP += ev.debitP;
    totCrP += ev.creditP;
    totLedTaxableP += ev.taxableP;
    totLedGstP += ev.gstP;
    return {
      Party_Name: ev.partyName,
      Date: formatPresetDate(ev.date, ds.preset),
      Voucher_Type: ev.voucherType,
      Voucher_No: ev.voucherNo,
      Taxable_Value: toRupees(ev.taxableP),
      GST_Amount: toRupees(ev.gstP),
      Debit_Dr: toRupees(ev.debitP),
      Credit_Cr: toRupees(ev.creditP),
      Running_Balance_Dr: toRupees(nextBal),
    };
  });

  const ledgerCols: ColumnMeta[] = [
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Date', label: 'Date', kind: 'text' },
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
    { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
    { key: 'GST_Amount', label: 'GST_Amount', kind: 'currency' },
    { key: 'Debit_Dr', label: 'Debit_Dr', kind: 'currency' },
    { key: 'Credit_Cr', label: 'Credit_Cr', kind: 'currency' },
    { key: 'Running_Balance_Dr', label: 'Running_Balance_Dr', kind: 'currency' },
  ];

  const ledgerSheet: TableSheetSpec = {
    sheetName: 'Party_Ledger_Statement',
    columns: ledgerCols,
    rows: ledgerRows,
    totalsRow: {
      Party_Name: 'GRAND TOTAL',
      Taxable_Value: toRupees(totLedTaxableP),
      GST_Amount: toRupees(totLedGstP),
      Debit_Dr: toRupees(totDrP),
      Credit_Cr: toRupees(totCrP),
      Running_Balance_Dr: toRupees(totDrP - totCrP),
    },
  };

  // Sheet 3: Outstanding_Ageing (cumulative up to ds.period.to)
  const asOfMs = istMidnightFromYmd(ds.period.toDate);
  const partyWhereFilter: Prisma.SalesInvoiceWhereInput = {
    tenant_id: ds.tenantId,
    created_at: { lt: ds.period.to },
    ...(filters.partyId ? { order: { party_id: filters.partyId } } : {}),
    ...(filters.supplyType === 'INTRA'
      ? { tax_type: TaxType.CGST_SGST }
      : filters.supplyType === 'INTER'
        ? { tax_type: TaxType.IGST }
        : {}),
  };

  const [allInvoicesToDate, allPaymentsToDate, allCreditsToDate] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: partyWhereFilter,
      orderBy: [{ created_at: 'asc' }, { invoice_no: 'asc' }],
      select: {
        id: true,
        created_at: true,
        grand_total: true,
        order: {
          select: {
            party: { select: { id: true, firm_name: true, mobile: true, gstin: true } },
          },
        },
      },
    }),
    prisma.payment.findMany({
      where: {
        tenant_id: ds.tenantId,
        paid_at: { lt: ds.period.to },
        ...(filters.partyId ? { party_id: filters.partyId } : {}),
      },
      select: {
        id: true,
        invoice_id: true,
        party_id: true,
        amount: true,
        allocations: { select: { invoice_id: true, allocated_amount: true } },
      },
    }),
    prisma.creditNote.findMany({
      where: {
        tenant_id: ds.tenantId,
        note_date: { lt: ds.period.to },
        status: CreditNoteStatus.ACTIVE,
        ...(filters.partyId ? { party_id: filters.partyId } : {}),
      },
      select: { invoice_id: true, party_id: true, total_amount: true },
    }),
  ]);

  const paidByInv = new Map<string, number>();
  const unlinkedCreditByParty = new Map<string, number>();

  for (const p of allPaymentsToDate) {
    const rawAllocs = (p as { allocations?: Array<{ invoice_id: string; allocated_amount: unknown }> }).allocations;
    if (rawAllocs && rawAllocs.length > 0) {
      let allocSumP = 0;
      for (const a of rawAllocs) {
        const ap = toPaise(a.allocated_amount);
        allocSumP += ap;
        paidByInv.set(a.invoice_id, (paidByInv.get(a.invoice_id) ?? 0) + ap);
      }
      const leftover = toPaise(p.amount) - allocSumP;
      if (leftover > 0) {
        unlinkedCreditByParty.set(p.party_id, (unlinkedCreditByParty.get(p.party_id) ?? 0) + leftover);
      }
    } else {
      const amt = toPaise(p.amount);
      if (p.invoice_id) paidByInv.set(p.invoice_id, (paidByInv.get(p.invoice_id) ?? 0) + amt);
      else unlinkedCreditByParty.set(p.party_id, (unlinkedCreditByParty.get(p.party_id) ?? 0) + amt);
    }
  }
  for (const c of allCreditsToDate) {
    const amt = toPaise(c.total_amount);
    if (c.invoice_id) paidByInv.set(c.invoice_id, (paidByInv.get(c.invoice_id) ?? 0) + amt);
    else unlinkedCreditByParty.set(c.party_id, (unlinkedCreditByParty.get(c.party_id) ?? 0) + amt);
  }

  interface AgeingBucket {
    partyName: string;
    mobile: string;
    b0: number;
    b31: number;
    b61: number;
    b90: number;
    total: number;
  }
  const ageingMap = new Map<string, AgeingBucket>();

  for (const inv of allInvoicesToDate) {
    const party = inv.order.party;
    const hasGstin = party.gstin.trim().length > 0;
    if (filters.customerType === 'B2B' && !hasGstin) continue;
    if (filters.customerType === 'B2C' && hasGstin) continue;

    let dueP = Math.max(0, toPaise(inv.grand_total) - (paidByInv.get(inv.id) ?? 0));
    if (dueP <= 0) continue;

    const unlinkedP = unlinkedCreditByParty.get(party.id) ?? 0;
    if (unlinkedP > 0) {
      const absorbed = Math.min(dueP, unlinkedP);
      dueP -= absorbed;
      unlinkedCreditByParty.set(party.id, unlinkedP - absorbed);
    }
    if (dueP <= 0) continue;

    const ageDays = Math.max(0, Math.floor((asOfMs - istMidnightOfDate(inv.created_at)) / 86_400_000));
    const entry = ageingMap.get(party.id) ?? {
      partyName: party.firm_name,
      mobile: party.mobile,
      b0: 0,
      b31: 0,
      b61: 0,
      b90: 0,
      total: 0,
    };
    if (ageDays <= 30) entry.b0 += dueP;
    else if (ageDays <= 60) entry.b31 += dueP;
    else if (ageDays <= 90) entry.b61 += dueP;
    else entry.b90 += dueP;
    entry.total += dueP;
    ageingMap.set(party.id, entry);
  }

  let a0 = 0,
    a31 = 0,
    a61 = 0,
    a90 = 0,
    aTot = 0;

  const ageingRows = [...ageingMap.values()]
    .sort((a, b) => b.total - a.total || a.partyName.localeCompare(b.partyName))
    .map((e) => {
      a0 += e.b0;
      a31 += e.b31;
      a61 += e.b61;
      a90 += e.b90;
      aTot += e.total;
      return {
        Party_Name: e.partyName,
        Mobile: e.mobile,
        '0_to_30_Days': toRupees(e.b0),
        '31_to_60_Days': toRupees(e.b31),
        '61_to_90_Days': toRupees(e.b61),
        Above_90_Days: toRupees(e.b90),
        Total_Outstanding: toRupees(e.total),
      };
    });

  const ageingCols: ColumnMeta[] = [
    { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
    { key: 'Mobile', label: 'Mobile', kind: 'text' },
    { key: '0_to_30_Days', label: '0_to_30_Days', kind: 'currency' },
    { key: '31_to_60_Days', label: '31_to_60_Days', kind: 'currency' },
    { key: '61_to_90_Days', label: '61_to_90_Days', kind: 'currency' },
    { key: 'Above_90_Days', label: 'Above_90_Days', kind: 'currency' },
    { key: 'Total_Outstanding', label: 'Total_Outstanding', kind: 'currency' },
  ];

  const ageingSheet: TableSheetSpec = {
    sheetName: 'Outstanding_Ageing',
    columns: ageingCols,
    rows: ageingRows,
    totalsRow: {
      Party_Name: `GRAND TOTAL (${ageingRows.length} Parties)`,
      '0_to_30_Days': toRupees(a0),
      '31_to_60_Days': toRupees(a31),
      '61_to_90_Days': toRupees(a61),
      Above_90_Days: toRupees(a90),
      Total_Outstanding: toRupees(aTot),
    },
  };

  return [summarySheet, ledgerSheet, ageingSheet];
}

export async function buildClosingStockSheet(ds: LoadedAccountingDataset): Promise<TableSheetSpec> {
  const columns: ColumnMeta[] = [
    { key: 'Company', label: 'Company', kind: 'text' },
    { key: 'Category', label: 'Category', kind: 'text' },
    { key: 'Product_Name', label: 'Product_Name', kind: 'text' },
    { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
    { key: 'Color', label: 'Color', kind: 'text' },
    { key: 'Size', label: 'Size', kind: 'text' },
    { key: 'Pcs_Per_Pack', label: 'Pcs_Per_Pack', kind: 'int' },
    { key: 'Stock_Packs', label: 'Stock_Packs', kind: 'int' },
    { key: 'Total_Stock_Pcs', label: 'Total_Stock_Pcs', kind: 'int' },
    { key: 'MRP', label: 'MRP', kind: 'currency' },
    { key: 'Wholesale_Rate', label: 'Wholesale_Rate', kind: 'currency' },
    { key: 'GST_Rate_Pct', label: 'GST_Rate_Pct', kind: 'rate' },
    { key: 'Stock_Value_At_Rate', label: 'Stock_Value_At_Rate', kind: 'currency' },
    { key: 'Stock_Value_At_MRP', label: 'Stock_Value_At_MRP', kind: 'currency' },
  ];

  const variants = await prisma.productVariant.findMany({
    where: { tenant_id: ds.tenantId, is_active: true },
    include: {
      product: {
        include: {
          company: { select: { name: true } },
          category: { select: { name: true, sizes: true } },
        },
      },
    },
  });

  // Sort by Company -> Category -> Product -> Color -> Canonical Size
  variants.sort((a, b) => {
    const cmpCo = a.product.company.name.localeCompare(b.product.company.name);
    if (cmpCo !== 0) return cmpCo;
    const cmpCat = a.product.category.name.localeCompare(b.product.category.name);
    if (cmpCat !== 0) return cmpCat;
    const cmpProd = a.product.name.localeCompare(b.product.name);
    if (cmpProd !== 0) return cmpProd;
    const cmpCol = a.color.localeCompare(b.color);
    if (cmpCol !== 0) return cmpCol;
    const idxA = a.product.category.sizes.indexOf(a.size);
    const idxB = b.product.category.sizes.indexOf(b.size);
    if (idxA !== -1 && idxB !== -1 && idxA !== idxB) return idxA - idxB;
    return compareSizeLabels(a.size, b.size);
  });

  let totPacks = 0,
    totPcs = 0,
    totRateValP = 0,
    totMrpValP = 0;

  const rows = variants.map((v) => {
    const calc = resolveVariantStockValuation(v.product, v.stock_packs, ds.gstSlab);
    totPacks += v.stock_packs;
    totPcs += calc.totalPcs;
    totRateValP += calc.stockValueAtRateP;
    totMrpValP += calc.stockValueAtMrpP;
    return {
      Company: v.product.company.name,
      Category: v.product.category.name,
      Product_Name: v.product.name,
      HSN_Code: v.product.hsn_code,
      Color: v.color,
      Size: v.size,
      Pcs_Per_Pack: v.product.pieces_per_pack,
      Stock_Packs: v.stock_packs,
      Total_Stock_Pcs: calc.totalPcs,
      MRP: calc.mrpNum ?? 0,
      Wholesale_Rate: calc.wholesaleRate,
      GST_Rate_Pct: calc.effectiveGstPct,
      Stock_Value_At_Rate: toRupees(calc.stockValueAtRateP),
      Stock_Value_At_MRP: toRupees(calc.stockValueAtMrpP),
    };
  });

  return {
    sheetName: 'Closing_Stock_Valuation',
    columns,
    rows,
    totalsRow: {
      Company: `GRAND TOTAL (${rows.length} SKUs)`,
      Stock_Packs: totPacks,
      Total_Stock_Pcs: totPcs,
      Stock_Value_At_Rate: toRupees(totRateValP),
      Stock_Value_At_MRP: toRupees(totMrpValP),
    },
  };
}

export function buildGstr1Sheets(ds: LoadedAccountingDataset): TableSheetSpec[] {
  // 1. b2b
  const b2bCols: ColumnMeta[] = [
    { key: 'GSTIN/UIN of Recipient', label: 'GSTIN/UIN of Recipient', kind: 'text' },
    { key: 'Receiver Name', label: 'Receiver Name', kind: 'text' },
    { key: 'Invoice Number', label: 'Invoice Number', kind: 'text' },
    { key: 'Invoice date', label: 'Invoice date', kind: 'text' },
    { key: 'Invoice Value', label: 'Invoice Value', kind: 'currency' },
    { key: 'Place Of Supply', label: 'Place Of Supply', kind: 'text' },
    { key: 'Reverse Charge', label: 'Reverse Charge', kind: 'text' },
    { key: 'Applicable % of Tax Rate', label: 'Applicable % of Tax Rate', kind: 'text' },
    { key: 'Invoice Type', label: 'Invoice Type', kind: 'text' },
    { key: 'E-Commerce GSTIN', label: 'E-Commerce GSTIN', kind: 'text' },
    { key: 'Rate', label: 'Rate', kind: 'rate' },
    { key: 'Taxable Value', label: 'Taxable Value', kind: 'currency' },
    { key: 'Cess Amount', label: 'Cess Amount', kind: 'currency' },
  ];

  const b2bRows: Array<Record<string, string | number>> = [];
  let b2bTaxableP = 0;
  for (const inv of ds.invoices) {
    if (inv.customerType !== 'B2B') continue;
    for (const s of inv.slabRows) {
      b2bTaxableP += s.taxableValueP;
      b2bRows.push({
        'GSTIN/UIN of Recipient': inv.partyGstin,
        'Receiver Name': inv.partyName,
        'Invoice Number': inv.invoiceNo,
        'Invoice date': formatPresetDate(inv.createdAt, 'GSTR1'),
        'Invoice Value': toRupees(inv.grandTotalP),
        'Place Of Supply': inv.placeOfSupply,
        'Reverse Charge': 'N',
        'Applicable % of Tax Rate': '',
        'Invoice Type': 'Regular',
        'E-Commerce GSTIN': '',
        Rate: s.gstPct,
        'Taxable Value': toRupees(s.taxableValueP),
        'Cess Amount': 0,
      });
    }
  }

  const b2bSheet: TableSheetSpec = {
    sheetName: 'b2b',
    columns: b2bCols,
    rows: b2bRows,
    totalsRow: {
      'GSTIN/UIN of Recipient': 'TOTAL',
      'Invoice Number': `${b2bRows.length} Rows`,
      'Taxable Value': toRupees(b2bTaxableP),
      'Cess Amount': 0,
    },
  };

  // 2. b2cs (Unregistered aggregated by Place Of Supply + Rate)
  const b2csCols: ColumnMeta[] = [
    { key: 'Type', label: 'Type', kind: 'text' },
    { key: 'Place Of Supply', label: 'Place Of Supply', kind: 'text' },
    { key: 'Applicable % of Tax Rate', label: 'Applicable % of Tax Rate', kind: 'text' },
    { key: 'Rate', label: 'Rate', kind: 'rate' },
    { key: 'Taxable Value', label: 'Taxable Value', kind: 'currency' },
    { key: 'Cess Amount', label: 'Cess Amount', kind: 'currency' },
    { key: 'E-Commerce GSTIN', label: 'E-Commerce GSTIN', kind: 'text' },
  ];

  const b2csMap = new Map<string, { pos: string; rate: number; taxableP: number }>();
  for (const inv of ds.invoices) {
    if (inv.customerType !== 'B2C') continue;
    for (const s of inv.slabRows) {
      const k = `${inv.placeOfSupply}::${s.gstPct}`;
      const e = b2csMap.get(k) ?? { pos: inv.placeOfSupply, rate: s.gstPct, taxableP: 0 };
      e.taxableP += s.taxableValueP;
      b2csMap.set(k, e);
    }
  }

  let b2csTaxableP = 0;
  const b2csRows = [...b2csMap.values()]
    .sort((a, b) => a.pos.localeCompare(b.pos) || a.rate - b.rate)
    .map((e) => {
      b2csTaxableP += e.taxableP;
      return {
        Type: 'OE',
        'Place Of Supply': e.pos,
        'Applicable % of Tax Rate': '',
        Rate: e.rate,
        'Taxable Value': toRupees(e.taxableP),
        'Cess Amount': 0,
        'E-Commerce GSTIN': '',
      };
    });

  const b2csSheet: TableSheetSpec = {
    sheetName: 'b2cs',
    columns: b2csCols,
    rows: b2csRows,
    totalsRow: {
      Type: 'TOTAL',
      'Taxable Value': toRupees(b2csTaxableP),
      'Cess Amount': 0,
    },
  };

  // 3. cdnr & 4. cdnur (ACTIVE Credit Notes only)
  const cdnrCols: ColumnMeta[] = [
    { key: 'GSTIN/UIN of Recipient', label: 'GSTIN/UIN of Recipient', kind: 'text' },
    { key: 'Receiver Name', label: 'Receiver Name', kind: 'text' },
    { key: 'Note Number', label: 'Note Number', kind: 'text' },
    { key: 'Note date', label: 'Note date', kind: 'text' },
    { key: 'Note Type', label: 'Note Type', kind: 'text' },
    { key: 'Place Of Supply', label: 'Place Of Supply', kind: 'text' },
    { key: 'Reverse Charge', label: 'Reverse Charge', kind: 'text' },
    { key: 'Note Supply Type', label: 'Note Supply Type', kind: 'text' },
    { key: 'Note Value', label: 'Note Value', kind: 'currency' },
    { key: 'Applicable % of Tax Rate', label: 'Applicable % of Tax Rate', kind: 'text' },
    { key: 'Rate', label: 'Rate', kind: 'rate' },
    { key: 'Taxable Value', label: 'Taxable Value', kind: 'currency' },
    { key: 'Cess Amount', label: 'Cess Amount', kind: 'currency' },
  ];

  const cdnrRows: Array<Record<string, string | number>> = [];
  let cdnrTaxableP = 0;

  const cdnurCols: ColumnMeta[] = [
    { key: 'UR Type', label: 'UR Type', kind: 'text' },
    { key: 'Note Number', label: 'Note Number', kind: 'text' },
    { key: 'Note date', label: 'Note date', kind: 'text' },
    { key: 'Note Type', label: 'Note Type', kind: 'text' },
    { key: 'Place Of Supply', label: 'Place Of Supply', kind: 'text' },
    { key: 'Note Value', label: 'Note Value', kind: 'currency' },
    { key: 'Applicable % of Tax Rate', label: 'Applicable % of Tax Rate', kind: 'text' },
    { key: 'Rate', label: 'Rate', kind: 'rate' },
    { key: 'Taxable Value', label: 'Taxable Value', kind: 'currency' },
    { key: 'Cess Amount', label: 'Cess Amount', kind: 'currency' },
  ];
  const cdnurRows: Array<Record<string, string | number>> = [];
  let cdnurTaxableP = 0;

  for (const cn of ds.activeCreditNotes) {
    for (const s of cn.slabRows) {
      if (cn.customerType === 'B2B') {
        cdnrTaxableP += s.taxableValueP;
        cdnrRows.push({
          'GSTIN/UIN of Recipient': cn.partyGstin,
          'Receiver Name': cn.partyName,
          'Note Number': cn.creditNoteNo,
          'Note date': formatPresetDate(cn.noteDate, 'GSTR1'),
          'Note Type': 'C',
          'Place Of Supply': cn.placeOfSupply,
          'Reverse Charge': 'N',
          'Note Supply Type': 'Regular',
          'Note Value': toRupees(cn.totalAmountP),
          'Applicable % of Tax Rate': '',
          Rate: s.gstPct,
          'Taxable Value': toRupees(s.taxableValueP),
          'Cess Amount': 0,
        });
      } else {
        cdnurTaxableP += s.taxableValueP;
        cdnurRows.push({
          'UR Type': 'B2CL',
          'Note Number': cn.creditNoteNo,
          'Note date': formatPresetDate(cn.noteDate, 'GSTR1'),
          'Note Type': 'C',
          'Place Of Supply': cn.placeOfSupply,
          'Note Value': toRupees(cn.totalAmountP),
          'Applicable % of Tax Rate': '',
          Rate: s.gstPct,
          'Taxable Value': toRupees(s.taxableValueP),
          'Cess Amount': 0,
        });
      }
    }
  }

  const cdnrSheet: TableSheetSpec = {
    sheetName: 'cdnr',
    columns: cdnrCols,
    rows: cdnrRows,
    totalsRow: {
      'GSTIN/UIN of Recipient': 'TOTAL',
      'Taxable Value': toRupees(cdnrTaxableP),
      'Cess Amount': 0,
    },
  };

  const cdnurSheet: TableSheetSpec = {
    sheetName: 'cdnur',
    columns: cdnurCols,
    rows: cdnurRows,
    totalsRow: {
      'UR Type': 'TOTAL',
      'Taxable Value': toRupees(cdnurTaxableP),
      'Cess Amount': 0,
    },
  };

  // 5. hsn_b2b & 6. hsn_b2c
  const buildHsnSheet = (custType: 'B2B' | 'B2C', sheetName: string): TableSheetSpec => {
    const cols: ColumnMeta[] = [
      { key: 'HSN', label: 'HSN', kind: 'text' },
      { key: 'Description', label: 'Description', kind: 'text' },
      { key: 'UQC', label: 'UQC', kind: 'text' },
      { key: 'Total Quantity', label: 'Total Quantity', kind: 'int' },
      { key: 'Total Value', label: 'Total Value', kind: 'currency' },
      { key: 'Rate', label: 'Rate', kind: 'rate' },
      { key: 'Taxable Value', label: 'Taxable Value', kind: 'currency' },
      { key: 'Integrated Tax Amount', label: 'Integrated Tax Amount', kind: 'currency' },
      { key: 'Central Tax Amount', label: 'Central Tax Amount', kind: 'currency' },
      { key: 'State/UT Tax Amount', label: 'State/UT Tax Amount', kind: 'currency' },
      { key: 'Cess Amount', label: 'Cess Amount', kind: 'currency' },
    ];

    const hsnMap = new Map<
      string,
      {
        hsn: string;
        desc: Set<string>;
        uqc: string;
        qty: number;
        totalValP: number;
        rate: number;
        taxableP: number;
        igstP: number;
        cgstP: number;
        sgstP: number;
      }
    >();

    for (const inv of ds.invoices) {
      if (inv.customerType !== custType) continue;
      for (const it of inv.itemRows) {
        const hsn = it.hsnCode.trim() || 'MISSING';
        const key = `${hsn}::${it.gstPct}::${it.isCharge ? 'OTH' : 'PCS'}`;
        const e = hsnMap.get(key) ?? {
          hsn,
          desc: new Set<string>(),
          uqc: it.isCharge ? 'OTH-OTHERS' : 'PCS-PIECES',
          qty: 0,
          totalValP: 0,
          rate: it.gstPct,
          taxableP: 0,
          igstP: 0,
          cgstP: 0,
          sgstP: 0,
        };
        if (it.productName) e.desc.add(it.productName);
        e.qty += it.totalPcs;
        e.totalValP += it.rowNetAmountP;
        e.taxableP += it.taxableValueP;
        e.igstP += it.igstAmountP;
        e.cgstP += it.cgstAmountP;
        e.sgstP += it.sgstAmountP;
        hsnMap.set(key, e);
      }
    }

    let tQty = 0,
      tValP = 0,
      tTaxableP = 0,
      tIgstP = 0,
      tCgstP = 0,
      tSgstP = 0;

    const rows = [...hsnMap.values()]
      .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate)
      .map((e) => {
        tQty += e.qty;
        tValP += e.totalValP;
        tTaxableP += e.taxableP;
        tIgstP += e.igstP;
        tCgstP += e.cgstP;
        tSgstP += e.sgstP;
        return {
          HSN: e.hsn,
          Description: [...e.desc].slice(0, 3).join(', '),
          UQC: e.uqc,
          'Total Quantity': e.qty,
          'Total Value': toRupees(e.totalValP),
          Rate: e.rate,
          'Taxable Value': toRupees(e.taxableP),
          'Integrated Tax Amount': toRupees(e.igstP),
          'Central Tax Amount': toRupees(e.cgstP),
          'State/UT Tax Amount': toRupees(e.sgstP),
          'Cess Amount': 0,
        };
      });

    return {
      sheetName,
      columns: cols,
      rows,
      totalsRow: {
        HSN: 'TOTAL',
        'Total Quantity': tQty,
        'Total Value': toRupees(tValP),
        'Taxable Value': toRupees(tTaxableP),
        'Integrated Tax Amount': toRupees(tIgstP),
        'Central Tax Amount': toRupees(tCgstP),
        'State/UT Tax Amount': toRupees(tSgstP),
        'Cess Amount': 0,
      },
    };
  };

  const hsnB2bSheet = buildHsnSheet('B2B', 'hsn_b2b');
  const hsnB2cSheet = buildHsnSheet('B2C', 'hsn_b2c');

  // 7. docs (Table 13 Documents Issued — includes CANCELLED Credit Notes in Cancelled count)
  const docsCols: ColumnMeta[] = [
    { key: 'Nature of Document', label: 'Nature of Document', kind: 'text' },
    { key: 'Sr. No. From', label: 'Sr. No. From', kind: 'text' },
    { key: 'Sr. No. To', label: 'Sr. No. To', kind: 'text' },
    { key: 'Total Number', label: 'Total Number', kind: 'int' },
    { key: 'Cancelled', label: 'Cancelled', kind: 'int' },
    { key: 'Net Issued', label: 'Net Issued', kind: 'int' },
  ];

  const invNos = ds.invoices.map((i) => i.invoiceNo);
  const cnNos = ds.creditNotes.map((c) => c.creditNoteNo);
  const cancelledCnCount = ds.cancelledCreditNotes.length;

  const docsRows = [
    {
      'Nature of Document': 'Invoices for outward supply',
      'Sr. No. From': invNos[0] ?? '',
      'Sr. No. To': invNos[invNos.length - 1] ?? '',
      'Total Number': invNos.length,
      Cancelled: 0,
      'Net Issued': invNos.length,
    },
    {
      'Nature of Document': 'Credit Note',
      'Sr. No. From': cnNos[0] ?? '',
      'Sr. No. To': cnNos[cnNos.length - 1] ?? '',
      'Total Number': cnNos.length,
      Cancelled: cancelledCnCount,
      'Net Issued': cnNos.length - cancelledCnCount,
    },
  ];

  const docsSheet: TableSheetSpec = {
    sheetName: 'docs',
    columns: docsCols,
    rows: docsRows,
    totalsRow: {
      'Nature of Document': 'TOTAL',
      'Total Number': invNos.length + cnNos.length,
      Cancelled: cancelledCnCount,
      'Net Issued': invNos.length + (cnNos.length - cancelledCnCount),
    },
  };

  // 8. gstr3b_summary (Table 3.1(a) Net Outward Taxable Supplies by dynamic GST rate)
  const gstr3bCols: ColumnMeta[] = [
    { key: 'GST Rate (%)', label: 'GST Rate (%)', kind: 'rate' },
    { key: 'Outward Taxable (Sales)', label: 'Outward Taxable (Sales)', kind: 'currency' },
    { key: 'Less: Credit Notes', label: 'Less: Credit Notes', kind: 'currency' },
    { key: 'Net Taxable Value', label: 'Net Taxable Value', kind: 'currency' },
    { key: 'IGST', label: 'IGST', kind: 'currency' },
    { key: 'CGST', label: 'CGST', kind: 'currency' },
    { key: 'SGST', label: 'SGST', kind: 'currency' },
    { key: 'Total Tax Liability', label: 'Total Tax Liability', kind: 'currency' },
  ];

  const slab3bMap = new Map<
    number,
    {
      rate: number;
      salesTaxableP: number;
      cnTaxableP: number;
      igstP: number;
      cgstP: number;
      sgstP: number;
    }
  >();

  const ensure3b = (rate: number) => {
    let e = slab3bMap.get(rate);
    if (!e) {
      e = { rate, salesTaxableP: 0, cnTaxableP: 0, igstP: 0, cgstP: 0, sgstP: 0 };
      slab3bMap.set(rate, e);
    }
    return e;
  };

  for (const inv of ds.invoices) {
    for (const s of inv.slabRows) {
      const e = ensure3b(s.gstPct);
      e.salesTaxableP += s.taxableValueP;
      e.igstP += s.igstAmountP;
      e.cgstP += s.cgstAmountP;
      e.sgstP += s.sgstAmountP;
    }
  }
  for (const cn of ds.activeCreditNotes) {
    for (const s of cn.slabRows) {
      const e = ensure3b(s.gstPct);
      e.cnTaxableP += s.taxableValueP;
      e.igstP -= s.igstAmountP;
      e.cgstP -= s.cgstAmountP;
      e.sgstP -= s.sgstAmountP;
    }
  }

  let s3SalesP = 0,
    s3CnP = 0,
    s3NetP = 0,
    s3IgstP = 0,
    s3CgstP = 0,
    s3SgstP = 0,
    s3TaxP = 0;

  const gstr3bRows = [...slab3bMap.values()]
    .sort((a, b) => a.rate - b.rate)
    .map((e) => {
      const netP = e.salesTaxableP - e.cnTaxableP;
      const totTaxP = e.igstP + e.cgstP + e.sgstP;
      s3SalesP += e.salesTaxableP;
      s3CnP += e.cnTaxableP;
      s3NetP += netP;
      s3IgstP += e.igstP;
      s3CgstP += e.cgstP;
      s3SgstP += e.sgstP;
      s3TaxP += totTaxP;
      return {
        'GST Rate (%)': e.rate,
        'Outward Taxable (Sales)': toRupees(e.salesTaxableP),
        'Less: Credit Notes': toRupees(e.cnTaxableP),
        'Net Taxable Value': toRupees(netP),
        IGST: toRupees(e.igstP),
        CGST: toRupees(e.cgstP),
        SGST: toRupees(e.sgstP),
        'Total Tax Liability': toRupees(totTaxP),
      };
    });

  const gstr3bSheet: TableSheetSpec = {
    sheetName: 'gstr3b_summary',
    columns: gstr3bCols,
    rows: gstr3bRows,
    totalsRow: {
      'GST Rate (%)': 'GRAND TOTAL',
      'Outward Taxable (Sales)': toRupees(s3SalesP),
      'Less: Credit Notes': toRupees(s3CnP),
      'Net Taxable Value': toRupees(s3NetP),
      IGST: toRupees(s3IgstP),
      CGST: toRupees(s3CgstP),
      SGST: toRupees(s3SgstP),
      'Total Tax Liability': toRupees(s3TaxP),
    },
  };

  return [b2bSheet, b2csSheet, cdnrSheet, cdnurSheet, hsnB2bSheet, hsnB2cSheet, docsSheet, gstr3bSheet];
}

// ---------- Excel Renderer ----------

function appendStyledSheet(wb: ExcelJS.Workbook, spec: TableSheetSpec) {
  const safeName = spec.sheetName.slice(0, 31);
  const ws = wb.addWorksheet(safeName);

  // Freeze header row
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  // Header row
  const headerRow = ws.addRow(spec.columns.map((c) => c.label));
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A4A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  // Format column styles (Text '@' vs Currency '#,##0.00' vs Int '#,##0')
  spec.columns.forEach((col, i) => {
    const excelCol = ws.getColumn(i + 1);
    if (col.kind === 'text') {
      excelCol.numFmt = '@';
    } else if (col.kind === 'currency') {
      excelCol.numFmt = '#,##0.00';
    } else if (col.kind === 'int') {
      excelCol.numFmt = '#,##0';
    } else {
      excelCol.numFmt = '0.##';
    }
  });

  const maxLens = spec.columns.map((c) => c.label.length + 3);

  spec.rows.forEach((r, idx) => {
    const vals = spec.columns.map((c, ci) => {
      const v = r[c.key] ?? (c.kind === 'text' ? '' : 0);
      const disp = c.kind === 'currency' ? Number(v).toFixed(2) : String(v);
      if (disp.length + 3 > maxLens[ci]) maxLens[ci] = Math.min(48, disp.length + 3);
      return c.kind === 'text' ? String(v) : Number(v);
    });
    const row = ws.addRow(vals);
    row.eachCell((cell, colNumber) => {
      const col = spec.columns[colNumber - 1];
      if (col.kind === 'text') {
        cell.numFmt = '@';
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    });
  });

  if (spec.totalsRow) {
    const totVals = spec.columns.map((c, ci) => {
      const v = spec.totalsRow![c.key];
      if (v === undefined) return '';
      const disp = String(v);
      if (disp.length + 4 > maxLens[ci]) maxLens[ci] = Math.min(48, disp.length + 4);
      if (typeof v === 'number' && c.kind !== 'text') return r2(v);
      return disp;
    });
    const tRow = ws.addRow(totVals);
    tRow.height = 22;
    tRow.eachCell((cell, colNumber) => {
      const col = spec.columns[colNumber - 1];
      cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'double', color: { argb: 'FF1B2A4A' } },
      };
      if (typeof cell.value === 'number' && col.kind !== 'text') {
        cell.numFmt = col.kind === 'int' ? '#,##0' : col.kind === 'rate' ? '0.##' : '#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });
  }

  spec.columns.forEach((_, i) => {
    ws.getColumn(i + 1).width = Math.max(12, Math.min(44, maxLens[i]));
  });
}

async function workbookBuffer(
  sheets: TableSheetSpec[],
  creator = 'Wholesale Billing & GST Portal'
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = creator;
  wb.created = new Date();
  for (const sheet of sheets) {
    appendStyledSheet(wb, sheet);
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

// ---------- PDF Renderer (Printable A4 Landscape Summary Table) ----------

function renderPdfFromSheet(
  firmName: string,
  title: string,
  subtitle: string,
  spec: TableSheetSpec
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 24,
      info: { Title: title },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const LEFT = 24;
    const WIDTH = 794; // A4 landscape 842 - 48
    const NAVY = '#1B2A4A';
    let y = 24;

    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(14).text(firmName, LEFT, y);
    y += 18;
    doc.fillColor('#334155').font('Helvetica').fontSize(9.5).text(`${title}  —  ${subtitle}`, LEFT, y);
    y += 18;

    // Fit compact printable columns (up to 11 most informative columns so landscape A4 stays sharp)
    const cols = selectPdfColumns(spec.columns);
    const totalWeight = cols.reduce((s, c) => s + (c.kind === 'text' ? 1.35 : 0.9), 0);
    const colWidths = cols.map((c) => Math.floor(((c.kind === 'text' ? 1.35 : 0.9) / totalWeight) * WIDTH));

    const drawHeader = () => {
      doc.rect(LEFT, y, WIDTH, 18).fill(NAVY);
      let cx = LEFT;
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      cols.forEach((c, i) => {
        doc.text(c.label.replace(/_/g, ' '), cx + 3, y + 5, {
          width: colWidths[i] - 6,
          align: c.kind === 'text' ? 'left' : 'right',
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      });
      y += 18;
    };

    drawHeader();

    const formatCell = (c: ColumnMeta, val: string | number | undefined) => {
      if (val === undefined || val === '') return '';
      if (c.kind === 'currency') return Number(val).toFixed(2);
      if (c.kind === 'int') return String(Math.round(Number(val)));
      return String(val);
    };

    for (let idx = 0; idx < spec.rows.length; idx++) {
      if (y > 540) {
        doc.addPage();
        y = 24;
        drawHeader();
      }
      const r = spec.rows[idx];
      if (idx % 2 === 1) {
        doc.rect(LEFT, y, WIDTH, 15).fill('#F8FAFC');
      }
      let cx = LEFT;
      doc.fillColor('#0F172A').font('Helvetica').fontSize(7.5);
      cols.forEach((c, i) => {
        doc.text(formatCell(c, r[c.key]), cx + 3, y + 4, {
          width: colWidths[i] - 6,
          align: c.kind === 'text' ? 'left' : 'right',
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      });
      y += 15;
    }

    if (spec.totalsRow) {
      if (y > 540) {
        doc.addPage();
        y = 24;
        drawHeader();
      }
      doc.rect(LEFT, y, WIDTH, 18).fill('#E2E8F0');
      let cx = LEFT;
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8);
      cols.forEach((c, i) => {
        const raw = spec.totalsRow![c.key];
        const text =
          typeof raw === 'number' && c.kind !== 'text' ? formatCell(c, raw) : String(raw ?? '');
        doc.text(text, cx + 3, y + 5, {
          width: colWidths[i] - 6,
          align: c.kind === 'text' ? 'left' : 'right',
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      });
    }

    doc.end();
  });
}

function selectPdfColumns(columns: ColumnMeta[]): ColumnMeta[] {
  if (columns.length <= 12) return columns;
  // Prioritize key identifier, tax, and financial columns for crisp A4 readability
  const priority = new Set([
    'Voucher_Type',
    'Bill_Date',
    'Bill_No',
    'Credit_Note_Date',
    'Credit_Note_No',
    'Party_Name',
    'Party_GSTIN',
    'Place_of_Supply',
    'HSN_Code',
    'GST_Rate_Pct',
    'Taxable_Value',
    'CGST_Amount',
    'SGST_Amount',
    'IGST_Amount',
    'Round_Off',
    'Row_Net_Amount',
    'Invoices',
    'Credit_Notes',
    'Net_Taxable',
    'Net_CGST',
    'Net_SGST',
    'Net_IGST',
    'Net_Billed_Total',
    'Payments_Received',
    'Closing_Outstanding_Dr',
    'Company',
    'Product_Name',
    'Stock_Packs',
    'Total_Stock_Pcs',
    'Wholesale_Rate',
    'Stock_Value_At_Rate',
  ]);
  const picked = columns.filter((c) => priority.has(c.key));
  return (picked.length > 0 ? picked : columns).slice(0, 12);
}

// ---------- Public Service Entrypoints ----------

export async function getAccountingOverview(tenantId: string, filters: AccountingFilterInput) {
  const ds = await loadAccountingDataset(tenantId, filters);

  let salesTotalP = 0,
    salesTaxP = 0;
  for (const inv of ds.invoices) {
    salesTotalP += inv.grandTotalP;
    salesTaxP += inv.totalTaxP;
  }

  let cnTotalP = 0,
    cnTaxP = 0;
  for (const cn of ds.activeCreditNotes) {
    cnTotalP += cn.totalAmountP;
    cnTaxP += cn.totalTaxP;
  }

  const paymentsTotalP = ds.payments.reduce((s, p) => s + p.amountP, 0);

  const periodPartyIds = new Set<string>([
    ...ds.invoices.map((i) => i.partyId),
    ...ds.activeCreditNotes.map((c) => c.partyId),
    ...ds.payments.map((p) => p.partyId),
  ]);

  const [allParties, closingStockVariants, extData, companies, categories] = await Promise.all([
    prisma.party.findMany({
      where: { tenant_id: tenantId },
      select: { id: true, firm_name: true, is_active: true },
      orderBy: { firm_name: 'asc' },
    }),
    prisma.productVariant.findMany({
      where: { tenant_id: tenantId, is_active: true },
      select: {
        stock_packs: true,
        product: {
          select: { mrp: true, markdown_pct: true, rate: true, gst_pct: true, pieces_per_pack: true },
        },
      },
    }),
    loadExtendedAccountingData(ds, filters),
    prisma.company
      .findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
      .catch(() => []),
    prisma.category
      .findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
      .catch(() => []),
  ]);

  const allActivePartiesCount = allParties.filter((p) => p.is_active).length;

  let closingStockValueP = 0;
  for (const v of closingStockVariants) {
    closingStockValueP += resolveVariantStockValuation(v.product, v.stock_packs, ds.gstSlab).stockValueAtRateP;
  }

  const partiesCount = filters.partyScope === 'all_active' ? allActivePartiesCount : periodPartyIds.size;

  const salesSlabRowCount = ds.invoices.reduce((s, i) => s + i.slabRows.length, 0);
  const salesItemRowCount = ds.invoices.reduce((s, i) => s + i.itemRows.length, 0);
  const cnRowCount = ds.activeCreditNotes.reduce((s, c) => s + c.slabRows.length, 0);
  const totalPurchasesP = extData.purchasesInPeriod.reduce((s, p) => s + toPaise(p.grand_total), 0);
  const totalDebitNotesP = extData.debitNotesInPeriod.reduce((s, d) => s + toPaise(d.total_amount), 0);
  const totalExpensesP = extData.expensesInPeriod.reduce((s, e) => s + toPaise(e.total_amount), 0);
  const gstr3bNet = buildGstr3bNetSheet(ds, extData);
  const extraWarnings = collectExtendedGstWarnings(extData);
  const dayBookRowsCount =
    ds.invoices.length +
    extData.purchasesInPeriod.length +
    ds.payments.length +
    extData.supplierPaymentsInPeriod.length +
    ds.activeCreditNotes.length +
    extData.debitNotesInPeriod.length +
    extData.expensesInPeriod.length;

  const citySet = new Set<string>();
  const stateSet = new Set<string>();
  for (const p of extData.parties) {
    if (p.city?.trim()) citySet.add(p.city.trim());
    if (p.state?.trim()) stateSet.add(canonicalStateName(p.state));
  }
  for (const s of extData.suppliers) {
    if (s.city?.trim()) citySet.add(s.city.trim());
    if (s.state?.trim()) stateSet.add(canonicalStateName(s.state));
  }

  return {
    period: {
      fromDate: ds.period.fromDate,
      toDate: ds.period.toDate,
      label: ds.period.label,
    },
    preset: ds.preset,
    accountingConfig: ds.config,
    availableGstRates: ds.availableGstRates,
    parties: allParties.map((p) => ({
      id: p.id,
      label: p.is_active ? p.firm_name : `${p.firm_name} (inactive)`,
    })),
    suppliers: extData.suppliers.map((s) => ({
      id: s.id,
      label: s.is_active ? s.firm_name : `${s.firm_name} (inactive)`,
    })),
    bankAccounts: extData.bankAccounts
      .filter((b) => b.is_active)
      .map((b) => ({
        id: b.id,
        label: `${b.bank_name.trim()} (${b.account_number.trim().slice(-4)})`,
        is_default: b.is_default,
      })),
    companies: companies.map((c) => ({ id: c.id, label: c.name })),
    categories: categories.map((c) => ({ id: c.id, label: c.name })),
    cities: [...citySet].sort(),
    states: [...stateSet].sort(),
    kpis: {
      gross_sales: toRupees(salesTotalP),
      active_credit_notes: toRupees(cnTotalP),
      net_sales: toRupees(salesTotalP - cnTotalP),
      net_gst_liability: toRupees(salesTaxP - cnTaxP),
      payments_received: toRupees(paymentsTotalP),
      closing_stock_value: toRupees(closingStockValueP),
      total_purchases: toRupees(totalPurchasesP - totalDebitNotesP),
      eligible_itc: toRupees(gstr3bNet.inIgstP + gstr3bNet.inCgstP + gstr3bNet.inSgstP),
      net_gst_payable: toRupees(gstr3bNet.netPayableP),
      total_expenses: toRupees(totalExpensesP),
      invoice_count: ds.invoices.length,
      purchase_count: extData.purchasesInPeriod.length,
      credit_note_count: ds.activeCreditNotes.length,
      debit_note_count: extData.debitNotesInPeriod.length,
      cancelled_credit_note_count: ds.cancelledCreditNotes.length,
      payment_count: ds.payments.length,
    },
    counts: {
      'sales-vouchers': filters.mode === 'item_wise' ? salesItemRowCount : salesSlabRowCount,
      'credit-notes': cnRowCount,
      'receipt-vouchers': ds.payments.length,
      'party-master': partiesCount,
      reconciliation: periodPartyIds.size,
      'closing-stock': closingStockVariants.length,
      'gstr1-summary': ds.invoices.length + ds.activeCreditNotes.length,
      'party-ledger': extData.parties.length + extData.suppliers.length,
      'day-book': dayBookRowsCount,
      'cash-book': ds.payments.length + extData.supplierPaymentsInPeriod.length + extData.expensesInPeriod.length,
      'bank-book': ds.payments.length + extData.supplierPaymentsInPeriod.length + extData.expensesInPeriod.length,
      'purchase-register': extData.purchasesInPeriod.length,
      'debit-notes': extData.debitNotesInPeriod.length,
      'supplier-payments': extData.supplierPaymentsInPeriod.length,
      'expense-register': extData.expensesInPeriod.length,
      'outstanding-receivable': ds.invoices.length,
      'outstanding-payable': extData.purchasesInPeriod.length,
      'stock-ledger': closingStockVariants.length,
      'slow-moving-stock': closingStockVariants.length,
      'sales-purchase-margin': 1,
      'purchase-itc-register': extData.purchasesInPeriod.filter((p) => p.itc_eligible).length,
      'gstr3b-net': 3,
      'trial-balance': 10,
      'trading-pl': 9,
      'balance-sheet': 8,
    },
    warnings: [...ds.warnings, ...extraWarnings],
  };
}

async function resolveSheetsForReport(
  reportKey: AccountingReportKey,
  ds: LoadedAccountingDataset,
  filters: AccountingFilterInput
): Promise<{ sheets: TableSheetSpec[]; fileBase: string; title: string; tallyStatement?: TallyStatement }> {
  const periodSlug = `${ds.period.fromDate}_to_${ds.period.toDate}`;
  const effectiveView = filters.viewMode ?? filters.mode;

  switch (reportKey) {
    case 'sales-vouchers': {
      if (effectiveView === 'party_wise' || effectiveView === 'month_wise' || effectiveView === 'brand_wise') {
        return {
          sheets: [buildExtendedSalesSummarySheet(ds, effectiveView)],
          fileBase: `Sales_${effectiveView}_${periodSlug}`,
          title: `Sales Summary (${effectiveView.replace('_', ' ')})`,
        };
      }
      return {
        sheets: [buildSalesVoucherSheet(ds, filters.mode)],
        fileBase: `Sales_Vouchers_${periodSlug}`,
        title: `Sales Register (${filters.mode === 'item_wise' ? 'Item-Wise' : 'Bill/Slab-Wise'})`,
      };
    }
    case 'credit-notes':
      return {
        sheets: [buildCreditNotesSheet(ds)],
        fileBase: `Credit_Notes_${periodSlug}`,
        title: 'Credit Notes / Sales Returns Register',
      };
    case 'receipt-vouchers':
      return {
        sheets: [buildReceiptVouchersSheet(ds)],
        fileBase: `Receipt_Vouchers_${periodSlug}`,
        title: 'Payment Receipts Register',
      };
    case 'party-master':
      return {
        sheets: [await buildPartyMasterSheet(ds, filters)],
        fileBase: `Party_Master_${periodSlug}`,
        title: 'Party (Customer) Master',
      };
    case 'reconciliation':
      return {
        sheets: await buildReconciliationSheets(ds, filters),
        fileBase: `Party_Ledger_Reconciliation_${periodSlug}`,
        title: 'Party-Wise Ledger & Outstanding Reconciliation',
      };
    case 'closing-stock':
      return {
        sheets: [await buildClosingStockSheet(ds)],
        fileBase: `Closing_Stock_Valuation_${ds.period.toDate}`,
        title: `Closing Stock Valuation as on ${ds.period.toDate}`,
      };
    case 'gstr1-summary':
      return {
        sheets: buildGstr1Sheets(ds),
        fileBase: `GSTR1_GSTR3B_Pack_${periodSlug}`,
        title: 'GSTR-1 & GSTR-3B Filing Summary',
      };
    case 'party-ledger': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildPartyLedgerSheet(ds, ext, filters)],
        fileBase: `Party_Wise_Ledger_${periodSlug}`,
        title: 'Party-Wise Ledger (Retailers & Suppliers)',
      };
    }
    case 'day-book': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildDayBookSheet(ds, ext, filters)],
        fileBase: `Day_Book_${periodSlug}`,
        title: 'Day Book (All Vouchers)',
      };
    }
    case 'cash-book': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildCashOrBankBookSheet(ds, ext, 'CASH')],
        fileBase: `Cash_Book_${periodSlug}`,
        title: 'Cash Book',
      };
    }
    case 'bank-book': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildCashOrBankBookSheet(ds, ext, 'BANK', filters.bankAccountId)],
        fileBase: `Bank_UPI_Book_${periodSlug}`,
        title: 'Bank & UPI Book',
      };
    }
    case 'purchase-register': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildPurchaseRegisterSheet(ds, ext, effectiveView)],
        fileBase: `Purchase_Register_${periodSlug}`,
        title: `Purchase Register (${effectiveView.replace('_', ' ')})`,
      };
    }
    case 'debit-notes': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildDebitNotesSheet(ds, ext)],
        fileBase: `Debit_Notes_${periodSlug}`,
        title: 'Debit Notes (Purchase Returns) Register',
      };
    }
    case 'supplier-payments': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildSupplierPaymentsSheet(ds, ext)],
        fileBase: `Supplier_Payments_${periodSlug}`,
        title: 'Supplier Payments Register',
      };
    }
    case 'expense-register': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildExpenseRegisterSheet(ds, ext)],
        fileBase: `Expense_Register_${periodSlug}`,
        title: 'Business & GST Expense Register',
      };
    }
    case 'outstanding-receivable': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [await buildOutstandingReceivableSheet(ds, ext, filters)],
        fileBase: `Bill_Receivable_Ageing_${ds.period.toDate}`,
        title: 'Bill-to-Bill Receivable & Ageing (Retailers)',
      };
    }
    case 'outstanding-payable': {
      return {
        sheets: [await buildOutstandingPayableSheet(ds, filters)],
        fileBase: `Bill_Payable_Ageing_${ds.period.toDate}`,
        title: 'Bill-to-Bill Payable & Ageing (Factories)',
      };
    }
    case 'stock-ledger': {
      const ext = await loadExtendedAccountingData(ds, filters);
      const { spec } = await buildStockLedgerSheet(ds, ext);
      return {
        sheets: [spec],
        fileBase: `Stock_Movement_Ledger_${periodSlug}`,
        title: 'Item-Wise Stock Ledger (Inward vs Outward)',
      };
    }
    case 'slow-moving-stock':
      return {
        sheets: [await buildSlowMovingStockSheet(ds, filters.slowDays)],
        fileBase: `Slow_Moving_Stock_${filters.slowDays}d_${ds.period.toDate}`,
        title: `Non-Moving / Slow-Moving Stock (${filters.slowDays}+ Days)`,
      };
    case 'sales-purchase-margin': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildSalesVsPurchaseMarginSheet(ds, ext)],
        fileBase: `Sales_vs_Purchase_Margin_${periodSlug}`,
        title: 'Sales vs Purchase & Gross Margin Analysis',
      };
    }
    case 'purchase-itc-register': {
      const ext = await loadExtendedAccountingData(ds, filters);
      return {
        sheets: [buildPurchaseItcSheet(ds, ext)],
        fileBase: `Purchase_ITC_Register_${periodSlug}`,
        title: 'Purchase Input Tax Credit (ITC / GSTR-2B) Register',
      };
    }
    case 'gstr3b-net': {
      const ext = await loadExtendedAccountingData(ds, filters);
      const { spec } = buildGstr3bNetSheet(ds, ext);
      return {
        sheets: [spec],
        fileBase: `GSTR3B_Net_Liability_${periodSlug}`,
        title: 'GSTR-3B Net Tax Liability (Output - Input ITC)',
      };
    }
    case 'trial-balance': {
      const ext = await loadExtendedAccountingData(ds, filters);
      const { trialBalance, tally } = await buildFinalAccountsSheets(ds, ext);
      return {
        sheets: [trialBalance],
        fileBase: `Trial_Balance_${ds.period.toDate}`,
        title: 'Trial Balance',
        tallyStatement: tally.trialBalance,
      };
    }
    case 'trading-pl': {
      const ext = await loadExtendedAccountingData(ds, filters);
      const { tradingPl, tally } = await buildFinalAccountsSheets(ds, ext);
      return {
        sheets: [tradingPl],
        fileBase: `Trading_And_PL_${periodSlug}`,
        title: 'Trading & Profit & Loss Account',
        tallyStatement: tally.tradingPl,
      };
    }
    case 'balance-sheet': {
      const ext = await loadExtendedAccountingData(ds, filters);
      const { balanceSheet, tally } = await buildFinalAccountsSheets(ds, ext);
      return {
        sheets: [balanceSheet],
        fileBase: `Balance_Sheet_${ds.period.toDate}`,
        title: `Balance Sheet as on ${ds.period.toDate}`,
        tallyStatement: tally.balanceSheet,
      };
    }
  }
}

const NON_SUMMABLE_NUMERIC_KEYS = new Set([
  'GST_Rate_Pct',
  'CGST_Rate',
  'SGST_Rate',
  'IGST_Rate',
  'MRP',
  'Rate_Per_Pc',
  'Wholesale_Rate',
  'Due_Days',
  'Days_Inactive',
  'Gross_Margin_Pct',
  'Margin_Pct',
  'Pcs_Per_Pack',
  'Running_Balance',
]);

const FILTERABLE_COLUMN_KEYS = new Set([
  'Account_Name',
  'Party_Name',
  'Supplier_Name',
  'Customer_Name',
  'Vendor_Name',
  'Group',
  'Voucher_Type',
  'Payment_Mode',
  'Mode',
  'Mode_Or_Tax',
  'Bank_Account',
  'Cash_Bank_Ledger',
  'GST_Rate_Pct',
  'Supply_Type',
  'Customer_Type',
  'City',
  'State',
  'Party_State',
  'Supplier_State',
  'Status',
  'Category',
  'Company',
  'Brand',
]);

const SUGGESTION_KEYS: Array<{ key: string; sublabel: string }> = [
  { key: 'Account_Name', sublabel: 'Account' },
  { key: 'Party_Name', sublabel: 'Party' },
  { key: 'Supplier_Name', sublabel: 'Supplier' },
  { key: 'Vendor_Name', sublabel: 'Vendor' },
  { key: 'Voucher_No', sublabel: 'Voucher' },
  { key: 'Bill_No', sublabel: 'Invoice' },
  { key: 'Invoice_No', sublabel: 'Invoice' },
  { key: 'Receipt_No', sublabel: 'Receipt' },
  { key: 'Credit_Note_No', sublabel: 'Credit Note' },
  { key: 'Debit_Note_No', sublabel: 'Debit Note' },
  { key: 'Product_Name', sublabel: 'Product' },
  { key: 'HSN_Code', sublabel: 'HSN' },
  { key: 'Bank_Account', sublabel: 'Bank' },
];

export interface SearchSuggestionItem {
  value: string;
  label: string;
  sublabel?: string;
}

function isLedgerBalanceRow(row: Record<string, string | number>): boolean {
  const vt = String(row.Voucher_Type ?? '').trim().toLowerCase();
  return vt === 'opening balance' || vt === 'closing balance';
}

function recomputeTotalsRowForFiltered(
  sheet: TableSheetSpec,
  filteredRows: Array<Record<string, string | number>>
): Record<string, string | number> | undefined {
  if (!sheet.totalsRow && filteredRows.length === 0) return undefined;
  if (!sheet.totalsRow) return undefined;

  const hasBalanceMarkers = filteredRows.some(isLedgerBalanceRow);
  const summableRows = hasBalanceMarkers
    ? filteredRows.filter((r) => !isLedgerBalanceRow(r))
    : filteredRows;

  const next: Record<string, string | number> = {};
  const firstTextKey = sheet.columns.find((c) => c.kind === 'text')?.key;

  for (const col of sheet.columns) {
    if (col.key === 'Running_Balance') {
      const last = filteredRows[filteredRows.length - 1];
      next[col.key] = last ? (last[col.key] ?? '') : '';
      continue;
    }

    if (
      (col.kind === 'currency' || col.kind === 'int') &&
      !NON_SUMMABLE_NUMERIC_KEYS.has(col.key) &&
      sheet.totalsRow[col.key] !== undefined
    ) {
      let sumP = 0;
      for (const r of summableRows) {
        const val = r[col.key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          sumP += col.kind === 'currency' ? Math.round(val * 100) : Math.round(val);
        } else if (typeof val === 'string' && val.trim() !== '') {
          const parsed = Number(val.replace(/,/g, ''));
          if (Number.isFinite(parsed)) {
            sumP += col.kind === 'currency' ? Math.round(parsed * 100) : Math.round(parsed);
          }
        }
      }
      next[col.key] = col.kind === 'currency' ? r2(sumP / 100) : sumP;
    } else if (col.key === firstTextKey) {
      next[col.key] = sheet.totalsRow[col.key] ?? 'GRAND TOTAL';
    } else if (typeof sheet.totalsRow[col.key] === 'string' && sheet.totalsRow[col.key] !== '') {
      // Preserve explicit static label cells like "GRAND TOTAL" on Account_Name
      const origLabel = String(sheet.totalsRow[col.key]);
      if (origLabel.toUpperCase().includes('TOTAL') || origLabel.toUpperCase().includes('SUMMARY')) {
        next[col.key] = origLabel;
      } else {
        next[col.key] = '';
      }
    }
  }

  return next;
}

function applySheetFiltersAndRecomputeTotals(
  sheet: TableSheetSpec,
  filters: AccountingFilterInput
): {
  sheet: TableSheetSpec;
  filterOptions: Record<string, string[]>;
  searchSuggestions: SearchSuggestionItem[];
  wasFiltered: boolean;
} {
  // 1. Collect distinct filter options & autocomplete suggestions from UNFILTERED period rows
  const filterOptions: Record<string, string[]> = {};
  for (const col of sheet.columns) {
    if (!FILTERABLE_COLUMN_KEYS.has(col.key)) continue;
    const set = new Set<string>();
    for (const r of sheet.rows) {
      const raw = r[col.key];
      if (raw === undefined || raw === null) continue;
      const str = String(raw).trim();
      if (!str || str === '-' || str === '—') continue;
      // Skip Opening/Closing balance rows inside Voucher_Type dropdown only if user wants clean choices? Keep them available!
      set.add(str);
    }
    if (set.size > 0 && set.size <= 300) {
      filterOptions[col.key] = [...set].sort((a, b) => a.localeCompare(b));
    }
  }

  const seenSugg = new Set<string>();
  const searchSuggestions: SearchSuggestionItem[] = [];
  for (const cfg of SUGGESTION_KEYS) {
    if (!sheet.columns.some((c) => c.key === cfg.key)) continue;
    for (const r of sheet.rows) {
      const raw = r[cfg.key];
      if (raw === undefined || raw === null) continue;
      const str = String(raw).trim();
      if (!str || str === '-' || str === '—') continue;
      const k = str.toLowerCase();
      if (seenSugg.has(k)) continue;
      seenSugg.add(k);
      const dynamicSub =
        cfg.key === 'Account_Name' && r.Group
          ? String(r.Group)
          : cfg.sublabel;
      searchSuggestions.push({ value: str, label: str, sublabel: dynamicSub });
      if (searchSuggestions.length >= 250) break;
    }
    if (searchSuggestions.length >= 250) break;
  }

  // 2. Apply active filters
  const rawQuery = (filters.q || filters.search || '').trim().toLowerCase();
  const acctFilter = (filters.accountName || '').trim().toLowerCase();
  const colFilters = filters.columnFilters ?? {};
  const hasColFilters = Object.keys(colFilters).length > 0;
  const wasFiltered = Boolean(rawQuery || acctFilter || hasColFilters);

  if (!wasFiltered) {
    return { sheet, filterOptions, searchSuggestions, wasFiltered: false };
  }

  const filteredRows = sheet.rows.filter((row) => {
    if (acctFilter) {
      const candidates = [
        row.Account_Name,
        row.Party_Name,
        row.Supplier_Name,
        row.Customer_Name,
        row.Vendor_Name,
      ]
        .filter((v) => v !== undefined && v !== null)
        .map((v) => String(v).trim().toLowerCase());
      if (!candidates.some((c) => c === acctFilter)) return false;
    }

    for (const [colKey, wanted] of Object.entries(colFilters)) {
      const w = wanted.trim().toLowerCase();
      if (!w) continue;
      const val = String(row[colKey] ?? '').trim().toLowerCase();
      if (val !== w) return false;
    }

    if (rawQuery) {
      const matched = Object.values(row).some((val) =>
        String(val ?? '').toLowerCase().includes(rawQuery)
      );
      if (!matched) return false;
    }

    return true;
  });

  return {
    sheet: {
      ...sheet,
      rows: filteredRows,
      totalsRow: recomputeTotalsRowForFiltered(sheet, filteredRows),
    },
    filterOptions,
    searchSuggestions,
    wasFiltered: true,
  };
}

export async function previewAccountingReport(
  tenantId: string,
  reportKey: AccountingReportKey,
  filters: AccountingFilterInput
) {
  const ds = await loadAccountingDataset(tenantId, filters);
  const { sheets, title, tallyStatement } = await resolveSheetsForReport(reportKey, ds, filters);
  const rawSheet = sheets[0];
  const {
    sheet,
    filterOptions,
    searchSuggestions,
    wasFiltered,
  } = tallyStatement
    ? { sheet: rawSheet, filterOptions: {}, searchSuggestions: [], wasFiltered: false }
    : applySheetFiltersAndRecomputeTotals(rawSheet, filters);

  const totalRows = sheet.rows.length;
  const start = (filters.page - 1) * filters.pageSize;
  const pagedRows = sheet.rows.slice(start, start + filters.pageSize);

  return {
    reportKey,
    title,
    period: { fromDate: ds.period.fromDate, toDate: ds.period.toDate, label: ds.period.label },
    sheetName: sheet.sheetName,
    allSheets: sheets.map((s) => ({ sheetName: s.sheetName, rowCount: s.rows.length })),
    columns: sheet.columns,
    rows: pagedRows,
    totalsRow: sheet.totalsRow ?? null,
    filterOptions,
    searchSuggestions,
    wasFiltered,
    tallyStatement: tallyStatement ?? null,
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalRows,
      totalPages: Math.max(1, Math.ceil(totalRows / filters.pageSize)),
    },
  };
}

export async function exportAccountingReportBuffer(
  tenantId: string,
  reportKey: AccountingReportKey,
  filters: AccountingFilterInput
): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  const ds = await loadAccountingDataset(tenantId, filters);
  const { sheets, fileBase, title, tallyStatement } = await resolveSheetsForReport(reportKey, ds, filters);

  const processedSheets = tallyStatement
    ? sheets
    : sheets.map((s, idx) => (idx === 0 ? applySheetFiltersAndRecomputeTotals(s, filters).sheet : s));

  if (filters.format === 'pdf') {
    if (tallyStatement) {
      const buffer = await renderTallyStatementPdf(tallyStatement);
      return {
        buffer,
        filename: `${fileBase}.pdf`,
        contentType: 'application/pdf',
      };
    }
    const pdfTarget =
      reportKey === 'gstr1-summary'
        ? processedSheets[processedSheets.length - 1]
        : processedSheets[0];
    const buffer = await renderPdfFromSheet(
      ds.seller.firmName,
      title,
      `Period: ${ds.period.fromDate} to ${ds.period.toDate} (${ds.preset})`,
      pdfTarget
    );
    return {
      buffer,
      filename: `${fileBase}.pdf`,
      contentType: 'application/pdf',
    };
  }

  if (tallyStatement) {
    const buffer = await buildTallyWorkbookBuffer([tallyStatement], ds.seller.firmName);
    return {
      buffer,
      filename: `${fileBase}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  const buffer = await workbookBuffer(processedSheets, ds.seller.firmName);
  return {
    buffer,
    filename: `${fileBase}.xlsx`,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

function buildAccountingGuideText(ds: LoadedAccountingDataset, preset: SoftwarePreset): string {
  return [
    `${ds.seller.firmName} — Accounting & GST Export Pack`,
    `Period (IST): ${ds.period.fromDate} to ${ds.period.toDate}`,
    `Software Preset: ${preset}`,
    `Seller GSTIN: ${ds.seller.gstin} (${formatPlaceOfSupply(ds.seller.state)})`,
    '',
    'FILES INCLUDED IN THIS ZIP:',
    `1. Party_Master_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    `2. Sales_Vouchers_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    `3. Credit_Notes_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    `4. Receipt_Vouchers_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    `5. Party_Ledger_Reconciliation_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    `6. Closing_Stock_Valuation_${ds.period.toDate}.xlsx`,
    `7. GSTR1_GSTR3B_Pack_${ds.period.fromDate}_to_${ds.period.toDate}.xlsx`,
    '',
    'RECOMMENDED IMPORT SEQUENCE (MIRACLE / TALLYPRIME / BUSY / ZOHO):',
    'Step 1: Import Party_Master first so all customer ledgers exist under Sundry Debtors.',
    'Step 2: Ensure GST Sales ledgers exist (configured templates: ' +
    `${ds.config.salesLedgerLocalTemplate}, ${ds.config.salesLedgerIgstTemplate}, ${ds.config.salesReturnLedger}, ${ds.config.chargesLedger}, ${ds.config.roundOffLedger}).`,
    'Step 3: Import Sales_Vouchers, then Credit_Notes, then Receipt_Vouchers.',
    'Step 4: Cross-check closing party balances against Party_Ledger_Reconciliation -> All_Parties_Summary.',
    'Step 5: Use GSTR1_GSTR3B_Pack sheets (b2b, b2cs, cdnr, cdnur, hsn_b2b, hsn_b2c, docs, gstr3b_summary) for GST Portal filing & CA verification.',
    'Step 6: At 31-March year-end, attach Closing_Stock_Valuation for Trading Account & Balance Sheet.',
    '',
    `Validation Warnings in Period: ${ds.warnings.length}`,
    ...ds.warnings.map((w, i) => `  ${i + 1}. [${w.code}] ${w.message}`),
  ].join('\r\n');
}

export async function exportCompleteAccountingZip(
  tenantId: string,
  filters: AccountingFilterInput
): Promise<{ buffer: Buffer; filename: string }> {
  const ds = await loadAccountingDataset(tenantId, filters);
  const periodSlug = `${ds.period.fromDate}_to_${ds.period.toDate}`;

  const ext = await loadExtendedAccountingData(ds, filters);
  const [
    partyMasterSheet,
    reconciliationSheets,
    closingStockSheet,
    outstandingRec,
    outstandingPay,
    stockLedger,
    finalAccounts,
  ] = await Promise.all([
    buildPartyMasterSheet(ds, filters),
    buildReconciliationSheets(ds, filters),
    buildClosingStockSheet(ds),
    buildOutstandingReceivableSheet(ds, ext, filters),
    buildOutstandingPayableSheet(ds, filters),
    buildStockLedgerSheet(ds, ext),
    buildFinalAccountsSheets(ds, ext),
  ]);

  const files: Array<{ name: string; sheets: TableSheetSpec[] }> = [
    { name: `Sales_Vouchers_${periodSlug}.xlsx`, sheets: [buildSalesVoucherSheet(ds, filters.mode)] },
    { name: `Purchase_Register_${periodSlug}.xlsx`, sheets: [buildPurchaseRegisterSheet(ds, ext, 'bill_wise')] },
    { name: `Credit_Notes_${periodSlug}.xlsx`, sheets: [buildCreditNotesSheet(ds)] },
    { name: `Debit_Notes_${periodSlug}.xlsx`, sheets: [buildDebitNotesSheet(ds, ext)] },
    { name: `Receipt_Vouchers_${periodSlug}.xlsx`, sheets: [buildReceiptVouchersSheet(ds)] },
    { name: `Supplier_Payments_${periodSlug}.xlsx`, sheets: [buildSupplierPaymentsSheet(ds, ext)] },
    { name: `Expense_Register_${periodSlug}.xlsx`, sheets: [buildExpenseRegisterSheet(ds, ext)] },
    { name: `Party_Master_${periodSlug}.xlsx`, sheets: [partyMasterSheet] },
    { name: `Party_Wise_Ledger_${periodSlug}.xlsx`, sheets: [buildPartyLedgerSheet(ds, ext, filters)] },
    { name: `Day_Cash_Bank_Books_${periodSlug}.xlsx`, sheets: [buildDayBookSheet(ds, ext, filters), buildCashOrBankBookSheet(ds, ext, 'CASH'), buildCashOrBankBookSheet(ds, ext, 'BANK')] },
    { name: `Party_Ledger_Reconciliation_${periodSlug}.xlsx`, sheets: reconciliationSheets },
    { name: `Outstanding_Receivable_Payable_${ds.period.toDate}.xlsx`, sheets: [outstandingRec, outstandingPay] },
    { name: `Closing_Stock_Valuation_${ds.period.toDate}.xlsx`, sheets: [closingStockSheet, stockLedger.spec] },
    { name: `GSTR1_GSTR3B_Pack_${periodSlug}.xlsx`, sheets: [...buildGstr1Sheets(ds), buildPurchaseItcSheet(ds, ext), buildGstr3bNetSheet(ds, ext).spec] },
    { name: `Final_Accounts_${periodSlug}.xlsx`, sheets: [finalAccounts.trialBalance, finalAccounts.tradingPl, finalAccounts.balanceSheet] },
  ];

  const finalAccountsFileName = `Final_Accounts_${periodSlug}.xlsx`;
  const buffers = await Promise.all(
    files.map((f) =>
      f.name === finalAccountsFileName
        ? buildTallyWorkbookBuffer(
            [
              finalAccounts.tally.trialBalance,
              finalAccounts.tally.tradingPl,
              finalAccounts.tally.balanceSheet,
            ],
            ds.seller.firmName
          )
        : workbookBuffer(f.sheets, ds.seller.firmName)
    )
  );
  const readmeText = buildAccountingGuideText(ds, ds.preset);

  const zipBuffer = await new Promise<Buffer>((resolve, reject) => {
    const createZip = archiver as unknown as (
      format: string,
      options?: archiver.ArchiverOptions
    ) => archiver.Archiver;
    const archive = createZip('zip', { zlib: { level: 9 } });
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    archive.on('error', reject);

    archive.pipe(stream);
    files.forEach((f, idx) => {
      archive.append(buffers[idx], { name: f.name });
    });
    archive.append(readmeText, { name: 'README_Accounting_Guide.txt' });
    void archive.finalize();
  });

  const safeFirm =
    ds.seller.firmName.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Wholesale_Shop';

  return {
    buffer: zipBuffer,
    filename: `${safeFirm}_Accounting_Pack_${periodSlug}_${ds.preset}.zip`,
  };
}
