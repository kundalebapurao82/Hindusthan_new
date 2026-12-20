import React from 'react';
import { APP_NAME, APP_FALLBACK_TITLE } from '../lib/brand';

interface BrandMarkProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  showFallbackTitle?: boolean;
}

export const BrandMark: React.FC<BrandMarkProps> = ({
  className = '',
  size = 'md',
  showFallbackTitle = false,
}) => {
  const iconBox =
    size === 'sm' ? 'h-8 w-8 rounded-lg' : size === 'lg' ? 'h-11 w-11 rounded-xl' : 'h-9 w-9 rounded-xl';
  const svgSize = size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-6 w-6' : 'h-5 w-5';
  const displayName = APP_NAME || (showFallbackTitle ? APP_FALLBACK_TITLE : '');

  return (
    <span className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      <span
        className={`inline-flex shrink-0 items-center justify-center bg-[#1E3A5F] text-white shadow-sm ring-1 ring-[#1E3A5F]/15 ${iconBox}`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={svgSize}
        >
          {/* Minimal geometric textile weave + ledger frame */}
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
          <path d="M8 8.5h8" />
          <path d="M8 12h8" />
          <path d="M8 15.5h5" />
          <path d="M12 7v10" strokeOpacity="0.45" />
        </svg>
      </span>
      {displayName ? (
        <span className="truncate font-display text-sm sm:text-base font-bold tracking-tight text-slate-900">
          {displayName}
        </span>
      ) : null}
    </span>
  );
};
