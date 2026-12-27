import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

export interface SearchAutocompleteOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
}

interface SearchAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  onSelect?: (option: SearchAutocompleteOption) => void;
  options: SearchAutocompleteOption[];
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  emptyText?: string;
  maxResults?: number;
  ariaLabel?: string;
  darkSurface?: boolean;
}

function renderHighlighted(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-amber-100 text-slate-900 rounded-xs px-0.5 font-semibold">
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
    </>
  );
}

export function SearchAutocomplete({
  value,
  onChange,
  onSelect,
  options,
  placeholder = 'Search...',
  className = '',
  inputClassName = '',
  emptyText = 'No matching suggestions',
  maxResults = 12,
  ariaLabel,
  darkSurface = false,
}: SearchAutocompleteProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    const matched = q
      ? options.filter(
          (o) =>
            o.label.toLowerCase().includes(q) ||
            o.value.toLowerCase().includes(q) ||
            (o.sublabel ? o.sublabel.toLowerCase().includes(q) : false)
        )
      : options;
    return matched.slice(0, maxResults);
  }, [options, value, maxResults]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    if (activeIndex < 0 || !listRef.current) return;
    const item = listRef.current.children[activeIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const commitOption = (opt: SearchAutocompleteOption) => {
    onChange(opt.value);
    onSelect?.(opt);
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(filtered.length > 0 ? 0 : -1);
      } else if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open && filtered.length > 0) {
        setOpen(true);
        setActiveIndex(filtered.length - 1);
      } else if (filtered.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1));
      }
      return;
    }
    if (e.key === 'Enter' && open && filtered.length > 0) {
      e.preventDefault();
      const target = activeIndex >= 0 ? filtered[activeIndex] : filtered[0];
      if (target) commitOption(target);
    }
  };

  const defaultInputCls = darkSurface
    ? 'w-full h-9 pl-8 pr-7 rounded-lg bg-white/15 hover:bg-white/20 text-white placeholder:text-slate-300 text-xs border border-white/20 focus:outline-none focus:ring-2 focus:ring-white/40'
    : 'w-full h-10 pl-9 pr-8 text-sm border border-slate-300 rounded-xl bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <Search
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
          darkSurface ? 'left-2.5 w-3.5 h-3.5 text-slate-200' : 'left-3 w-4 h-4 text-slate-400'
        }`}
      />
      <input
        type="text"
        value={value}
        aria-label={ariaLabel || placeholder}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => {
          if (options.length > 0) setOpen(true);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={handleKeyDown}
        className={inputClassName || defaultInputCls}
      />
      {value && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Clear search"
          onMouseDown={(e) => {
            e.preventDefault();
            onChange('');
            setOpen(false);
            setActiveIndex(-1);
          }}
          className={`absolute top-1/2 -translate-y-1/2 p-0.5 rounded-full transition-colors ${
            darkSurface
              ? 'right-2 text-slate-200 hover:text-white hover:bg-white/15'
              : 'right-2.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}

      {open && options.length > 0 && (
        <ul
          ref={listRef}
          role="listbox"
          className="absolute left-0 right-0 mt-1.5 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-lg z-[80] divide-y divide-slate-100 text-left"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-2.5 text-xs text-slate-500">{emptyText}</li>
          ) : (
            filtered.map((opt, idx) => {
              const active = idx === activeIndex;
              return (
                <li
                  key={`${opt.value}-${idx}`}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitOption(opt);
                  }}
                  className={`px-3 py-2 cursor-pointer flex items-center justify-between gap-2 text-xs transition-colors ${
                    active ? 'bg-indigo-50 text-[#1E3A5F]' : 'text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate">
                      {renderHighlighted(opt.label, value)}
                    </div>
                    {opt.sublabel && (
                      <div className="text-[11px] text-slate-500 truncate">
                        {renderHighlighted(opt.sublabel, value)}
                      </div>
                    )}
                  </div>
                  {opt.badge && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">
                      {opt.badge}
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
