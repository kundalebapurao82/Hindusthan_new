import { Role } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import {
  cancelCreditNote,
  createCreditNote,
  getCreditableInvoice,
  getCreditNoteDetail,
  listCreditNotes,
  searchCreditNoteParties,
  searchCreditNoteProducts,
  updateCreditNoteRemarks,
} from '../services/creditNoteService';
import { generateCreditNotePdf } from '../services/creditNotePdfService';
import { HttpError } from '../utils/httpError';

export const creditNoteRouter = Router();

creditNoteRouter.use(requireAuth, requireTenant, requireProfileCompleted);

// Staff only; viewing needs credit_notes.view (create/cancel have their own gates below).
creditNoteRouter.use(requireRole(Role.ADMIN, Role.WORKER), requirePermission('credit_notes.view'));

const q = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

creditNoteRouter.get('/', async (req, res, next) => {
  try {
    const creditNotes = await listCreditNotes(req.tenantId!, {
      q: q(req.query.q),
      dateFrom: q(req.query.dateFrom),
      dateTo: q(req.query.dateTo),
      partyId: q(req.query.partyId),
      invoiceId: q(req.query.invoiceId),
      status: q(req.query.status),
    });
    res.json({ credit_notes: creditNotes });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.get(
  '/invoice/:invoiceId/creditable',
  requirePermission('credit_notes.create'),
  async (req, res, next) => {
    try {
      res.json(await getCreditableInvoice(req.tenantId!, String(req.params.invoiceId)));
    } catch (err) {
      next(err);
    }
  }
);

// Type-ahead suggestions for the credit note form (party, then company / product / size / MRP)
creditNoteRouter.get('/lookup/parties', requirePermission('credit_notes.create'), async (req, res, next) => {
  try {
    res.json({ parties: await searchCreditNoteParties(req.tenantId!, q(req.query.q)) });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.get('/lookup/products', requirePermission('credit_notes.create'), async (req, res, next) => {
  try {
    res.json({ products: await searchCreditNoteProducts(req.tenantId!, q(req.query.q)) });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.post('/', requirePermission('credit_notes.create'), async (req, res, next) => {
  try {
    res.status(201).json(await createCreditNote(req.tenantId!, req.authUser!.id, req.body));
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.get('/:id', async (req, res, next) => {
  try {
    res.json({ credit_note: await getCreditNoteDetail(req.tenantId!, String(req.params.id)) });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.patch('/:id', requirePermission('credit_notes.create'), async (req, res, next) => {
  try {
    res.json({
      credit_note: await updateCreditNoteRemarks(
        req.tenantId!,
        String(req.params.id),
        req.authUser!.id,
        req.body
      ),
    });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.post('/:id/cancel', requirePermission('credit_notes.cancel'), async (req, res, next) => {
  try {
    res.json({
      credit_note: await cancelCreditNote(
        req.tenantId!,
        String(req.params.id),
        req.authUser!.id,
        req.body
      ),
    });
  } catch (err) {
    next(err);
  }
});

creditNoteRouter.get('/:id/pdf', async (req, res, next) => {
  try {
    const note = await getCreditNoteDetail(req.tenantId!, String(req.params.id));
    if (!note.snapshot) throw new HttpError(404, 'Credit note document not found');
    const pdf = await generateCreditNotePdf(note.snapshot, { status: note.status });
    const safe = `CreditNote-${note.credit_note_no.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`
    );
    res.setHeader('Content-Length', String(pdf.length));
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});
