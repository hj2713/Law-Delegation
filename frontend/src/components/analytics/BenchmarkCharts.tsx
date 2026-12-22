import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export interface RankAgreementMetrics {
  cohen_kappa: number | null;
  quadratic_weighted_kappa: number | null;
  spearman_rho: number | null;
}

export interface DelegationBinaryMetrics {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  total: number;
  accuracy: number | null;
  balanced_accuracy: number | null;
  precision: number | null;
  recall: number | null;
  specificity: number | null;
  f1: number | null;
  mcc: number | null;
}

export interface ModelRankSeries {
  model: string;
  counts: Record<string, number>; // keys "0".."4"
  total: number;
}

export interface ModelCostItem {
  model: string;
  cost: number;
  completedRows: number;
  failedRows: number;
  totalRows: number;
  inputTokens: number;
  outputTokens: number;
  avgRunMs: number | null;
}

const RANKS = ["0", "1", "2", "3", "4"] as const;

const SERIES_PALETTE = [
  "#2563eb", // blue-600
  "#059669", // emerald-600
  "#d97706", // amber-600
  "#7c3aed", // violet-600
  "#e11d48", // rose-600
  "#0891b2", // cyan-600
  "#4f46e5", // indigo-600
  "#65a30d", // lime-600
];

function shortModelName(model: string): string {
  const parts = model.split("/");
  return parts[parts.length - 1] || model;
}

function formatRatio(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toFixed(digits);
}

function formatPercentFromRatio(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${(val * 100).toFixed(1)}%`;
}

function kappaBand(k: number | null | undefined): { label: string; className: string } {
  if (k === null || k === undefined || !Number.isFinite(k)) {
    return { label: "Insufficient variance", className: "text-muted-foreground" };
  }
  if (k >= 0.81) return { label: "Almost perfect", className: "text-emerald-600 dark:text-emerald-400" };
  if (k >= 0.61) return { label: "Substantial", className: "text-emerald-600 dark:text-emerald-400" };
  if (k >= 0.41) return { label: "Moderate", className: "text-amber-600 dark:text-amber-400" };
  if (k >= 0.21) return { label: "Fair", className: "text-amber-600 dark:text-amber-400" };
  if (k >= 0) return { label: "Slight", className: "text-rose-600 dark:text-rose-400" };
  return { label: "Poor (< chance)", className: "text-rose-600 dark:text-rose-400" };
}

/**
 * 1. Statistical Rigor KPI Strip
 */
export function StatisticalRigorBadges({
  rankAgreement,
  meanAbsoluteError,
  exactRankAccuracy,
  exactRankMatches,
  withinOneAccuracy,
  withinOneMatches,
  rankTotal,
}: {
  rankAgreement?: RankAgreementMetrics | null;
  meanAbsoluteError: number | null;
  exactRankAccuracy: number | null;
  exactRankMatches: number;
  withinOneAccuracy: number | null;
  withinOneMatches: number;
  rankTotal: number;
}) {
  const qwk = rankAgreement?.quadratic_weighted_kappa ?? null;
  const kappa = rankAgreement?.cohen_kappa ?? null;
  const rho = rankAgreement?.spearman_rho ?? null;
  const qwkBand = kappaBand(qwk);

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          QWK (Ordinal 0–4)
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {formatRatio(qwk)}
        </div>
        <div className={cn("text-[10px] font-semibold", qwkBand.className)}>
          {qwkBand.label}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          Cohen&apos;s κ (Nominal)
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {formatRatio(kappa)}
        </div>
        <div className="text-[10px] text-muted-foreground">Exact chance-corrected</div>
      </div>

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          Spearman ρ
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {formatRatio(rho)}
        </div>
        <div className="text-[10px] text-muted-foreground">Monotonic rank corr.</div>
      </div>

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          MAE
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {meanAbsoluteError === null ? "—" : meanAbsoluteError.toFixed(3)}
        </div>
        <div className="text-[10px] text-muted-foreground">Mean |pred − expected|</div>
      </div>

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          Exact Rank %
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {exactRankAccuracy === null ? "—" : `${exactRankAccuracy}%`}
        </div>
        <div className="text-[10px] text-muted-foreground">
          {exactRankMatches}/{rankTotal} exact hits
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground">
          Within ±1 %
        </div>
        <div className="mt-0.5 text-lg font-black tabular-nums text-foreground">
          {withinOneAccuracy === null ? "—" : `${withinOneAccuracy}%`}
        </div>
        <div className="text-[10px] text-muted-foreground">
          {withinOneMatches}/{rankTotal} adjacent or exact
        </div>
      </div>
    </div>
  );
}

/**
 * 2. Interactive 5x5 Ordinal Discretion Rank Confusion Matrix Heatmap (0–4)
 */
export function ConfusionMatrixHeatmap({
  matrix,
  title = "Discretion Rank Confusion Matrix (0–4)",
}: {
  matrix: Record<string, Record<string, number>>;
  title?: string;
}) {
  const [hovered, setHovered] = useState<{ exp: number; pred: number } | null>(null);

  const { maxVal, rowTotals, colTotals, grandTotal } = useMemo(() => {
    let max = 0;
    let total = 0;
    const rTotals = [0, 0, 0, 0, 0];
    const cTotals = [0, 0, 0, 0, 0];
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const val = Number(matrix?.[String(i)]?.[String(j)] ?? 0);
        if (val > max) max = val;
        rTotals[i] += val;
        cTotals[j] += val;
        total += val;
      }
    }
    return { maxVal: max, rowTotals: rTotals, colTotals: cTotals, grandTotal: total };
  }, [matrix]);

  const hoveredInfo = useMemo(() => {
    if (!hovered) return null;
    const count = Number(matrix?.[String(hovered.exp)]?.[String(hovered.pred)] ?? 0);
    const rTotal = rowTotals[hovered.exp] || 0;
    const diff = hovered.pred - hovered.exp;
    const pctRow = rTotal > 0 ? ((count / rTotal) * 100).toFixed(1) : "0.0";
    const pctAll = grandTotal > 0 ? ((count / grandTotal) * 100).toFixed(1) : "0.0";
    const label =
      diff === 0
        ? "Exact match"
        : Math.abs(diff) === 1
          ? diff > 0
            ? "Over-ranked (+1, within ±1)"
            : "Under-ranked (-1, within ±1)"
          : diff > 0
            ? `Over-ranked (+${diff})`
            : `Under-ranked (${diff})`;
    return { ...hovered, count, rTotal, pctRow, pctAll, label };
  }, [hovered, matrix, rowTotals, grandTotal]);

  const cellSize = 48;
  const labelLeft = 60;
  const labelTop = 44;
  const totalWidth = labelLeft + cellSize * 5 + 48;
  const totalHeight = labelTop + cellSize * 5 + 34;

  return (
    <div className="rounded-lg border border-border bg-card p-3.5 flex flex-col">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div>
          <h4 className="text-xs font-bold text-foreground">{title}</h4>
          <p className="text-[10px] text-muted-foreground">
            Rows = Expected (Professor) · Columns = Predicted (Model) · n = {grandTotal}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[9px] text-muted-foreground shrink-0">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/80 border border-emerald-600/40" />
            Exact
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500/50 border border-amber-500/40" />
            ±1
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500/50 border border-rose-500/40" />
            ≥2
          </span>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${totalWidth} ${totalHeight}`}
          className="w-full max-w-[380px] mx-auto select-none"
          role="img"
          aria-label={title}
        >
          {/* Axis Titles */}
          <text
            x={labelLeft + (cellSize * 5) / 2}
            y={14}
            textAnchor="middle"
            className="fill-muted-foreground text-[9px] font-bold uppercase tracking-wider"
          >
            Predicted Rank
          </text>
          <text
            x={12}
            y={labelTop + (cellSize * 5) / 2}
            textAnchor="middle"
            transform={`rotate(-90 12 ${labelTop + (cellSize * 5) / 2})`}
            className="fill-muted-foreground text-[9px] font-bold uppercase tracking-wider"
          >
            Expected Rank
          </text>

          {/* Column Headers */}
          {RANKS.map((rank, j) => (
            <text
              key={`col-${rank}`}
              x={labelLeft + j * cellSize + cellSize / 2}
              y={labelTop - 10}
              textAnchor="middle"
              className="fill-foreground text-[11px] font-bold"
            >
              {rank}
            </text>
          ))}
          <text
            x={labelLeft + 5 * cellSize + 24}
            y={labelTop - 10}
            textAnchor="middle"
            className="fill-muted-foreground text-[9px] font-semibold"
          >
            Sum
          </text>

          {/* Cells */}
          {RANKS.map((_, i) => (
            <g key={`row-${i}`}>
              <text
                x={labelLeft - 14}
                y={labelTop + i * cellSize + cellSize / 2 + 4}
                textAnchor="end"
                className="fill-foreground text-[11px] font-bold"
              >
                {i}
              </text>
              {RANKS.map((__, j) => {
                const count = Number(matrix?.[String(i)]?.[String(j)] ?? 0);
                const intensity = maxVal > 0 ? count / maxVal : 0;
                const isDiag = i === j;
                const isAdj = Math.abs(i - j) === 1;
                const isHovered = hovered?.exp === i && hovered?.pred === j;

                let fill = "transparent";
                if (count > 0) {
                  const alpha = 0.16 + intensity * 0.68;
                  if (isDiag) fill = `rgba(16, 185, 129, ${alpha.toFixed(2)})`;
                  else if (isAdj) fill = `rgba(245, 158, 11, ${alpha.toFixed(2)})`;
                  else fill = `rgba(225, 29, 72, ${alpha.toFixed(2)})`;
                }

                const strokeColor = isHovered
                  ? "hsl(var(--primary))"
                  : isDiag
                    ? "rgba(16, 185, 129, 0.7)"
                    : isAdj
                      ? "rgba(245, 158, 11, 0.45)"
                      : "currentColor";

                return (
                  <g
                    key={`cell-${i}-${j}`}
                    className="cursor-pointer transition-opacity"
                    onMouseEnter={() => setHovered({ exp: i, pred: j })}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <rect
                      x={labelLeft + j * cellSize + 2}
                      y={labelTop + i * cellSize + 2}
                      width={cellSize - 4}
                      height={cellSize - 4}
                      rx={6}
                      fill={fill}
                      stroke={strokeColor}
                      strokeOpacity={isHovered ? 1 : isDiag ? 0.85 : isAdj ? 0.55 : 0.18}
                      strokeWidth={isHovered ? 2.2 : isDiag ? 1.5 : 1}
                      strokeDasharray={!isDiag && isAdj ? "3 2" : undefined}
                      className={count === 0 ? "text-border" : undefined}
                    />
                    <text
                      x={labelLeft + j * cellSize + cellSize / 2}
                      y={labelTop + i * cellSize + cellSize / 2 + 4}
                      textAnchor="middle"
                      className={cn(
                        "text-[12px] tabular-nums",
                        count > 0 ? "font-bold fill-foreground" : "fill-muted-foreground opacity-45",
                      )}
                    >
                      {count}
                    </text>
                  </g>
                );
              })}
              {/* Row Total */}
              <text
                x={labelLeft + 5 * cellSize + 24}
                y={labelTop + i * cellSize + cellSize / 2 + 4}
                textAnchor="middle"
                className="fill-muted-foreground text-[10px] font-semibold tabular-nums"
              >
                {rowTotals[i]}
              </text>
            </g>
          ))}

          {/* Column Totals */}
          <text
            x={labelLeft - 14}
            y={labelTop + 5 * cellSize + 18}
            textAnchor="end"
            className="fill-muted-foreground text-[9px] font-semibold"
          >
            Sum
          </text>
          {colTotals.map((sum, j) => (
            <text
              key={`csum-${j}`}
              x={labelLeft + j * cellSize + cellSize / 2}
              y={labelTop + 5 * cellSize + 18}
              textAnchor="middle"
              className="fill-muted-foreground text-[10px] font-semibold tabular-nums"
            >
              {sum}
            </text>
          ))}
        </svg>
      </div>

      {/* Interactive Status Bar / Tooltip */}
      <div className="mt-2 min-h-[28px] rounded-md bg-muted/50 border border-border/60 px-2.5 py-1.5 text-[10px] flex items-center justify-between gap-2">
        {hoveredInfo ? (
          <>
            <span className="font-semibold text-foreground">
              Exp {hoveredInfo.exp} → Pred {hoveredInfo.pred}:{" "}
              <span className="font-mono font-bold">{hoveredInfo.count}</span>{" "}
              ({hoveredInfo.pctRow}% of row, {hoveredInfo.pctAll}% total)
            </span>
            <span className="text-muted-foreground shrink-0">{hoveredInfo.label}</span>
          </>
        ) : (
          <span className="text-muted-foreground">
            Hover any cell to inspect exact count, row percentage, and directional bias.
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * 3. Expected vs Predicted Rank Distribution Grouped SVG Bar Chart
 */
export function RankDistributionChart({
  expectedDistribution,
  predictedDistribution,
  title = "Expected vs Predicted Rank Distribution",
}: {
  expectedDistribution: Record<string, number>;
  predictedDistribution: Record<string, number>;
  title?: string;
}) {
  const [hoveredRank, setHoveredRank] = useState<string | null>(null);

  const maxCount = useMemo(() => {
    let m = 1;
    for (const r of RANKS) {
      m = Math.max(m, expectedDistribution?.[r] ?? 0, predictedDistribution?.[r] ?? 0);
    }
    return m;
  }, [expectedDistribution, predictedDistribution]);

  const expTotal = RANKS.reduce((acc, r) => acc + (expectedDistribution?.[r] ?? 0), 0);
  const predTotal = RANKS.reduce((acc, r) => acc + (predictedDistribution?.[r] ?? 0), 0);

  const width = 360;
  const height = 220;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 24;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / 5;
  const barW = Math.min(22, groupW * 0.32);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(maxCount * t));
  const uniqueTicks = Array.from(new Set(yTicks));

  return (
    <div className="rounded-lg border border-border bg-card p-3.5 flex flex-col">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div>
          <h4 className="text-xs font-bold text-foreground">{title}</h4>
          <p className="text-[10px] text-muted-foreground">
            Expected n={expTotal} · Predicted n={predTotal}
          </p>
        </div>
        <div className="flex items-center gap-3 text-[10px] text-muted-foreground shrink-0">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-500" />
            Expected
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-primary" />
            Predicted
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto select-none" role="img" aria-label={title}>
        {/* Gridlines & Y-axis */}
        {uniqueTicks.map((tick) => {
          const y = padTop + plotH - (tick / maxCount) * plotH;
          return (
            <g key={`tick-${tick}`}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                className="stroke-border"
                strokeWidth={tick === 0 ? 1.2 : 0.7}
                strokeDasharray={tick === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-muted-foreground text-[9px] tabular-nums"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Grouped Bars */}
        {RANKS.map((rank, idx) => {
          const expCount = expectedDistribution?.[rank] ?? 0;
          const predCount = predictedDistribution?.[rank] ?? 0;
          const expH = (expCount / maxCount) * plotH;
          const predH = (predCount / maxCount) * plotH;
          const cx = padLeft + idx * groupW + groupW / 2;
          const isActive = hoveredRank === rank;

          return (
            <g
              key={`grp-${rank}`}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredRank(rank)}
              onMouseLeave={() => setHoveredRank(null)}
            >
              {isActive && (
                <rect
                  x={padLeft + idx * groupW + 2}
                  y={padTop}
                  width={groupW - 4}
                  height={plotH}
                  rx={4}
                  className="fill-muted/60"
                />
              )}
              <rect
                x={cx - barW - 2}
                y={padTop + plotH - expH}
                width={barW}
                height={Math.max(expH, expCount > 0 ? 2 : 0)}
                rx={3}
                fill="#64748b"
                fillOpacity={isActive ? 1 : 0.85}
              />
              <text
                x={cx - barW / 2 - 2}
                y={padTop + plotH - expH - 4}
                textAnchor="middle"
                className="fill-muted-foreground text-[9px] font-semibold tabular-nums"
              >
                {expCount}
              </text>

              <rect
                x={cx + 2}
                y={padTop + plotH - predH}
                width={barW}
                height={Math.max(predH, predCount > 0 ? 2 : 0)}
                rx={3}
                className="fill-primary"
                fillOpacity={isActive ? 1 : 0.9}
              />
              <text
                x={cx + barW / 2 + 2}
                y={padTop + plotH - predH - 4}
                textAnchor="middle"
                className="fill-foreground text-[9px] font-bold tabular-nums"
              >
                {predCount}
              </text>

              <text
                x={cx}
                y={padTop + plotH + 16}
                textAnchor="middle"
                className="fill-foreground text-[10px] font-bold"
              >
                Rank {rank}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="mt-2 min-h-[28px] rounded-md bg-muted/50 border border-border/60 px-2.5 py-1.5 text-[10px] flex items-center justify-between gap-2">
        {hoveredRank !== null ? (
          <>
            <span className="font-semibold text-foreground">
              Rank {hoveredRank}: Expected{" "}
              <strong className="font-mono">{expectedDistribution?.[hoveredRank] ?? 0}</strong> vs
              Predicted{" "}
              <strong className="font-mono">{predictedDistribution?.[hoveredRank] ?? 0}</strong>
            </span>
            <span className="text-muted-foreground">
              Δ{" "}
              {(predictedDistribution?.[hoveredRank] ?? 0) -
                (expectedDistribution?.[hoveredRank] ?? 0) >=
              0
                ? "+"
                : ""}
              {(predictedDistribution?.[hoveredRank] ?? 0) -
                (expectedDistribution?.[hoveredRank] ?? 0)}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">
            Compare overall calibration skewness across discretion levels 0 through 4.
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * 4. Compact Binary Delegation 2x2 Confusion Card
 */
export function DelegationConfusionCard({
  metrics,
}: {
  metrics: DelegationBinaryMetrics;
}) {
  const tiles = [
    { label: "Accuracy", value: formatPercentFromRatio(metrics.accuracy) },
    { label: "Balanced Acc", value: formatPercentFromRatio(metrics.balanced_accuracy) },
    { label: "Precision", value: formatPercentFromRatio(metrics.precision) },
    { label: "Recall (TPR)", value: formatPercentFromRatio(metrics.recall) },
    { label: "Specificity", value: formatPercentFromRatio(metrics.specificity) },
    { label: "F1 Score", value: formatRatio(metrics.f1) },
    { label: "MCC", value: formatRatio(metrics.mcc) },
  ];

  return (
    <div className="rounded-lg border border-border bg-card p-3.5 flex flex-col gap-3">
      <div>
        <h4 className="text-xs font-bold text-foreground">
          Binary Delegation Performance (Y/N)
        </h4>
        <p className="text-[10px] text-muted-foreground">
          Evaluated on n = {metrics.total} paired laws
        </p>
      </div>

      {/* 2x2 Matrix */}
      <div className="grid grid-cols-[auto_1fr_1fr] gap-1.5 items-stretch text-[10px]">
        <div />
        <div className="text-center font-bold uppercase tracking-wider text-muted-foreground py-0.5">
          Pred: Yes
        </div>
        <div className="text-center font-bold uppercase tracking-wider text-muted-foreground py-0.5">
          Pred: No
        </div>

        <div className="flex items-center pr-2 font-bold uppercase tracking-wider text-muted-foreground">
          Exp: Yes
        </div>
        <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-center">
          <div className="text-[9px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
            True Positive (TP)
          </div>
          <div className="text-xl font-black tabular-nums text-foreground">{metrics.tp}</div>
        </div>
        <div className="rounded-md border border-rose-500/35 bg-rose-500/10 p-2.5 text-center">
          <div className="text-[9px] font-bold uppercase text-rose-700 dark:text-rose-300">
            False Negative (FN)
          </div>
          <div className="text-xl font-black tabular-nums text-foreground">{metrics.fn}</div>
        </div>

        <div className="flex items-center pr-2 font-bold uppercase tracking-wider text-muted-foreground">
          Exp: No
        </div>
        <div className="rounded-md border border-amber-500/35 bg-amber-500/10 p-2.5 text-center">
          <div className="text-[9px] font-bold uppercase text-amber-700 dark:text-amber-300">
            False Positive (FP)
          </div>
          <div className="text-xl font-black tabular-nums text-foreground">{metrics.fp}</div>
        </div>
        <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-center">
          <div className="text-[9px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
            True Negative (TN)
          </div>
          <div className="text-xl font-black tabular-nums text-foreground">{metrics.tn}</div>
        </div>
      </div>

      {/* Derived Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4 gap-1.5">
        {tiles.map((t) => (
          <div key={t.label} className="rounded border border-border/70 bg-muted/40 px-2 py-1.5">
            <div className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground truncate">
              {t.label}
            </div>
            <div className="text-xs font-bold tabular-nums text-foreground">{t.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 5. Multi-Model Discretion Rank Distribution Comparison Chart
 */
export function ModelRankDistributionPanel({
  series,
  rankColumns,
  selectedRankColumn,
  onRankColumnChange,
}: {
  series: ModelRankSeries[];
  rankColumns: string[];
  selectedRankColumn: string;
  onRankColumnChange: (col: string) => void;
}) {
  const [mode, setMode] = useState<"count" | "percent">("count");
  const [hovered, setHovered] = useState<{ rank: string; model: string; value: number; count: number; total: number } | null>(null);

  const maxVal = useMemo(() => {
    if (mode === "percent") return 100;
    let m = 1;
    for (const s of series) {
      for (const r of RANKS) {
        m = Math.max(m, s.counts[r] ?? 0);
      }
    }
    return m;
  }, [series, mode]);

  const width = 560;
  const height = 250;
  const padLeft = 42;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / 5;
  const nModels = Math.max(1, series.length);
  const barW = Math.max(6, Math.min(24, (groupW - 18) / nModels));
  const totalBarsW = nModels * barW + (nModels - 1) * 3;

  const tickFractions = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="rounded-lg border border-border bg-card p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-foreground">
            Discretion Rank Distribution by Model (0–4)
          </h4>
          <p className="text-[11px] text-muted-foreground">
            Comparing completed model outputs for{" "}
            <code className="font-mono text-foreground">{selectedRankColumn || "rank"}</code>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {rankColumns.length > 1 && (
            <select
              value={selectedRankColumn}
              onChange={(e) => onRankColumnChange(e.target.value)}
              className="h-7 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground"
            >
              {rankColumns.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          )}
          <div className="inline-flex rounded-md border border-border overflow-hidden text-[10px] font-semibold">
            <button
              type="button"
              onClick={() => setMode("count")}
              className={cn(
                "px-2.5 py-1 transition-colors",
                mode === "count" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted",
              )}
            >
              Counts
            </button>
            <button
              type="button"
              onClick={() => setMode("percent")}
              className={cn(
                "px-2.5 py-1 transition-colors border-l border-border",
                mode === "percent" ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted",
              )}
            >
              % Share
            </button>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        {series.map((s, idx) => (
          <div key={s.model} className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-sm shrink-0"
              style={{ backgroundColor: SERIES_PALETTE[idx % SERIES_PALETTE.length] }}
            />
            <span className="font-medium text-foreground">{shortModelName(s.model)}</span>
            <span className="text-muted-foreground">(n={s.total})</span>
          </div>
        ))}
      </div>

      {series.every((s) => s.total === 0) ? (
        <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border rounded-lg">
          No completed numeric ranks (0–4) found for <code>{selectedRankColumn}</code> yet.
        </div>
      ) : (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto min-w-[380px] select-none"
            role="img"
            aria-label="Multi-model rank distribution chart"
          >
            {tickFractions.map((frac) => {
              const rawVal = maxVal * frac;
              const label = mode === "percent" ? `${Math.round(rawVal)}%` : `${Math.round(rawVal)}`;
              const y = padTop + plotH - frac * plotH;
              return (
                <g key={`yt-${frac}`}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    className="stroke-border"
                    strokeWidth={frac === 0 ? 1.2 : 0.7}
                    strokeDasharray={frac === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-muted-foreground text-[9px] tabular-nums"
                  >
                    {label}
                  </text>
                </g>
              );
            })}

            {RANKS.map((rank, rIdx) => {
              const groupStart = padLeft + rIdx * groupW + (groupW - totalBarsW) / 2;
              return (
                <g key={`rg-${rank}`}>
                  {series.map((s, mIdx) => {
                    const count = s.counts[rank] ?? 0;
                    const value = mode === "percent" ? (s.total > 0 ? (count / s.total) * 100 : 0) : count;
                    const barH = (value / maxVal) * plotH;
                    const x = groupStart + mIdx * (barW + 3);
                    const isHov = hovered?.rank === rank && hovered?.model === s.model;
                    return (
                      <rect
                        key={`${rank}-${s.model}`}
                        x={x}
                        y={padTop + plotH - barH}
                        width={barW}
                        height={Math.max(barH, value > 0 ? 2 : 0)}
                        rx={2.5}
                        fill={SERIES_PALETTE[mIdx % SERIES_PALETTE.length]}
                        fillOpacity={hovered ? (isHov ? 1 : 0.45) : 0.88}
                        className="cursor-pointer transition-opacity"
                        onMouseEnter={() => setHovered({ rank, model: s.model, value, count, total: s.total })}
                        onMouseLeave={() => setHovered(null)}
                      />
                    );
                  })}
                  <text
                    x={padLeft + rIdx * groupW + groupW / 2}
                    y={padTop + plotH + 18}
                    textAnchor="middle"
                    className="fill-foreground text-[11px] font-bold"
                  >
                    Rank {rank}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      <div className="min-h-[26px] rounded-md bg-muted/50 border border-border/60 px-2.5 py-1 text-[10px] flex items-center justify-between">
        {hovered ? (
          <>
            <span className="font-semibold text-foreground">
              {shortModelName(hovered.model)} · Rank {hovered.rank}:{" "}
              <strong className="font-mono">{hovered.count}</strong> laws (
              {hovered.total > 0 ? ((hovered.count / hovered.total) * 100).toFixed(1) : "0.0"}%)
            </span>
            <span className="text-muted-foreground">n = {hovered.total}</span>
          </>
        ) : (
          <span className="text-muted-foreground">
            Hover any bar to inspect exact count and within-model share.
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * 6. Multi-Model Cost vs Completed Rows Overview Chart
 */
export function ModelCostOverviewChart({
  items,
}: {
  items: ModelCostItem[];
}) {
  const [hoveredModel, setHoveredModel] = useState<string | null>(null);

  const maxCost = useMemo(
    () => Math.max(0.0001, ...items.map((item) => item.cost)),
    [items],
  );

  const hoveredItem = useMemo(
    () => items.find((i) => i.model === hoveredModel) || null,
    [items, hoveredModel],
  );

  const rowH = 38;
  const labelW = 150;
  const rightPad = 110;
  const chartW = 540;
  const barAreaW = chartW - labelW - rightPad;
  const svgH = Math.max(84, items.length * rowH + 24);

  return (
    <div className="rounded-lg border border-border bg-card p-4 flex flex-col gap-3">
      <div>
        <h4 className="text-sm font-bold text-foreground">
          Cost & Completion Overview by Model
        </h4>
        <p className="text-[11px] text-muted-foreground">
          Cumulative API spend ($ USD), completed coverage, and cost per completed document
        </p>
      </div>

      {items.length === 0 ? (
        <div className="py-10 text-center text-xs text-muted-foreground border border-dashed border-border rounded-lg">
          No models configured on this evaluation dashboard yet.
        </div>
      ) : (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${chartW} ${svgH}`}
            className="w-full h-auto min-w-[380px] select-none"
            role="img"
            aria-label="Model cost overview chart"
          >
            {items.map((item, idx) => {
              const y = 10 + idx * rowH;
              const barW = Math.max(item.cost > 0 ? 4 : 0, (item.cost / maxCost) * barAreaW);
              const completionPct = item.totalRows > 0 ? Math.round((item.completedRows / item.totalRows) * 100) : 0;
              const isHov = hoveredModel === item.model;
              const color = SERIES_PALETTE[idx % SERIES_PALETTE.length];

              return (
                <g
                  key={item.model}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredModel(item.model)}
                  onMouseLeave={() => setHoveredModel(null)}
                >
                  <rect
                    x={2}
                    y={y}
                    width={chartW - 4}
                    height={rowH - 4}
                    rx={6}
                    className={isHov ? "fill-muted/70" : "fill-transparent"}
                  />
                  <text
                    x={labelW - 10}
                    y={y + 16}
                    textAnchor="end"
                    className="fill-foreground text-[11px] font-semibold"
                  >
                    {shortModelName(item.model).length > 22
                      ? `${shortModelName(item.model).slice(0, 21)}…`
                      : shortModelName(item.model)}
                  </text>
                  <text
                    x={labelW - 10}
                    y={y + 28}
                    textAnchor="end"
                    className="fill-muted-foreground text-[9px] tabular-nums"
                  >
                    {item.completedRows}/{item.totalRows} done ({completionPct}%)
                  </text>

                  {/* Track */}
                  <rect
                    x={labelW}
                    y={y + 10}
                    width={barAreaW}
                    height={14}
                    rx={4}
                    className="fill-muted"
                  />
                  {/* Cost bar */}
                  <rect
                    x={labelW}
                    y={y + 10}
                    width={barW}
                    height={14}
                    rx={4}
                    fill={color}
                    fillOpacity={isHov ? 1 : 0.85}
                  />

                  <text
                    x={labelW + barAreaW + 8}
                    y={y + 17}
                    className="fill-foreground text-[10px] font-bold font-mono tabular-nums"
                  >
                    ${item.cost.toFixed(4)}
                  </text>
                  <text
                    x={labelW + barAreaW + 8}
                    y={y + 29}
                    className="fill-muted-foreground text-[9px] font-mono tabular-nums"
                  >
                    {item.completedRows > 0
                      ? `$${(item.cost / item.completedRows).toFixed(4)}/doc`
                      : "—"}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      <div className="min-h-[26px] rounded-md bg-muted/50 border border-border/60 px-2.5 py-1 text-[10px] flex flex-wrap items-center justify-between gap-2">
        {hoveredItem ? (
          <>
            <span className="font-semibold text-foreground">
              {hoveredItem.model} ·{" "}
              <span className="font-mono">
                {hoveredItem.inputTokens.toLocaleString()} in /{" "}
                {hoveredItem.outputTokens.toLocaleString()} out tokens
              </span>
            </span>
            <span className="text-muted-foreground">
              {hoveredItem.failedRows > 0 ? `${hoveredItem.failedRows} failed · ` : ""}
              {hoveredItem.avgRunMs !== null
                ? `avg ${(hoveredItem.avgRunMs / 1000).toFixed(1)}s/doc`
                : "no timing data"}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">
            Hover a model row to inspect token breakdown, failures, and average run latency.
          </span>
        )}
      </div>
    </div>
  );
}
