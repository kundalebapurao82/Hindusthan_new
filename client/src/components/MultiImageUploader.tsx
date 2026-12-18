import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, Star, X } from 'lucide-react';
import { ApiError, apiFetch, resolveAssetUrl } from '../lib/api';

interface MultiImageUploaderProps {
  images: string[];
  onChange: (nextImages: string[]) => void;
  maxImages?: number;
  label?: string;
}

export function MultiImageUploader({
  images,
  onChange,
  maxImages = 8,
  label = 'Item Style Photos',
}: MultiImageUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remaining = Math.max(0, maxImages - images.length);

  const uploadFiles = async (fileList: FileList | File[]) => {
    const selected = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (selected.length === 0) return;

    if (remaining <= 0) {
      setError(`Maximum ${maxImages} photos allowed per Item Style.`);
      return;
    }

    const batch = selected.slice(0, remaining);
    setUploading(true);
    setError(null);

    try {
      const fd = new FormData();
      for (const file of batch) {
        fd.append('images', file);
      }
      const res = await apiFetch<{ image_urls: string[] }>('/api/admin/uploads/product-images', {
        method: 'POST',
        body: fd,
      });
      onChange([...images, ...res.image_urls]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload selected photos');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const moveImage = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= images.length) return;
    const copy = [...images];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    onChange(copy);
  };

  const setAsCover = (idx: number) => {
    if (idx <= 0 || idx >= images.length) return;
    const chosen = images[idx];
    const rest = images.filter((_, i) => i !== idx);
    onChange([chosen, ...rest]);
  };

  const removeImage = (idx: number) => {
    onChange(images.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-slate-700">
          {label} ({images.length}/{maxImages})
        </span>
        <span className="text-[11px] text-slate-500">
          PNG, JPG, WEBP • max 5 MB each
        </span>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-1.5">
          {error}
        </div>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files?.length) {
            void uploadFiles(e.dataTransfer.files);
          }
        }}
        className={`border-2 border-dashed rounded-lg p-3 transition-colors ${
          dragActive
            ? 'border-amberB2B bg-amber-50/50'
            : 'border-slate-300 bg-slate-50/70'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-navy cursor-pointer px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 shadow-2xs">
            <ImagePlus className="w-4 h-4 text-amberB2B" />
            <span>
              {uploading
                ? 'Uploading Photos...'
                : remaining === 0
                  ? 'Photo Limit Reached'
                  : 'Select / Drop Multiple Photos'}
            </span>
            <input
              ref={inputRef}
              type="file"
              multiple
              disabled={uploading || remaining === 0}
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void uploadFiles(e.target.files);
                }
              }}
            />
          </label>
        </div>

        {images.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2.5">
            {images.map((url, idx) => (
              <div
                key={`${url}-${idx}`}
                className={`w-24 rounded-lg border bg-white p-1.5 space-y-1.5 shadow-2xs ${
                  idx === 0 ? 'border-amberB2B ring-1 ring-amberB2B/40' : 'border-slate-200'
                }`}
              >
                <div className="relative h-16 rounded overflow-hidden bg-slate-100">
                  <img src={resolveAssetUrl(url)} alt={`Preview ${idx + 1}`} className="w-full h-full object-cover" />
                  {idx === 0 && (
                    <span className="absolute top-0.5 left-0.5 px-1.5 py-px rounded bg-amberB2B text-white text-[9px] font-bold">
                      COVER
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeImage(idx)}
                    className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-slate-900/75 text-white hover:bg-red-600"
                    title="Remove photo"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-0.5 text-[10px]">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveImage(idx, -1)}
                    className="p-0.5 rounded text-slate-500 hover:text-navy disabled:opacity-30"
                    title="Move left"
                  >
                    <ArrowLeft className="w-3 h-3" />
                  </button>

                  {idx > 0 ? (
                    <button
                      type="button"
                      onClick={() => setAsCover(idx)}
                      className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amberB2B hover:underline"
                      title="Set as Cover photo"
                    >
                      <Star className="w-2.5 h-2.5" />
                      Cover
                    </button>
                  ) : (
                    <span className="text-[10px] font-semibold text-navy">Main</span>
                  )}

                  <button
                    type="button"
                    disabled={idx === images.length - 1}
                    onClick={() => moveImage(idx, 1)}
                    className="p-0.5 rounded text-slate-500 hover:text-navy disabled:opacity-30"
                    title="Move right"
                  >
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
