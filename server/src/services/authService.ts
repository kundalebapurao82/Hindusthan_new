import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateAuthUserCache } from '../middleware/auth';
import { HttpError } from '../utils/httpError';
import { signAuthToken } from '../utils/jwt';
import {
  adminSelfProfileSchema,
  normalizeIndianMobile,
  workerProfileSchema,
} from '../validators/authSchemas';
import { getSmsAdapter } from './sms/smsAdapter';

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function maskMobile(mobile: string): string {
  if (mobile.length < 4) return '****';
  return `${'*'.repeat(Math.max(0, mobile.length - 4))}${mobile.slice(-4)}`;
}

export async function loginUser(usernameInput: string, passwordInput: string) {
  const username = usernameInput.trim();
  const user = await prisma.user.findUnique({
    where: { username },
    include: {
      worker_profile: true,
    },
  });

  if (!user) {
    throw new HttpError(401, 'Invalid username or password');
  }
  if (!user.is_active) {
    throw new HttpError(403, 'Account is deactivated. Contact Shop Admin.');
  }
  if (user.role !== Role.SUPER_ADMIN && user.role !== Role.ADMIN && user.role !== Role.WORKER) {
    throw new HttpError(403, 'Only Wholesaler Admin and Worker accounts can sign in');
  }

  const passwordValid = await bcrypt.compare(passwordInput, user.password_hash);
  if (!passwordValid) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const token = signAuthToken({
    sub: user.id,
    role: user.role,
    tv: user.token_version,
  });

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      mobile: user.mobile,
      profile_completed: user.profile_completed,
      worker_profile: user.worker_profile,
    },
  };
}

export async function getCurrentUserProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      role: true,
      mobile: true,
      profile_completed: true,
      is_active: true,
      worker_profile: true,
    },
  });
  if (!user || !user.is_active) {
    throw new HttpError(401, 'Session invalid');
  }
  return user;
}

export async function getEditableProfile(userId: string) {
  const user = await getCurrentUserProfile(userId);

  return {
    user,
    profile: {
      id: user.id,
      username: user.username,
      role: user.role,
      name: user.worker_profile?.full_name ?? (user.role === Role.SUPER_ADMIN ? 'Super Admin' : user.role === Role.ADMIN ? 'Shop Admin' : ''),
      mobile: user.worker_profile?.mobile ?? user.mobile ?? '',
      email: user.worker_profile?.email ?? '',
      address: user.worker_profile?.address ?? '',
    },
  };
}

export async function updateOwnProfile(userId: string, role: Role, rawBody: unknown) {
  if (rawBody && typeof rawBody === 'object') {
    const obj = rawBody as Record<string, unknown>;
    if (
      'username' in obj ||
      'password' in obj ||
      'password_hash' in obj ||
      'role' in obj
    ) {
      throw new HttpError(
        400,
        'Username, password, and role cannot be modified from My Profile'
      );
    }
  }

  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, is_active: true },
  });
  if (!existing || !existing.is_active) {
    throw new HttpError(404, 'User not found');
  }

  if (role === Role.WORKER) {
    const parsed = workerProfileSchema.parse(rawBody);
    const mobileOwner = await prisma.user.findFirst({
      where: {
        mobile: parsed.mobile,
        NOT: { id: userId },
      },
      select: { id: true },
    });
    if (mobileOwner) {
      throw new HttpError(409, 'This mobile number is already registered to another account');
    }

    await prisma.$transaction(async (tx) => {
      await tx.workerProfile.upsert({
        where: { user_id: userId },
        update: {
          full_name: parsed.full_name,
          mobile: parsed.mobile,
          email: parsed.email,
          address: parsed.address,
        },
        create: {
          user_id: userId,
          full_name: parsed.full_name,
          mobile: parsed.mobile,
          email: parsed.email,
          address: parsed.address,
        },
      });

      await tx.user.update({
        where: { id: userId },
        data: { mobile: parsed.mobile },
      });
    });

    invalidateAuthUserCache(userId);
    return getEditableProfile(userId);
  }

  const parsed = adminSelfProfileSchema.parse(rawBody);
  if (parsed.mobile) {
    const mobileOwner = await prisma.user.findFirst({
      where: {
        mobile: parsed.mobile,
        NOT: { id: userId },
      },
      select: { id: true },
    });
    if (mobileOwner) {
      throw new HttpError(409, 'This mobile number is already registered to another account');
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.workerProfile.upsert({
      where: { user_id: userId },
      update: {
        full_name: parsed.full_name,
        mobile: parsed.mobile ?? '',
        email: parsed.email,
        address: parsed.address,
      },
      create: {
        user_id: userId,
        full_name: parsed.full_name,
        mobile: parsed.mobile ?? '',
        email: parsed.email,
        address: parsed.address,
      },
    });

    await tx.user.update({
      where: { id: userId },
      data: {
        ...(parsed.mobile !== null ? { mobile: parsed.mobile } : {}),
      },
    });
  });

  invalidateAuthUserCache(userId);
  return getEditableProfile(userId);
}

export async function completeUserProfile(
  userId: string,
  role: Role,
  body: unknown
) {
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, profile_completed: true },
  });

  if (!existing) {
    throw new HttpError(404, 'User not found');
  }
  if (existing.profile_completed) {
    throw new HttpError(400, 'Registration profile is already completed');
  }
  if (role === Role.SUPER_ADMIN) {
    throw new HttpError(400, 'Admin accounts do not require onboarding registration');
  }

  const parsed = workerProfileSchema.parse(body);

  const mobileOwner = await prisma.user.findFirst({
    where: {
      mobile: parsed.mobile,
      NOT: { id: userId },
    },
    select: { id: true },
  });
  if (mobileOwner) {
    throw new HttpError(409, 'This mobile number is already registered to another account');
  }

  return prisma.$transaction(async (tx) => {
    const profile = await tx.workerProfile.upsert({
      where: { user_id: userId },
      update: {
        full_name: parsed.full_name,
        mobile: parsed.mobile,
        email: parsed.email,
        address: parsed.address,
      },
      create: {
        user_id: userId,
        full_name: parsed.full_name,
        mobile: parsed.mobile,
        email: parsed.email,
        address: parsed.address,
      },
    });

    const updatedUser = await tx.user.update({
      where: { id: userId },
      data: {
        mobile: parsed.mobile,
        profile_completed: true,
      },
      select: {
        id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
      },
    });

    return { ...updatedUser, worker_profile: profile };
  }).then((res) => {
    invalidateAuthUserCache(userId);
    return res;
  });
}

async function findOtpTargetUser(identifier: string) {
  const trimmed = identifier.trim();
  const normalizedMobile = normalizeIndianMobile(trimmed);

  const user = await prisma.user.findFirst({
    where: {
      OR: [
        { username: trimmed },
        ...(normalizedMobile.length === 10 ? [{ mobile: normalizedMobile }] : []),
      ],
    },
    select: {
      id: true,
      username: true,
      role: true,
      mobile: true,
      is_active: true,
      profile_completed: true,
    },
  });

  return user;
}

export async function requestPasswordOtp(identifier: string) {
  const user = await findOtpTargetUser(identifier);

  if (!user || !user.is_active) {
    throw new HttpError(404, 'No active Worker account found for this identifier');
  }
  if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
    throw new HttpError(403, 'Mobile OTP reset is available only for Worker accounts');
  }
  if (!user.profile_completed || !user.mobile) {
    throw new HttpError(
      400,
      'No mobile number is registered for this account yet. Please contact the Shop Admin.'
    );
  }

  const latestToken = await prisma.otpToken.findFirst({
    where: { user_id: user.id },
    orderBy: { created_at: 'desc' },
  });

  const now = new Date();
  if (latestToken) {
    const elapsedMs = now.getTime() - latestToken.last_sent_at.getTime();
    if (elapsedMs < OTP_RESEND_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsedMs) / 1000);
      throw new HttpError(
        429,
        `Please wait ${retryAfterSeconds}s before requesting another OTP`,
        {
          code: 'OTP_COOLDOWN',
          details: { retryAfterSeconds },
        }
      );
    }
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpHash = await bcrypt.hash(otp, 10);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await prisma.$transaction(async (tx) => {
    await tx.otpToken.updateMany({
      where: { user_id: user.id, used_at: null },
      data: { used_at: now },
    });

    await tx.otpToken.create({
      data: {
        user_id: user.id,
        otp_hash: otpHash,
        expires_at: expiresAt,
        attempts: 0,
        last_sent_at: now,
      },
    });
  });

  await getSmsAdapter().sendOtp(user.mobile, otp, user.username);

  return {
    message: '6-digit OTP sent to your registered mobile number.',
    maskedMobile: maskMobile(user.mobile),
    cooldownSeconds: 60,
    expiresInSeconds: 300,
  };
}

async function validateActiveOtp(userId: string, otpInput: string) {
  const token = await prisma.otpToken.findFirst({
    where: {
      user_id: userId,
      used_at: null,
    },
    orderBy: { created_at: 'desc' },
  });

  if (!token) {
    throw new HttpError(400, 'No active OTP found. Please request a new OTP.');
  }

  if (token.expires_at.getTime() < Date.now()) {
    throw new HttpError(400, 'OTP has expired. Please request a new OTP.');
  }

  if (token.attempts >= OTP_MAX_ATTEMPTS) {
    throw new HttpError(400, 'Maximum OTP verification attempts reached. Request a new OTP.');
  }

  const matches = await bcrypt.compare(otpInput, token.otp_hash);
  if (!matches) {
    const updated = await prisma.otpToken.update({
      where: { id: token.id },
      data: { attempts: { increment: 1 } },
      select: { attempts: true },
    });
    const remainingAttempts = Math.max(0, OTP_MAX_ATTEMPTS - updated.attempts);
    throw new HttpError(
      400,
      remainingAttempts > 0
        ? `Invalid OTP. ${remainingAttempts} attempt(s) remaining.`
        : 'Invalid OTP. Maximum attempts reached; request a new OTP.',
      { details: { remainingAttempts } }
    );
  }

  return token;
}

export async function verifyPasswordOtp(identifier: string, otp: string) {
  const user = await findOtpTargetUser(identifier);
  if (!user || !user.is_active || user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
    throw new HttpError(400, 'Invalid account or OTP');
  }

  await validateActiveOtp(user.id, otp);

  return { verified: true };
}

export async function resetPasswordWithOtp(
  identifier: string,
  otp: string,
  newPassword: string
) {
  const user = await findOtpTargetUser(identifier);
  if (!user || !user.is_active || user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
    throw new HttpError(400, 'Invalid account or OTP');
  }

  const validToken = await validateActiveOtp(user.id, otp);
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const marked = await tx.otpToken.updateMany({
      where: {
        id: validToken.id,
        used_at: null,
      },
      data: {
        used_at: now,
      },
    });

    if (marked.count !== 1) {
      throw new HttpError(400, 'OTP has already been used. Please request a new OTP.');
    }

    // Increment token_version to revoke all older active JWT sessions
    await tx.user.update({
      where: { id: user.id },
      data: {
        password_hash: passwordHash,
        token_version: { increment: 1 },
      },
    });
  });

  invalidateAuthUserCache(user.id);

  return {
    message: 'Password reset successful. Please sign in with your new password.',
  };
}
