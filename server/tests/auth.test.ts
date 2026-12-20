import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { setSmsAdapterForTesting } from '../src/services/sms/smsAdapter';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';
import {
  normalizeIndianMobile,
  partyUpsertSchema,
  workerProfileSchema,
} from '../src/validators/authSchemas';

// In-memory mock state for Prisma user & otpToken delegates
interface MockUser {
  id: string;
  tenant_id: string | null;
  tenant?: {
    id: string;
    slug: string;
    shop_name: string;
    status: string;
    plan: string;
    trial_ends_at: null;
    shop_settings: null;
  };
  username: string;
  password_hash: string;
  role: Role;
  mobile: string | null;
  profile_completed: boolean;
  is_active: boolean;
  token_version: number;
  worker_profile: null | Record<string, unknown>;
}

interface MockOtp {
  id: string;
  user_id: string;
  otp_hash: string;
  expires_at: Date;
  attempts: number;
  last_sent_at: Date;
  used_at: Date | null;
  created_at: Date;
}

describe('Module 2: Auth, RBAC, Onboarding & Mobile OTP', () => {
  let server: http.Server;
  let baseUrl = '';
  let capturedOtp = '';

  const users = new Map<string, MockUser>();
  const otpTokens: MockOtp[] = [];

  const originalUserFindUnique = prisma.user.findUnique;
  const originalUserFindFirst = prisma.user.findFirst;
  const originalUserUpdate = prisma.user.update;
  const originalWorkerProfileUpsert = prisma.workerProfile.upsert;
  const originalOtpFindFirst = prisma.otpToken.findFirst;
  const originalOtpUpdate = prisma.otpToken.update;
  const originalOtpUpdateMany = prisma.otpToken.updateMany;
  const originalOtpCreate = prisma.otpToken.create;
  const originalTransaction = prisma.$transaction;

  before(async () => {
    const hash = await bcrypt.hash('Pass@1234', 10);

    const tenant = {
      id: 'tenant-1',
      slug: 'shree-laxmi',
      shop_name: 'Shree Laxmi Garments',
      status: 'ACTIVE',
      plan: 'FREE_TRIAL',
      trial_ends_at: null,
      shop_settings: null,
    };

    users.set('admin-1', {
      id: 'admin-1',
      tenant_id: 'tenant-1',
      tenant,
      username: 'admin',
      password_hash: hash,
      role: Role.ADMIN,
      mobile: null,
      profile_completed: true,
      is_active: true,
      token_version: 0,
      worker_profile: null,
    });

    users.set('worker-1', {
      id: 'worker-1',
      tenant_id: 'tenant-1',
      tenant,
      username: 'worker01',
      password_hash: hash,
      role: Role.WORKER,
      mobile: '9876543210',
      profile_completed: true,
      is_active: true,
      token_version: 0,
      worker_profile: null,
    });

    users.set('worker-incomplete', {
      id: 'worker-incomplete',
      tenant_id: 'tenant-1',
      tenant,
      username: 'wrk_new',
      password_hash: hash,
      role: Role.WORKER,
      mobile: null,
      profile_completed: false,
      is_active: true,
      token_version: 0,
      worker_profile: null,
    });

    // Stub Prisma delegates cleanly for isolated HTTP + business logic tests
    (prisma.user as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string; username?: string };
    }) => {
      if (args.where.id) return users.get(args.where.id) ?? null;
      if (args.where.username) {
        return (
          Array.from(users.values()).find((u) => u.username === args.where.username) ?? null
        );
      }
      return null;
    };

    (prisma.user as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { OR?: Array<{ username?: string; mobile?: string }> };
    }) => {
      if (args.where.OR) {
        for (const cond of args.where.OR) {
          const found = Array.from(users.values()).find(
            (u) =>
              (cond.username && u.username === cond.username) ||
              (cond.mobile && u.mobile === cond.mobile)
          );
          if (found) return found;
        }
      }
      return null;
    };

    (prisma.user as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: {
        password_hash?: string;
        token_version?: { increment: number };
        mobile?: string;
      };
    }) => {
      const u = users.get(args.where.id)!;
      if (args.data.password_hash) u.password_hash = args.data.password_hash;
      if (args.data.mobile !== undefined) u.mobile = args.data.mobile;
      if (args.data.token_version?.increment) {
        u.token_version += args.data.token_version.increment;
      }
      return u;
    };

    (prisma.workerProfile as unknown as Record<string, unknown>).upsert = async (args: {
      where: { user_id: string };
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    }) => {
      const u = users.get(args.where.user_id)!;
      u.worker_profile = { ...(u.worker_profile ?? {}), ...args.update };
      return u.worker_profile;
    };

    (prisma.otpToken as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { user_id: string; used_at?: null };
    }) => {
      const filtered = otpTokens
        .filter(
          (t) =>
            t.user_id === args.where.user_id &&
            (args.where.used_at === undefined || t.used_at === null)
        )
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return filtered[0] ?? null;
    };

    (prisma.otpToken as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { attempts?: { increment: number } };
    }) => {
      const tok = otpTokens.find((t) => t.id === args.where.id)!;
      if (args.data.attempts?.increment) tok.attempts += args.data.attempts.increment;
      return tok;
    };

    (prisma.otpToken as unknown as Record<string, unknown>).updateMany = async (args: {
      where: { id?: string; user_id?: string; used_at: null };
      data: { used_at: Date };
    }) => {
      let count = 0;
      for (const t of otpTokens) {
        if (
          (args.where.id === undefined || t.id === args.where.id) &&
          (args.where.user_id === undefined || t.user_id === args.where.user_id) &&
          t.used_at === null
        ) {
          t.used_at = args.data.used_at;
          count += 1;
        }
      }
      return { count };
    };

    (prisma.otpToken as unknown as Record<string, unknown>).create = async (args: {
      data: Omit<MockOtp, 'id' | 'used_at' | 'created_at'>;
    }) => {
      const record: MockOtp = {
        id: `otp-${otpTokens.length + 1}`,
        used_at: null,
        created_at: new Date(),
        ...args.data,
      };
      otpTokens.push(record);
      return record;
    };

    (prisma as unknown as Record<string, unknown>).$transaction = async (
      fn: (tx: typeof prisma) => Promise<unknown>
    ) => fn(prisma);

    setSmsAdapterForTesting({
      async sendOtp(_mobile, otp) {
        capturedOtp = otp;
      },
    });

    server = http.createServer(createApp());
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    setSmsAdapterForTesting(null);
    prisma.user.findUnique = originalUserFindUnique;
    prisma.user.findFirst = originalUserFindFirst;
    prisma.user.update = originalUserUpdate;
    prisma.workerProfile.upsert = originalWorkerProfileUpsert;
    prisma.otpToken.findFirst = originalOtpFindFirst;
    prisma.otpToken.update = originalOtpUpdate;
    prisma.otpToken.updateMany = originalOtpUpdateMany;
    prisma.otpToken.create = originalOtpCreate;
    prisma.$transaction = originalTransaction;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('validates Indian mobile normalization, party GSTIN, and worker schemas', () => {
    assert.equal(normalizeIndianMobile('+91 98765-43210'), '9876543210');

    const party = partyUpsertSchema.parse({
      owner_name: 'Rajesh Patil',
      firm_name: 'Patil Garments',
      gstin: '27abcde1234f1z5',
      mobile: '9876543210',
      email: 'patil@example.com',
      bill_address: 'Main Road, Pune',
      ship_address: 'Main Road, Pune',
      state: 'Maharashtra',
    });
    assert.equal(party.gstin, '27ABCDE1234F1Z5');

    const partyNoGstin = partyUpsertSchema.parse({
      owner_name: 'Rajesh Patil',
      firm_name: 'Patil Garments',
      gstin: '',
      mobile: '9876543210',
      email: 'patil@example.com',
      bill_address: 'Main Road, Pune',
      ship_address: 'Main Road, Pune',
      state: 'Maharashtra',
    });
    assert.equal(partyNoGstin.gstin, '');

    const wrk = workerProfileSchema.parse({
      full_name: 'Suresh Kale',
      mobile: '09876543210',
      email: 'suresh@example.com',
      address: 'Market Yard, Pune',
    });
    assert.equal(wrk.mobile, '9876543210');
  });

  it('disallows public signup and blocks unauthenticated access with 401', async () => {
    const signupRes = await fetch(`${baseUrl}/api/auth/register`, { method: 'POST' });
    assert.equal(signupRes.status, 404);

    const meRes = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meRes.status, 401);

    const adminRes = await fetch(`${baseUrl}/api/admin/status`);
    assert.equal(adminRes.status, 401);
  });

  it('enforces onboarding gate (PROFILE_INCOMPLETE), removed retailer routes (404), and strict 403 RBAC', async () => {
    const incompleteToken = signAuthToken({
      sub: 'worker-incomplete',
      role: Role.WORKER,
      tv: 0,
    });
    const incompleteRes = await fetch(`${baseUrl}/api/worker/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${incompleteToken}` },
    });
    assert.equal(incompleteRes.status, 403);
    const incompleteJson = (await incompleteRes.json()) as { code?: string };
    assert.equal(incompleteJson.code, 'PROFILE_INCOMPLETE');

    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });
    const workerToAdmin = await fetch(`${baseUrl}/api/admin/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerToAdmin.status, 403);

    const legacyRetailerRoute = await fetch(`${baseUrl}/api/retailer/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(legacyRetailerRoute.status, 404);

    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });
    const adminOk = await fetch(`${baseUrl}/api/admin/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(adminOk.status, 200);
  });

  it('enforces OTP cooldown, attempt lockout, hashed OTP, and session revocation on reset', async () => {
    const oldWorkerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });

    // 1. Request OTP
    const reqRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'worker01' }),
    });
    assert.equal(reqRes.status, 200);
    assert.match(capturedOtp, /^\d{6}$/);
    assert.notEqual(otpTokens[0].otp_hash, capturedOtp);

    // 2. Immediate resend blocked by 60s cooldown (429)
    const cooldownRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'worker01' }),
    });
    assert.equal(cooldownRes.status, 429);

    // 3. Wrong OTP fails and increments attempts (up to 5)
    for (let i = 0; i < 5; i += 1) {
      const badVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'worker01', otp: '000000' }),
      });
      assert.equal(badVerify.status, 400);
    }

    // Even correct OTP is now locked out after 5 failed attempts
    const lockedVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'worker01', otp: capturedOtp }),
    });
    assert.equal(lockedVerify.status, 400);

    // 4. Simulate cooldown elapsed -> issue fresh OTP -> verify & reset password
    otpTokens[0].last_sent_at = new Date(Date.now() - 65_000);
    const req2Res = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9876543210' }),
    });
    assert.equal(req2Res.status, 200);

    const verifyOk = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9876543210', otp: capturedOtp }),
    });
    assert.equal(verifyOk.status, 200);

    const resetOk = await fetch(`${baseUrl}/api/auth/otp/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: '9876543210',
        otp: capturedOtp,
        newPassword: 'NewStrongPassword@99',
      }),
    });
    assert.equal(resetOk.status, 200);

    // 5. Old JWT cookie must now be revoked (401) because token_version incremented
    const revokedRes = await fetch(`${baseUrl}/api/worker/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${oldWorkerToken}` },
    });
    assert.equal(revokedRes.status, 401);
  });

  it('serves GET /api/profile/me and enforces editable-only fields on PATCH /api/profile/me', async () => {
    const worker = users.get('worker-1')!;
    const workerToken = signAuthToken({
      sub: worker.id,
      role: Role.WORKER,
      tv: worker.token_version,
    });
    const admin = users.get('admin-1')!;
    const adminToken = signAuthToken({
      sub: admin.id,
      role: Role.ADMIN,
      tv: admin.token_version,
    });

    const getRes = await fetch(`${baseUrl}/api/profile/me`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as { user: { username: string; role: string } };
    assert.equal(getJson.user.username, 'worker01');
    assert.equal(getJson.user.role, 'WORKER');

    // Reject attempts to alter username, password, or role
    const badPatch = await fetch(`${baseUrl}/api/profile/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({
        username: 'hacked',
        full_name: 'Updated Name',
        mobile: '9876543210',
        email: 'worker@example.com',
        address: 'Shop Line',
      }),
    });
    assert.equal(badPatch.status, 400);

    const badPassPatch = await fetch(`${baseUrl}/api/profile/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        password: 'NewPassword@123',
        full_name: 'Owner',
      }),
    });
    assert.equal(badPassPatch.status, 400);

    // Valid worker profile update persists editable fields
    const okWorkerPatch = await fetch(`${baseUrl}/api/profile/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({
        full_name: 'Suresh Kale Updated',
        mobile: '9876543210',
        email: 'suresh.updated@example.com',
        address: '123 Station Road, Pune',
      }),
    });
    assert.equal(okWorkerPatch.status, 200);
    const okWorkerJson = (await okWorkerPatch.json()) as {
      user: { username: string; worker_profile: { full_name: string } };
    };
    assert.equal(okWorkerJson.user.username, 'worker01');
    assert.equal(okWorkerJson.user.worker_profile.full_name, 'Suresh Kale Updated');

    // Valid admin self-profile update persists editable fields
    const okAdminPatch = await fetch(`${baseUrl}/api/profile/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        full_name: 'Shop Owner',
        mobile: '9822098220',
        email: 'owner@wholesale.test',
        address: 'Market Yard, Pune',
      }),
    });
    assert.equal(okAdminPatch.status, 200);
    const okAdminJson = (await okAdminPatch.json()) as {
      user: { username: string; mobile: string; worker_profile: { full_name: string } };
    };
    assert.equal(okAdminJson.user.username, 'admin');
    assert.equal(okAdminJson.user.mobile, '9822098220');
    assert.equal(okAdminJson.user.worker_profile.full_name, 'Shop Owner');
  });
});
