import { Role } from '@prisma/client';
import { Router } from 'express';
import multer from 'multer';
import {
  requireAuth,
  requirePermission,
  requireProfileCompleted,
  requireRole,
  requireTenant,
} from '../middleware/auth';
import { parseFactoryPurchaseFile } from '../services/purchaseParserService';
import {
  cancelDebitNote,
  cancelPurchaseBill,
  createDebitNote,
  createExpense,
  createPurchaseBill,
  createSupplierRecord,
  deleteExpense,
  deleteSupplierPayment,
  deleteSupplierRecord,
  exportSupplierPaymentsExcel,
  getPurchaseDetail,
  listDebitNotes,
  listExpenses,
  listFactoryPayableSummaries,
  listPurchases,
  listSupplierPayments,
  listSuppliers,
  listVariantOptionsForPurchase,
  recordSupplierPayment,
  updateSupplierRecord,
} from '../services/purchaseService';
import { HttpError } from '../utils/httpError';

const billMemoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const qStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

// ---------- Purchases Router (/api/purchases) ----------
export const purchaseRouter = Router();
purchaseRouter.use(requireAuth, requireTenant, requireProfileCompleted);

purchaseRouter.get('/', requirePermission('purchases.view', 'purchases.manage'), async (req, res, next) => {
  try {
    const purchases = await listPurchases(req.tenantId!, {
      q: qStr(req.query.q),
      supplierId: qStr(req.query.supplierId),
      status: qStr(req.query.status),
      from: qStr(req.query.from),
      to: qStr(req.query.to),
    });
    res.json({ purchases });
  } catch (err) {
    next(err);
  }
});

purchaseRouter.get('/variants', requirePermission('purchases.view', 'purchases.manage'), async (req, res, next) => {
  try {
    const variants = await listVariantOptionsForPurchase(req.tenantId!, qStr(req.query.q));
    res.json({ variants });
  } catch (err) {
    next(err);
  }
});

// Dedicated Factory Purchase Payments endpoints (must be registered BEFORE /:id)
purchaseRouter.get(
  '/payments/summaries',
  requirePermission('purchases.view', 'purchases.manage'),
  async (req, res, next) => {
    try {
      const rawStatus = qStr(req.query.status)?.toUpperCase();
      const status =
        rawStatus === 'DUE' || rawStatus === 'SETTLED' || rawStatus === 'ADVANCE'
          ? rawStatus
          : 'ALL';
      res.json(
        await listFactoryPayableSummaries(req.tenantId!, {
          q: qStr(req.query.q),
          status,
        })
      );
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.get(
  '/payments/export.xlsx',
  requirePermission('purchases.view', 'purchases.manage'),
  async (req, res, next) => {
    try {
      const { buffer, filename } = await exportSupplierPaymentsExcel(req.tenantId!, {
        supplierId: qStr(req.query.supplierId),
        purchaseInvoiceId: qStr(req.query.purchaseInvoiceId),
        invoiceNo: qStr(req.query.invoiceNo),
        bankAccountId: qStr(req.query.bankAccountId),
        mode: qStr(req.query.mode),
        from: qStr(req.query.from),
        to: qStr(req.query.to),
        q: qStr(req.query.q),
      });
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.end(buffer);
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.get(
  '/payments',
  requirePermission('purchases.view', 'purchases.manage'),
  async (req, res, next) => {
    try {
      const payments = await listSupplierPayments(req.tenantId!, {
        supplierId: qStr(req.query.supplierId),
        purchaseInvoiceId: qStr(req.query.purchaseInvoiceId),
        invoiceNo: qStr(req.query.invoiceNo),
        bankAccountId: qStr(req.query.bankAccountId),
        mode: qStr(req.query.mode),
        from: qStr(req.query.from),
        to: qStr(req.query.to),
        q: qStr(req.query.q),
      });
      res.json({ payments });
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.post(
  '/payments',
  requirePermission('purchases.manage', 'suppliers.manage'),
  async (req, res, next) => {
    try {
      const payment = await recordSupplierPayment(req.tenantId!, req.authUser!.id, req.body);
      res.status(201).json({ payment });
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.delete(
  '/payments/:id',
  requireRole(Role.ADMIN),
  async (req, res, next) => {
    try {
      res.json(
        await deleteSupplierPayment(req.tenantId!, String(req.params.id), req.authUser!.id)
      );
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.post(
  '/parse-file',
  requirePermission('purchases.manage'),
  billMemoryUpload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Select a .pt, .prn, .txt, .pdf, image, .xlsx, or .csv bill file');
      }
      const parsed = await parseFactoryPurchaseFile(req.tenantId!, {
        buffer: req.file.buffer,
        originalname: req.file.originalname,
        mimetype: req.file.mimetype,
      });
      res.json({ parsed });
    } catch (err) {
      next(err);
    }
  }
);

purchaseRouter.get('/:id', requirePermission('purchases.view', 'purchases.manage'), async (req, res, next) => {
  try {
    const purchase = await getPurchaseDetail(req.tenantId!, String(req.params.id));
    res.json({ purchase });
  } catch (err) {
    next(err);
  }
});

purchaseRouter.post('/', requirePermission('purchases.manage'), async (req, res, next) => {
  try {
    const purchase = await createPurchaseBill(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json({ purchase });
  } catch (err) {
    next(err);
  }
});

purchaseRouter.post('/:id/cancel', requirePermission('purchases.manage'), async (req, res, next) => {
  try {
    const purchase = await cancelPurchaseBill(req.tenantId!, String(req.params.id), req.authUser!.id);
    res.json({ purchase });
  } catch (err) {
    next(err);
  }
});

purchaseRouter.post('/:id/payments', requirePermission('purchases.manage'), async (req, res, next) => {
  try {
    const payment = await recordSupplierPayment(req.tenantId!, req.authUser!.id, {
      ...req.body,
      purchase_invoice_id: String(req.params.id),
    });
    res.status(201).json({ payment });
  } catch (err) {
    next(err);
  }
});

// ---------- Suppliers Router (/api/suppliers) ----------
export const supplierRouter = Router();
supplierRouter.use(requireAuth, requireTenant, requireProfileCompleted);

supplierRouter.get('/', requirePermission('suppliers.manage', 'purchases.view', 'purchases.manage'), async (req, res, next) => {
  try {
    const suppliers = await listSuppliers(req.tenantId!, {
      includeInactive: req.query.includeInactive === 'true',
      search: qStr(req.query.search),
    });
    res.json({ suppliers });
  } catch (err) {
    next(err);
  }
});

supplierRouter.post('/', requirePermission('suppliers.manage', 'purchases.manage'), async (req, res, next) => {
  try {
    const supplier = await createSupplierRecord(req.tenantId!, req.body, req.authUser!.id);
    res.status(201).json({ supplier });
  } catch (err) {
    next(err);
  }
});

supplierRouter.patch('/:id', requirePermission('suppliers.manage'), async (req, res, next) => {
  try {
    const supplier = await updateSupplierRecord(
      req.tenantId!,
      String(req.params.id),
      req.body,
      req.authUser!.id
    );
    res.json({ supplier });
  } catch (err) {
    next(err);
  }
});

supplierRouter.delete('/:id', requirePermission('suppliers.manage'), async (req, res, next) => {
  try {
    const result = await deleteSupplierRecord(req.tenantId!, String(req.params.id), req.authUser!.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

supplierRouter.post('/:id/payments', requirePermission('purchases.manage', 'suppliers.manage'), async (req, res, next) => {
  try {
    const payment = await recordSupplierPayment(req.tenantId!, req.authUser!.id, {
      ...req.body,
      supplier_id: String(req.params.id),
    });
    res.status(201).json({ payment });
  } catch (err) {
    next(err);
  }
});

// ---------- Debit Notes Router (/api/debit-notes) ----------
export const debitNoteRouter = Router();
debitNoteRouter.use(requireAuth, requireTenant, requireProfileCompleted);

debitNoteRouter.get('/', requirePermission('debit_notes.manage', 'purchases.view', 'purchases.manage'), async (req, res, next) => {
  try {
    const debit_notes = await listDebitNotes(req.tenantId!, {
      q: qStr(req.query.q),
      supplierId: qStr(req.query.supplierId),
      status: qStr(req.query.status),
      dateFrom: qStr(req.query.dateFrom),
      dateTo: qStr(req.query.dateTo),
    });
    res.json({ debit_notes });
  } catch (err) {
    next(err);
  }
});

debitNoteRouter.post('/', requirePermission('debit_notes.manage', 'purchases.manage'), async (req, res, next) => {
  try {
    const debit_note = await createDebitNote(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json({ debit_note });
  } catch (err) {
    next(err);
  }
});

debitNoteRouter.post('/:id/cancel', requirePermission('debit_notes.manage'), async (req, res, next) => {
  try {
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Cancelled';
    const result = await cancelDebitNote(req.tenantId!, String(req.params.id), req.authUser!.id, reason);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ---------- Expenses Router (/api/expenses) ----------
export const expenseRouter = Router();
expenseRouter.use(requireAuth, requireTenant, requireProfileCompleted);

expenseRouter.get('/', requirePermission('expenses.manage', 'purchases.view', 'accounting.export'), async (req, res, next) => {
  try {
    const expenses = await listExpenses(req.tenantId!, {
      category: qStr(req.query.category),
      from: qStr(req.query.from),
      to: qStr(req.query.to),
      q: qStr(req.query.q),
    });
    res.json({ expenses });
  } catch (err) {
    next(err);
  }
});

expenseRouter.post('/', requirePermission('expenses.manage'), async (req, res, next) => {
  try {
    const expense = await createExpense(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json({ expense });
  } catch (err) {
    next(err);
  }
});

expenseRouter.delete('/:id', requirePermission('expenses.manage'), async (req, res, next) => {
  try {
    const result = await deleteExpense(req.tenantId!, String(req.params.id), req.authUser!.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
