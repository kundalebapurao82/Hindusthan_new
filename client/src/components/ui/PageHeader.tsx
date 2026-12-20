import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

interface PageHeaderProps {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  breadcrumbs?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({
  icon: Icon,
  title,
  subtitle,
  breadcrumbs,
  actions,
}: PageHeaderProps) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 sm:px-5 sm:py-4 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-[#1E3A5F] ring-1 ring-indigo-200/60">
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          {breadcrumbs ? <div className="mb-0.5">{breadcrumbs}</div> : null}
          <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 truncate">
            {title}
          </h1>
          {subtitle ? (
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{subtitle}</p>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      ) : null}
    </div>
  );
}
