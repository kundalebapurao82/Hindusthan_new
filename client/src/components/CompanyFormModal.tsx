import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, ImagePlus, Trash2, X } from 'lucide-react';
import { ApiError, apiFetch, resolveAssetUrl } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import type { CompanyDto } from '../types/inventory';

interface CompanyFormModalProps {
  isOpen: boolean;
  editingCompany: CompanyDto | null;
  onClose: () => void;
  onSaved?: (company: CompanyDto) => void;
  onDeleted?: (companyId: string) => void;
}

export function CompanyFormModal({
  isOpen,
  editingCompany,
  onClose,
  onSaved,
  onDeleted,
}: CompanyFormModalProps) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState('');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useBackClose(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    setName(editingCompany?.name ?? '');
    setImageUrl(editingCompany?.image_url ?? null);
    setError(null);
  }, [isOpen, editingCompany]);

  const handleImageUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('image', file);
      const res = await apiFetch<{ image_url: string }>('/api/admin/uploads/company-image', {
        method: 'POST',
        body: fd,
      });
      setImageUrl(res.image_url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload image');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      if (editingCompany) {
        return apiFetch<{ company: CompanyDto }>(`/api/admin/companies/${editingCompany.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            image_url: imageUrl,
          }),
        });
      }
      return apiFetch<{ company: CompanyDto }>('/api/admin/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          image_url: imageUrl,
        }),
      });
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['company-products', res.company.id] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      onSaved?.(res.company);
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Unable to save company');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ message: string }>(`/api/admin/companies/${editingCompany!.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      onDeleted?.(editingCompany!.id);
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Unable to delete company');
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="company-modal-title"
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-navy text-white flex items-center justify-between">
          <h3 id="company-modal-title" className="text-sm sm:text-base font-bold flex items-center gap-2">
            <Building2 className="w-4 h-4 text-amberB2B" />
            {editingCompany ? 'Edit Company' : 'Add Company'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/15 text-slate-200 hover:text-white"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            saveMutation.mutate();
          }}
          className="p-4 sm:p-5 space-y-4"
        >
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Company Name *
            </label>
            <input
              type="text"
              required
              placeholder="e.g. HEMALI, AARINA, GYPSY"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Company Image
            </label>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void handleImageUpload(e.target.files?.[0])}
            />

            <div className="flex items-center gap-3">
              <div className="w-20 h-20 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                {imageUrl ? (
                  <img src={resolveAssetUrl(imageUrl)} alt="Company preview" className="w-full h-full object-cover" />
                ) : (
                  <Building2 className="w-7 h-7 text-slate-400" />
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-navy"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-amberB2B" />
                  {uploading ? 'Uploading...' : imageUrl ? 'Change Image' : 'Upload Image'}
                </button>
                {imageUrl && (
                  <button
                    type="button"
                    onClick={() => setImageUrl(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
            {editingCompany ? (
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Delete "${editingCompany.name}" and all its products?`
                    )
                  ) {
                    deleteMutation.mutate();
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveMutation.isPending || uploading || !name.trim()}
                className="px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 text-white text-xs font-bold"
              >
                {saveMutation.isPending ? 'Saving...' : 'Save Company'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
