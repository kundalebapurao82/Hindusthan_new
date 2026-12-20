export function CardGridSkeleton({ count = 4, colsClass = 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4' }: { count?: number; colsClass?: string }) {
  return (
    <div className={`grid ${colsClass} gap-3.5`}>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="h-3 w-24 rounded bg-slate-200 animate-pulse" />
            <div className="h-8 w-8 rounded-xl bg-slate-100 animate-pulse" />
          </div>
          <div className="h-6 w-28 rounded bg-slate-200 animate-pulse" />
          <div className="h-2.5 w-36 rounded bg-slate-100 animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function TableRowsSkeleton({ rows = 6, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="divide-y divide-slate-100">
      {Array.from({ length: rows }).map((_, rIdx) => (
        <div key={rIdx} className="grid gap-3 px-4 py-3.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((_, cIdx) => (
            <div
              key={cIdx}
              className={`h-3.5 rounded bg-slate-100 animate-pulse ${cIdx === 0 ? 'w-4/5' : 'w-3/5'}`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
