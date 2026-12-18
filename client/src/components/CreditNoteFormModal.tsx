import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCombobox } from 'downshift';
import { FileMinus, Search, Trash2, X } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import { fmtInr } from '../lib/invoiceSummary';

interface PartyOption {
  id: string;
  firm_name: string;
  owner_name: string;
  state: string;
  mobile: string;
}

interface ProductOption {
  variant_id: string;
  company_name: string;
  product_name: string;
  size: string;
  color: string;
  mrp: number | null;
  pieces_per_pack: number;
  stock_packs: number;
}

interface LineState extends ProductOption {
  packs: string;
  mrpInput: string;
}

export interface CreatedCreditNote {
  credit_note: { id: string; credit_note_no: string; total_amount: number };
  warning: string | null;
}

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const inputCls =
  'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-navy focus:outline-none focus:ring-2 focus:ring-navy';
const menuCls =
  'absolute z-20 left-0 right-0 mt-1 max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg text-sm';

/** Party name combo box: suggestions come from the database as the user types. */
function PartyCombobox({ value, onChange }: { value: PartyOption | null; onChange: (p: PartyOption | null) => void }) {
  const [input, setInput] = useState(value?.firm_name ?? '');
  const term = useDebounced(input);
  const { data, isFetching } = useQuery({
    queryKey: ['credit-note-parties', term],
    queryFn: () => apiFetch<{ parties: PartyOption[] }>(`/api/credit-notes/lookup/parties?q=${encodeURIComponent(term)}`),
    staleTime: 30_000,
  });
  const items = data?.parties ?? [];
  const { isOpen, getMenuProps, getInputProps, getItemProps, highlightedIndex, getLabelProps } = useCombobox<PartyOption>({
    items,
    inputValue: input,
    selectedItem: value,
    itemToString: (p) => p?.firm_name ?? '',
    onInputValueChange: ({ inputValue, type }) => {
      setInput(inputValue ?? '');
      if (type === useCombobox.stateChangeTypes.InputChange && value) onChange(null);
    },
    onSelectedItemChange: ({ selectedItem }) => onChange(selectedItem ?? null),
  });
  return (
    <div className="relative">
      <label {...getLabelProps()} className="block text-xs font-bold text-slate-700 mb-1">
        Party name
      </label>
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input {...getInputProps()} autoFocus className={`${inputCls} pl-8`} placeholder="Start typing the party name…" />
      </div>
      <ul {...getMenuProps()} className={isOpen ? menuCls : 'hidden'}>
        {isOpen && items.length === 0 && (
          <li className="px-3 py-2 text-slate-500">{isFetching ? 'Searching…' : 'No party found'}</li>
        )}
        {isOpen &&
          items.map((p, index) => (
            <li
              key={p.id}
              {...getItemProps({ item: p, index })}
              className={`px-3 py-2 cursor-pointer ${highlightedIndex === index ? 'bg-slate-100' : ''}`}
            >
              <div className="font-semibold text-navy">{p.firm_name}</div>
              <div className="text-[11px] text-slate-500">
                {[p.owner_name, p.state, p.mobile].filter(Boolean).join(' • ')}
              </div>
            </li>
          ))}
      </ul>
    </div>
  );
}

/** Product detail combo box: company, product name, size and MRP suggested from the database while typing. */
function ProductCombobox({ onPick, disabled }: { onPick: (p: ProductOption) => void; disabled?: boolean }) {
  const [input, setInput] = useState('');
  const term = useDebounced(input);
  const { data, isFetching } = useQuery({
    queryKey: ['credit-note-products', term],
    enabled: term.trim().length > 0,
    queryFn: () => apiFetch<{ products: ProductOption[] }>(`/api/credit-notes/lookup/products?q=${encodeURIComponent(term)}`),
    staleTime: 30_000,
  });
  const items = term.trim() ? data?.products ?? [] : [];
  const { isOpen, getMenuProps, getInputProps, getItemProps, highlightedIndex, getLabelProps } = useCombobox<ProductOption>({
    items,
    inputValue: input,
    selectedItem: null,
    itemToString: () => '',
    onInputValueChange: ({ inputValue }) => setInput(inputValue ?? ''),
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem) {
        onPick(selectedItem);
        setInput('');
      }
    },
  });
  return (
    <div className="relative">
      <label {...getLabelProps()} className="block text-xs font-bold text-slate-700 mb-1">
        Product detail (company, product name, size, MRP)
      </label>
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          {...getInputProps({ disabled })}
          className={`${inputCls} pl-8 disabled:bg-slate-100`}
          placeholder={disabled ? 'Select the party first' : 'Type company, product or size, e.g. "lacy xl"'}
        />
      </div>
      <ul {...getMenuProps()} className={isOpen && term.trim() ? menuCls : 'hidden'}>
        {isOpen && term.trim() && items.length === 0 && (
          <li className="px-3 py-2 text-slate-500">{isFetching ? 'Searching…' : 'No product found'}</li>
        )}
        {isOpen &&
          items.map((p, index) => (
            <li
              key={p.variant_id}
              {...getItemProps({ item: p, index })}
              className={`px-3 py-2 cursor-pointer grid grid-cols-[1fr_1.4fr_auto_auto] gap-3 items-center ${
                highlightedIndex === index ? 'bg-slate-100' : ''
              }`}
            >
              <span className="text-xs text-slate-600 truncate">{p.company_name}</span>
              <span className="font-semibold text-navy truncate">
                {p.product_name}
                {p.color && p.color.toLowerCase() !== 'default' ? <span className="text-slate-500 font-normal"> • {p.color}</span> : null}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-xs font-bold text-navy">{p.size}</span>
              <span className="text-xs tabular-nums text-slate-700 w-20 text-right">{p.mrp !== null ? `MRP ${fmtInr(p.mrp)}` : 'No MRP'}</span>
            </li>
          ))}
      </ul>
    </div>
  );
}

/** New credit note: party name → product details (type-ahead) → Generate invoice. Returned packs go back into stock. */
export function CreditNoteFormModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (res: CreatedCreditNote) => void;
}) {
  const queryClient = useQueryClient();
  const [party, setParty] = useState<PartyOption | null>(null);
  const [lines, setLines] = useState<LineState[]>([]);
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState<string | null>(null);
  useBackClose(open, onClose);

  useEffect(() => {
    if (!open) {
      setParty(null);
      setLines([]);
      setRemarks('');
      setError(null);
    }
  }, [open]);

  const computed = useMemo(
    () =>
      lines.map((l) => {
        const packs = Number(l.packs);
        const mrp = Number(l.mrpInput);
        const pcs = Number.isInteger(packs) && packs > 0 ? packs * l.pieces_per_pack : 0;
        const amount = pcs > 0 && Number.isFinite(mrp) && mrp > 0 ? Math.round(pcs * mrp * 100) / 100 : 0;
        return { pcs, amount, valid: pcs > 0 && mrp > 0 };
      }),
    [lines]
  );
  const total = computed.reduce((s, c) => s + c.amount, 0);
  const canSubmit = Boolean(party) && lines.length > 0 && computed.every((c) => c.valid);

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch<CreatedCreditNote>('/api/credit-notes', {
        method: 'POST',
        body: JSON.stringify({
          party_id: party!.id,
          remarks: remarks.trim() || null,
          items: lines.map((l) => ({ variant_id: l.variant_id, packs: Number(l.packs), mrp: Number(l.mrpInput) })),
        }),
      }),
    onSuccess: (res) => {
      for (const key of ['credit-notes', 'stock-products', 'stock-product-detail', 'worker-inventory', 'catalog-products', 'reports', 'company-products']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      onCreated(res);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not generate the credit note'),
  });

  if (!open) return null;

  const addProduct = (p: ProductOption) => {
    setError(null);
    setLines((prev) =>
      prev.some((x) => x.variant_id === p.variant_id)
        ? prev
        : [...prev, { ...p, packs: '1', mrpInput: p.mrp !== null ? String(p.mrp) : '' }]
    );
  };
  const updateLine = (id: string, patch: Partial<LineState>) =>
    setLines((prev) => prev.map((x) => (x.variant_id === id ? { ...x, ...patch } : x)));

  return (
    <div className="fixed inset-0 z-[64] bg-slate-900/60 flex items-center justify-center p-2 sm:p-4" onClick={onClose} role="dialog" aria-modal="true">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl max-h-[94dvh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 bg-navy text-white flex items-center justify-between gap-2">
          <h2 className="text-sm sm:text-base font-bold flex items-center gap-2">
            <FileMinus className="w-4 h-4 text-amberB2B" /> New credit note
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/15">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          <PartyCombobox value={party} onChange={setParty} />

          <ProductCombobox onPick={addProduct} disabled={!party} />

          {lines.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs min-w-[640px]">
                <thead className="bg-slate-100 text-slate-600">
                  <tr>
                    <th className="text-left px-2 py-2">Company</th>
                    <th className="text-left px-2 py-2">Product</th>
                    <th className="text-center px-2 py-2">Size</th>
                    <th className="text-right px-2 py-2">MRP (₹/pc)</th>
                    <th className="text-right px-2 py-2">Packs</th>
                    <th className="text-right px-2 py-2">Pcs</th>
                    <th className="text-right px-2 py-2">Amount</th>
                    <th className="px-1 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((l, i) => (
                    <tr key={l.variant_id}>
                      <td className="px-2 py-1.5 text-slate-600">{l.company_name}</td>
                      <td className="px-2 py-1.5 font-semibold text-navy">{l.product_name}</td>
                      <td className="px-2 py-1.5 text-center font-bold">{l.size}</td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          className="w-24 px-2 py-1 border border-slate-300 rounded text-right"
                          value={l.mrpInput}
                          onChange={(e) => updateLine(l.variant_id, { mrpInput: e.target.value })}
                          aria-label={`MRP for ${l.product_name} ${l.size}`}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="number"
                          min={1}
                          step={1}
                          className="w-16 px-2 py-1 border border-slate-300 rounded text-right"
                          value={l.packs}
                          onChange={(e) => updateLine(l.variant_id, { packs: e.target.value })}
                          aria-label={`Packs for ${l.product_name} ${l.size}`}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{computed[i].pcs || '—'}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{fmtInr(computed[i].amount)}</td>
                      <td className="px-1 py-1.5 text-center">
                        <button
                          type="button"
                          aria-label="Remove product"
                          onClick={() => setLines((prev) => prev.filter((x) => x.variant_id !== l.variant_id))}
                          className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-slate-100 text-slate-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 font-bold text-navy">
                  <tr>
                    <td className="px-2 py-2" colSpan={6}>
                      Total
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtInr(total)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {party && (
            <label className="block">
              <span className="block text-xs font-bold text-slate-700 mb-1">Remarks (optional)</span>
              <input className={inputCls} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </label>
          )}

          {error && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">Returned packs are added back to stock.</span>
          <button
            type="button"
            disabled={!canSubmit || createMutation.isPending}
            onClick={() => createMutation.mutate()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold"
          >
            {createMutation.isPending ? 'Generating…' : 'Generate invoice'}
          </button>
        </div>
      </div>
    </div>
  );
}
