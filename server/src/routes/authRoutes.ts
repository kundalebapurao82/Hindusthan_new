import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import {
  authenticateWithGoogle,
  completeUserProfile,
  getCurrentUserProfile,
  loginUser,
  registerShop,
  registerShopWithGoogle,
  requestPasswordOtp,
  resetPasswordWithOtp,
  verifyPasswordOtp,
} from '../services/authService';
import { clearAuthCookie, setAuthCookie } from '../utils/jwt';
import {
  loginSchema,
  otpRequestSchema,
  otpResetSchema,
  otpVerifySchema,
} from '../validators/authSchemas';
import { getRolePermissions } from '../services/permissions';

export const authRouter = Router();

const loginRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Too many login attempts. Please wait a minute.',
});

const registerRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many shop registration attempts. Please try again later.',
});

const otpRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 15,
  message: 'Too many OTP requests from this IP. Please try again later.',
});

authRouter.post('/register-shop', registerRateLimiter, async (req, res, next) => {
  try {
    const { token, user } = await registerShop(req.body);
    setAuthCookie(res, token);
    res.status(201).json({
      user: {
        ...user,
        permissions: await getRolePermissions(user.role, user.tenant_id),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', loginRateLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const { token, user } = await loginUser(parsed.username, parsed.password);
    setAuthCookie(res, token);
    res.json({
      user: {
        ...user,
        permissions: await getRolePermissions(user.role, user.tenant_id),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/google', loginRateLimiter, async (req, res, next) => {
  try {
    const result = await authenticateWithGoogle(req.body);
    if (result.status === 'LOGGED_IN') {
      setAuthCookie(res, result.token);
      res.json({
        status: 'LOGGED_IN',
        user: {
          ...result.user,
          permissions: await getRolePermissions(result.user.role, result.user.tenant_id),
        },
      });
      return;
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/google/register-shop', registerRateLimiter, async (req, res, next) => {
  try {
    const { token, user } = await registerShopWithGoogle(req.body);
    setAuthCookie(res, token);
    res.status(201).json({
      user: {
        ...user,
        permissions: await getRolePermissions(user.role, user.tenant_id),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ message: 'Logged out' });
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await getCurrentUserProfile(req.authUser!.id);
    res.json({
      user: {
        ...user,
        permissions: await getRolePermissions(user.role, user.tenant_id),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/complete-profile', requireAuth, async (req, res, next) => {
  try {
    const user = await completeUserProfile(req.authUser!.id, req.authUser!.role, req.body);
    res.json({
      user: {
        ...user,
        permissions: await getRolePermissions(user.role, user.tenant_id),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/otp/request', otpRateLimiter, async (req, res, next) => {
  try {
    const parsed = otpRequestSchema.parse(req.body);
    const result = await requestPasswordOtp(parsed.identifier);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/otp/verify', otpRateLimiter, async (req, res, next) => {
  try {
    const parsed = otpVerifySchema.parse(req.body);
    const result = await verifyPasswordOtp(parsed.identifier, parsed.otp);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/otp/reset', otpRateLimiter, async (req, res, next) => {
  try {
    const parsed = otpResetSchema.parse(req.body);
    const result = await resetPasswordWithOtp(
      parsed.identifier,
      parsed.otp,
      parsed.newPassword
    );
    clearAuthCookie(res);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
