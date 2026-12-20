import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { emitCatalogUpdated, emitInventoryUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { categoryCreateSchema, categoryUpdateSchema } from '../validators/adminSchemas';
import { sortSizesByOrder } from './inventoryService';
import { sortSizeLabels } from '../utils/sizeOrder';

function normalizeSizes(rawSizes: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const s of rawSizes) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  if (result.length === 0) {
    throw new HttpError(400, 'Define at least one valid size for the category');
  }
  return sortSizeLabels(result);
}

export async function listCategories(tenantId: string) {
  const categories = await prisma.category.findMany({
    where: { tenant_id: tenantId },
    include: {
      _count: {
        select: { products: true },
      },
    },
    orderBy: [{ name: 'asc' }, { created_at: 'asc' }],
  });

  return categories.map((cat) => ({
    id: cat.id,
    name: cat.name,
    sizes: sortSizeLabels(cat.sizes),
    product_count: cat._count.products,
    created_at: cat.created_at,
    updated_at: cat.updated_at,
  }));
}

export async function listCategoriesWithProducts(tenantId: string) {
  const categories = await prisma.category.findMany({
    where: { tenant_id: tenantId },
    include: {
      products: {
        where: { tenant_id: tenantId },
        include: {
          company: {
            select: {
              id: true,
              name: true,
              image_url: true,
            },
          },
          variants: {
            where: { is_active: true },
            orderBy: [{ color: 'asc' }, { size: 'asc' }],
          },
        },
        orderBy: [{ company: { name: 'asc' } }, { name: 'asc' }],
      },
    },
    orderBy: [{ name: 'asc' }, { created_at: 'asc' }],
  });

  return categories.map((cat) => {
    const orderedCategorySizes = sortSizeLabels(cat.sizes);
    const distinctCompanyIds = new Set(cat.products.map((p) => p.company_id));
    const products = cat.products.map((p) => {
      const orderedVariants = sortSizesByOrder(p.variants, orderedCategorySizes);
      const colors = Array.from(new Set(orderedVariants.map((v) => v.color)));
      const activeSizeSet = new Set(orderedVariants.map((v) => v.size));
      const selectedSizes = orderedCategorySizes.filter((sz) => activeSizeSet.has(sz));
      for (const v of orderedVariants) {
        if (!selectedSizes.includes(v.size)) selectedSizes.push(v.size);
      }

      return {
        id: p.id,
        company_id: p.company_id,
        company_name: p.company.name,
        company_image_url: p.company.image_url,
        company: {
          id: p.company.id,
          name: p.company.name,
          image_url: p.company.image_url,
        },
        category_id: p.category_id,
        category_name: cat.name,
        category_sizes: orderedCategorySizes,
        name: p.name,
        mrp: p.mrp === null ? null : Number(p.mrp),
        markdown_pct: p.markdown_pct === null ? null : Number(p.markdown_pct),
        rate: p.rate === null ? null : Number(p.rate),
        rate_is_manual: p.rate_is_manual,
        gst_pct: p.gst_pct === null ? null : Number(p.gst_pct),
        pieces_per_pack: p.pieces_per_pack,
        hsn_code: p.hsn_code,
        image_urls: p.image_urls ?? [],
        thumbnail_url: p.image_urls?.[0] ?? null,
        colors,
        selected_sizes: selectedSizes,
        active_color_count: colors.length,
        active_size_count: selectedSizes.length,
        active_variant_count: orderedVariants.length,
        total_stock_packs: orderedVariants.reduce(
          (sum, v) => sum + Number(v.stock_packs ?? 0),
          0
        ),
        variants: orderedVariants.map((v) => ({
          id: v.id,
          product_id: v.product_id,
          color: v.color,
          size: v.size,
          stock_packs: Number(v.stock_packs ?? 0),
        })),
        created_at: p.created_at,
        updated_at: p.updated_at,
      };
    });

    return {
      id: cat.id,
      name: cat.name,
      sizes: orderedCategorySizes,
      product_count: products.length,
      company_count: distinctCompanyIds.size,
      created_at: cat.created_at,
      updated_at: cat.updated_at,
      products,
    };
  });
}

export async function createCategoryRecord(tenantId: string, rawBody: unknown) {
  const parsed = categoryCreateSchema.parse(rawBody);
  const sizes = normalizeSizes(parsed.sizes);

  const duplicate = await prisma.category.findFirst({
    where: {
      tenant_id: tenantId,
      name: { equals: parsed.name, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (duplicate) {
    throw new HttpError(409, `Category "${parsed.name}" already exists`);
  }

  try {
    const created = await prisma.category.create({
      data: {
        tenant_id: tenantId,
        name: parsed.name,
        sizes,
      },
      include: {
        _count: { select: { products: true } },
      },
    });
    emitInventoryUpdated(tenantId);
    emitCatalogUpdated(tenantId);
    return {
      id: created.id,
      name: created.name,
      sizes: created.sizes,
      product_count: created._count.products,
      created_at: created.created_at,
      updated_at: created.updated_at,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, `Category "${parsed.name}" already exists`);
    }
    throw err;
  }
}

export async function updateCategoryRecord(
  tenantId: string,
  categoryId: string,
  rawBody: unknown,
  actorId?: string
) {
  const parsed = categoryUpdateSchema.parse(rawBody);
  const requestedSizes = parsed.sizes !== undefined ? normalizeSizes(parsed.sizes) : undefined;

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const existing = await tx.category.findFirst({
        where: { id: categoryId, tenant_id: tenantId },
      });
      if (!existing) {
        throw new HttpError(404, 'Category not found');
      }

      const nextName = parsed.name ?? existing.name;
      const nextSizes = requestedSizes ?? existing.sizes;

      const conflict = await tx.category.findFirst({
        where: {
          tenant_id: tenantId,
          id: { not: categoryId },
          name: { equals: nextName, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (conflict) {
        throw new HttpError(409, `Category "${nextName}" already exists`);
      }

      const updated = await tx.category.update({
        where: { id: categoryId },
        data: {
          name: nextName,
          sizes: nextSizes,
        },
        include: {
          _count: { select: { products: true } },
        },
      });

      const nextSizeSet = new Set(nextSizes);
      const removedSizes = existing.sizes.filter((sz) => !nextSizeSet.has(sz));
      let deactivatedVariants = 0;
      let deletedVariants = 0;

      if (removedSizes.length > 0) {
        const affectedVariants = await tx.productVariant.findMany({
          where: {
            tenant_id: tenantId,
            product: { category_id: categoryId, tenant_id: tenantId },
            size: { in: removedSizes },
          },
          select: { id: true },
        });

        const affectedIds = affectedVariants.map((v) => v.id);
        if (affectedIds.length > 0) {
          const [orderRefs, pendingRefs] = await Promise.all([
            tx.orderItem.findMany({
              where: { tenant_id: tenantId, variant_id: { in: affectedIds } },
              select: { variant_id: true },
              distinct: ['variant_id'],
            }),
            tx.pendingOrderItem.findMany({
              where: { tenant_id: tenantId, variant_id: { in: affectedIds } },
              select: { variant_id: true },
              distinct: ['variant_id'],
            }),
          ]);

          const referencedIds = new Set([
            ...orderRefs.map((r) => r.variant_id),
            ...pendingRefs.map((r) => r.variant_id),
          ]);

          const toDeactivate = affectedIds.filter((id) => referencedIds.has(id));
          const toDelete = affectedIds.filter((id) => !referencedIds.has(id));

          if (toDeactivate.length > 0) {
            await tx.productVariant.updateMany({
              where: { id: { in: toDeactivate }, tenant_id: tenantId },
              data: { is_active: false },
            });
            deactivatedVariants = toDeactivate.length;
          }

          if (toDelete.length > 0) {
            await tx.productVariant.deleteMany({
              where: { id: { in: toDelete }, tenant_id: tenantId },
            });
            deletedVariants = toDelete.length;
          }
        }
      }

      if (actorId) {
        await tx.activityLog.create({
          data: {
            tenant_id: tenantId,
            actor_id: actorId,
            action_type: 'UPDATE_CATEGORY',
            entity_type: 'CATEGORY',
            entity_id: categoryId,
            details_json: {
              old_name: existing.name,
              new_name: updated.name,
              old_sizes: existing.sizes,
              new_sizes: updated.sizes,
              removed_sizes: removedSizes,
              deactivated_variants: deactivatedVariants,
              deleted_variants: deletedVariants,
            },
          },
        });
      }

      return {
        category: {
          id: updated.id,
          name: updated.name,
          sizes: updated.sizes,
          product_count: updated._count.products,
          created_at: updated.created_at,
          updated_at: updated.updated_at,
        },
        deactivated_variants: deactivatedVariants,
        deleted_variants: deletedVariants,
      };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, `Category "${parsed.name ?? ''}" already exists`);
    }
    throw err;
  }

  emitInventoryUpdated(tenantId);
  emitCatalogUpdated(tenantId);
  return result.category;
}
