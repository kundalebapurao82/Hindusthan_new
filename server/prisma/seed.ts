import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient, Role } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const adminUsername = process.env.SEED_ADMIN_USERNAME || 'admin';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@12345';
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  // 1. Seed singleton ShopSettings for M/S Hindustan-Brassiers
  await prisma.shopSettings.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      firm_name: 'M/S Hindustan-Brassiers',
      address:
        'Shop No. 1, Station Road, Opp. Gurunanak Market, Gandhinagar (Kolhapur), Maharashtra',
      state: 'Maharashtra',
      gstin: '27ABNPV4430D1ZJ',
      invoice_seq: 401,
      invoice_fy: '26-27',
      terms_of_payment: 'Immediate / UPI',
    },
  });

  // 2. Seed exactly 1 owner account (Super Admin: full access, manages roles & GST settings)
  const admin = await prisma.user.upsert({
    where: { username: adminUsername },
    update: {},
    create: {
      username: adminUsername,
      password_hash: passwordHash,
      role: Role.SUPER_ADMIN,
      profile_completed: true,
      is_active: true,
    },
  });

  // 3. Seed default Category & dynamic size grid (no demo companies or products)
  await prisma.category.upsert({
    where: { name: 'Ladies' },
    update: {},
    create: {
      name: 'Ladies',
      sizes: ['30/S', '32/M', '34/L', '36/XL', '38/XXL', '40/3XL', '42/4XL', '44', 'Oth'],
    },
  });

  console.log(`Seed completed. Admin user: ${admin.username} (${admin.id})`);
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
