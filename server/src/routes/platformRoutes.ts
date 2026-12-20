import { Router } from 'express';
import { requireAuth, requirePlatformSuperAdmin } from '../middleware/auth';
import { listPlatformTenants, updatePlatformTenantStatus } from '../services/platformService';

export const platformRouter = Router();

platformRouter.use(requireAuth, requirePlatformSuperAdmin);

platformRouter.get('/tenants', async (_req, res, next) => {
  try {
    res.json({ tenants: await listPlatformTenants() });
  } catch (err) {
    next(err);
  }
});

platformRouter.patch('/tenants/:id/status', async (req, res, next) => {
  try {
    const tenant = await updatePlatformTenantStatus(String(req.params.id), req.body);
    res.json({ tenant });
  } catch (err) {
    next(err);
  }
});
