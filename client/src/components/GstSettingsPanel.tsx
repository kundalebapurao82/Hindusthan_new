import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Percent, Save } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';

interface GstSettingsDto {
  gst_slab_threshold?: number | string | null;
  gst_rate_low?: number | string | null;
  gst_rate_high?: number | string | null;
  credit_note_prefix?: string | null;
  credit_note_seq?: number | null;
  debit_note_prefix?: string | null;
  debit_note_seq?: number | null;
}

const field =
  'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-navy focus:outline-none focus:ring-2 focus:ring-navy';

/** GST slab for garments and credit note numbering (Super Admin by default). */
export function GstSettingsPanel() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => apiFetch<{ settings: GstSettingsDto }>('/api/admin/settings'),
  });
  const [form, setForm] = useState({
    threshold: '2500',
    low: '5',
    high: '18',
    prefix: 'CN',
    seq: '1',
    dnPrefix: 'DN',
    dnSeq: '1',
  });
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const s = data?.settings;
    if (!s) return;
    setForm({
      threshold: String(Number(s.gst_slab_threshold ?? 2500)),
      low: String(Number(s.gst_rate_low ?? 5)),
      high: String(Number(s.gst_rate_high ?? 18)),
      prefix: s.credit_note_prefix ?? 'CN',
      seq: String(s.credit_note_seq ?? 1),
      dnPrefix: s.debit_note_prefix ?? 'DN',
      dnSeq: String(s.debit_note_seq ?? 1),
    });
  }, [data]);

  const save = useMutation({
    mutationFn: () =>
      apiFetch('/api/admin/settings/gst', {
        method: 'PUT',
        body: JSON.stringify({
          gst_slab_threshold: Number(form.threshold),
          gst_rate_low: Number(form.low),
          gst_rate_high: Number(form.high),
          credit_note_prefix: form.prefix.trim(),
          credit_note_seq: Number(form.seq),
          debit_note_prefix: form.dnPrefix.trim() || 'DN',
          debit_note_seq: Number(form.dnSeq) || 1,
        }),
      }),
    onSuccess: () => {
      setMsg({ type: 'success', text: 'GST and credit note settings saved. New bills use them right away; finalized bills are not changed.' });
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not save GST settings' }),
  });

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setMsg(null);
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Percent className="w-5 h-5 text-amberB2B" />
        <h3 className="text-base font-bold text-navy">GST Slab &amp; Credit Note Numbering</h3>
      </div>
      <p className="text-xs text-slate-600">
        Used when a product has no GST rate of its own: garments selling at or below the threshold per piece (after
        discounts) are taxed at the lower rate, above it at the higher rate.
      </p>
      {msg && (
        <div
          className={`rounded-lg px-3.5 py-2.5 text-sm border ${
            msg.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg.text}
        </div>
      )}
      <form
        className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">Threshold (₹ / piece)</span>
          <input className={field} type="number" min={1} step="0.01" required value={form.threshold} onChange={set('threshold')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">GST at or below (%)</span>
          <input className={field} type="number" min={0} max={40} step="0.01" required value={form.low} onChange={set('low')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">GST above (%)</span>
          <input className={field} type="number" min={0} max={40} step="0.01" required value={form.high} onChange={set('high')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">Credit note prefix</span>
          <input className={field} maxLength={10} required value={form.prefix} onChange={set('prefix')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">Next credit note no.</span>
          <input className={field} type="number" min={1} step={1} required value={form.seq} onChange={set('seq')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">Debit note prefix</span>
          <input className={field} maxLength={10} required value={form.dnPrefix} onChange={set('dnPrefix')} />
        </label>
        <label className="block">
          <span className="block text-xs font-semibold text-slate-700 mb-1">Next debit note no.</span>
          <input className={field} type="number" min={1} step={1} required value={form.dnSeq} onChange={set('dnSeq')} />
        </label>
        <div className="sm:col-span-5 flex justify-end">
          <button
            type="submit"
            disabled={save.isPending}
            className="min-h-[40px] inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold"
          >
            <Save className="w-4 h-4" />
            {save.isPending ? 'Saving…' : 'Save GST Settings'}
          </button>
        </div>
      </form>
    </section>
  );
}
