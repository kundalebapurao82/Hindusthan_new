import { useMemo, useRef, useState, type ReactNode } from 'react';
import { BarChart3, Table2 } from 'lucide-react';

/**
 * Lightweight SVG charts for the report screens (no chart library).
 * Colours are the validated reference categorical slots (blue, orange, aqua) — text never
 * uses series colours, every chart has a hover tooltip, an empty state and a table view.
 */
export const SERIES_COLORS = ['#257de0', '#f47230', '#00b894'] as const;
const GRID = '#e2e8f0';
const AXIS_TEXT = '#64748b';

export interface Point {
  label: string;
  value: number;
}

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
}

type Fmt = (n: number) => string;

export const fmtRupeesShort: Fmt = (n) => {
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(abs >= 1e8 ? 0 : 1)}Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(abs >= 1e6 ? 0 : 1)}L`;
  if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k`;
  return `${sign}₹${Math.round(abs)}`;
};
export const fmtRupees: Fmt = (n) =>
  `${n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Rounds the axis top so that 4 equal steps are round numbers (1, 2, 2.5 or 5 x 10^n). */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const rawStep = v / 4;
  const exp = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const f = rawStep / exp;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
  return step * 4;
}

function ticks(min: number, max: number, count = 4): number[] {
  const out: number[] = [];
  for (let i = 0; i <= count; i += 1) out.push(min + ((max - min) * i) / count);
  return out;
}

// ---------- Card wrapper with table view ----------

export function ChartCard({
  title,
  subtitle,
  empty,
  table,
  legend,
  children,
}: {
  title: string;
  subtitle?: string;
  empty: boolean;
  table: { columns: string[]; rows: Array<Array<string | number>> };
  legend?: SeriesDef[];
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 space-y-2 min-w-0">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-navy">{title}</h3>
          {subtitle && <p className="text-[11px] text-slate-500">{subtitle}</p>}
        </div>
        {!empty && (
          <button
            type="button"
            onClick={() => setAsTable((v) => !v)}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-600"
            aria-label={asTable ? 'Show chart' : 'Show table'}
          >
            {asTable ? <BarChart3 className="w-3.5 h-3.5" /> : <Table2 className="w-3.5 h-3.5" />}
            {asTable ? 'Chart' : 'Table'}
          </button>
        )}
      </div>
      {legend && legend.length > 1 && !empty && !asTable && (
        <div className="flex flex-wrap gap-3 text-[11px] text-slate-600">
          {legend.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      {empty ? (
        <div className="h-48 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg">
          No data for the selected period and filters
        </div>
      ) : asTable ? (
        <div className="max-h-64 overflow-auto border border-slate-200 rounded-lg">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-50 sticky top-0">
              <tr>
                {table.columns.map((c, i) => (
                  <th key={c} className={`px-2 py-1.5 font-semibold text-slate-600 ${i === 0 ? 'text-left' : 'text-right'}`}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, ri) => (
                <tr key={ri} className="border-t border-slate-100">
                  {r.map((cell, ci) => (
                    <td key={ci} className={`px-2 py-1 ${ci === 0 ? 'text-left text-slate-700' : 'text-right tabular-nums text-slate-800'}`}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </section>
  );
}

// ---------- Tooltip ----------

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(x, 70), width - 70);
  return (
    <div
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-slate-900 text-white text-[11px] px-2 py-1.5 shadow-lg whitespace-nowrap"
      style={{ left, top: Math.max(y - 6, 14) }}
    >
      {children}
    </div>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(600);
  const observer = useMemo(
    () =>
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => setW(Math.max(260, Math.floor(entries[0].contentRect.width))))
        : null,
    []
  );
  const setRef = (el: HTMLDivElement | null) => {
    if (ref.current && observer) observer.unobserve(ref.current);
    ref.current = el;
    if (el && observer) observer.observe(el);
  };
  return { setRef, width: w };
}

// ---------- Vertical columns (time series / growth). Supports negatives. ----------

export function ColumnChart({
  data,
  color = SERIES_COLORS[0],
  format = fmtRupees,
  axisFormat = fmtRupeesShort,
  height = 200,
  labelEvery,
}: {
  data: Point[];
  color?: string;
  format?: Fmt;
  axisFormat?: Fmt;
  height?: number;
  labelEvery?: number;
}) {
  const { setRef, width } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 52;
  const padB = 22;
  const padT = 8;
  const plotW = width - padL - 8;
  const plotH = height - padB - padT;
  const maxV = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const minRaw = Math.min(0, ...data.map((d) => d.value));
  const minV = minRaw < 0 ? -niceMax(-minRaw) : 0;
  const y = (v: number) => padT + ((maxV - v) / (maxV - minV)) * plotH;
  const band = plotW / Math.max(1, data.length);
  const barW = Math.max(2, Math.min(36, band - 2));
  const every = labelEvery ?? Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotW / 56))));

  return (
    <div ref={setRef} className="relative w-full">
      <svg width={width} height={height} role="img">
        {ticks(minV, maxV).map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - 8} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill={AXIS_TEXT}>
              {axisFormat(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = padL + i * band + (band - barW) / 2;
          const top = y(Math.max(0, d.value));
          const h = Math.max(d.value === 0 ? 0 : 1, Math.abs(y(d.value) - y(0)));
          const r = Math.min(4, barW / 2, h);
          // Round only the data end (top for positive, bottom for negative)
          const path =
            d.value >= 0
              ? `M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z`
              : `M${x},${top} V${top + h - r} Q${x},${top + h} ${x + r},${top + h} H${x + barW - r} Q${x + barW},${top + h} ${x + barW},${top + h - r} V${top} Z`;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + i * band} y={padT} width={band} height={plotH} fill="transparent" />
              {h > 0 && <path d={path} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />}
              {i % every === 0 && (
                <text x={padL + i * band + band / 2} y={height - 6} textAnchor="middle" fontSize={10} fill={AXIS_TEXT}>
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
        <line x1={padL} x2={width - 8} y1={y(0)} y2={y(0)} stroke="#94a3b8" strokeWidth={1} />
      </svg>
      {hover !== null && data[hover] && (
        <Tooltip x={padL + hover * band + band / 2} y={y(Math.max(0, data[hover].value))} width={width}>
          <div className="text-slate-300">{data[hover].label}</div>
          <div className="font-semibold">{format(data[hover].value)}</div>
        </Tooltip>
      )}
    </div>
  );
}

// ---------- Line with crosshair (daily trend) ----------

export function LineChart({
  data,
  color = SERIES_COLORS[0],
  format = fmtRupees,
  axisFormat = fmtRupeesShort,
  height = 200,
}: {
  data: Point[];
  color?: string;
  format?: Fmt;
  axisFormat?: Fmt;
  height?: number;
}) {
  const { setRef, width } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 52;
  const padB = 22;
  const padT = 8;
  const plotW = width - padL - 12;
  const plotH = height - padB - padT;
  const maxV = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const minRaw = Math.min(0, ...data.map((d) => d.value));
  const minV = minRaw < 0 ? -niceMax(-minRaw) : 0;
  const y = (v: number) => padT + ((maxV - v) / (maxV - minV)) * plotH;
  const x = (i: number) => padL + (data.length <= 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const path = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(d.value)}`).join(' ');
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotW / 56))));

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const idx = data.length <= 1 ? 0 : Math.round(((px - padL) / plotW) * (data.length - 1));
    setHover(Math.min(data.length - 1, Math.max(0, idx)));
  };

  return (
    <div ref={setRef} className="relative w-full">
      <svg width={width} height={height} role="img" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks(minV, maxV).map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - 12} y1={y(t)} y2={y(t)} stroke={GRID} />
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill={AXIS_TEXT}>
              {axisFormat(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) =>
          i % every === 0 ? (
            <text key={i} x={x(i)} y={height - 6} textAnchor="middle" fontSize={10} fill={AXIS_TEXT}>
              {d.label}
            </text>
          ) : null
        )}
        <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.length === 1 && <circle cx={x(0)} cy={y(data[0].value)} r={4} fill={color} />}
        {hover !== null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + plotH} stroke="#94a3b8" strokeDasharray="3 3" />
            <circle cx={x(hover)} cy={y(data[hover].value)} r={4.5} fill={color} stroke="#fff" strokeWidth={2} />
          </>
        )}
      </svg>
      {hover !== null && data[hover] && (
        <Tooltip x={x(hover)} y={y(data[hover].value)} width={width}>
          <div className="text-slate-300">{data[hover].label}</div>
          <div className="font-semibold">{format(data[hover].value)}</div>
        </Tooltip>
      )}
    </div>
  );
}

// ---------- Ranked horizontal bars (products, parties, categories, outstanding) ----------

export function RankedBars({
  data,
  color = SERIES_COLORS[0],
  format = fmtRupees,
}: {
  data: Array<Point & { detail?: string }>;
  color?: string;
  format?: Fmt;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const maxV = Math.max(1, ...data.map((d) => Math.abs(d.value)));
  return (
    <ul className="space-y-1.5">
      {data.map((d, i) => (
        <li
          key={`${d.label}-${i}`}
          className="relative"
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(null)}
          title={d.detail ? `${d.label}: ${format(d.value)} • ${d.detail}` : `${d.label}: ${format(d.value)}`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-slate-700">{d.label}</span>
            <span className="tabular-nums font-semibold text-slate-800 shrink-0">{format(d.value)}</span>
          </div>
          <div className="h-2.5 mt-0.5 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(1, (Math.abs(d.value) / maxV) * 100)}%`,
                background: color,
                opacity: hover === null || hover === i ? 1 : 0.6,
              }}
            />
          </div>
          {hover === i && d.detail && <div className="text-[10px] text-slate-500 mt-0.5">{d.detail}</div>}
        </li>
      ))}
    </ul>
  );
}
