import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Role } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Master Pending Sheet (Size Matrix) & Excel/PDF Exports', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_A = 'tenant-pending-a';
  const TENANT_B = 'tenant-pending-b';
  const ADMIN_A = '33333333-3333-4333-8333-333333333301';

  const makeRow = (opts: {
    id: string;
    tenant_id: string;
    orderId: string;
    orderNo: string;
    partyId: string;
    partyName: string;
    companyId: string;
    companyName: string;
    productId: string;
    productName: string;
    piecesPerPack: number;
    color: string;
    size: string;
    packs: number;
    stockPacks?: number;
  }) => ({
    id: opts.id,
    tenant_id: opts.tenant_id,
    party_id: opts.partyId,
    unfulfilled_packs: opts.packs,
    created_at: new Date('2026-12-20T06:00:00.000Z'),
    order: {
      id: opts.orderId,
      order_number: opts.orderNo,
      status: 'BILLED',
      created_at: new Date('2026-12-20T06:00:00.000Z'),
    },
    party: {
      id: opts.partyId,
      firm_name: opts.partyName,
      owner_name: 'Owner',
      mobile: '9800000000',
    },
    variant: {
      id: `var-${opts.id}`,
      color: opts.color,
      size: opts.size,
      stock_packs: opts.stockPacks ?? 0,
      product: {
        id: opts.productId,
        name: opts.productName,
        pieces_per_pack: opts.piecesPerPack,
        image_urls: [],
        company: {
          id: opts.companyId,
          name: opts.companyName,
        },
      },
    },
  });

  const pendingStore = [
    // Brand: Lux, Product: Venus (6 pcs/pack) across 2 parties and 2 colors
    makeRow({
      id: 'p1',
      tenant_id: TENANT_A,
      orderId: 'o1',
      orderNo: 'ORD-101',
      partyId: 'pt1',
      partyName: 'Sharma Garments',
      companyId: 'c-lux',
      companyName: 'Lux',
      productId: 'prod-venus',
      productName: 'Venus',
      piecesPerPack: 6,
      color: 'White',
      size: '34',
      packs: 5,
    }),
    makeRow({
      id: 'p2',
      tenant_id: TENANT_A,
      orderId: 'o2',
      orderNo: 'ORD-102',
      partyId: 'pt2',
      partyName: 'Patel Traders',
      companyId: 'c-lux',
      companyName: 'Lux',
      productId: 'prod-venus',
      productName: 'Venus',
      piecesPerPack: 6,
      color: 'Black',
      size: '34',
      packs: 3,
    }),
    makeRow({
      id: 'p3',
      tenant_id: TENANT_A,
      orderId: 'o1',
      orderNo: 'ORD-101',
      partyId: 'pt1',
      partyName: 'Sharma Garments',
      companyId: 'c-lux',
      companyName: 'Lux',
      productId: 'prod-venus',
      productName: 'Venus',
      piecesPerPack: 6,
      color: 'White',
      size: '32',
      packs: 4,
    }),
    // Second Brand: Jockey, Product: Classic (3 pcs/pack) with letter sizes
    makeRow({
      id: 'p4',
      tenant_id: TENANT_A,
      orderId: 'o3',
      orderNo: 'ORD-103',
      partyId: 'pt2',
      partyName: 'Patel Traders',
      companyId: 'c-jockey',
      companyName: 'Jockey',
      productId: 'prod-classic',
      productName: 'Classic',
      piecesPerPack: 3,
      color: 'Navy',
      size: 'XL',
      packs: 2,
    }),
    makeRow({
      id: 'p5',
      tenant_id: TENANT_A,
      orderId: 'o3',
      orderNo: 'ORD-103',
      partyId: 'pt2',
      partyName: 'Patel Traders',
      companyId: 'c-jockey',
      companyName: 'Jockey',
      productId: 'prod-classic',
      productName: 'Classic',
      piecesPerPack: 3,
      color: 'Navy',
      size: 'M',
      packs: 6,
    }),
    // Tenant B row (must NEVER leak into Tenant A)
    makeRow({
      id: 'p-b1',
      tenant_id: TENANT_B,
      orderId: 'ob1',
      orderNo: 'ORD-B99',
      partyId: 'pt-b1',
      partyName: 'Secret Tenant B Party',
      companyId: 'c-secret',
      companyName: 'SecretBrand',
      productId: 'prod-secret',
      productName: 'SecretItem',
      piecesPerPack: 10,
      color: 'Red',
      size: '40',
      packs: 99,
    }),
  ];

  const orig = {
    userFindUnique: prisma.user.findUnique,
    rolePermFindMany: prisma.rolePermission.findMany,
    shopSettingsFindUnique: prisma.shopSettings.findUnique,
    pendingFindMany: prisma.pendingOrderItem.findMany,
  };

  before(async () => {
    invalidatePermissionCache();

    (prisma.user as unknown as Record<string, unknown>).findUnique = async ({
      where,
    }: {
      where: { id?: string };
    }) => {
      if (where.id === ADMIN_A) {
        return {
          id: ADMIN_A,
          tenant_id: TENANT_A,
          tenant: {
            id: TENANT_A,
            slug: 'alpha-shop',
            shop_name: 'Alpha Wholesale',
            status: 'ACTIVE',
            plan: 'FREE_TRIAL',
            trial_ends_at: null,
            shop_settings: null,
          },
          username: 'admin',
          role: Role.ADMIN,
          profile_completed: true,
          is_active: true,
          token_version: 0,
        };
      }
      return null;
    };

    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = async () => [];

    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = async () => ({
      firm_name: 'Alpha Wholesale Mart',
    });

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) => {
      return pendingStore.filter((r) => !where?.tenant_id || r.tenant_id === where.tenant_id);
    };

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    (prisma.user as unknown as Record<string, unknown>).findUnique = orig.userFindUnique;
    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = orig.rolePermFindMany;
    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = orig.shopSettingsFindUnique;
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findMany = orig.pendingFindMany;
    invalidatePermissionCache();
  });

  it('aggregates matrix accurately (Product-Wise & Product+Color), filters by brand, enforces tenant isolation, and exports valid Excel & PDF files', async () => {
    const cookie = `${AUTH_COOKIE_NAME}=${signAuthToken({
      sub: ADMIN_A,
      role: Role.ADMIN,
      tv: 0,
      tid: TENANT_A,
    })}`;

    // 1. Default Product-Wise list returns companies filter & excludes Tenant B
    const listRes = await fetch(`${baseUrl}/api/pending-items`, { headers: { Cookie: cookie } });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.deepEqual(
      listJson.filters.companies.map((c: { name: string }) => c.name),
      ['Jockey', 'Lux']
    );

    // 2. Matrix Product-Wise (groupByColor=false)
    const matRes = await fetch(`${baseUrl}/api/pending-items/matrix`, {
      headers: { Cookie: cookie },
    });
    assert.equal(matRes.status, 200);
    const mat = await matRes.json();

    // Natural size order: numeric ascending (32, 34) then apparel sizes (M, XL)
    assert.deepEqual(mat.sizes, ['32', '34', 'M', 'XL']);
    assert.equal(mat.rows.length, 2); // Jockey Classic, Lux Venus (Tenant B excluded!)
    assert.equal(mat.rows[0].companyName, 'Jockey');
    assert.equal(mat.rows[0].totalPendingPacks, 8);
    assert.equal(mat.rows[0].totalPendingPieces, 24); // 8 * 3
    assert.equal(mat.rows[1].companyName, 'Lux');
    assert.equal(mat.rows[1].sizeTotals['32'], 4);
    assert.equal(mat.rows[1].sizeTotals['34'], 8); // 5 (Sharma) + 3 (Patel)
    assert.equal(mat.rows[1].sizeBreakdowns['34'].length, 2);
    assert.equal(mat.rows[1].totalPendingPacks, 12);
    assert.equal(mat.rows[1].totalPendingPieces, 72); // 12 * 6
    assert.equal(mat.rows[1].partyCount, 2);

    assert.deepEqual(mat.totals.columnTotals, { '32': 4, '34': 8, M: 6, XL: 2 });
    assert.equal(mat.totals.grandTotalPacks, 20);
    assert.equal(mat.totals.grandTotalPieces, 96);

    // 3. Matrix Product + Color (groupByColor=true)
    const colorRes = await fetch(`${baseUrl}/api/pending-items/matrix?groupByColor=true`, {
      headers: { Cookie: cookie },
    });
    assert.equal(colorRes.status, 200);
    const colorMat = await colorRes.json();
    assert.equal(colorMat.rows.length, 3); // Jockey/Classic/Navy, Lux/Venus/Black, Lux/Venus/White
    assert.equal(colorMat.totals.grandTotalPacks, 20);

    // 4. companyId filter isolates a single brand (Lux)
    const brandRes = await fetch(`${baseUrl}/api/pending-items/matrix?companyId=c-lux`, {
      headers: { Cookie: cookie },
    });
    assert.equal(brandRes.status, 200);
    const brandMat = await brandRes.json();
    assert.equal(brandMat.rows.length, 1);
    assert.equal(brandMat.rows[0].companyName, 'Lux');
    assert.deepEqual(brandMat.sizes, ['32', '34']);
    assert.equal(brandMat.totals.grandTotalPacks, 12);
    assert.equal(brandMat.totals.grandTotalPieces, 72);

    // 5. Excel export (.xlsx)
    const xlsxRes = await fetch(
      `${baseUrl}/api/pending-items/export/matrix.xlsx?companyId=c-lux&groupByColor=true`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(xlsxRes.status, 200);
    assert.match(
      xlsxRes.headers.get('content-type') ?? '',
      /spreadsheetml\.sheet/
    );
    assert.match(
      xlsxRes.headers.get('content-disposition') ?? '',
      /Master_Pending_Sheet_.*\.xlsx/
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      Buffer.from(await xlsxRes.arrayBuffer()) as unknown as Parameters<typeof wb.xlsx.load>[0]
    );
    const ws = wb.worksheets[0];
    assert.match(String(ws.getCell(1, 1).value), /Alpha Wholesale Mart/);
    // Header row is Row 4: Sr., Brand / Company, Product, Color, 32, 34, Total Packs, Total Pcs
    assert.equal(ws.getRow(4).getCell(4).value, 'Color');
    assert.equal(ws.getRow(4).getCell(5).value, '32');
    assert.equal(ws.getRow(4).getCell(6).value, '34');
    // Footer Grand Total row is Row 7 (2 color rows at 5, 6)
    assert.equal(ws.getRow(7).getCell(2).value, 'GRAND TOTAL');
    assert.equal(ws.getRow(7).getCell(5).value, 4);
    assert.equal(ws.getRow(7).getCell(6).value, 8);
    assert.equal(ws.getRow(7).getCell(7).value, 12);
    assert.equal(ws.getRow(7).getCell(8).value, 72);

    // 6. PDF export (.pdf)
    const pdfRes = await fetch(`${baseUrl}/api/pending-items/export/matrix.pdf`, {
      headers: { Cookie: cookie },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.match(
      pdfRes.headers.get('content-disposition') ?? '',
      /Master_Pending_Sheet_.*\.pdf/
    );
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.length > 500);
    assert.equal(pdfBuf.subarray(0, 4).toString(), '%PDF');
  });
});
