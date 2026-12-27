import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { AuthProvider, Role, TenantStatus } from '@prisma/client';
import { OAuth2Client } from 'google-auth-library';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME } from '../src/utils/jwt';

interface MemTenant {
  id: string;
  slug: string;
  shop_name: string;
  owner_name: string;
  owner_mobile: string | null;
  owner_email: string | null;
  plan: string;
  status: TenantStatus;
  trial_ends_at: Date | null;
}

interface MemShopSettings {
  id: string;
  tenant_id: string;
  firm_name: string;
  logo_url: string | null;
  address: string;
  state: string;
  gstin: string;
  mobile: string | null;
  email: string | null;
}

interface MemUser {
  id: string;
  tenant_id: string | null;
  username: string;
  password_hash: string | null;
  email: string | null;
  google_sub: string | null;
  auth_provider: AuthProvider;
  avatar_url: string | null;
  role: Role;
  mobile: string | null;
  profile_completed: boolean;
  is_active: boolean;
  token_version: number;
}

interface MemWorkerProfile {
  id: string;
  tenant_id: string;
  user_id: string;
  full_name: string;
  mobile: string;
  email: string;
  address: string;
}

describe('Google Sign-In & No-Password Shop Onboarding', () => {
  let server: http.Server;
  let baseUrl = '';
  const prevGoogleClientId = process.env.GOOGLE_CLIENT_ID;
  const origVerifyIdToken = OAuth2Client.prototype.verifyIdToken;

  const tenants: MemTenant[] = [];
  const shopSettingsList: MemShopSettings[] = [];
  const users: MemUser[] = [];
  const workerProfiles: MemWorkerProfile[] = [];
  let rolePermissionsSeeded = 0;

  const enrichUser = (u: MemUser) => {
    const tenant = u.tenant_id ? tenants.find((t) => t.id === u.tenant_id) ?? null : null;
    const settings = tenant ? shopSettingsList.find((s) => s.tenant_id === tenant.id) ?? null : null;
    const wp = workerProfiles.find((w) => w.user_id === u.id) ?? null;
    return {
      ...u,
      worker_profile: wp,
      tenant: tenant ? { ...tenant, shop_settings: settings } : null,
    };
  };

  const savedFns: Array<() => void> = [];
  function patch<T extends object, K extends keyof T>(obj: T, key: K, impl: unknown) {
    const prev = obj[key];
    (obj as Record<string, unknown>)[key as string] = impl;
    savedFns.push(() => {
      (obj as Record<string, unknown>)[key as string] = prev;
    });
  }

  before(async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    invalidatePermissionCache();

    // Mock Google ID token verification deterministically
    (OAuth2Client.prototype as unknown as Record<string, unknown>).verifyIdToken = async ({
      idToken,
    }: {
      idToken: string;
    }) => {
      if (idToken === 'valid-google-id-token-new-wholesaler-12345') {
        return {
          getPayload: () => ({
            sub: 'google-sub-999001',
            email: 'Ramesh.Shah@Example.com',
            email_verified: true,
            name: 'Ramesh Shah',
            picture: 'https://lh3.googleusercontent.com/photo.jpg',
          }),
        };
      }
      throw new Error('Invalid token');
    };

    patch(prisma, '$transaction', async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));

    patch(prisma.tenant, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: MemTenant = {
        id: crypto.randomUUID(),
        slug: String(data.slug),
        shop_name: String(data.shop_name),
        owner_name: String(data.owner_name),
        owner_mobile: data.owner_mobile ? String(data.owner_mobile) : null,
        owner_email: data.owner_email ? String(data.owner_email) : null,
        plan: String(data.plan ?? 'FREE_TRIAL'),
        status: (data.status as TenantStatus) ?? TenantStatus.TRIAL,
        trial_ends_at: (data.trial_ends_at as Date) ?? null,
      };
      tenants.push(row);
      return row;
    });

    patch(prisma.shopSettings, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: MemShopSettings = {
        id: crypto.randomUUID(),
        tenant_id: String(data.tenant_id),
        firm_name: String(data.firm_name),
        logo_url: null,
        address: String(data.address ?? ''),
        state: String(data.state ?? 'Maharashtra'),
        gstin: String(data.gstin ?? ''),
        mobile: data.mobile ? String(data.mobile) : null,
        email: data.email ? String(data.email) : null,
      };
      shopSettingsList.push(row);
      return row;
    });

    patch(prisma.rolePermission, 'createMany', async ({ data }: { data: Array<unknown> }) => {
      rolePermissionsSeeded += data.length;
      return { count: data.length };
    });
    patch(prisma.rolePermission, 'findMany', async () => []);

    patch(prisma.user, 'findUnique', async ({ where }: { where: { id?: string; username?: string; email?: string; google_sub?: string } }) => {
      const u = users.find((x) => {
        if (where.id && x.id === where.id) return true;
        if (where.username && x.username === where.username) return true;
        if (where.email && x.email === where.email) return true;
        if (where.google_sub && x.google_sub === where.google_sub) return true;
        return false;
      });
      return u ? enrichUser(u) : null;
    });

    patch(prisma.user, 'findFirst', async ({ where }: { where?: { OR?: Array<{ google_sub?: string; email?: string }> } }) => {
      if (where?.OR) {
        const u = users.find((x) =>
          where.OR!.some((c) => {
            if (c.google_sub && x.google_sub === c.google_sub) return true;
            if (c.email && x.email === c.email) return true;
            return false;
          })
        );
        return u ?? null;
      }
      return null;
    });

    patch(prisma.user, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: MemUser = {
        id: crypto.randomUUID(),
        tenant_id: data.tenant_id ? String(data.tenant_id) : null,
        username: String(data.username),
        password_hash: data.password_hash === null ? null : String(data.password_hash),
        email: data.email ? String(data.email) : null,
        google_sub: data.google_sub ? String(data.google_sub) : null,
        auth_provider: (data.auth_provider as AuthProvider) ?? AuthProvider.LOCAL,
        avatar_url: data.avatar_url ? String(data.avatar_url) : null,
        role: data.role as Role,
        mobile: data.mobile ? String(data.mobile) : null,
        profile_completed: Boolean(data.profile_completed),
        is_active: Boolean(data.is_active ?? true),
        token_version: 0,
      };
      users.push(row);
      return row;
    });

    patch(prisma.user, 'update', async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const u = users.find((x) => x.id === where.id)!;
      if (data.google_sub) u.google_sub = String(data.google_sub);
      if (data.avatar_url) u.avatar_url = String(data.avatar_url);
      if (
        data.token_version &&
        typeof data.token_version === 'object' &&
        'increment' in (data.token_version as object)
      ) {
        u.token_version += Number((data.token_version as { increment: number }).increment);
      }
      return enrichUser(u);
    });

    patch(prisma.workerProfile, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const row: MemWorkerProfile = {
        id: crypto.randomUUID(),
        tenant_id: String(data.tenant_id),
        user_id: String(data.user_id),
        full_name: String(data.full_name),
        mobile: String(data.mobile),
        email: String(data.email ?? ''),
        address: String(data.address ?? ''),
      };
      workerProfiles.push(row);
      return row;
    });

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    OAuth2Client.prototype.verifyIdToken = origVerifyIdToken;
    if (prevGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevGoogleClientId;
    for (const restore of savedFns.reverse()) restore();
    invalidatePermissionCache();
  });

  it('returns NEEDS_SHOP_SETUP on first login, creates workspace without username/password, logs in directly on second login, and blocks password login cleanly', async () => {
    // 1. First-time Google login -> NEEDS_SHOP_SETUP, creates 0 tenants/users
    const firstRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'valid-google-id-token-new-wholesaler-12345' }),
    });
    assert.equal(firstRes.status, 200);
    const firstJson = await firstRes.json();
    assert.equal(firstJson.status, 'NEEDS_SHOP_SETUP');
    assert.ok(firstJson.googleSignupToken);
    assert.equal(firstJson.googleProfile.email, 'ramesh.shah@example.com');
    assert.equal(firstJson.googleProfile.name, 'Ramesh Shah');
    assert.equal(tenants.length, 0);
    assert.equal(users.length, 0);

    // 2. Register shop with Google token and NO username/password
    const regRes = await fetch(`${baseUrl}/api/auth/google/register-shop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        googleSignupToken: firstJson.googleSignupToken,
        shopName: 'Shah Silk Emporium',
        ownerName: 'Ramesh Shah',
        mobile: '9822334455',
        state: 'Maharashtra',
        gstin: '27ABCDE1234F1Z5',
        address: 'Shop 12, Laxmi Road, Pune',
      }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes(`${AUTH_COOKIE_NAME}=`));
    const regJson = await regRes.json();
    assert.equal(regJson.user.auth_provider, 'GOOGLE');
    assert.equal(regJson.user.email, 'ramesh.shah@example.com');
    assert.equal(regJson.user.role, 'ADMIN');
    assert.ok(regJson.user.username.startsWith('google_'));

    assert.equal(tenants.length, 1);
    assert.equal(shopSettingsList.length, 1);
    assert.equal(users.length, 1);
    assert.equal(workerProfiles.length, 1);
    assert.ok(rolePermissionsSeeded > 0);
    assert.equal(users[0].password_hash, null);
    assert.equal(users[0].auth_provider, AuthProvider.GOOGLE);
    assert.equal(users[0].google_sub, 'google-sub-999001');

    // 3. Second Google login with same google_sub -> LOGGED_IN directly
    const secondRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'valid-google-id-token-new-wholesaler-12345' }),
    });
    assert.equal(secondRes.status, 200);
    const secondJson = await secondRes.json();
    assert.equal(secondJson.status, 'LOGGED_IN');
    assert.equal(secondJson.user.id, users[0].id);
    assert.ok((secondRes.headers.get('set-cookie') ?? '').includes(`${AUTH_COOKIE_NAME}=`));
    assert.equal(users[0].token_version, 1); // incremented on login

    // 4. Attempting username/password login on Google-only user returns clean 400 (never crashes bcrypt)
    const pwdRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: users[0].username,
        password: 'SomePassword123',
      }),
    });
    assert.equal(pwdRes.status, 400);
    const pwdJson = await pwdRes.json();
    assert.match(pwdJson.error, /Google Sign-In/i);
  });
});
