import { OrderStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getIstMonthKey(date: Date): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getIstWindowBoundaries(now: Date) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const y = istNow.getUTCFullYear();
  const m = istNow.getUTCMonth();
  const d = istNow.getUTCDate();

  return {
    y,
    m,
    todayStart: new Date(Date.UTC(y, m, d) - IST_OFFSET_MS),
    tomorrowStart: new Date(Date.UTC(y, m, d + 1) - IST_OFFSET_MS),
    monthStart: new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS),
    nextMonthStart: new Date(Date.UTC(y, m + 1, 1) - IST_OFFSET_MS),
    sixMonthsStart: new Date(Date.UTC(y, m - 5, 1) - IST_OFFSET_MS),
  };
}

function createLast6MonthBuckets(y: number, m: number) {
  const months: Array<{
    key: string;
    month: string;
    primaryIds: Set<string>;
    secondaryIds: Set<string>;
  }> = [];
  const monthIndexMap = new Map<string, number>();

  for (let i = 5; i >= 0; i -= 1) {
    const midMonthUtc = new Date(Date.UTC(y, m - i, 15));
    const key = getIstMonthKey(midMonthUtc);
    const label = midMonthUtc.toLocaleString('en-US', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      year: 'numeric',
    });
    monthIndexMap.set(key, months.length);
    months.push({
      key,
      month: label,
      primaryIds: new Set<string>(),
      secondaryIds: new Set<string>(),
    });
  }

  return { months, monthIndexMap };
}

export async function getDashboardSummary(tenantId: string, now: Date = new Date()) {
  const {
    y,
    m,
    todayStart,
    tomorrowStart,
    monthStart,
    nextMonthStart,
    sixMonthsStart,
  } = getIstWindowBoundaries(now);

  const [
    toBill,
    billed,
    dispatchedToday,
    monthlyBilled,
    monthlyDispatched,
    chartOrders,
    productCount,
    partyCount,
  ] = await Promise.all([
    prisma.order.count({
      where: { tenant_id: tenantId, status: OrderStatus.TO_BILL },
    }),
    prisma.order.count({
      where: { tenant_id: tenantId, status: OrderStatus.BILLED },
    }),
    prisma.order.count({
      where: {
        tenant_id: tenantId,
        status: OrderStatus.DISPATCHED,
        dispatched_at: { gte: todayStart, lt: tomorrowStart },
      },
    }),
    prisma.order.count({
      where: {
        tenant_id: tenantId,
        billed_at: { gte: monthStart, lt: nextMonthStart },
      },
    }),
    prisma.order.count({
      where: {
        tenant_id: tenantId,
        status: OrderStatus.DISPATCHED,
        dispatched_at: { gte: monthStart, lt: nextMonthStart },
      },
    }),
    prisma.order.findMany({
      where: {
        tenant_id: tenantId,
        OR: [
          { billed_at: { gte: sixMonthsStart, lt: nextMonthStart } },
          { dispatched_at: { gte: sixMonthsStart, lt: nextMonthStart } },
        ],
      },
      select: {
        id: true,
        billed_at: true,
        dispatched_at: true,
      },
    }),
    prisma.product.count({ where: { tenant_id: tenantId } }),
    prisma.party.count({ where: { tenant_id: tenantId } }),
  ]);

  const { months, monthIndexMap } = createLast6MonthBuckets(y, m);

  for (const row of chartOrders) {
    if (row.billed_at && row.billed_at >= sixMonthsStart && row.billed_at < nextMonthStart) {
      const idx = monthIndexMap.get(getIstMonthKey(row.billed_at));
      if (idx !== undefined) months[idx].primaryIds.add(row.id);
    }
    if (
      row.dispatched_at &&
      row.dispatched_at >= sixMonthsStart &&
      row.dispatched_at < nextMonthStart
    ) {
      const idx = monthIndexMap.get(getIstMonthKey(row.dispatched_at));
      if (idx !== undefined) months[idx].secondaryIds.add(row.id);
    }
  }

  return {
    toBill,
    billed,
    dispatchedToday,
    monthlyBilled,
    monthlyDispatched,
    setupCounts: {
      products: productCount,
      parties: partyCount,
    },
    monthlyChart: months.map((bucket) => ({
      month: bucket.month,
      billed: bucket.primaryIds.size,
      dispatched: bucket.secondaryIds.size,
    })),
  };
}
