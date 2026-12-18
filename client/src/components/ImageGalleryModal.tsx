import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImageIcon, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useBackClose } from '../hooks/useBackClose';
import { resolveAssetUrl } from '../lib/api';

interface ProductThumbnailProps {
  images: string[];
  alt: string;
  onClick?: () => void;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

const SIZE_CLASSES: Record<NonNullable<ProductThumbnailProps['size']>, string> = {
  xs: 'w-9 h-9 rounded-md',
  sm: 'w-11 h-11 rounded-lg',
  md: 'w-14 h-14 rounded-lg',
  lg: 'w-20 h-20 rounded-xl',
};

export function ProductThumbnail({
  images,
  alt,
  onClick,
  size = 'sm',
}: ProductThumbnailProps) {
  const cover = images[0];
  const extraCount = images.length > 1 ? images.length - 1 : 0;
  const dims = SIZE_CLASSES[size];

  if (!cover) {
    return (
      <div
        className={`${dims} shrink-0 bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400`}
        title="No photo uploaded"
      >
        <ImageIcon className={size === 'xs' ? 'w-4 h-4' : 'w-5 h-5'} />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={`${dims} shrink-0 relative overflow-hidden border border-slate-200 bg-slate-50 group focus:outline-none focus:ring-2 focus:ring-amberB2B cursor-pointer`}
      title={`View ${images.length} photo${images.length > 1 ? 's' : ''}`}
    >
      <img
        src={resolveAssetUrl(cover)}
        alt={alt}
        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-150"
      />
      {extraCount > 0 && (
        <span className="absolute bottom-0.5 right-0.5 px-1 py-px rounded bg-navy/85 text-white text-[10px] font-bold leading-tight">
          +{extraCount}
        </span>
      )}
    </button>
  );
}

interface ImageGalleryModalProps {
  isOpen: boolean;
  images: string[];
  title: string;
  subtitle?: string;
  initialIndex?: number;
  onClose: () => void;
}

export function ImageGalleryModal({
  isOpen,
  images,
  title,
  subtitle,
  initialIndex = 0,
  onClose,
}: ImageGalleryModalProps) {
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [zoomed, setZoomed] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useBackClose(isOpen && images.length > 0, onClose);

  useEffect(() => {
    if (isOpen) {
      const clamped = Math.max(0, Math.min(initialIndex, Math.max(0, images.length - 1)));
      setActiveIndex(clamped);
      setZoomed(false);
    }
  }, [isOpen, initialIndex, images.length]);

  useEffect(() => {
    if (!isOpen || images.length === 0) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft') {
        setZoomed(false);
        setActiveIndex((prev) => (prev - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight') {
        setZoomed(false);
        setActiveIndex((prev) => (prev + 1) % images.length);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, images.length, onClose]);

  if (!isOpen || images.length === 0) return null;

  const currentSrc = images[activeIndex] ?? images[0];

  const goPrev = () => {
    setZoomed(false);
    setActiveIndex((prev) => (prev - 1 + images.length) % images.length);
  };

  const goNext = () => {
    setZoomed(false);
    setActiveIndex((prev) => (prev + 1) % images.length);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="min-w-0">
            <h3 className="font-bold text-navy text-sm sm:text-base truncate">{title}</h3>
            {subtitle && (
              <p className="text-xs text-slate-600 truncate mt-0.5">{subtitle}</p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-1 rounded-full bg-navy/10 text-navy text-xs font-bold">
              {activeIndex + 1} / {images.length}
            </span>
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-navy"
              title={zoomed ? 'Fit to screen (1x)' : 'Zoom in (2x)'}
            >
              {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{zoomed ? '1x Fit' : '2x Zoom'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-500 hover:text-navy hover:bg-slate-200"
              aria-label="Close gallery"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Main Image Stage */}
        <div
          className="relative flex-1 min-h-[280px] sm:min-h-[420px] bg-slate-100 flex items-center justify-center overflow-auto select-none"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null || zoomed || images.length <= 1) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
            const diff = endX - touchStartX.current;
            touchStartX.current = null;
            if (Math.abs(diff) > 45) {
              if (diff > 0) goPrev();
              else goNext();
            }
          }}
        >
          <img
            src={resolveAssetUrl(currentSrc)}
            alt={`${title} (${activeIndex + 1})`}
            onClick={() => setZoomed((z) => !z)}
            className={`transition-transform duration-200 ${
              zoomed
                ? 'cursor-zoom-out scale-150 sm:scale-[2] origin-center m-16'
                : 'cursor-zoom-in max-h-[58vh] w-auto max-w-full object-contain p-3'
            }`}
          />

          {images.length > 1 && (
            <>
              <button
                type="button"
                onClick={goPrev}
                className="absolute left-2 sm:left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 hover:bg-white text-navy shadow-md border border-slate-200"
                aria-label="Previous photo"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={goNext}
                className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 hover:bg-white text-navy shadow-md border border-slate-200"
                aria-label="Next photo"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        {/* Bottom Thumbnail Strip */}
        {images.length > 1 && (
          <div className="px-4 py-3 bg-white border-t border-slate-200 flex items-center gap-2 overflow-x-auto">
            {images.map((src, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={`${src}-${idx}`}
                  type="button"
                  onClick={() => {
                    setZoomed(false);
                    setActiveIndex(idx);
                  }}
                  className={`w-14 h-14 shrink-0 rounded-lg overflow-hidden border-2 transition-all ${
                    isActive
                      ? 'border-amberB2B ring-2 ring-amberB2B/30'
                      : 'border-slate-200 opacity-70 hover:opacity-100 hover:border-navy'
                  }`}
                >
                  <img
                    src={resolveAssetUrl(src)}
                    alt={`${title} thumbnail ${idx + 1}`}
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
