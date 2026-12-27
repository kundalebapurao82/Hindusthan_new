import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cloud, Database, FolderDown, HardDriveDownload, Image, QrCode, Save } from 'lucide-react';
import { GstSettingsPanel } from '../../components/GstSettingsPanel';
import { BankAccountsSettingsPanel } from '../../components/BankAccountsSettingsPanel';
import { usePermission } from '../../lib/permissions';
import { ApiError, apiFetch, resolveAssetUrl } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { formatIstDateTime } from '../../utils/orderStatus';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';

interface ShopSettingsDto {
  id: string;
  firm_name: string;
  logo_url: string | null;
  address: string;
  state: string;
  gstin: string;
  email: string | null;
  mobile: string | null;
  payment_qr_url: string | null;
  invoice_seq: number;
  invoice_fy: string;
  terms_of_payment: string;
  opening_cash_balance?: number | string | null;
  opening_bank_balance?: number | string | null;
}

export function AdminSettingsPage() {
  const queryClient = useQueryClient();
  const canEditGst = usePermission('settings.gst');
  const canEditBusiness = usePermission('settings.business');
  const canManageBackups = usePermission('backups.manage');
  const [form, setForm] = useState<ShopSettingsDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [localSaving, setLocalSaving] = useState(false);

  const backupStatusQuery = useQuery({
    queryKey: ['admin-backup-status'],
    enabled: canManageBackups,
    queryFn: () =>
      apiFetch<{
        supabase_configured: boolean;
        daily_schedule: string;
        last_supabase_success_at: string | null;
        logs: Array<{
          id: string;
          type: string;
          status: string;
          message: string;
          created_at: string;
        }>;
      }>('/api/admin/backup/status'),
  });

  const supabaseBackupMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ ok: boolean; offline: boolean; message: string }>('/api/admin/backup/supabase', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      setBackupMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
      void queryClient.invalidateQueries({ queryKey: ['admin-backup-status'] });
    },
    onError: (err) => {
      setBackupMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Supabase backup failed',
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-backup-status'] });
    },
  });

  const handleSaveToPcOrPendrive = async () => {
    setBackupMsg(null);
    setLocalSaving(true);
    try {
      const { blob, filename } = await fetchAuthorizedDownload(
        '/api/admin/backup/download',
        `Wholesale-Shop-Backup-${new Date().toISOString().slice(0, 10)}.json`
      );
      const pickerWin = window as unknown as {
        showDirectoryPicker?: () => Promise<{
          getFileHandle: (
            name: string,
            opts: { create: boolean }
          ) => Promise<{
            createWritable: () => Promise<{
              write: (data: Blob) => Promise<void>;
              close: () => Promise<void>;
            }>;
          }>;
        }>;
      };
      if (typeof pickerWin.showDirectoryPicker === 'function') {
        try {
          const dirHandle = await pickerWin.showDirectoryPicker();
          const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(blob);
          await writable.close();
          setBackupMsg({
            type: 'ok',
            text: `Backup saved directly to chosen folder/pendrive as ${filename}.`,
          });
          void queryClient.invalidateQueries({ queryKey: ['admin-backup-status'] });
          return;
        } catch (pickerErr) {
          if (pickerErr instanceof DOMException && pickerErr.name === 'AbortError') {
            return;
          }
          // Fall back cleanly to browser download
        }
      }
      triggerBlobDownload(blob, filename);
      setBackupMsg({ type: 'ok', text: `Downloaded backup file ${filename}.` });
      void queryClient.invalidateQueries({ queryKey: ['admin-backup-status'] });
    } catch (err) {
      setBackupMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to export backup snapshot',
      });
    } finally {
      setLocalSaving(false);
    }
  };

  const { data, isLoading } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => apiFetch<{ settings: ShopSettingsDto }>('/api/admin/settings'),
    enabled: canEditBusiness,
  });

  useEffect(() => {
    if (data?.settings) {
      setForm(data.settings);
    }
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!form) return;
      return apiFetch<{ settings: ShopSettingsDto }>('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          firm_name: form.firm_name,
          address: form.address,
          state: form.state,
          gstin: form.gstin,
          email: form.email ?? '',
          mobile: form.mobile ?? '',
          invoice_seq: Number(form.invoice_seq),
          invoice_fy: form.invoice_fy,
          terms_of_payment: form.terms_of_payment,
          opening_cash_balance: Number(form.opening_cash_balance ?? 0),
          opening_bank_balance: Number(form.opening_bank_balance ?? 0),
        }),
      });
    },
    onSuccess: (res) => {
      if (res?.settings) setForm(res.settings);
      setErrorMsg(null);
      setSuccessMsg('Shop & Invoice Settings saved.');
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => {
      setSuccessMsg(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save settings');
    },
  });

  const uploadLogoMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('logo', file);
      return apiFetch<{ settings: ShopSettingsDto }>('/api/admin/settings/upload-logo', {
        method: 'POST',
        body: fd,
      });
    },
    onSuccess: (res) => {
      setForm(res.settings);
      setSuccessMsg('Official shop logo uploaded.');
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiError ? err.message : 'Logo upload failed');
    },
  });

  const uploadQrMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('qr', file);
      return apiFetch<{ settings: ShopSettingsDto }>('/api/admin/settings/upload-qr', {
        method: 'POST',
        body: fd,
      });
    },
    onSuccess: (res) => {
      setForm(res.settings);
      setSuccessMsg('UPI Payment QR code uploaded.');
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiError ? err.message : 'QR upload failed');
    },
  });

  if (canEditBusiness && (isLoading || !form)) {
    return (
      <div className="space-y-5">
        <PageHeader
          icon={Save}
          title="Shop & Invoice Settings"
          subtitle="Manage your firm details, GST slabs, invoice series, logo, and UPI QR"
        />
        <CardGridSkeleton count={2} colsClass="grid-cols-1 md:grid-cols-2" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Save}
        title="Shop & Invoice Settings"
        subtitle="Manage your firm details, GST slabs, invoice series, logo, and UPI QR"
      />

      {errorMsg && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800">
          {successMsg}
        </div>
      )}

      {canEditBusiness && form && (
      <>
      {/* Brand Assets: Logo & UPI Payment QR */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-navy flex items-center gap-2">
              <Image className="w-4 h-4 text-[#C2410C]" />
              Shop Logo
            </h3>
            <label className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-navy hover:bg-navy-light text-white text-xs font-semibold cursor-pointer">
              {uploadLogoMutation.isPending ? 'Uploading...' : 'Upload Logo (PNG/JPG)'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) uploadLogoMutation.mutate(file);
                }}
              />
            </label>
          </div>
          {form.logo_url ? (
            <img
              src={resolveAssetUrl(form.logo_url)}
              alt="Shop Logo"
              className="w-20 h-20 object-contain border border-slate-200 rounded-lg p-1 bg-slate-50"
            />
          ) : (
            <div className="w-20 h-20 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">
              No Logo
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-navy flex items-center gap-2">
              <QrCode className="w-4 h-4 text-amberB2B" />
              UPI Payment QR Code
            </h3>
            <label className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-amberB2B hover:bg-amberB2B-dark text-white text-xs font-semibold cursor-pointer">
              {uploadQrMutation.isPending ? 'Uploading...' : 'Upload UPI QR (PNG/JPG)'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) uploadQrMutation.mutate(file);
                }}
              />
            </label>
          </div>
          {form.payment_qr_url ? (
            <img
              src={resolveAssetUrl(form.payment_qr_url)}
              alt="UPI Payment QR"
              className="w-20 h-20 object-contain border border-slate-200 rounded-lg p-1 bg-slate-50"
            />
          ) : (
            <div className="w-20 h-20 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">
              No QR
            </div>
          )}
        </div>
      </section>

      {/* Main Settings Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-6"
      >
        <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-6">
          <h3 className="text-base font-bold text-navy mb-4">
            Firm Details &amp; Invoice Numbering
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Firm Name</label>
              <input
                type="text"
                required
                value={form.firm_name}
                onChange={(e) => setForm({ ...form, firm_name: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">GSTIN</label>
              <input
                type="text"
                required
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Home State</label>
              <CustomSelect
                label="Home State"
                value={form.state}
                onChange={(val) => setForm({ ...form, state: val })}
                searchable
                options={INDIAN_STATES.map((st) => ({ value: st, label: st }))}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Shop Email</label>
              <input
                type="email"
                value={form.email ?? ''}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Shop Mobile</label>
              <input
                type="text"
                value={form.mobile ?? ''}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Terms of Payment
              </label>
              <input
                type="text"
                required
                value={form.terms_of_payment}
                onChange={(e) => setForm({ ...form, terms_of_payment: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Registered Shop Address
              </label>
              <input
                type="text"
                required
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Next Invoice Seq
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.invoice_seq}
                  onChange={(e) => setForm({ ...form, invoice_seq: Number(e.target.value) })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Financial Year
                </label>
                <input
                  type="text"
                  required
                  value={form.invoice_fy}
                  onChange={(e) => setForm({ ...form, invoice_fy: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Opening Cash Balance (₹)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={Number(form.opening_cash_balance ?? 0)}
                onChange={(e) => setForm({ ...form, opening_cash_balance: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Opening Bank Balance (₹)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={Number(form.opening_bank_balance ?? 0)}
                onChange={(e) => setForm({ ...form, opening_bank_balance: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold shadow-sm"
          >
            <Save className="w-4 h-4" />
            {saveMutation.isPending ? 'Saving...' : 'Save Shop Settings'}
          </button>
        </div>
      </form>
      </>
      )}

      {canManageBackups && (
      <>
      {/* Database & Backups (Local-First + Supabase Sync + Pendrive Snapshot) */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-navy flex items-center gap-2">
              <Database className="w-4 h-4 text-amberB2B" />
              Database &amp; Backups
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Primary data runs locally. Automated cloud backup runs daily at{' '}
              <strong>{backupStatusQuery.data?.daily_schedule ?? '20:30 IST'}</strong> when online.
            </p>
          </div>

          <span
            className={`px-2.5 py-1 rounded-full text-xs font-bold self-start sm:self-auto ${
              backupStatusQuery.data?.supabase_configured
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amberB2B'
            }`}
          >
            {backupStatusQuery.data?.supabase_configured
              ? 'Supabase Cloud Configured'
              : 'Supabase URL Not Set (Local Only)'}
          </span>
        </div>

        {backupMsg && (
          <div
            className={`rounded-lg px-3.5 py-2.5 text-xs sm:text-sm border font-medium ${
              backupMsg.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {backupMsg.text}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-600">
            <div>
              Last Cloud Sync:{' '}
              <strong className="text-navy">
                {backupStatusQuery.data?.last_supabase_success_at
                  ? formatIstDateTime(backupStatusQuery.data.last_supabase_success_at)
                  : 'Not synced yet'}
              </strong>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={supabaseBackupMutation.isPending}
              onClick={() => {
                setBackupMsg(null);
                supabaseBackupMutation.mutate();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg bg-navy hover:bg-navy-light disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
            >
              <Cloud className="w-4 h-4" />
              {supabaseBackupMutation.isPending ? 'Syncing...' : 'Backup to Supabase Now'}
            </button>

            <button
              type="button"
              disabled={localSaving}
              onClick={() => void handleSaveToPcOrPendrive()}
              className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg bg-amberB2B hover:bg-amberB2B-dark disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
            >
              {typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
              'function' ? (
                <FolderDown className="w-4 h-4" />
              ) : (
                <HardDriveDownload className="w-4 h-4" />
              )}
              {localSaving ? 'Saving...' : 'Save Backup to PC / Pendrive'}
            </button>
          </div>
        </div>

        {(backupStatusQuery.data?.logs?.length ?? 0) > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-600 uppercase tracking-wider">
              Recent Backup History
            </div>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
              {backupStatusQuery.data!.logs.slice(0, 6).map((log) => (
                <div
                  key={log.id}
                  className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-bold text-navy mr-2">{log.type}</span>
                    <span className="text-slate-600 break-words">{log.message}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        log.status === 'SUCCESS'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {log.status}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatIstDateTime(log.created_at)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
      </>
      )}
      {canEditGst && <GstSettingsPanel />}
      {canEditBusiness && <BankAccountsSettingsPanel />}
    </div>
  );
}
