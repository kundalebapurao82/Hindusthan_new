import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { emitInventoryUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { companyCreateSchema, companyUpdateSchema } from '../validators/adminSchemas';

export async function listCompanies() {
  const companies = await prisma.company.findMany({
    include: {
      _count: {
        select: { products: true },
      },
    },
    orderBy: [{ name: 'asc' }],
  });

  return companies.map((c) => ({
    id: c.id,
    name: c.name,
    image_url: c.image_url,
    product_count: c._count.products,
    created_at: c.created_at,
    updated_at: c.updated_at,
  }));
}

export async function createCompanyRecord(rawBody: unknown) {
  const parsed = companyCreateSchema.parse(rawBody);

  try {
    const created = await prisma.company.create({
      data: {
        name: parsed.name,
        image_url: parsed.image_url || null,
      },
      include: {
        _count: { select: { products: true } },
      },
    });
    emitInventoryUpdated();
    return {
      id: created.id,
      name: created.name,
      image_url: created.image_url,
      product_count: created._count.products,
      created_at: created.created_at,
      updated_at: created.updated_at,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, `Company "${parsed.name}" already exists`);
    }
    throw err;
  }
}

export async function updateCompanyRecord(companyId: string, rawBody: unknown) {
  const parsed = companyUpdateSchema.parse(rawBody);

  const existing = await prisma.company.findUnique({ where: { id: companyId } });
  if (!existing) {
    throw new HttpError(404, 'Company not found');
  }

  try {
    const updated = await prisma.company.update({
      where: { id: companyId },
      data: {
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.image_url !== undefined ? { image_url: parsed.image_url || null } : {}),
      },
      include: {
        _count: { select: { products: true } },
      },
    });
    emitInventoryUpdated();
    return {
      id: updated.id,
      name: updated.name,
      image_url: updated.image_url,
      product_count: updated._count.products,
      created_at: updated.created_at,
      updated_at: updated.updated_at,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, `Company "${parsed.name}" already exists`);
    }
    throw err;
  }
}

export async function deleteCompanyRecord(companyId: string) {
  const existing = await prisma.company.findUnique({ where: { id: companyId } });
  if (!existing) {
    throw new HttpError(404, 'Company not found');
  }

  const lockedOrderCount = await prisma.orderItem.count({
    where: { variant: { product: { company_id: companyId } } },
  });
  if (lockedOrderCount > 0) {
    throw new HttpError(
      409,
      `Cannot delete "${existing.name}" because its products have existing order history`
    );
  }

  const lockedPendingCount = await prisma.pendingOrderItem.count({
    where: { variant: { product: { company_id: companyId } } },
  });
  if (lockedPendingCount > 0) {
    throw new HttpError(
      409,
      `Cannot delete "${existing.name}" because its products have active pending queue items`
    );
  }

  await prisma.company.delete({ where: { id: companyId } });
  emitInventoryUpdated();
}
