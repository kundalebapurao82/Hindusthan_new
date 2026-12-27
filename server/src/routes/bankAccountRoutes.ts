import { Role } from '@prisma/client';
import { Router } from 'express';
import {
  requireAuth,
  requireProfileCompleted,
  requireRole,
  requireTenant,
} from '../middleware/auth';
import {
  createBankAccount,
  deleteOrDeactivateBankAccount,
  listBankAccounts,
  updateBankAccount,
} from '../services/bankAccountService';

export const bankAccountRouter = Router();

bankAccountRouter.use(
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

bankAccountRouter.get('/', async (req, res, next) => {
  try {
    const accounts = await listBankAccounts(req.tenantId!, {
      includeBalances: req.query.includeBalances === 'true',
      includeInactive: req.query.includeInactive === 'true',
    });
    res.json({ bank_accounts: accounts });
  } catch (err) {
    next(err);
  }
});

bankAccountRouter.post('/', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    const account = await createBankAccount(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json({ bank_account: account });
  } catch (err) {
    next(err);
  }
});

bankAccountRouter.patch('/:id', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    const account = await updateBankAccount(
      req.tenantId!,
      String(req.params.id),
      req.authUser!.id,
      req.body
    );
    res.json({ bank_account: account });
  } catch (err) {
    next(err);
  }
});

bankAccountRouter.delete('/:id', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    const result = await deleteOrDeactivateBankAccount(
      req.tenantId!,
      String(req.params.id),
      req.authUser!.id
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});
