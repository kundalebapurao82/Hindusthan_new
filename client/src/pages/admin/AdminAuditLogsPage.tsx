import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, ExternalLink } from 'lucide-react';
import { OrderDetailModal } from '../../components/OrderDetailModal';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { apiFetch } from '../../lib/api';
import { formatIstDateTime } from '../../utils/orderStatus';

interface AuditLogDto {
  id: string;
  actor_id: string;
  actor_username: string;
  actor_role: 'SUPER_ADMIN' | 'ADMIN' | 'WORKER';
  actor_name: string;
  action_type: string;
  entity_type: string | null;
  entity_id: string | null;
  details_json: Record<string, unknown> | null;
  timestamp: string;
}

const ACTION_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  CREATE_ORDER: {
    label: 'Order Created',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  BILL_ORDER: {
    label: 'Billed',
    badgeClass: 'bg-violet-100 text-violet-800 border-violet-200',
  },
  DISPATCH_ORDER: {
    label: 'Dispatched',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  DELETE_PENDING_ITEM: {
    label: 'Pending Cleared',
    badgeClass: 'bg-slate-200 text-slate-800 border-slate-300',
  },
  CREATE_PARTY: {
    label: 'Party Added',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  UPDATE_PARTY: {
    label: 'Party Updated',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  DELETE_PARTY: {
    label: 'Party Deleted',
    badgeClass: 'bg-red-100 text-red-700 border-red-200',
  },
  CREATE_PRODUCT: {
    label: 'Product Added',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  UPDATE_PRODUCT: {
    label: 'Product Updated',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  UPDATE_STOCK: {
    label: 'Stock Updated',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  UPDATE_CATEGORY: {
    label: 'Category Updated',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  },
  DELETE_USER_ACCOUNT: {
    label: 'Account Deleted',
    badgeClass: 'bg-red-100 text-red-700 border-red-200',
  },
};

const asStr = (val: unknown): string => (typeof val === 'string' ? val.trim() : '');
const asNum = (val: unknown): number | null => {
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
};

const fmtCurrency = (value: number) =>
  `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function formatAuditLog(log: AuditLogDto): {
  description: string;
  orderNumber: string | null;
  orderId: string | null;
} {
  const d = log.details_json ?? {};
  const orderNumber = asStr(d.order_number) || null;
  const orderId = log.entity_type === 'ORDER' && log.entity_id ? log.entity_id : null;

  switch (log.action_type) {
    case 'CREATE_ORDER': {
      const firm = asStr(d.party_firm_name);
      const totalPacks = asNum(d.total_packs);
      return {
        description: `Created order ${orderNumber ?? ''}${firm ? ` for ${firm}` : ''}${totalPacks !== null ? ` (${totalPacks} pack(s))` : ''}.`.trim(),
        orderNumber,
        orderId,
      };
    }

    case 'BILL_ORDER': {
      const invNo = asStr(d.invoice_no);
      const firm = asStr(d.party_firm_name);
      const grandTotal = asNum(d.grand_total);
      const discountPct = asNum(d.discount_pct);
      const invPart = invNo ? ` — Invoice #${invNo}` : '';
      const amtParts: string[] = [];
      if (grandTotal !== null) amtParts.push(fmtCurrency(grandTotal));
      if (discountPct !== null && discountPct > 0) amtParts.push(`${discountPct}% discount`);
      return {
        description: `Billed order ${orderNumber ?? ''}${firm ? ` (${firm})` : ''}${invPart}${amtParts.length ? ` • ${amtParts.join(', ')}` : ''}.`.trim(),
        orderNumber,
        orderId,
      };
    }

    case 'DISPATCH_ORDER': {
      const transport = asStr(d.transport_name);
      const parcels = asNum(d.no_of_parcels);
      const via = transport ? ` via ${transport}` : '';
      const parcelNote = parcels ? ` (${parcels} parcel${parcels === 1 ? '' : 's'})` : '';
      return {
        description: `Dispatched order ${orderNumber ?? ''}${via}${parcelNote}.`.trim(),
        orderNumber,
        orderId,
      };
    }

    case 'DELETE_PENDING_ITEM': {
      const scope = asStr(d.scope);
      const clearedCount = asNum(d.cleared_items_count);
      const clearedPacks = asNum(d.cleared_packs);

      if (scope === 'PARTY' || scope === 'RETAILER') {
        const shop = asStr(d.party_firm_name) || asStr(d.retailer_shop_name) || 'party';
        return {
          description: `Cleared ${clearedPacks ?? 0} pending pack(s) across ${clearedCount ?? 0} item(s) for ${shop}.`,
          orderNumber: null,
          orderId: null,
        };
      }
      if (scope === 'PRODUCT') {
        const comp = asStr(d.company_name);
        const prod = asStr(d.product_name) || 'product';
        const fullProd = comp ? `${comp} — ${prod}` : prod;
        return {
          description: `Cleared ${clearedPacks ?? 0} pending pack(s) across ${clearedCount ?? 0} item(s) for ${fullProd}.`,
          orderNumber: null,
          orderId: null,
        };
      }
      if (log.entity_type === 'ORDER') {
        return {
          description: `Cleared all ${clearedCount ?? ''} pending queue item(s) from order ${orderNumber ?? ''}.`.trim(),
          orderNumber,
          orderId,
        };
      }
      const style = asStr(d.item_style);
      const color = asStr(d.color);
      const size = asStr(d.size_label);
      const packs = asNum(d.unfulfilled_packs);
      const variantLabel = [color, size].filter(Boolean).join(' / ');
      return {
        description: `Removed pending shortfall for ${style || 'item'}${variantLabel ? ` (${variantLabel})` : ''}${packs !== null ? ` — ${packs} pack(s)` : ''}${orderNumber ? ` from order ${orderNumber}` : ''}.`,
        orderNumber,
        orderId: null,
      };
    }

    case 'CREATE_PRODUCT': {
      const comp = asStr(d.company_name);
      const prod = asStr(d.product_name);
      const count = asNum(d.variants_count);
      const fullProd = [comp, prod].filter(Boolean).join(' — ');
      return {
        description: `Added product ${fullProd || 'new product'}${count !== null ? ` with ${count} variant(s)` : ''}.`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'UPDATE_PRODUCT': {
      const prod = asStr(d.product_name);
      return {
        description: `Updated product ${prod || 'details'}.`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'UPDATE_STOCK': {
      const comp = asStr(d.company_name);
      const prod = asStr(d.product_name);
      const count = asNum(d.updated_variants);
      const fullProd = [comp, prod].filter(Boolean).join(' — ');
      return {
        description: `Updated stock for ${fullProd || 'product'}${count !== null ? ` (${count} variant${count === 1 ? '' : 's'} updated)` : ''}.`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'UPDATE_CATEGORY': {
      const oldName = asStr(d.old_name);
      const newName = asStr(d.new_name);
      const newSizes = Array.isArray(d.new_sizes) ? d.new_sizes.map(String) : [];
      const archived = asNum(d.deactivated_variants) ?? 0;
      const renamedPart =
        oldName && newName && oldName !== newName
          ? `"${oldName}" → "${newName}"`
          : `"${newName || oldName || 'category'}"`;
      const sizeNote = newSizes.length > 0 ? ` (${newSizes.length} sizes)` : '';
      const archNote = archived > 0 ? `, archived ${archived} old variant(s)` : '';
      return {
        description: `Updated category ${renamedPart}${sizeNote}${archNote}.`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'CREATE_PARTY': {
      const firm = asStr(d.firm_name);
      return {
        description: `Added Party "${firm || 'Party'}".`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'UPDATE_PARTY': {
      const firm = asStr(d.firm_name);
      return {
        description: `Updated Party "${firm || 'Party'}".`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'DELETE_PARTY': {
      const firm = asStr(d.firm_name);
      return {
        description: `Deleted Party "${firm || 'Party'}".`,
        orderNumber: null,
        orderId: null,
      };
    }

    case 'DELETE_USER_ACCOUNT': {
      const username = asStr(d.username);
      const role = asStr(d.role);
      return {
        description: `Deleted ${role ? `${role.toLowerCase()} ` : ''}account "${username || 'user'}".`,
        orderNumber: null,
        orderId: null,
      };
    }

    default:
      return {
        description: `${log.action_type.replace(/_/g, ' ').toLowerCase()} completed.`,
        orderNumber,
        orderId,
      };
  }
}

export function AdminAuditLogsPage() {
  const [actionFilter, setActionFilter] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-audit-logs', actionFilter],
    queryFn: () =>
      apiFetch<{ logs: AuditLogDto[] }>(
        `/api/admin/audit-logs${
          actionFilter ? `?actionType=${encodeURIComponent(actionFilter)}` : ''
        }`
      ),
  });

  const logs = data?.logs ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        icon={Activity}
        title="Audit Logs"
        subtitle="Track orders, billing, stock updates, parties, and staff account changes"
      />

      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="w-full sm:w-64">
            <CustomSelect
              ariaLabel="Filter audit actions"
              label="Filter Actions"
              value={actionFilter}
              onChange={setActionFilter}
              options={[
                { value: '', label: 'All Actions' },
                { value: 'CREATE_ORDER', label: 'Create Order' },
                { value: 'BILL_ORDER', label: 'Bill Order' },
                { value: 'DISPATCH_ORDER', label: 'Dispatch Order' },
                { value: 'DELETE_PENDING_ITEM', label: 'Clear Pending Queue' },
                { value: 'CREATE_PARTY', label: 'Party Added' },
                { value: 'UPDATE_PARTY', label: 'Party Updated' },
                { value: 'DELETE_PARTY', label: 'Party Deleted' },
                { value: 'UPDATE_STOCK', label: 'Update Stock' },
                { value: 'UPDATE_CATEGORY', label: 'Update Category' },
                { value: 'CREATE_PRODUCT', label: 'Create Product' },
                { value: 'UPDATE_PRODUCT', label: 'Update Product' },
                { value: 'DELETE_USER_ACCOUNT', label: 'Account Deleted' },
              ]}
            />
          </div>
        </div>

        {isLoading ? (
          <TableRowsSkeleton rows={7} cols={4} />
        ) : logs.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No activity recorded yet.
          </div>
        ) : (
          <>
            {/* Mobile Compact Cards (< md) */}
            <div className="md:hidden space-y-2.5">
              {logs.map((log) => {
                const meta = ACTION_META[log.action_type] ?? {
                  label: log.action_type.replace(/_/g, ' '),
                  badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                };
                const formatted = formatAuditLog(log);

                return (
                  <div
                    key={log.id}
                    className="border border-slate-200 rounded-xl p-3.5 bg-white space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatIstDateTime(log.timestamp)}
                      </span>
                    </div>

                    <p className="text-slate-800 font-medium leading-relaxed">
                      {formatted.description}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <span className="text-[11px] text-slate-600">
                        By <strong className="text-navy">{log.actor_name}</strong> ({log.actor_role})
                      </span>
                      {formatted.orderId && formatted.orderNumber && (
                        <button
                          type="button"
                          onClick={() => setSelectedOrderId(formatted.orderId)}
                          className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-navy hover:text-amberB2B hover:underline"
                        >
                          {formatted.orderNumber}
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Scannable Rows (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-100 text-slate-700 text-xs">
                  <tr>
                    <th className="text-left px-3 py-2.5">Action</th>
                    <th className="text-left px-3 py-2.5">Description</th>
                    <th className="text-left px-3 py-2.5">Order Ref</th>
                    <th className="text-left px-3 py-2.5">Performed By</th>
                    <th className="text-left px-3 py-2.5">IST Date &amp; Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {logs.map((log) => {
                    const meta = ACTION_META[log.action_type] ?? {
                      label: log.action_type.replace(/_/g, ' '),
                      badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                    };
                    const formatted = formatAuditLog(log);

                    return (
                      <tr key={log.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-xs sm:text-sm text-slate-800">
                          {formatted.description}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {formatted.orderId && formatted.orderNumber ? (
                            <button
                              type="button"
                              onClick={() => setSelectedOrderId(formatted.orderId)}
                              className="inline-flex items-center gap-1 font-mono text-xs font-bold text-navy hover:text-amberB2B hover:underline"
                            >
                              {formatted.orderNumber}
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="text-xs font-semibold text-navy">{log.actor_name}</div>
                          <div className="text-[11px] text-slate-500">{log.actor_role}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                          {formatIstDateTime(log.timestamp)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <OrderDetailModal
        orderId={selectedOrderId}
        viewerRole="ADMIN"
        onClose={() => setSelectedOrderId(null)}
      />
    </div>
  );
}
