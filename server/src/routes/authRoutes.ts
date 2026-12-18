import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import {
  completeUserProfile,
  getCurrentUserProfile,
  loginUser,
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

const otpRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 15,
  message: 'Too many OTP requests from this IP. Please try again later.',
});

authRouter.post('/login', loginRateLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const { token, user } = await loginUser(parsed.username, parsed.password);
    setAuthCookie(res, token);
    res.json({ user: { ...user, permissions: await getRolePermissions(user.role) } });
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
    // Effective permissions drive the UI; the server re-checks every request independently
    res.json({ user: { ...user, permissions: await getRolePermissions(user.role) } });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/complete-profile', requireAuth, async (req, res, next) => {
  try {
    const user = await completeUserProfile(req.authUser!.id, req.authUser!.role, req.body);
    res.json({ user });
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
