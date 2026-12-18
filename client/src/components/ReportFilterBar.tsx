import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../lib/api';
import { CustomDatePicker } from './ui/CustomDatePicker';
import { CustomSelect } from './ui/CustomSelect';

export interface ReportFilterState {
  preset: 'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'custom';
  from: string;
  to: string;
  productId: string;
  categoryId: string;
  partyId: string;
}

export const DEFAULT_REPORT_FILTERS: ReportFilterState = {
  preset: 'this_month',
  from: '',
  to: '',
  productId: '',
  categoryId: '',
  partyId: '',
};

const PRESETS: Array<{ value: ReportFilterState['preset']; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'this_week', label: 'This Week' },
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: 'custom', label: 'Custom Range' },
];

/** Query string for the report APIs; null while a custom range is incomplete. */
export function reportQueryString(f: ReportFilterState): string | null {
  if (f.preset === 'custom' && (!f.from || !f.to)) return null;
  const p = new URLSearchParams({ preset: f.preset });
  if (f.preset === 'custom') {
    p.set('from', f.from);
    p.set('to', f.to);
  }
  if (f.productId) p.set('productId', f.productId);
  if (f.categoryId) p.set('categoryId', f.categoryId);
  if (f.partyId) p.set('partyId', f.partyId);
  return p.toString();
}

interface FilterOptions {
  products: Array<{ id: string; label: string }>;
  categories: Array<{ id: string; label: string }>;
  parties: Array<{ id: string; label: string }>;
}

/** One row of filters above the report (date range + product / category / party). */
export function ReportFilterBar({
  value,
  onChange,
}: {
  value: ReportFilterState;
  onChange: (next: ReportFilterState) => void;
}) {
  const { data } = useQuery({
    queryKey: ['report-filter-options'],
    queryFn: () => apiFetch<FilterOptions>('/api/reports/filters'),
    staleTime: 5 * 60_000,
  });
  const set = (patch: Partial<ReportFilterState>) => onChange({ ...value, ...patch });
  const opts = (list: Array<{ id: string; label: string }> | undefined, all: string) => [
    { value: '', label: all },
    ...(list ?? []).map((x) => ({ value: x.id, label: x.label })),
  ];
  const active = Boolean(value.productId || value.categoryId || value.partyId);

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-3 space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.value}
            type="button"
            onClick={() => set({ preset: p.value })}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              value.preset === p.value
                ? 'bg-navy text-white border-navy'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 items-end">
        {value.preset === 'custom' && (
          <>
            <div>
              <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">From</span>
              <CustomDatePicker ariaLabel="From date" value={value.from} onChange={(v) => set({ from: v })} placeholder="dd-mm-yyyy" />
            </div>
            <div>
              <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">To</span>
              <CustomDatePicker ariaLabel="To date" value={value.to} onChange={(v) => set({ to: v })} placeholder="dd-mm-yyyy" />
            </div>
          </>
        )}
        <div>
          <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Product</span>
          <CustomSelect searchable ariaLabel="Product" value={value.productId} onChange={(v) => set({ productId: v })} options={opts(data?.products, 'All products')} />
        </div>
        <div>
          <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Category</span>
          <CustomSelect searchable ariaLabel="Category" value={value.categoryId} onChange={(v) => set({ categoryId: v })} options={opts(data?.categories, 'All categories')} />
        </div>
        <div>
          <span className="block text-[11px] font-semibold text-slate-600 mb-0.5">Party</span>
          <CustomSelect searchable ariaLabel="Party" value={value.partyId} onChange={(v) => set({ partyId: v })} options={opts(data?.parties, 'All parties')} />
        </div>
        {active && (
          <button
            type="button"
            onClick={() => set({ productId: '', categoryId: '', partyId: '' })}
            className="justify-self-start px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
          >
            Clear filters
          </button>
        )}
      </div>
      {value.preset === 'custom' && (!value.from || !value.to) && (
        <p className="text-[11px] text-slate-500">Pick both dates to run the report.</p>
      )}
    </div>
  );
}
