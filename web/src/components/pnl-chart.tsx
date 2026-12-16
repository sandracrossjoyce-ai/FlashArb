'use client';

import { useMemo } from 'react';
import type { PnlPoint } from '@fla/shared';
import { formatUsd } from '@fla/shared';

interface PnlChartProps {
  points: PnlPoint[];
  height?: number;
}

const WIDTH = 720;
const PADDING = 8;

export function PnlChart({ points, height = 180 }: PnlChartProps) {
  const geometry = useMemo(() => {
    if (points.length < 2) return null;

    const first = points[0]!;
    const last = points[points.length - 1]!;
    const span = Math.max(1, last.t - first.t);
    const values = points.map((point) => point.pnl);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const range = Math.max(1e-9, max - min);

    const x = (t: number): number =>
      PADDING + ((t - first.t) / span) * (WIDTH - PADDING * 2);
    const y = (value: number): number =>
      PADDING + (1 - (value - min) / range) * (height - PADDING * 2);

    const line = points
      .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.t).toFixed(2)},${y(point.pnl).toFixed(2)}`)
      .join(' ');

    const area = `${line} L${x(last.t).toFixed(2)},${y(min).toFixed(2)} L${x(first.t).toFixed(2)},${y(min).toFixed(2)} Z`;

    return { line, area, min, max, zeroY: y(0) };
  }, [points, height]);

  if (!geometry) {
    return (
      <div className="chart-empty" style={{ height }}>
        <strong>No completed trades yet</strong>
        <span className="muted">
          Your profit curve will appear here automatically after the first completed trade.
        </span>
      </div>
    );
  }

  const last = points[points.length - 1]!;
  const positive = last.pnl >= 0;

  return (
    <div className="chart">
      <div className="chart-caption">
        <span className={positive ? 'positive' : 'negative'}>{formatUsd(last.pnl)}</span>
        <span className="muted">total net profit</span>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${height}`}
        role="img"
        aria-label={`Cumulative PnL chart ending at ${formatUsd(last.pnl)}`}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="pnlFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={positive ? '#b8f34a' : '#ff5d5d'} stopOpacity="0.35" />
            <stop offset="100%" stopColor={positive ? '#b8f34a' : '#ff5d5d'} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          x1={PADDING}
          x2={WIDTH - PADDING}
          y1={geometry.zeroY}
          y2={geometry.zeroY}
          className="chart-zero"
        />
        <path d={geometry.area} fill="url(#pnlFill)" />
        <path d={geometry.line} className={positive ? 'chart-line positive' : 'chart-line negative'} />
      </svg>
      <div className="chart-axis">
        <span>{geometry.min < 0 ? formatUsd(geometry.min) : '$0'}</span>
        <span>{formatUsd(geometry.max)}</span>
      </div>
    </div>
  );
}
