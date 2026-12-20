import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireProfileCompleted, requireTenant } from '../middleware/auth';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationsSeenByContext,
} from '../services/notificationService';

const markSeenSchema = z.object({
  order_id: z.string().trim().min(1).optional(),
  order_ids: z.array(z.string().trim().min(1)).max(100).optional(),
  types: z.array(z.string().trim().min(1)).max(20).optional(),
});

export const notificationRouter = Router();

notificationRouter.use(requireAuth, requireTenant, requireProfileCompleted);

notificationRouter.get('/', async (req, res, next) => {
  try {
    const result = await listUserNotifications(req.tenantId!, req.authUser!.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

notificationRouter.patch('/:id/read', async (req, res, next) => {
  try {
    const result = await markNotificationRead(req.tenantId!, req.authUser!.id, String(req.params.id));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

notificationRouter.post('/read-all', async (req, res, next) => {
  try {
    const result = await markAllNotificationsRead(req.tenantId!, req.authUser!.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

notificationRouter.post('/seen', async (req, res, next) => {
  try {
    const parsed = markSeenSchema.parse(req.body ?? {});
    const result = await markNotificationsSeenByContext(req.tenantId!, req.authUser!.id, {
      orderId: parsed.order_id,
      orderIds: parsed.order_ids,
      types: parsed.types,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});
