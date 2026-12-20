import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { isStaffRole } from './permissions';
import { resolveProductPricing, type ProductPricingResult } from './pricingService';
import { emitAuditCreated, emitInventoryUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { compareSizeLabels, sortSizeLabels } from '../utils/sizeOrder';
import {
  productCreateSchema,
  productUpdateSchema,
  updateProductStockSchema,
} from '../validators/adminSchemas';

export interface StockProductFilterOptions {
  companyId?: string;
  categoryId?: string;
  productId?: string;
  color?: string;
  search?: string;
}

export function sortSizesByOrder<T extends { size: string }>(
  variants: T[],
  categorySizes: string[]
): T[] {
  const rank = new Map(sortSizeLabels(categorySizes).map((s, idx) => [s, idx]));
  return [...variants].sort((a, b) => {
    const ra = rank.get(a.size) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.size) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return compareSizeLabels(a.size, b.size);
  });
}

function normalizeUniqueList(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    const trimmed = val.trim();
    if (!trimmed) continue;
    const key = trimmed.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function toDecimalOrNull(value: number | null): Prisma.Decimal | null {
  return value === null ? null : new Prisma.Decimal(value.toFixed(2));
}

function pricingToData(pricing: ProductPricingResult) {
  return {
    mrp: toDecimalOrNull(pricing.mrp),
    markdown_pct: pricing.markdown_pct,
    rate: toDecimalOrNull(pricing.rate),
    rate_is_manual: pricing.rate_is_manual,
  };
}

function serializeProduct(
  product: {
    id: string;
    company_id: string;
    category_id: string;
    name: string;
    mrp: Prisma.Decimal | number | null;
    markdown_pct: number | null;
    rate?: Prisma.Decimal | number | null;
    rate_is_manual?: boolean;
    gst_pct?: Prisma.Decimal | number | null;
    pieces_per_pack: number;
    hsn_code: string;
    image_urls: string[];
    created_at: Date;
    updated_at: Date;
    company: { id: string; name: string; image_url: string | null };
    category: { id: string; name: string; sizes: string[] };
    variants: Array<{
      id: string;
      product_id: string;
      color: string;
      size: string;
      stock_packs?: number;
      created_at?: Date;
      updated_at?: Date;
    }>;
  },
  role: Role = Role.ADMIN
) {
  const orderedCategorySizes = sortSizeLabels(product.category.sizes);
  const orderedVariants = sortSizesByOrder(product.variants, orderedCategorySizes).sort(
    (a, b) => {
      const cmp = a.color.localeCompare(b.color);
      if (cmp !== 0) return cmp;
      const ra = orderedCategorySizes.indexOf(a.size);
      const rb = orderedCategorySizes.indexOf(b.size);
      if (ra !== rb) {
        return (ra === -1 ? 9999 : ra) - (rb === -1 ? 9999 : rb);
      }
      return compareSizeLabels(a.size, b.size);
    }
  );

  const colors = Array.from(new Set(orderedVariants.map((v) => v.color)));
  const selectedSizesSet = new Set(orderedVariants.map((v) => v.size));
  const selectedSizes = orderedCategorySizes.filter((sz) => selectedSizesSet.has(sz));
  for (const v of orderedVariants) {
    if (!selectedSizes.includes(v.size)) selectedSizes.push(v.size);
  }
  const sortedSelectedSizes = sortSizeLabels(selectedSizes);

  const includeWholesale = isStaffRole(role);

  return {
    id: product.id,
    company_id: product.company_id,
    company_name: product.company.name,
    company_image_url: product.company.image_url,
    category_id: product.category_id,
    category_name: product.category.name,
    category_sizes: orderedCategorySizes,
    name: product.name,
    mrp: product.mrp === null || product.mrp === undefined ? null : Number(product.mrp),
    ...(includeWholesale
      ? {
          markdown_pct:
            product.markdown_pct === null || product.markdown_pct === undefined
              ? null
              : Number(product.markdown_pct),
          rate: product.rate === null || product.rate === undefined ? null : Number(product.rate),
          rate_is_manual: Boolean(product.rate_is_manual),
          gst_pct:
            product.gst_pct === null || product.gst_pct === undefined ? null : Number(product.gst_pct),
        }
      : {}),
    pieces_per_pack: product.pieces_per_pack,
    hsn_code: product.hsn_code,
    image_urls: product.image_urls ?? [],
    colors,
    selected_sizes: sortedSelectedSizes,
    ...(includeWholesale
      ? {
          total_stock_packs: orderedVariants.reduce(
            (sum, v) => sum + Number(v.stock_packs ?? 0),
            0
          ),
        }
      : {}),
    created_at: product.created_at,
    updated_at: product.updated_at,
    variants: orderedVariants.map((v) => ({
      id: v.id,
      product_id: v.product_id,
      color: v.color,
      size: v.size,
      ...(includeWholesale ? { stock_packs: Number(v.stock_packs ?? 0) } : {}),
    })),
  };
}

export async function listCompanyProducts(
  tenantId: string,
  companyId: string,
  requesterRole: Role,
  options: { search?: string } = {}
) {
  const company = await prisma.company.findFirst({ where: { id: companyId, tenant_id: tenantId } });
  if (!company) {
    throw new HttpError(404, 'Company not found');
  }

  const q = options.search?.trim();
  const includeWholesale = isStaffRole(requesterRole);

  const products = await prisma.product.findMany({
    where: {
      tenant_id: tenantId,
      company_id: companyId,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { category: { name: { contains: q, mode: 'insensitive' } } },
              { variants: { some: { is_active: true, color: { contains: q, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      company_id: true,
      category_id: true,
      name: true,
      mrp: true,
      ...(includeWholesale
        ? { markdown_pct: true, rate: true, rate_is_manual: true, gst_pct: true }
        : {}),
      pieces_per_pack: true,
      hsn_code: true,
      image_urls: true,
      created_at: true,
      updated_at: true,
      company: { select: { id: true, name: true, image_url: true } },
      category: { select: { id: true, name: true, sizes: true } },
      variants: {
        where: { is_active: true },
        select: {
          id: true,
          product_id: true,
          color: true,
          size: true,
          ...(includeWholesale ? { stock_packs: true } : {}),
        },
        orderBy: [{ color: 'asc' }, { size: 'asc' }],
      },
    },
    orderBy: [{ category: { name: 'asc' } }, { name: 'asc' }],
  });

  return {
    company: {
      id: company.id,
      name: company.name,
      image_url: company.image_url,
    },
    products: products.map((p) =>
      serializeProduct(
        {
          ...p,
          markdown_pct: (p as { markdown_pct?: number | null }).markdown_pct ?? null,
        },
        requesterRole
      )
    ),
  };
}

export async function createProductRecord(tenantId: string, rawBody: unknown, actorId?: string) {
  const parsed = productCreateSchema.parse(rawBody);
  const pricing = resolveProductPricing({
    mrp: parsed.mrp ?? null,
    markdown_pct: parsed.markdown_pct ?? null,
    rate: parsed.rate ?? null,
  });
  const colors = normalizeUniqueList(parsed.colors);
  const selectedSizes = normalizeUniqueList(parsed.selected_sizes);

  if (colors.length === 0) {
    throw new HttpError(400, 'Add at least one valid color');
  }
  if (selectedSizes.length === 0) {
    throw new HttpError(400, 'Select at least one valid size');
  }

  const createdProduct = await prisma.$transaction(async (tx) => {
    const [company, category] = await Promise.all([
      tx.company.findFirst({ where: { id: parsed.company_id, tenant_id: tenantId } }),
      tx.category.findFirst({ where: { id: parsed.category_id, tenant_id: tenantId } }),
    ]);

    if (!company) {
      throw new HttpError(404, 'Selected company not found');
    }
    if (!category) {
      throw new HttpError(404, 'Selected category not found');
    }

    const allowedSizes = new Set(category.sizes);
    for (const sz of selectedSizes) {
      if (!allowedSizes.has(sz)) {
        throw new HttpError(
          400,
          `Size "${sz}" is not defined under category "${category.name}"`
        );
      }
    }

    const variantsToCreate: Array<{
      tenant_id: string;
      color: string;
      size: string;
      stock_packs: number;
    }> = [];
    for (const color of colors) {
      for (const size of selectedSizes) {
        variantsToCreate.push({ tenant_id: tenantId, color, size, stock_packs: 0 });
      }
    }

    try {
      const created = await tx.product.create({
        data: {
          tenant_id: tenantId,
          company_id: parsed.company_id,
          category_id: parsed.category_id,
          name: parsed.name,
          ...pricingToData(pricing),
          gst_pct: toDecimalOrNull(parsed.gst_pct ?? null),
          pieces_per_pack: parsed.pieces_per_pack,
          hsn_code: parsed.hsn_code,
          image_urls: parsed.image_urls,
          variants: {
            createMany: {
              data: variantsToCreate,
            },
          },
        },
        include: {
          company: { select: { id: true, name: true, image_url: true } },
          category: { select: { id: true, name: true, sizes: true } },
          variants: {
            where: { is_active: true },
            orderBy: [{ color: 'asc' }, { size: 'asc' }],
          },
        },
      });

      if (actorId) {
        await tx.activityLog.create({
          data: {
            tenant_id: tenantId,
            actor_id: actorId,
            action_type: 'CREATE_PRODUCT',
            entity_type: 'PRODUCT',
            entity_id: created.id,
            details_json: {
              company_name: company.name,
              product_name: created.name,
              variants_count: created.variants.length,
              mrp: pricing.mrp,
              markdown_pct: pricing.markdown_pct,
              rate: pricing.rate,
              rate_is_manual: pricing.rate_is_manual,
            },
          },
        });
      }

      return created;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new HttpError(
          409,
          `Product "${parsed.name}" already exists under company "${company.name}"`
        );
      }
      throw err;
    }
  });

  emitInventoryUpdated(tenantId);
  return serializeProduct(createdProduct, Role.ADMIN);
}

export async function updateProductRecord(
  tenantId: string,
  productId: string,
  rawBody: unknown,
  actorId?: string
) {
  const parsed = productUpdateSchema.parse(rawBody);

  const updatedProduct = await prisma.$transaction(async (tx) => {
    const existing = await tx.product.findFirst({
      where: { id: productId, tenant_id: tenantId },
      include: {
        category: true,
        variants: true,
      },
    });
    if (!existing) {
      throw new HttpError(404, 'Product not found');
    }

    const targetCategoryId = parsed.category_id ?? existing.category_id;
    const category =
      targetCategoryId === existing.category_id
        ? existing.category
        : await tx.category.findFirst({ where: { id: targetCategoryId, tenant_id: tenantId } });

    if (!category) {
      throw new HttpError(404, 'Selected category not found');
    }

    if (parsed.company_id && parsed.company_id !== existing.company_id) {
      const comp = await tx.company.findFirst({ where: { id: parsed.company_id, tenant_id: tenantId } });
      if (!comp) throw new HttpError(404, 'Selected company not found');
    }

    if (parsed.colors !== undefined || parsed.selected_sizes !== undefined) {
      const activeVariants = existing.variants.filter((v) => v.is_active);
      const nextColors =
        parsed.colors !== undefined
          ? normalizeUniqueList(parsed.colors)
          : Array.from(new Set(activeVariants.map((v) => v.color)));

      const nextSizes =
        parsed.selected_sizes !== undefined
          ? normalizeUniqueList(parsed.selected_sizes)
          : Array.from(new Set(activeVariants.map((v) => v.size)));

      const allowedSizes = new Set(category.sizes);
      for (const sz of nextSizes) {
        if (!allowedSizes.has(sz)) {
          throw new HttpError(
            400,
            `Size "${sz}" is not defined under category "${category.name}"`
          );
        }
      }

      const existingMap = new Map(
        existing.variants.map((v) => [`${v.color.toUpperCase()}::${v.size}`, v])
      );
      const desiredKeys = new Set<string>();
      const toCreate: Array<{ tenant_id: string; product_id: string; color: string; size: string; stock_packs: number }> = [];

      for (const color of nextColors) {
        for (const size of nextSizes) {
          const key = `${color.toUpperCase()}::${size}`;
          desiredKeys.add(key);
          const match = existingMap.get(key);
          if (!match) {
            toCreate.push({
              tenant_id: tenantId,
              product_id: productId,
              color,
              size,
              stock_packs: 0,
            });
          } else if (!match.is_active || match.color !== color) {
            await tx.productVariant.update({
              where: { id: match.id },
              data: {
                color,
                is_active: true,
              },
            });
          }
        }
      }

      const toDelete = activeVariants.filter(
        (v) => !desiredKeys.has(`${v.color.toUpperCase()}::${v.size}`)
      );

      if (toDelete.length > 0) {
        const delIds = toDelete.map((v) => v.id);
        const [usedOrders, usedPending] = await Promise.all([
          tx.orderItem.count({ where: { tenant_id: tenantId, variant_id: { in: delIds } } }),
          tx.pendingOrderItem.count({ where: { tenant_id: tenantId, variant_id: { in: delIds } } }),
        ]);
        if (usedOrders > 0 || usedPending > 0) {
          throw new HttpError(
            409,
            'Cannot remove color/size combinations that are already referenced by orders or pending queue items'
          );
        }
        await tx.productVariant.deleteMany({
          where: { tenant_id: tenantId, id: { in: delIds } },
        });
      }

      if (toCreate.length > 0) {
        await tx.productVariant.createMany({ data: toCreate });
      }
    }

    const pricingTouched =
      parsed.mrp !== undefined || parsed.markdown_pct !== undefined || parsed.rate !== undefined;
    const nextPricing = pricingTouched
      ? resolveProductPricing({
          mrp:
            parsed.mrp !== undefined
              ? parsed.mrp
              : existing.mrp === null
                ? null
                : Number(existing.mrp),
          markdown_pct:
            parsed.markdown_pct !== undefined ? parsed.markdown_pct : existing.markdown_pct,
          rate:
            parsed.rate !== undefined
              ? parsed.rate
              : existing.rate_is_manual && existing.rate !== null
                ? Number(existing.rate)
                : null,
        })
      : null;

    try {
      const updated = await tx.product.update({
        where: { id: productId },
        data: {
          ...(parsed.company_id !== undefined ? { company_id: parsed.company_id } : {}),
          ...(parsed.category_id !== undefined ? { category_id: parsed.category_id } : {}),
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(nextPricing ? pricingToData(nextPricing) : {}),
          ...(parsed.gst_pct !== undefined ? { gst_pct: toDecimalOrNull(parsed.gst_pct) } : {}),
          ...(parsed.pieces_per_pack !== undefined
            ? { pieces_per_pack: parsed.pieces_per_pack }
            : {}),
          ...(parsed.hsn_code !== undefined ? { hsn_code: parsed.hsn_code } : {}),
          ...(parsed.image_urls !== undefined ? { image_urls: parsed.image_urls } : {}),
        },
        include: {
          company: { select: { id: true, name: true, image_url: true } },
          category: { select: { id: true, name: true, sizes: true } },
          variants: {
            where: { is_active: true },
            orderBy: [{ color: 'asc' }, { size: 'asc' }],
          },
        },
      });

      if (actorId) {
        await tx.activityLog.create({
          data: {
            tenant_id: tenantId,
            actor_id: actorId,
            action_type: 'UPDATE_PRODUCT',
            entity_type: 'PRODUCT',
            entity_id: productId,
            details_json: {
              product_name: updated.name,
              ...(nextPricing
                ? {
                    mrp: nextPricing.mrp,
                    markdown_pct: nextPricing.markdown_pct,
                    rate: nextPricing.rate,
                    rate_is_manual: nextPricing.rate_is_manual,
                  }
                : {}),
            },
          },
        });
      }

      return updated;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new HttpError(409, `Product "${parsed.name}" already exists for this company`);
      }
      throw err;
    }
  });

  emitInventoryUpdated(tenantId);
  return serializeProduct(updatedProduct, Role.ADMIN);
}

export async function deleteProductRecord(tenantId: string, productId: string) {
  const existing = await prisma.product.findFirst({ where: { id: productId, tenant_id: tenantId } });
  if (!existing) {
    throw new HttpError(404, 'Product not found');
  }

  const [usedOrders, usedPending] = await Promise.all([
    prisma.orderItem.count({ where: { tenant_id: tenantId, variant: { product_id: productId } } }),
    prisma.pendingOrderItem.count({ where: { tenant_id: tenantId, variant: { product_id: productId } } }),
  ]);
  if (usedOrders > 0 || usedPending > 0) {
    throw new HttpError(
      409,
      `Cannot delete "${existing.name}" because it is referenced by existing orders or pending items`
    );
  }

  await prisma.product.delete({ where: { id: productId } });
  emitInventoryUpdated(tenantId);
}

export async function listStockProducts(tenantId: string, filters: StockProductFilterOptions = {}) {
  const q = filters.search?.trim();

  const products = await prisma.product.findMany({
    where: {
      tenant_id: tenantId,
      ...(filters.companyId ? { company_id: filters.companyId } : {}),
      ...(filters.categoryId ? { category_id: filters.categoryId } : {}),
      ...(filters.productId ? { id: filters.productId } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { company: { name: { contains: q, mode: 'insensitive' } } },
              { category: { name: { contains: q, mode: 'insensitive' } } },
              { variants: { some: { is_active: true, color: { contains: q, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    },
    include: {
      company: { select: { id: true, name: true, image_url: true } },
      category: { select: { id: true, name: true, sizes: true } },
      variants: {
        where: {
          is_active: true,
          ...(filters.color ? { color: filters.color } : {}),
        },
        orderBy: [{ color: 'asc' }, { size: 'asc' }],
      },
    },
    orderBy: [{ company: { name: 'asc' } }, { name: 'asc' }],
  });

  return products.map((p) => serializeProduct(p, Role.ADMIN));
}

export async function getStockProductDetail(tenantId: string, productId: string) {
  const product = await prisma.product.findFirst({
    where: { id: productId, tenant_id: tenantId },
    include: {
      company: { select: { id: true, name: true, image_url: true } },
      category: { select: { id: true, name: true, sizes: true } },
      variants: {
        where: { is_active: true },
        orderBy: [{ color: 'asc' }, { size: 'asc' }],
      },
    },
  });

  if (!product) {
    throw new HttpError(404, 'Product not found');
  }

  return serializeProduct(product, Role.ADMIN);
}

export async function updateProductStock(
  tenantId: string,
  productId: string,
  rawBody: unknown,
  actorId: string
) {
  const parsed = updateProductStockSchema.parse(rawBody);

  const res = await prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({
      where: { id: productId, tenant_id: tenantId },
      include: {
        company: { select: { id: true, name: true, image_url: true } },
        category: { select: { id: true, name: true, sizes: true } },
        variants: { where: { is_active: true } },
      },
    });
    if (!product) {
      throw new HttpError(404, 'Product not found');
    }

    const byId = new Map(product.variants.map((v) => [v.id, v]));
    const byColorSize = new Map(
      product.variants.map((v) => [`${v.color.toUpperCase()}::${v.size}`, v])
    );

    const targets = new Map<string, number>();

    for (const u of parsed.updates) {
      if (!byId.has(u.variant_id)) {
        throw new HttpError(404, `Variant "${u.variant_id}" does not belong to this product`);
      }
      targets.set(u.variant_id, u.stock_packs);
    }

    for (const v of parsed.variants) {
      const match = byColorSize.get(`${v.color.toUpperCase()}::${v.size}`);
      if (!match) {
        throw new HttpError(
          404,
          `Variant (${v.color} / ${v.size}) does not exist on "${product.name}"`
        );
      }
      targets.set(match.id, v.stock_packs);
    }

    const entries = Array.from(targets.entries());
    await Promise.all(
      entries.map(([variantId, stockPacks]) =>
        tx.productVariant.update({
          where: { id: variantId },
          data: { stock_packs: stockPacks },
        })
      )
    );

    const [reloaded, logEntry] = await Promise.all([
      tx.product.findFirstOrThrow({
        where: { id: productId, tenant_id: tenantId },
        include: {
          company: { select: { id: true, name: true, image_url: true } },
          category: { select: { id: true, name: true, sizes: true } },
          variants: {
            where: { is_active: true },
            orderBy: [{ color: 'asc' }, { size: 'asc' }],
          },
        },
      }),
      tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'UPDATE_STOCK',
          entity_type: 'PRODUCT',
          entity_id: productId,
          details_json: {
            company_name: product.company.name,
            product_name: product.name,
            updated_variants: targets.size,
          },
        },
      }),
    ]);

    return { reloaded, updated_count: targets.size, logEntry };
  });

  emitInventoryUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'UPDATE_STOCK',
    entity_type: 'PRODUCT',
    entity_id: productId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return {
    product: serializeProduct(res.reloaded, Role.ADMIN),
    updated_count: res.updated_count,
  };
}

export async function listOrderCatalogProducts(tenantId: string) {
  const products = await prisma.product.findMany({
    where: { tenant_id: tenantId },
    select: {
      id: true,
      company_id: true,
      category_id: true,
      name: true,
      mrp: true,
      markdown_pct: true,
      rate: true,
      rate_is_manual: true,
      gst_pct: true,
      pieces_per_pack: true,
      hsn_code: true,
      image_urls: true,
      created_at: true,
      updated_at: true,
      company: { select: { id: true, name: true, image_url: true } },
      category: { select: { id: true, name: true, sizes: true } },
      variants: {
        where: { is_active: true },
        select: {
          id: true,
          product_id: true,
          color: true,
          size: true,
          stock_packs: true,
        },
        orderBy: [{ color: 'asc' }, { size: 'asc' }],
      },
    },
    orderBy: [{ company: { name: 'asc' } }, { name: 'asc' }],
  });

  return products
    .filter((p) => p.variants.length > 0)
    .map((p) => serializeProduct(p, Role.ADMIN));
}
