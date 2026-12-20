import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient, Role, TenantStatus } from '@prisma/client';
import { DEFAULT_ACCOUNTING_CONFIG } from '../src/validators/accountingSchemas';
import { DEFAULT_ROLE_PERMISSIONS } from '../src/services/permissions';

const prisma = new PrismaClient();

async function main() {
  const adminUsername = process.env.SEED_ADMIN_USERNAME || 'admin';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@12345';
  const platformUsername = process.env.SEED_PLATFORM_USERNAME || 'superadmin';
  const platformPassword = process.env.SEED_PLATFORM_PASSWORD || 'Platform@12345';

  const [adminHash, platformHash] = await Promise.all([
    bcrypt.hash(adminPassword, 12),
    bcrypt.hash(platformPassword, 12),
  ]);

  // 1. Seed Platform Super Admin (tenant_id = null, accesses /platform)
  const platformUser = await prisma.user.upsert({
    where: { username: platformUsername },
    update: {},
    create: {
      tenant_id: null,
      username: platformUsername,
      password_hash: platformHash,
      role: Role.SUPER_ADMIN,
      profile_completed: true,
      is_active: true,
    },
  });

  // 2. Seed Default Wholesaler Tenant + neutral ShopSettings
  const tenant = await prisma.tenant.upsert({
    where: { id: 'default-tenant' },
    update: {},
    create: {
      id: 'default-tenant',
      slug: 'default-shop',
      shop_name: 'Sample Cloth Wholesale',
      owner_name: 'Shop Admin',
      plan: 'STANDARD',
      status: TenantStatus.ACTIVE,
    },
  });

  await prisma.shopSettings.upsert({
    where: { tenant_id: tenant.id },
    update: {},
    create: {
      tenant_id: tenant.id,
      firm_name: tenant.shop_name,
      address: '',
      state: 'Maharashtra',
      gstin: '',
      invoice_seq: 0,
      invoice_fy: '26-27',
      terms_of_payment: 'Immediate / UPI',
      accounting_config_json: DEFAULT_ACCOUNTING_CONFIG as unknown as object,
    },
  });

  // 3. Seed tenant Admin account (Wholesaler Shop Owner)
  const shopAdmin = await prisma.user.upsert({
    where: { username: adminUsername },
    update: {},
    create: {
      tenant_id: tenant.id,
      username: adminUsername,
      password_hash: adminHash,
      role: Role.ADMIN,
      profile_completed: true,
      is_active: true,
    },
  });

  // 4. Seed default RolePermissions for the tenant
  for (const role of [Role.ADMIN, Role.WORKER] as const) {
    for (const permission of DEFAULT_ROLE_PERMISSIONS[role]) {
      await prisma.rolePermission.upsert({
        where: { tenant_id_role_permission: { tenant_id: tenant.id, role, permission } },
        update: {},
        create: { tenant_id: tenant.id, role, permission, allowed: true },
      });
    }
  }

  // 5. Seed starter Category inside default tenant
  await prisma.category.upsert({
    where: { tenant_id_name: { tenant_id: tenant.id, name: 'Apparel' } },
    update: {},
    create: {
      tenant_id: tenant.id,
      name: 'Apparel',
      sizes: ['30/S', '32/M', '34/L', '36/XL', '38/XXL', '40/3XL', '42/4XL', '44', 'Oth'],
    },
  });

  console.log(
    `Seed completed. Platform admin: ${platformUser.username} | Shop admin: ${shopAdmin.username} (tenant: ${tenant.id})`
  );
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
