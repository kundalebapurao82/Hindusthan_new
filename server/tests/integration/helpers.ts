import './env';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { invalidatePermissionCache } from '../../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../../src/utils/jwt';

export { prisma };

export async function resetDatabase() {
  const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  );
  await prisma.$executeRawUnsafe(
    `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`
  );
  await prisma.shopSettings.create({ data: { id: 1, state: 'Maharashtra', invoice_seq: 401, invoice_fy: '26-27' } });
  invalidatePermissionCache();
}

export async function createUser(username: string, role: Role) {
  return prisma.user.create({
    data: {
      username,
      password_hash: await bcrypt.hash('Passw0rd!', 4),
      role,
      profile_completed: true,
      mobile: `9${Math.floor(100000000 + Math.random() * 899999999)}`,
    },
  });
}

export async function createParty(firmName: string, state: string) {
  return prisma.party.create({
    data: {
      firm_name: firmName,
      owner_name: `Owner of ${firmName}`,
      mobile: '9800000000',
      email: `${firmName.toLowerCase().replace(/[^a-z]/g, '')}@example.com`,
      gstin: state === 'Goa' ? '30AAAAA0000A1Z5' : '27AAAAA0000A1Z5',
      bill_address: 'Main Road',
      ship_address: 'Main Road',
      state,
    },
  });
}

export function cookieFor(user: { id: string; role: Role; token_version?: number }) {
  return `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: user.id, role: user.role, tv: user.token_version ?? 0 })}`;
}

export async function startServer() {
  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const base = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
  return {
    base,
    close: () => new Promise<void>((r) => server.close(() => r())),
    async call(method: string, path: string, cookie: string, body?: unknown) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { Cookie: cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const type = res.headers.get('content-type') ?? '';
      const data = type.includes('application/json') ? await res.json() : await res.arrayBuffer();
      return { status: res.status, data: data as any, headers: res.headers };
    },
  };
}
