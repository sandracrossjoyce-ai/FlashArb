'use client';

import { useMemo, useState, type MouseEvent } from 'react';
import type { PnlPoint } from '@fla/shared';
import { formatUsd } from '@fla/shared';

interface PnlChartProps {
  points: PnlPoint[];
  potentialPoints?: PnlPoint[];
  isPaperMode?: boolean;
  height?: number;
}

type ChartView = 'overlay' | 'verified' | 'potential';

const WIDTH = 720;
const PAD_LEFT = 54;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 16;

function formatShortDate(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function statusLabel(status?: string): string {
  switch (status) {
    case 'simulated':
      return 'Practice OK';
    case 'confirmed':
      return 'Confirmed';
    case 'reverted':
      return 'Reverted';
    case 'detected':
      return 'Best in Burst';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Recorded';
  }
}

interface BuiltSeries {
  line: string;
  area: string;
  coords: Array<{ x: number; y: number; point: PnlPoint }>;
  last: PnlPoint;
}

export function PnlChart({
  points,
  potentialPoints = [],
  isPaperMode = false,
  height = 220,
}: PnlChartProps) {
  const hasVerified = points.length >= 2;
  const hasPotential = potentialPoints.length >= 2;
  const defaultView: ChartView = isPaperMode
    ? hasVerified && hasPotential
      ? 'overlay'
      : hasPotential
        ? 'potential'
        : 'verified'
    : 'verified';

  const [view, setView] = useState<ChartView>(defaultView);
  const [hoverX, setHoverX] = useState<number | null>(null);

  const effectiveView: ChartView = isPaperMode ? view : 'verified';
  const showVerified = effectiveView === 'verified' || effectiveView === 'overlay';
  const showPotential =
    isPaperMode && (effectiveView === 'potential' || effectiveView === 'overlay');

  const geometry = useMemo(() => {
    const activeVerified = showVerified && points.length >= 2 ? points : [];
    const activePotential = showPotential && potentialPoints.length >= 2 ? potentialPoints : [];
    const all = [...activeVerified, ...activePotential];
    if (all.length < 2) return null;

    const times = all.map((p) => p.t);
    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const spanT = Math.max(1, maxT - minT);

    const values = all.map((p) => p.pnl);
    const rawMin = Math.min(0, ...values);
    const rawMax = Math.max(0, ...values);
    const flatZero = rawMax === 0 && rawMin === 0;
    const minY = flatZero ? -0.5 : rawMin;
    const maxY = flatZero ? 1 : rawMax * 1.12;
    const rangeY = Math.max(1e-6, maxY - minY);

    const plotW = WIDTH - PAD_LEFT - PAD_RIGHT;
    const plotH = height - PAD_TOP - PAD_BOTTOM;

    const xOf = (t: number): number => PAD_LEFT + ((t - minT) / spanT) * plotW;
    const yOf = (val: number): number => PAD_TOP + (1 - (val - minY) / rangeY) * plotH;

    const buildSeries = (series: PnlPoint[]): BuiltSeries | null => {
      if (series.length < 2) return null;
      const coords = series.map((point) => ({
        x: xOf(point.t),
        y: yOf(point.pnl),
        point,
      }));
      const line = coords
        .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(2)},${c.y.toFixed(2)}`)
        .join(' ');
      const baseY = yOf(0).toFixed(2);
      const area = `${line} L${coords[coords.length - 1]!.x.toFixed(2)},${baseY} L${coords[0]!.x.toFixed(2)},${baseY} Z`;
      return { line, area, coords, last: series[series.length - 1]! };
    };

    const gridValues = flatZero ? [1, 0.5, 0] : [maxY, (maxY + minY) / 2, minY];
    const grid = gridValues.map((value) => ({ value, y: yOf(value) }));

    return {
      verified: buildSeries(activeVerified),
      potential: buildSeries(activePotential),
      minT,
      maxT,
      minY,
      maxY,
      zeroY: yOf(0),
      grid,
      flatZero,
    };
  }, [points, potentialPoints, showVerified, showPotential, height]);

  const hovered = useMemo(() => {
    if (hoverX === null || !geometry) return null;
    const findNearest = (series: BuiltSeries | null) => {
      if (!series || series.coords.length === 0) return null;
      let best = series.coords[0]!;
      let bestDist = Math.abs(best.x - hoverX);
      for (const item of series.coords) {
        const dist = Math.abs(item.x - hoverX);
        if (dist < bestDist) {
          best = item;
          bestDist = dist;
        }
      }
      return best;
    };

    const verifiedHit = findNearest(geometry.verified);
    const potentialHit = findNearest(geometry.potential);
    const anchor = verifiedHit ?? potentialHit;
    if (!anchor) return null;
    return {
      x: anchor.x,
      verified: verifiedHit,
      potential: potentialHit,
    };
  }, [hoverX, geometry]);

  const handleMouseMove = (event: MouseEvent<SVGSVGElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    setHoverX(Math.max(PAD_LEFT, Math.min(WIDTH - PAD_RIGHT, svgX)));
  };

  if (!geometry) {
    return (
      <div className="chart-empty" style={{ height }}>
        <strong>No recorded profit curve yet</strong>
        <span className="muted">
          Your profit curve will appear here automatically after the first simulated or detected
          opportunity.
        </span>
      </div>
    );
  }

  const verifiedLast = geometry.verified?.last.pnl ?? 0;
  const potentialLast = geometry.potential?.last.pnl ?? 0;
  const primaryPositive = (showVerified ? verifiedLast : potentialLast) >= 0;

  return (
    <div className="chart">
      <div className="chart-header">
        <div className="chart-caption">
          {showVerified && geometry.verified ? (
            <div className="chart-metric">
              <span className="chart-dot chart-dot-verified" />
              <span className={`chart-metric-val ${verifiedLast >= 0 ? 'positive' : 'negative'}`}>
                {formatUsd(verifiedLast)}
              </span>
              <span className="muted small">
                {isPaperMode ? 'verified practice net' : 'realized net'}
              </span>
            </div>
          ) : null}
          {showPotential && geometry.potential ? (
            <div className="chart-metric">
              <span className="chart-dot chart-dot-potential" />
              <span className="chart-metric-val chart-violet">{formatUsd(potentialLast)}</span>
              <span className="muted small">best-per-scan potential</span>
            </div>
          ) : null}
        </div>

        {isPaperMode ? (
          <div className="chip-row" role="tablist" aria-label="Profit curve mode">
            <button
              type="button"
              className={`sim-chip ${effectiveView === 'overlay' ? 'active' : ''}`}
              onClick={() => setView('overlay')}
              disabled={!hasVerified && !hasPotential}
            >
              Overlay Both
            </button>
            <button
              type="button"
              className={`sim-chip ${effectiveView === 'verified' ? 'active' : ''}`}
              onClick={() => setView('verified')}
              disabled={!hasVerified}
            >
              Verified Practice
            </button>
            <button
              type="button"
              className={`sim-chip ${effectiveView === 'potential' ? 'active' : ''}`}
              onClick={() => setView('potential')}
              disabled={!hasPotential}
            >
              Detected Potential
            </button>
          </div>
        ) : null}
      </div>

      <div className="chart-canvas-wrap">
        <svg
          viewBox={`0 0 ${WIDTH} ${height}`}
          role="img"
          aria-label="Cumulative profit history chart"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverX(null)}
        >
          <defs>
            <linearGradient id="pnlFillVerified" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={primaryPositive ? '#00dc82' : '#ff6467'}
                stopOpacity="0.28"
              />
              <stop
                offset="100%"
                stopColor={primaryPositive ? '#00dc82' : '#ff6467'}
                stopOpacity="0"
              />
            </linearGradient>
            <linearGradient id="pnlFillPotential" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#a684ff" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#a684ff" stopOpacity="0" />
            </linearGradient>
          </defs>

          {geometry.grid.map((line, index) => (
            <g key={index}>
              <line
                x1={PAD_LEFT}
                x2={WIDTH - PAD_RIGHT}
                y1={line.y}
                y2={line.y}
                className="chart-grid-line"
              />
              <text x={PAD_LEFT - 8} y={line.y + 4} textAnchor="end" className="chart-y-label">
                {formatUsd(line.value)}
              </text>
            </g>
          ))}

          <line
            x1={PAD_LEFT}
            x2={WIDTH - PAD_RIGHT}
            y1={geometry.zeroY}
            y2={geometry.zeroY}
            className="chart-zero"
          />

          {geometry.potential ? (
            <>
              <path d={geometry.potential.area} fill="url(#pnlFillPotential)" />
              <path d={geometry.potential.line} className="chart-line chart-line-potential" />
            </>
          ) : null}

          {geometry.verified ? (
            <>
              <path d={geometry.verified.area} fill="url(#pnlFillVerified)" />
              <path
                d={geometry.verified.line}
                className={
                  verifiedLast >= 0 ? 'chart-line positive' : 'chart-line negative'
                }
              />
            </>
          ) : null}

          {hovered ? (
            <g>
              <line
                x1={hovered.x}
                x2={hovered.x}
                y1={PAD_TOP}
                y2={height - PAD_BOTTOM}
                className="chart-crosshair"
              />
              {hovered.potential ? (
                <circle
                  cx={hovered.potential.x}
                  cy={hovered.potential.y}
                  r={4.5}
                  className="chart-focus-dot chart-focus-potential"
                />
              ) : null}
              {hovered.verified ? (
                <circle
                  cx={hovered.verified.x}
                  cy={hovered.verified.y}
                  r={4.5}
                  className="chart-focus-dot chart-focus-verified"
                />
              ) : null}
            </g>
          ) : null}
        </svg>

        {hovered ? (
          <div
            className={`chart-tooltip ${hovered.x > WIDTH * 0.58 ? 'chart-tooltip-left' : 'chart-tooltip-right'}`}
          >
            {hovered.verified ? (
              <div className="chart-tooltip-block">
                <div className="chart-tooltip-head">
                  <span className="chart-dot chart-dot-verified" />
                  <strong>{isPaperMode ? 'Verified Practice' : 'Live Trade'}</strong>
                  <span className="muted mono">{formatShortDate(hovered.verified.point.t)}</span>
                </div>
                <div className="chart-tooltip-row">
                  <span>Cumulative</span>
                  <strong className={hovered.verified.point.pnl >= 0 ? 'positive' : 'negative'}>
                    {formatUsd(hovered.verified.point.pnl)}
                  </strong>
                </div>
                {hovered.verified.point.pair ? (
                  <div className="chart-tooltip-row">
                    <span>
                      {hovered.verified.point.pair} · {statusLabel(hovered.verified.point.status)}
                    </span>
                    <span className="mono">
                      {hovered.verified.point.deltaUsd !== undefined
                        ? `${hovered.verified.point.deltaUsd >= 0 ? '+' : ''}${formatUsd(hovered.verified.point.deltaUsd)}`
                        : '—'}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {hovered.potential ? (
              <div className="chart-tooltip-block">
                <div className="chart-tooltip-head">
                  <span className="chart-dot chart-dot-potential" />
                  <strong>Best-Per-Scan Burst</strong>
                  <span className="muted mono">{formatShortDate(hovered.potential.point.t)}</span>
                </div>
                <div className="chart-tooltip-row">
                  <span>Cumulative</span>
                  <strong className="chart-violet">
                    {formatUsd(hovered.potential.point.pnl)}
                  </strong>
                </div>
                {hovered.potential.point.pair ? (
                  <div className="chart-tooltip-row">
                    <span>
                      {hovered.potential.point.pair} ·{' '}
                      {statusLabel(hovered.potential.point.status)}
                    </span>
                    <span className="mono">
                      {hovered.potential.point.deltaUsd !== undefined
                        ? `+${formatUsd(hovered.potential.point.deltaUsd)}`
                        : '—'}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="chart-axis">
        <span>{formatShortDate(geometry.minT)}</span>
        <span>{formatShortDate(Math.round((geometry.minT + geometry.maxT) / 2))}</span>
        <span>{formatShortDate(geometry.maxT)}</span>
      </div>
    </div>
  );
}
