import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import { AuthProvider, Prisma, Role, TenantStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { invalidateAuthUserCache } from '../middleware/auth';
import { DEFAULT_ACCOUNTING_CONFIG } from '../validators/accountingSchemas';
import { HttpError } from '../utils/httpError';
import { signAuthToken } from '../utils/jwt';
import {
  adminSelfProfileSchema,
  googleAuthSchema,
  googleRegisterShopSchema,
  normalizeIndianMobile,
  registerShopSchema,
  workerProfileSchema,
} from '../validators/authSchemas';
import { seedTenantDefaultPermissions } from './permissions';
import { getSmsAdapter } from './sms/smsAdapter';

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function maskMobile(mobile: string): string {
  if (mobile.length < 4) return '****';
  return `${'*'.repeat(Math.max(0, mobile.length - 4))}${mobile.slice(-4)}`;
}

function currentIndianFyString(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  return `${String(startYear).slice(-2)}-${String(startYear + 1).slice(-2)}`;
}

function slugifyShopName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return base || 'shop';
}

export async function registerShop(rawBody: unknown) {
  const parsed = registerShopSchema.parse(rawBody);
  const passwordHash = await bcrypt.hash(parsed.password, 12);
  const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const fy = currentIndianFyString();

  const existingUser = await prisma.user.findUnique({
    where: { username: parsed.username },
    select: { id: true },
  });
  if (existingUser) {
    throw new HttpError(409, 'Username is already taken. Please choose another.');
  }

  const slug = `${slugifyShopName(parsed.shopName)}-${crypto.randomBytes(3).toString('hex')}`;

  const created = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        slug,
        shop_name: parsed.shopName,
        owner_name: parsed.ownerName,
        owner_mobile: parsed.mobile,
        plan: 'FREE_TRIAL',
        status: TenantStatus.TRIAL,
        trial_ends_at: trialEndsAt,
      },
    });

    const shopSettings = await tx.shopSettings.create({
      data: {
        tenant_id: tenant.id,
        firm_name: parsed.shopName,
        address: parsed.address,
        state: parsed.state,
        gstin: parsed.gstin ?? '',
        mobile: parsed.mobile,
        invoice_seq: 0,
        invoice_fy: fy,
        terms_of_payment: 'Immediate / UPI',
        accounting_config_json: DEFAULT_ACCOUNTING_CONFIG as unknown as Prisma.InputJsonValue,
      },
      select: {
        id: true,
        firm_name: true,
        logo_url: true,
        address: true,
        state: true,
        gstin: true,
        mobile: true,
        email: true,
      },
    });

    await seedTenantDefaultPermissions(tx, tenant.id);

    const user = await tx.user.create({
      data: {
        tenant_id: tenant.id,
        username: parsed.username,
        password_hash: passwordHash,
        role: Role.ADMIN,
        mobile: parsed.mobile,
        profile_completed: true,
        is_active: true,
      },
    });

    const workerProfile = await tx.workerProfile.create({
      data: {
        tenant_id: tenant.id,
        user_id: user.id,
        full_name: parsed.ownerName,
        mobile: parsed.mobile,
        email: '',
        address: parsed.address,
      },
    });

    return { tenant, shopSettings, user, workerProfile };
  });

  const token = signAuthToken({
    sub: created.user.id,
    role: created.user.role,
    tv: created.user.token_version,
    tid: created.tenant.id,
  });

  return {
    token,
    user: {
      id: created.user.id,
      tenant_id: created.tenant.id,
      username: created.user.username,
      role: created.user.role,
      mobile: created.user.mobile,
      profile_completed: created.user.profile_completed,
      worker_profile: created.workerProfile,
      tenant: {
        id: created.tenant.id,
        slug: created.tenant.slug,
        shop_name: created.tenant.shop_name,
        status: created.tenant.status,
        plan: created.tenant.plan,
        trial_ends_at: created.tenant.trial_ends_at,
      },
      shop_settings: created.shopSettings,
    },
  };
}

interface GoogleSignupTokenPayload {
  purpose: 'GOOGLE_SHOP_SIGNUP';
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

const GOOGLE_USER_INCLUDE = {
  worker_profile: true,
  tenant: {
    select: {
      id: true,
      slug: true,
      shop_name: true,
      status: true,
      plan: true,
      trial_ends_at: true,
      shop_settings: {
        select: {
          id: true,
          firm_name: true,
          logo_url: true,
          address: true,
          state: true,
          gstin: true,
          mobile: true,
          email: true,
        },
      },
    },
  },
} as const;

async function verifyGoogleIdToken(idToken: string) {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID ?? '').trim();
  if (!clientId) {
    throw new HttpError(503, 'Google Sign-In is not configured on this server.');
  }

  let payload;
  try {
    const client = new OAuth2Client(clientId);
    const ticket = await client.verifyIdToken({ idToken, audience: clientId });
    payload = ticket.getPayload();
  } catch {
    throw new HttpError(401, 'Invalid or expired Google credential. Please try again.');
  }

  if (!payload || !payload.sub || !payload.email || !payload.email_verified) {
    throw new HttpError(401, 'Google account email must be verified to sign in.');
  }

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name?.trim() ?? '',
    picture: payload.picture ?? null,
  };
}

function signGoogleSignupToken(profile: {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}): string {
  const payload: GoogleSignupTokenPayload = {
    purpose: 'GOOGLE_SHOP_SIGNUP',
    sub: profile.sub,
    email: profile.email,
    name: profile.name,
    picture: profile.picture,
  };
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '15m' });
}

function verifyGoogleSignupToken(token: string): GoogleSignupTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      (decoded as { purpose?: string }).purpose !== 'GOOGLE_SHOP_SIGNUP' ||
      typeof (decoded as { sub?: unknown }).sub !== 'string' ||
      typeof (decoded as { email?: unknown }).email !== 'string'
    ) {
      throw new Error('Invalid signup token');
    }
    const d = decoded as GoogleSignupTokenPayload;
    return {
      purpose: 'GOOGLE_SHOP_SIGNUP',
      sub: d.sub,
      email: d.email.toLowerCase(),
      name: typeof d.name === 'string' ? d.name : '',
      picture: typeof d.picture === 'string' ? d.picture : null,
    };
  } catch {
    throw new HttpError(
      401,
      'Google signup session expired. Please sign in with Google again.'
    );
  }
}

function buildInternalGoogleUsername(email: string): string {
  const sanitizedPrefix =
    email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20) || 'user';
  return `google_${sanitizedPrefix}_${crypto.randomBytes(3).toString('hex')}`;
}

export async function authenticateWithGoogle(rawBody: unknown) {
  const parsed = googleAuthSchema.parse(rawBody);
  const profile = await verifyGoogleIdToken(parsed.idToken);

  let user = await prisma.user.findUnique({
    where: { google_sub: profile.sub },
    include: GOOGLE_USER_INCLUDE,
  });

  if (!user) {
    const byEmail = await prisma.user.findUnique({
      where: { email: profile.email },
      include: GOOGLE_USER_INCLUDE,
    });
    if (byEmail) {
      user = await prisma.user.update({
        where: { id: byEmail.id },
        data: {
          ...(!byEmail.google_sub ? { google_sub: profile.sub } : {}),
          ...(profile.picture ? { avatar_url: profile.picture } : {}),
        },
        include: GOOGLE_USER_INCLUDE,
      });
    }
  }

  if (!user) {
    const googleSignupToken = signGoogleSignupToken(profile);
    return {
      status: 'NEEDS_SHOP_SETUP' as const,
      googleSignupToken,
      googleProfile: {
        email: profile.email,
        name: profile.name,
        picture: profile.picture,
      },
    };
  }

  if (!user.is_active) {
    throw new HttpError(403, 'Account is deactivated. Contact your Shop Admin.');
  }
  if (user.tenant?.status === TenantStatus.SUSPENDED) {
    throw new HttpError(
      403,
      'This shop workspace is currently suspended. Contact platform support.'
    );
  }
  if (user.role !== Role.SUPER_ADMIN && user.role !== Role.ADMIN && user.role !== Role.WORKER) {
    throw new HttpError(403, 'Only Wholesaler Admin and Worker accounts can sign in');
  }

  const bumped = await prisma.user.update({
    where: { id: user.id },
    data: {
      token_version: { increment: 1 },
      ...(profile.picture && user.avatar_url !== profile.picture
        ? { avatar_url: profile.picture }
        : {}),
    },
    select: { token_version: true, avatar_url: true },
  });
  invalidateAuthUserCache(user.id);

  const token = signAuthToken({
    sub: user.id,
    role: user.role,
    tv: bumped.token_version,
    tid: user.tenant_id ?? null,
  });

  return {
    status: 'LOGGED_IN' as const,
    token,
    user: {
      id: user.id,
      tenant_id: user.tenant_id ?? null,
      username: user.username,
      email: user.email ?? profile.email,
      auth_provider: user.auth_provider,
      avatar_url: bumped.avatar_url ?? user.avatar_url ?? null,
      role: user.role,
      mobile: user.mobile,
      profile_completed: user.profile_completed,
      worker_profile: user.worker_profile,
      tenant: user.tenant
        ? {
            id: user.tenant.id,
            slug: user.tenant.slug,
            shop_name: user.tenant.shop_name,
            status: user.tenant.status,
            plan: user.tenant.plan,
            trial_ends_at: user.tenant.trial_ends_at,
          }
        : null,
      shop_settings: user.tenant?.shop_settings ?? null,
    },
  };
}

export async function registerShopWithGoogle(rawBody: unknown) {
  const parsed = googleRegisterShopSchema.parse(rawBody);
  const decoded = verifyGoogleSignupToken(parsed.googleSignupToken);

  const existing = await prisma.user.findFirst({
    where: {
      OR: [{ google_sub: decoded.sub }, { email: decoded.email }],
    },
    select: { id: true },
  });
  if (existing) {
    throw new HttpError(409, 'This Google account is already registered. Please sign in.');
  }

  const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const fy = currentIndianFyString();
  const slug = `${slugifyShopName(parsed.shopName)}-${crypto.randomBytes(3).toString('hex')}`;
  const internalUsername = buildInternalGoogleUsername(decoded.email);

  const created = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        slug,
        shop_name: parsed.shopName,
        owner_name: parsed.ownerName,
        owner_mobile: parsed.mobile,
        owner_email: decoded.email,
        plan: 'FREE_TRIAL',
        status: TenantStatus.TRIAL,
        trial_ends_at: trialEndsAt,
      },
    });

    const shopSettings = await tx.shopSettings.create({
      data: {
        tenant_id: tenant.id,
        firm_name: parsed.shopName,
        address: parsed.address,
        state: parsed.state,
        gstin: parsed.gstin ?? '',
        mobile: parsed.mobile,
        email: decoded.email,
        invoice_seq: 0,
        invoice_fy: fy,
        terms_of_payment: 'Immediate / UPI',
        accounting_config_json: DEFAULT_ACCOUNTING_CONFIG as unknown as Prisma.InputJsonValue,
      },
      select: {
        id: true,
        firm_name: true,
        logo_url: true,
        address: true,
        state: true,
        gstin: true,
        mobile: true,
        email: true,
      },
    });

    await seedTenantDefaultPermissions(tx, tenant.id);

    const user = await tx.user.create({
      data: {
        tenant_id: tenant.id,
        username: internalUsername,
        password_hash: null,
        email: decoded.email,
        google_sub: decoded.sub,
        auth_provider: AuthProvider.GOOGLE,
        avatar_url: decoded.picture,
        role: Role.ADMIN,
        mobile: parsed.mobile,
        profile_completed: true,
        is_active: true,
      },
    });

    const workerProfile = await tx.workerProfile.create({
      data: {
        tenant_id: tenant.id,
        user_id: user.id,
        full_name: parsed.ownerName,
        mobile: parsed.mobile,
        email: decoded.email,
        address: parsed.address,
      },
    });

    return { tenant, shopSettings, user, workerProfile };
  });

  const token = signAuthToken({
    sub: created.user.id,
    role: created.user.role,
    tv: created.user.token_version,
    tid: created.tenant.id,
  });

  return {
    token,
    user: {
      id: created.user.id,
      tenant_id: created.tenant.id,
      username: created.user.username,
      email: created.user.email,
      auth_provider: created.user.auth_provider,
      avatar_url: created.user.avatar_url,
      role: created.user.role,
      mobile: created.user.mobile,
      profile_completed: created.user.profile_completed,
      worker_profile: created.workerProfile,
      tenant: {
        id: created.tenant.id,
        slug: created.tenant.slug,
        shop_name: created.tenant.shop_name,
        status: created.tenant.status,
        plan: created.tenant.plan,
        trial_ends_at: created.tenant.trial_ends_at,
      },
      shop_settings: created.shopSettings,
    },
  };
}

export async function loginUser(usernameInput: string, passwordInput: string) {
  const username = usernameInput.trim();
  const user = await prisma.user.findUnique({
    where: { username },
    include: {
      worker_profile: true,
      tenant: {
        select: {
          id: true,
          slug: true,
          shop_name: true,
          status: true,
          plan: true,
          trial_ends_at: true,
          shop_settings: {
            select: {
              id: true,
              firm_name: true,
              logo_url: true,
              address: true,
              state: true,
              gstin: true,
              mobile: true,
              email: true,
            },
          },
        },
      },
    },
  });

  if (!user) {
    throw new HttpError(401, 'Invalid username or password');
  }
  if (!user.is_active) {
    throw new HttpError(403, 'Account is deactivated. Contact your Shop Admin.');
  }
  if (user.tenant?.status === TenantStatus.SUSPENDED) {
    throw new HttpError(403, 'This shop workspace is currently suspended. Contact platform support.');
  }
  if (user.role !== Role.SUPER_ADMIN && user.role !== Role.ADMIN && user.role !== Role.WORKER) {
    throw new HttpError(403, 'Only Wholesaler Admin and Worker accounts can sign in');
  }

  if (!user.password_hash) {
    throw new HttpError(
      400,
      'This account uses Google Sign-In. Please click "Continue with Google".'
    );
  }

  const passwordValid = await bcrypt.compare(passwordInput, user.password_hash);
  if (!passwordValid) {
    throw new HttpError(401, 'Invalid username or password');
  }

  const token = signAuthToken({
    sub: user.id,
    role: user.role,
    tv: user.token_version,
    tid: user.tenant_id ?? null,
  });

  return {
    token,
    user: {
      id: user.id,
      tenant_id: user.tenant_id ?? null,
      username: user.username,
      role: user.role,
      mobile: user.mobile,
      profile_completed: user.profile_completed,
      worker_profile: user.worker_profile,
      tenant: user.tenant
        ? {
            id: user.tenant.id,
            slug: user.tenant.slug,
            shop_name: user.tenant.shop_name,
            status: user.tenant.status,
            plan: user.tenant.plan,
            trial_ends_at: user.tenant.trial_ends_at,
          }
        : null,
      shop_settings: user.tenant?.shop_settings ?? null,
    },
  };
}

export async function getCurrentUserProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      tenant_id: true,
      username: true,
      email: true,
      auth_provider: true,
      avatar_url: true,
      role: true,
      mobile: true,
      profile_completed: true,
      is_active: true,
      worker_profile: true,
      tenant: {
        select: {
          id: true,
          slug: true,
          shop_name: true,
          status: true,
          plan: true,
          trial_ends_at: true,
          shop_settings: {
            select: {
              id: true,
              firm_name: true,
              logo_url: true,
              address: true,
              state: true,
              gstin: true,
              mobile: true,
              email: true,
            },
          },
        },
      },
    },
  });
  if (!user || !user.is_active) {
    throw new HttpError(401, 'Session invalid');
  }
  return {
    id: user.id,
    tenant_id: user.tenant_id ?? null,
    username: user.username,
    email: user.email ?? null,
    auth_provider: user.auth_provider,
    avatar_url: user.avatar_url ?? null,
    role: user.role,
    mobile: user.mobile,
    profile_completed: user.profile_completed,
    is_active: user.is_active,
    worker_profile: user.worker_profile,
    tenant: user.tenant
      ? {
          id: user.tenant.id,
          slug: user.tenant.slug,
          shop_name: user.tenant.shop_name,
          status: user.tenant.status,
          plan: user.tenant.plan,
          trial_ends_at: user.tenant.trial_ends_at,
        }
      : null,
    shop_settings: user.tenant?.shop_settings ?? null,
  };
}

export async function getEditableProfile(userId: string) {
  const user = await getCurrentUserProfile(userId);

  return {
    user,
    profile: {
      id: user.id,
      username: user.username,
      role: user.role,
      name:
        user.worker_profile?.full_name ??
        (user.role === Role.SUPER_ADMIN
          ? 'Platform Super Admin'
          : user.role === Role.ADMIN
            ? 'Shop Admin'
            : ''),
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
    select: { id: true, tenant_id: true, role: true, is_active: true },
  });
  if (!existing || !existing.is_active) {
    throw new HttpError(404, 'User not found');
  }

  if (role === Role.WORKER) {
    if (!existing.tenant_id) throw new HttpError(403, 'Tenant context required');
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
          tenant_id: existing.tenant_id!,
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
    if (existing.tenant_id) {
      await tx.workerProfile.upsert({
        where: { user_id: userId },
        update: {
          full_name: parsed.full_name,
          mobile: parsed.mobile ?? '',
          email: parsed.email,
          address: parsed.address,
        },
        create: {
          tenant_id: existing.tenant_id,
          user_id: userId,
          full_name: parsed.full_name,
          mobile: parsed.mobile ?? '',
          email: parsed.email,
          address: parsed.address,
        },
      });
    }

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
    select: { id: true, tenant_id: true, role: true, profile_completed: true },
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
  if (!existing.tenant_id) {
    throw new HttpError(403, 'Tenant context required');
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
        tenant_id: existing.tenant_id!,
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
        tenant_id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
      },
    });

    return { ...updatedUser, worker_profile: profile };
  }).then(async (res) => {
    invalidateAuthUserCache(userId);
    const full = await getCurrentUserProfile(userId);
    return { ...res, tenant: full.tenant, shop_settings: full.shop_settings };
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
      tenant_id: true,
      username: true,
      auth_provider: true,
      password_hash: true,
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
  if (user.auth_provider === AuthProvider.GOOGLE && !user.password_hash) {
    throw new HttpError(
      400,
      'This account uses Google Sign-In and has no password to reset.'
    );
  }
  if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
    throw new HttpError(403, 'Mobile OTP reset is available only for Worker accounts');
  }
  if (!user.profile_completed || !user.mobile || !user.tenant_id) {
    throw new HttpError(
      400,
      'No mobile number is registered for this account yet. Please contact the Shop Admin.'
    );
  }

  const latestToken = await prisma.otpToken.findFirst({
    where: { user_id: user.id, tenant_id: user.tenant_id },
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
      where: { user_id: user.id, tenant_id: user.tenant_id!, used_at: null },
      data: { used_at: now },
    });

    await tx.otpToken.create({
      data: {
        tenant_id: user.tenant_id!,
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
  if (!user || !user.is_active) {
    throw new HttpError(400, 'Invalid account or OTP');
  }
  if (user.auth_provider === AuthProvider.GOOGLE && !user.password_hash) {
    throw new HttpError(
      400,
      'This account uses Google Sign-In and has no password to reset.'
    );
  }
  if (user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN) {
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
