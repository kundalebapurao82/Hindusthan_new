import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useBackClose } from '../../hooks/useBackClose';

export interface CustomDatePickerProps {
  id?: string;
  value: string; // YYYY-MM-DD or ''
  onChange: (value: string) => void;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function getIstTodayYmd(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseYmd(ymd: string): { year: number; month: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return null;
  return { year: y, month: m - 1, day: d };
}

function formatYmdToDdMmYyyy(ymd: string): string {
  const parsed = parseYmd(ymd);
  if (!parsed) return '';
  return `${String(parsed.day).padStart(2, '0')}-${String(parsed.month + 1).padStart(
    2,
    '0'
  )}-${parsed.year}`;
}

export function CustomDatePicker({
  id,
  value,
  onChange,
  label,
  ariaLabel,
  placeholder = 'dd-mm-yyyy',
  disabled = false,
  className = '',
}: CustomDatePickerProps) {
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  const todayYmd = useMemo(() => getIstTodayYmd(), []);
  const initialParsed = parseYmd(value) ?? parseYmd(todayYmd)!;
  const [viewYear, setViewYear] = useState(initialParsed.year);
  const [viewMonth, setViewMonth] = useState(initialParsed.month);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useBackClose(open, () => setOpen(false));

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!open) return;
    const refDate = parseYmd(value) ?? parseYmd(getIstTodayYmd())!;
    setViewYear(refDate.year);
    setViewMonth(refDate.month);

    if (!isMobile && triggerRef.current && typeof window !== 'undefined') {
      const rect = triggerRef.current.getBoundingClientRect();
      const popWidth = 296;
      const popHeight = 340;
      const clampedLeft = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - popWidth - 8)
      );
      const topBelow = rect.bottom + 6;
      const top =
        topBelow + popHeight > window.innerHeight && rect.top > popHeight + 12
          ? Math.max(8, rect.top - popHeight - 6)
          : Math.min(topBelow, window.innerHeight - popHeight - 8);
      setPopoverPos({ top, left: clampedLeft });
    }

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);

    if (!isMobile) {
      const handleOutside = (e: MouseEvent) => {
        const target = e.target as Node;
        if (
          triggerRef.current &&
          !triggerRef.current.contains(target) &&
          popoverRef.current &&
          !popoverRef.current.contains(target)
        ) {
          setOpen(false);
        }
      };
      document.addEventListener('mousedown', handleOutside);
      return () => {
        window.removeEventListener('keydown', handleKey);
        document.removeEventListener('mousedown', handleOutside);
      };
    }

    return () => {
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, isMobile, value]);

  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const cells: Array<{ day: number | null; ymd: string | null }> = [];

    for (let i = 0; i < firstWeekday; i += 1) {
      cells.push({ day: null, ymd: null });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const ymd = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(
        d
      ).padStart(2, '0')}`;
      cells.push({ day: d, ymd });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const formattedDisplay = formatYmdToDdMmYyyy(value);
  const titleText = label || ariaLabel || 'Select Date';

  const calendarContent = (
    <div className="space-y-3">
      {/* Month / Year Header */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={goPrevMonth}
          className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-navy"
          aria-label="Previous month"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-sm font-bold text-navy">
          {MONTH_NAMES[viewMonth]} {viewYear}
        </div>
        <button
          type="button"
          onClick={goNextMonth}
          className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 hover:bg-slate-100 flex items-center justify-center text-navy"
          aria-label="Next month"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Weekday Headers */}
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-bold text-slate-400">
        {WEEKDAYS.map((wd) => (
          <div key={wd} className="py-1">
            {wd}
          </div>
        ))}
      </div>

      {/* Days Grid */}
      <div className="grid grid-cols-7 gap-1">
        {calendarCells.map((cell, idx) => {
          if (!cell.day || !cell.ymd) {
            return <div key={`empty-${idx}`} />;
          }
          const isSelected = cell.ymd === value;
          const isToday = cell.ymd === todayYmd;

          return (
            <button
              key={cell.ymd}
              type="button"
              onClick={() => {
                onChange(cell.ymd!);
                setOpen(false);
              }}
              className={`rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center transition-colors ${
                isMobile ? 'h-10 min-h-[40px]' : 'h-8'
              } ${
                isSelected
                  ? 'bg-navy text-white font-bold shadow-xs'
                  : isToday
                    ? 'bg-amber-50 text-amberB2B font-bold ring-1 ring-amberB2B'
                    : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      {/* Footer Actions: Clear & Today */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
        <button
          type="button"
          onClick={() => {
            onChange('');
            setOpen(false);
          }}
          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-600"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={() => {
            onChange(getIstTodayYmd());
            setOpen(false);
          }}
          className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-amberB2B hover:bg-amberB2B-dark text-white text-xs font-bold"
        >
          Today
        </button>
      </div>
    </div>
  );

  return (
    <div className={`relative w-full ${className}`}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={titleText}
        aria-expanded={open}
        className="w-full min-h-[42px] px-3 py-2 text-left flex items-center justify-between gap-2 border border-slate-300 rounded-lg bg-white text-sm font-medium text-navy focus:outline-none focus:ring-2 focus:ring-navy disabled:bg-slate-100 disabled:text-slate-400"
      >
        <span className={formattedDisplay ? 'text-navy tabular-nums' : 'text-slate-400 font-normal'}>
          {formattedDisplay || placeholder}
        </span>
        <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
      </button>

      {/* Mobile Centered Modal Calendar (< 640px) */}
      {open &&
        isMobile &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-3"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={titleText}
              onClick={(e) => e.stopPropagation()}
              className="w-[calc(100vw-24px)] max-w-[340px] rounded-2xl bg-white p-4 shadow-xl border border-slate-200 space-y-3"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h3 className="text-sm font-bold text-navy">{titleText}</h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="w-9 h-9 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-600"
                  aria-label="Close calendar"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {calendarContent}
            </div>
          </div>,
          document.body
        )}

      {/* Desktop Viewport-Clamped Popover (>= 640px) */}
      {open &&
        !isMobile &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-modal="true"
            aria-label={titleText}
            style={{ top: `${popoverPos.top}px`, left: `${popoverPos.left}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[80] w-[296px] max-w-[300px] rounded-xl bg-white p-3.5 shadow-xl border border-slate-200"
          >
            {calendarContent}
          </div>,
          document.body
        )}
    </div>
  );
}
