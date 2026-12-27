import { useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

export interface TallyHeaderMeta {
  firmName: string;
  address: string;
  gstin: string;
  state: string;
  reportTitle: string;
  periodLabel: string;
  fromDateDisplay: string;
  toDateDisplay: string;
}

export interface TallyTrialBalanceLine {
  id: string;
  label: string;
  level: 0 | 1 | 2;
  isBold: boolean;
  isItalic?: boolean;
  openingDr: number;
  openingCr: number;
  txDr: number;
  txCr: number;
  closingDr: number;
  closingCr: number;
}

export interface TallyTrialBalanceStatement {
  kind: 'trial-balance';
  header: TallyHeaderMeta;
  hasOpeningBalances: boolean;
  rows: TallyTrialBalanceLine[];
  totals: {
    openingDr: number;
    openingCr: number;
    txDr: number;
    txCr: number;
    closingDr: number;
    closingCr: number;
  };
  isBalanced: boolean;
}

export interface TallyTLine {
  id: string;
  label: string;
  level: 0 | 1 | 2;
  innerAmount: number | null;
  outerAmount: number | null;
  isBold?: boolean;
  isItalic?: boolean;
  isResult?: boolean;
  pctOfSales: number | null;
}

export interface TallyTradingPlStatement {
  kind: 'trading-pl';
  header: TallyHeaderMeta;
  netSalesAmount: number;
  trading: {
    left: TallyTLine[];
    right: TallyTLine[];
    leftTotal: number;
    rightTotal: number;
    isBalanced: boolean;
  };
  pl: {
    left: TallyTLine[];
    right: TallyTLine[];
    leftTotal: number;
    rightTotal: number;
    isBalanced: boolean;
  };
  grossProfit: number;
  grossProfitPct: number;
  netProfit: number;
  netProfitPct: number;
}

export interface TallyBalanceSheetStatement {
  kind: 'balance-sheet';
  header: TallyHeaderMeta;
  liabilities: TallyTLine[];
  assets: TallyTLine[];
  totalLiabilities: number;
  totalAssets: number;
  isBalanced: boolean;
}

export type TallyStatement =
  | TallyTrialBalanceStatement
  | TallyTradingPlStatement
  | TallyBalanceSheetStatement;

function fmtInrNum(v: number | null | undefined, blankZero = true): string {
  if (v === null || v === undefined) return '';
  if (blankZero && Math.abs(v) < 0.005) return '';
  return v.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '';
  return `${v.toFixed(1)}%`;
}

export function TallyStatementView({
  statement,
  detailMode: controlledDetailMode,
  onDetailModeChange,
}: {
  statement: TallyStatement;
  detailMode?: 'detailed' | 'condensed';
  onDetailModeChange?: (mode: 'detailed' | 'condensed') => void;
}) {
  const [internalDetailMode, setInternalDetailMode] = useState<'detailed' | 'condensed'>('detailed');
  const [showPercentages, setShowPercentages] = useState(false);
  const detailMode = controlledDetailMode ?? internalDetailMode;
  const setDetailMode = (next: 'detailed' | 'condensed') => {
    setInternalDetailMode(next);
    onDetailModeChange?.(next);
  };
  const isDetailed = detailMode === 'detailed';

  const isBalanced =
    statement.kind === 'trading-pl'
      ? statement.trading.isBalanced && statement.pl.isBalanced
      : statement.isBalanced;

  const balanceLabel =
    statement.kind === 'trial-balance'
      ? 'Balanced (Dr = Cr)'
      : statement.kind === 'trading-pl'
        ? 'Balanced (Trading & P&L)'
        : 'Balanced (L = A)';

  return (
    <div className="space-y-3">
      {/* Compact Tally Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setDetailMode('detailed')}
              className={`px-3 py-1 rounded-md transition-colors ${
                isDetailed ? 'bg-[#1E3A5F] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Detailed
            </button>
            <button
              type="button"
              onClick={() => setDetailMode('condensed')}
              className={`px-3 py-1 rounded-md transition-colors ${
                !isDetailed ? 'bg-[#1E3A5F] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Condensed
            </button>
          </div>

          {statement.kind === 'trading-pl' && (
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showPercentages}
                onChange={(e) => setShowPercentages(e.target.checked)}
                className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
              />
              Show % of Sales
            </label>
          )}
        </div>

        <div
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${
            isBalanced
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          {isBalanced ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
          )}
          {isBalanced ? balanceLabel : 'Check Difference'}
        </div>
      </div>

      {/* Formal Centered Tally Statement Sheet */}
      <div className="bg-white border border-slate-300 rounded-xl shadow-xs overflow-hidden">
        <div className="text-center px-4 py-3.5 border-b border-slate-300 bg-slate-50/50">
          <h4 className="text-base sm:text-lg font-extrabold text-[#1E3A5F] tracking-tight">
            {statement.header.firmName}
          </h4>
          {(statement.header.address || statement.header.gstin) && (
            <p className="text-[11px] text-slate-600 mt-0.5">
              {[
                statement.header.address,
                statement.header.gstin ? `GSTIN: ${statement.header.gstin}` : '',
              ]
                .filter(Boolean)
                .join('  |  ')}
            </p>
          )}
          <p className="text-sm font-bold text-slate-900 mt-1.5">
            {statement.header.reportTitle}
          </p>
          <p className="text-xs italic text-slate-600">{statement.header.periodLabel}</p>
        </div>

        {statement.kind === 'trial-balance' && (
          <TrialBalanceGrid statement={statement} isDetailed={isDetailed} />
        )}

        {statement.kind === 'trading-pl' && (
          <div className="divide-y-2 divide-[#1E3A5F]/25">
            <TFormatSection
              leftTitle="Dr.  Particulars (Trading A/c)"
              rightTitle="Cr.  Particulars (Trading A/c)"
              leftLines={statement.trading.left}
              rightLines={statement.trading.right}
              leftTotal={statement.trading.leftTotal}
              rightTotal={statement.trading.rightTotal}
              totalLabel="Trading Sub-Total"
              isDetailed={isDetailed}
              showPercentages={showPercentages}
              isGrandTotal={false}
            />
            <TFormatSection
              leftTitle="Dr.  Particulars (Profit & Loss A/c)"
              rightTitle="Cr.  Particulars (Profit & Loss A/c)"
              leftLines={statement.pl.left}
              rightLines={statement.pl.right}
              leftTotal={statement.pl.leftTotal}
              rightTotal={statement.pl.rightTotal}
              totalLabel="Total"
              isDetailed={isDetailed}
              showPercentages={showPercentages}
              isGrandTotal={true}
            />
          </div>
        )}

        {statement.kind === 'balance-sheet' && (
          <TFormatSection
            leftTitle="Liabilities"
            rightTitle="Assets"
            leftLines={statement.liabilities}
            rightLines={statement.assets}
            leftTotal={statement.totalLiabilities}
            rightTotal={statement.totalAssets}
            totalLabel="Total"
            isDetailed={isDetailed}
            showPercentages={false}
            isGrandTotal={true}
          />
        )}
      </div>
    </div>
  );
}

function TrialBalanceGrid({
  statement,
  isDetailed,
}: {
  statement: TallyTrialBalanceStatement;
  isDetailed: boolean;
}) {
  const showOpen = statement.hasOpeningBalances;
  const rows = isDetailed ? statement.rows : statement.rows.filter((r) => r.level === 0);

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs border-collapse min-w-[680px]">
        <thead>
          <tr className="bg-[#EEF2F7] text-[#1E3A5F] border-b border-slate-300">
            <th
              rowSpan={2}
              className="text-left px-3.5 py-2 font-bold border-r border-slate-300 align-middle"
            >
              Particulars
            </th>
            {showOpen && (
              <th
                colSpan={2}
                className="text-center px-3 py-1.5 font-bold border-r border-slate-300 border-b border-slate-300"
              >
                Opening Balance
              </th>
            )}
            <th
              colSpan={2}
              className="text-center px-3 py-1.5 font-bold border-r border-slate-300 border-b border-slate-300"
            >
              Transactions
            </th>
            <th colSpan={2} className="text-center px-3 py-1.5 font-bold border-b border-slate-300">
              Closing Balance
            </th>
          </tr>
          <tr className="bg-[#EEF2F7] text-[#1E3A5F] border-b-2 border-[#1E3A5F]">
            {showOpen && (
              <>
                <th className="text-right px-3 py-1.5 font-semibold w-28">Debit (₹)</th>
                <th className="text-right px-3 py-1.5 font-semibold w-28 border-r border-slate-300">
                  Credit (₹)
                </th>
              </>
            )}
            <th className="text-right px-3 py-1.5 font-semibold w-28">Debit (₹)</th>
            <th className="text-right px-3 py-1.5 font-semibold w-28 border-r border-slate-300">
              Credit (₹)
            </th>
            <th className="text-right px-3 py-1.5 font-semibold w-28">Debit (₹)</th>
            <th className="text-right px-3 py-1.5 font-semibold w-28">Credit (₹)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr
              key={r.id}
              className={`${r.level === 0 ? 'bg-slate-50/70' : 'hover:bg-slate-50/40'}`}
            >
              <td
                className={`py-1.5 pr-3 border-r border-slate-200 ${
                  r.level === 0
                    ? 'pl-3.5 font-bold text-slate-900'
                    : r.level === 1
                      ? 'pl-8 text-slate-700'
                      : 'pl-12 italic text-slate-600'
                }`}
              >
                {r.label}
              </td>
              {showOpen && (
                <>
                  <td
                    className={`text-right px-3 py-1.5 tabular-nums ${
                      r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                    }`}
                  >
                    {fmtInrNum(r.openingDr, true)}
                  </td>
                  <td
                    className={`text-right px-3 py-1.5 tabular-nums border-r border-slate-200 ${
                      r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                    }`}
                  >
                    {fmtInrNum(r.openingCr, true)}
                  </td>
                </>
              )}
              <td
                className={`text-right px-3 py-1.5 tabular-nums ${
                  r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                }`}
              >
                {fmtInrNum(r.txDr, true)}
              </td>
              <td
                className={`text-right px-3 py-1.5 tabular-nums border-r border-slate-200 ${
                  r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                }`}
              >
                {fmtInrNum(r.txCr, true)}
              </td>
              <td
                className={`text-right px-3 py-1.5 tabular-nums ${
                  r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                }`}
              >
                {fmtInrNum(r.closingDr, true)}
              </td>
              <td
                className={`text-right px-3 py-1.5 tabular-nums ${
                  r.level === 0 ? 'font-bold text-slate-900' : 'text-slate-700'
                }`}
              >
                {fmtInrNum(r.closingCr, true)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-200/80 text-[#1E3A5F] font-extrabold border-t-2 border-[#1E3A5F] border-b-4 border-double">
            <td className="px-3.5 py-2.5 border-r border-slate-300">Grand Total</td>
            {showOpen && (
              <>
                <td className="text-right px-3 py-2.5 tabular-nums">
                  {fmtInrNum(statement.totals.openingDr, false)}
                </td>
                <td className="text-right px-3 py-2.5 tabular-nums border-r border-slate-300">
                  {fmtInrNum(statement.totals.openingCr, false)}
                </td>
              </>
            )}
            <td className="text-right px-3 py-2.5 tabular-nums">
              {fmtInrNum(statement.totals.txDr, false)}
            </td>
            <td className="text-right px-3 py-2.5 tabular-nums border-r border-slate-300">
              {fmtInrNum(statement.totals.txCr, false)}
            </td>
            <td className="text-right px-3 py-2.5 tabular-nums">
              {fmtInrNum(statement.totals.closingDr, false)}
            </td>
            <td className="text-right px-3 py-2.5 tabular-nums">
              {fmtInrNum(statement.totals.closingCr, false)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function TFormatSection({
  leftTitle,
  rightTitle,
  leftLines,
  rightLines,
  leftTotal,
  rightTotal,
  totalLabel,
  isDetailed,
  showPercentages,
  isGrandTotal,
}: {
  leftTitle: string;
  rightTitle: string;
  leftLines: TallyTLine[];
  rightLines: TallyTLine[];
  leftTotal: number;
  rightTotal: number;
  totalLabel: string;
  isDetailed: boolean;
  showPercentages: boolean;
  isGrandTotal: boolean;
}) {
  const visLeft = isDetailed ? leftLines : leftLines.filter((l) => l.level === 0 || l.isResult);
  const visRight = isDetailed ? rightLines : rightLines.filter((l) => l.level === 0 || l.isResult);

  return (
    <div>
      <div className="grid grid-cols-1 lg:grid-cols-2">
        <TFormatSide
          title={leftTitle}
          lines={visLeft}
          total={leftTotal}
          totalLabel={totalLabel}
          showPercentages={showPercentages}
          isGrandTotal={isGrandTotal}
          hasRightBorder={true}
        />
        <TFormatSide
          title={rightTitle}
          lines={visRight}
          total={rightTotal}
          totalLabel={totalLabel}
          showPercentages={showPercentages}
          isGrandTotal={isGrandTotal}
          hasRightBorder={false}
        />
      </div>
    </div>
  );
}

function TFormatSide({
  title,
  lines,
  total,
  totalLabel,
  showPercentages,
  isGrandTotal,
  hasRightBorder,
}: {
  title: string;
  lines: TallyTLine[];
  total: number;
  totalLabel: string;
  showPercentages: boolean;
  isGrandTotal: boolean;
  hasRightBorder: boolean;
}) {
  return (
    <div
      className={`flex flex-col justify-between ${
        hasRightBorder ? 'lg:border-r-2 lg:border-[#1E3A5F]/40 border-b lg:border-b-0 border-slate-300' : ''
      }`}
    >
      <div>
        {/* Column Heading Bar */}
        <div className="flex items-center bg-[#EEF2F7] text-[#1E3A5F] text-[11px] font-bold px-3 py-2 border-b-2 border-[#1E3A5F]">
          <div className="flex-1 min-w-0 truncate">{title}</div>
          <div className="w-24 text-right shrink-0">Inner (₹)</div>
          <div className="w-28 text-right shrink-0">Amount (₹)</div>
          {showPercentages && <div className="w-14 text-right shrink-0">%</div>}
        </div>

        {/* Rows */}
        <div className="divide-y divide-slate-100 text-xs">
          {lines.map((l) => (
            <div
              key={l.id}
              className={`flex items-center px-3 py-1.5 ${
                l.isResult ? 'bg-indigo-50/40' : ''
              }`}
            >
              <div
                className={`flex-1 min-w-0 truncate pr-2 ${
                  l.level === 0
                    ? l.isResult
                      ? 'font-bold text-[#1E3A5F]'
                      : 'font-bold text-slate-900'
                    : l.level === 1
                      ? 'pl-5 italic text-slate-700'
                      : 'pl-9 italic text-slate-600'
                }`}
              >
                {l.label}
              </div>
              <div className="w-24 text-right tabular-nums italic text-slate-600 shrink-0">
                {fmtInrNum(l.innerAmount, true)}
              </div>
              <div
                className={`w-28 text-right tabular-nums shrink-0 ${
                  l.isResult
                    ? 'font-bold text-[#1E3A5F]'
                    : l.isBold || l.level === 0
                      ? 'font-bold text-slate-900'
                      : 'text-slate-700'
                }`}
              >
                {l.level === 0 || l.isResult ? fmtInrNum(l.outerAmount, false) : ''}
              </div>
              {showPercentages && (
                <div className="w-14 text-right tabular-nums text-[11px] text-slate-500 shrink-0">
                  {fmtPct(l.pctOfSales)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Balanced Total Bar */}
      <div
        className={`flex items-center px-3 text-xs font-extrabold text-[#1E3A5F] border-t-2 border-[#1E3A5F] ${
          isGrandTotal
            ? 'bg-slate-200/80 py-2.5 border-b-4 border-double'
            : 'bg-slate-100 py-2 border-b border-slate-300'
        }`}
      >
        <div className="flex-1 min-w-0">{totalLabel}</div>
        <div className="w-24 text-right shrink-0" />
        <div className="w-28 text-right tabular-nums shrink-0">{fmtInrNum(total, false)}</div>
        {showPercentages && <div className="w-14 text-right shrink-0" />}
      </div>
    </div>
  );
}
