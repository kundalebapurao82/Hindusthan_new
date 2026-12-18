import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Tags, X } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import type { CategoryDto } from '../types/inventory';
import { sortSizeLabels } from '../utils/sizeOrder';

interface CategoryFormModalProps {
  isOpen: boolean;
  editingCategory?: { id: string; name: string; sizes: string[] } | null;
  onClose: () => void;
  onSaved?: (category: CategoryDto, mode: 'create' | 'edit') => void;
}

function mergeSizes(existing: string[], rawInput: string): string[] {
  const pendingParts = rawInput
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const merged = [...existing];
  const seen = new Set(merged.map((p) => p.toLowerCase()));
  for (const part of pendingParts) {
    if (!seen.has(part.toLowerCase())) {
      seen.add(part.toLowerCase());
      merged.push(part);
    }
  }
  return sortSizeLabels(merged);
}

export function CategoryFormModal({
  isOpen,
  editingCategory = null,
  onClose,
  onSaved,
}: CategoryFormModalProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [sizes, setSizes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useBackClose(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    if (editingCategory) {
      setName(editingCategory.name);
      setSizes(sortSizeLabels(editingCategory.sizes));
    } else {
      setName('');
      setSizes([]);
    }
    setSizeInput('');
    setError(null);
  }, [isOpen, editingCategory]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const addSizesFromInput = () => {
    if (!sizeInput.trim()) return;
    setSizes((prev) => mergeSizes(prev, sizeInput));
    setSizeInput('');
  };

  const removeSize = (sz: string) => {
    setSizes((prev) => prev.filter((s) => s !== sz));
  };

  const isEditing = Boolean(editingCategory);
  const removedSizes = editingCategory
    ? editingCategory.sizes.filter((sz) => !sizes.includes(sz))
    : [];

  const saveMutation = useMutation({
    mutationFn: () => {
      const merged = mergeSizes(sizes, sizeInput);
      const body = JSON.stringify({
        name: name.trim(),
        sizes: merged,
      });

      if (editingCategory) {
        return apiFetch<{ category: CategoryDto }>(
          `/api/admin/categories/${editingCategory.id}`,
          {
            method: 'PATCH',
            body,
          }
        );
      }

      return apiFetch<{ category: CategoryDto }>('/api/admin/categories', {
        method: 'POST',
        body,
      });
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-categories-with-products'] });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['company-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      onSaved?.(res.category, editingCategory ? 'edit' : 'create');
      onClose();
    },
    onError: (err) => {
      setError(
        err instanceof ApiError
          ? err.message
          : isEditing
            ? 'Unable to update category'
            : 'Unable to create category'
      );
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="category-form-title"
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md max-h-[90dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-slate-200 bg-navy text-white flex items-center justify-between shrink-0">
          <h3 id="category-form-title" className="text-sm font-bold flex items-center gap-2">
            <Tags className="w-4 h-4 text-amberB2B" />
            {isEditing ? 'Edit Category' : 'Add Category & Sizes'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/15 text-slate-200 hover:text-white"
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
          className="flex-1 min-h-0 p-4 space-y-4 overflow-y-auto"
        >
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Category Name *
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Women, Men's Wear, Kids"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Sizes ({sizes.length}) *
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="e.g. M, L, XL, XXL or 28, 30"
                value={sizeInput}
                onChange={(e) => setSizeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addSizesFromInput();
                  }
                }}
                className="flex-1 min-w-0 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
              />
              <button
                type="button"
                onClick={addSizesFromInput}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-navy text-xs font-bold shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
          </div>

          {sizes.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                {sizes.map((sz) => (
                  <span
                    key={sz}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-navy/10 text-navy text-xs font-semibold"
                  >
                    {sz}
                    <button
                      type="button"
                      onClick={() => removeSize(sz)}
                      className="hover:text-red-600"
                      aria-label={`Remove size ${sz}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
              {isEditing && removedSizes.length > 0 && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  Removing size{removedSizes.length > 1 ? 's' : ''} ({removedSizes.join(', ')}) will
                  hide {removedSizes.length > 1 ? 'them' : 'it'} from catalog &amp; stock while
                  preserving past orders.
                </p>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                saveMutation.isPending ||
                !name.trim() ||
                (sizes.length === 0 && !sizeInput.trim())
              }
              className="px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 text-white text-xs font-bold"
            >
              {saveMutation.isPending
                ? 'Saving...'
                : isEditing
                  ? 'Save Changes'
                  : 'Save Category'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
