import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useBackClose } from '../../hooks/useBackClose';

export interface CustomSelectOption {
  value: string;
  label: string;
}

export interface CustomSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  placeholder?: string;
  label?: string;
  ariaLabel?: string;
  searchable?: boolean;
  disabled?: boolean;
  className?: string;
}

interface DropdownLayout {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

export function CustomSelect({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select...',
  label,
  ariaLabel,
  searchable,
  disabled = false,
  className = '',
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [layout, setLayout] = useState<DropdownLayout>({
    left: 0,
    width: 200,
    top: 0,
    maxHeight: 240,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useBackClose(open, () => setOpen(false));

  const computeLayout = useCallback(() => {
    if (!triggerRef.current || typeof window === 'undefined') return true;
    const rect = triggerRef.current.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      return false;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 180), viewportW - 16);
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));

    const spaceBelow = Math.max(0, viewportH - rect.bottom - 10);
    const spaceAbove = Math.max(0, rect.top - 10);
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;

    if (openUpward) {
      setLayout({
        left,
        width,
        bottom: viewportH - rect.top + 4,
        maxHeight: Math.min(256, Math.max(120, spaceAbove)),
      });
    } else {
      setLayout({
        left,
        width,
        top: rect.bottom + 4,
        maxHeight: Math.min(256, Math.max(120, spaceBelow)),
      });
    }

    return true;
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }

    computeLayout();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };

    const handleOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleViewportChange = (e: Event) => {
      if (
        dropdownRef.current &&
        e.target instanceof Node &&
        dropdownRef.current.contains(e.target)
      ) {
        return;
      }
      if (!computeLayout()) {
        setOpen(false);
      }
    };

    window.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      window.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, computeLayout]);

  const showSearch = searchable ?? options.length > 8;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.label.toLowerCase().includes(q));
  }, [options, query]);

  const selectedOption = options.find((opt) => opt.value === value);
  const displayLabel = selectedOption ? selectedOption.label : placeholder;
  const isPlaceholderShown = !selectedOption;
  const titleText = label || ariaLabel || placeholder || 'Select option';

  const handleToggle = () => {
    if (disabled) return;
    if (!open) {
      computeLayout();
    }
    setOpen((prev) => !prev);
  };

  const handleSelect = (nextVal: string) => {
    onChange(nextVal);
    setOpen(false);
  };

  return (
    <div className={`relative w-full ${className}`}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        aria-label={titleText}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-full min-h-[42px] px-3 py-2 text-left flex items-center justify-between gap-2 border border-slate-300 rounded-lg bg-white text-sm font-medium text-navy focus:outline-none focus:ring-2 focus:ring-navy disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors"
      >
        <span
          className={`truncate ${
            isPlaceholderShown ? 'text-slate-400 font-normal' : 'text-navy'
          }`}
        >
          {displayLabel}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dropdownRef}
            role="listbox"
            aria-label={titleText}
            onClick={(e) => e.stopPropagation()}
            style={{
              left: `${layout.left}px`,
              width: `${layout.width}px`,
              ...(layout.top !== undefined ? { top: `${layout.top}px` } : {}),
              ...(layout.bottom !== undefined ? { bottom: `${layout.bottom}px` } : {}),
              maxHeight: `${layout.maxHeight}px`,
            }}
            className="fixed z-[80] rounded-lg border border-slate-200 bg-white shadow-xl flex flex-col overflow-hidden"
          >
            {showSearch && (
              <div className="p-2 border-b border-slate-100 bg-slate-50 shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs sm:text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-1 focus:ring-navy"
                  />
                </div>
              </div>
            )}

            <div className="overflow-y-auto py-1 flex-1 min-h-0">
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-400 text-center">
                  No matching options
                </div>
              ) : (
                filteredOptions.map((opt) => {
                  const isSelected = opt.value === value;
                  return (
                    <button
                      key={`${opt.value}::${opt.label}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => handleSelect(opt.value)}
                      className={`w-full min-h-[40px] px-3 py-2 text-left text-xs sm:text-sm flex items-center justify-between gap-2 transition-colors ${
                        isSelected
                          ? 'bg-navy/5 text-navy font-bold'
                          : 'text-slate-700 hover:bg-slate-50 active:bg-slate-100'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-amberB2B shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
