import { useState } from 'react';
import { BarChart3 } from 'lucide-react';

export interface MonthlyChartDatum {
  month: string;
  primary: number;
  secondary: number;
}

interface MonthlyOrdersBarChartProps {
  title: string;
  data: MonthlyChartDatum[];
  primaryLabel: string;
  secondaryLabel: string;
  isLoading?: boolean;
}

export function MonthlyOrdersBarChart({
  title,
  data,
  primaryLabel,
  secondaryLabel,
  isLoading = false,
}: MonthlyOrdersBarChartProps) {
  const [activeMonthIdx, setActiveMonthIdx] = useState<number | null>(null);

  const maxBarValue = Math.max(
    1,
    ...data.flatMap((m) => [m.primary, m.secondary])
  );
  const yStep = maxBarValue <= 5 ? 1 : Math.ceil(maxBarValue / 5);
  const yTicks = [0, yStep, yStep * 2, yStep * 3, yStep * 4, yStep * 5];
  const yMax = yStep * 5;

  const svgWidth = 640;
  const svgHeight = 250;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 22;
  const padBottom = 50;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;
  const groupCount = Math.max(1, data.length);
  const groupWidth = plotWidth / groupCount;
  const barWidth = Math.min(24, Math.max(12, groupWidth * 0.26));
  const barGap = 6;

  const highlightedPoint =
    activeMonthIdx !== null ? data[activeMonthIdx] ?? null : null;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-navy flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-amberB2B" />
            {title}
          </h2>
          {highlightedPoint && (
            <p className="text-xs font-semibold text-navy mt-0.5">
              {highlightedPoint.month}: {highlightedPoint.primary} {primaryLabel} •{' '}
              {highlightedPoint.secondary} {secondaryLabel}
            </p>
          )}
        </div>

        <div className="flex items-center gap-4 text-xs font-semibold text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-xs bg-[#1B2A4A] inline-block" />
            {primaryLabel}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-xs bg-emerald-600 inline-block" />
            {secondaryLabel}
          </span>
        </div>
      </div>

      {isLoading ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Loading monthly order chart...
        </div>
      ) : data.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">
          No monthly chart data available yet.
        </div>
      ) : (
        <div className="w-full">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="w-full h-auto select-none overflow-visible"
            role="img"
            aria-label={`Grouped bar chart comparing monthly ${primaryLabel} and ${secondaryLabel}`}
          >
            {/* Horizontal Grid Lines & Integer Y-Axis Ticks */}
            {yTicks.map((tick) => {
              const yPos = padTop + plotHeight - (tick / yMax) * plotHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={yPos}
                    x2={svgWidth - padRight}
                    y2={yPos}
                    stroke={tick === 0 ? '#94a3b8' : '#e2e8f0'}
                    strokeWidth={tick === 0 ? 1.2 : 1}
                  />
                  <text
                    x={padLeft - 8}
                    y={yPos + 4}
                    textAnchor="end"
                    className="fill-slate-500 text-[11px] font-medium"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* Y-Axis Label */}
            <text
              x={14}
              y={padTop + plotHeight / 2}
              textAnchor="middle"
              transform={`rotate(-90 14 ${padTop + plotHeight / 2})`}
              className="fill-slate-600 text-[11px] font-bold"
            >
              Orders
            </text>

            {/* Grouped Month Bars */}
            {data.map((point, idx) => {
              const groupCenter = padLeft + groupWidth * (idx + 0.5);
              const primaryHeight = (point.primary / yMax) * plotHeight;
              const secondaryHeight = (point.secondary / yMax) * plotHeight;
              const primaryX = groupCenter - barWidth - barGap / 2;
              const secondaryX = groupCenter + barGap / 2;
              const primaryY = padTop + plotHeight - primaryHeight;
              const secondaryY = padTop + plotHeight - secondaryHeight;
              const isSelected = activeMonthIdx === idx;
              const shortLabel = point.month.split(' ')[0];

              return (
                <g
                  key={point.month}
                  onMouseEnter={() => setActiveMonthIdx(idx)}
                  onMouseLeave={() => setActiveMonthIdx(null)}
                  onClick={() =>
                    setActiveMonthIdx((prev) => (prev === idx ? null : idx))
                  }
                  className="cursor-pointer"
                >
                  <rect
                    x={padLeft + groupWidth * idx + 2}
                    y={padTop}
                    width={Math.max(10, groupWidth - 4)}
                    height={plotHeight}
                    rx={6}
                    fill={isSelected ? '#f1f5f9' : 'transparent'}
                  />

                  {/* Primary Bar */}
                  <rect
                    x={primaryX}
                    y={primaryY}
                    width={barWidth}
                    height={Math.max(0, primaryHeight)}
                    rx={3}
                    fill="#1B2A4A"
                  >
                    <title>{`${point.month} — ${primaryLabel}: ${point.primary}`}</title>
                  </rect>
                  {point.primary > 0 && (
                    <text
                      x={primaryX + barWidth / 2}
                      y={primaryY - 4}
                      textAnchor="middle"
                      className="fill-navy text-[10px] font-bold"
                    >
                      {point.primary}
                    </text>
                  )}

                  {/* Secondary Bar */}
                  <rect
                    x={secondaryX}
                    y={secondaryY}
                    width={barWidth}
                    height={Math.max(0, secondaryHeight)}
                    rx={3}
                    fill="#059669"
                  >
                    <title>{`${point.month} — ${secondaryLabel}: ${point.secondary}`}</title>
                  </rect>
                  {point.secondary > 0 && (
                    <text
                      x={secondaryX + barWidth / 2}
                      y={secondaryY - 4}
                      textAnchor="middle"
                      className="fill-emerald-700 text-[10px] font-bold"
                    >
                      {point.secondary}
                    </text>
                  )}

                  {/* Month Tick Label */}
                  <text
                    x={groupCenter}
                    y={padTop + plotHeight + 16}
                    textAnchor="middle"
                    className="fill-slate-700 text-[11px] font-semibold"
                  >
                    {shortLabel}
                  </text>
                </g>
              );
            })}

            {/* X-Axis Label */}
            <text
              x={padLeft + plotWidth / 2}
              y={svgHeight - 6}
              textAnchor="middle"
              className="fill-slate-600 text-[11px] font-bold"
            >
              Month
            </text>
          </svg>
        </div>
      )}
    </section>
  );
}
