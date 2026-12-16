'use client';

import { useMemo, useState } from 'react';
import type { LiquidationMonitorSnapshot } from '@fla/shared';
import { BASESCAN_URL, formatUsd, shortAddress, timeAgo } from '@fla/shared';
import { StatCard } from './stat-card';

type LiquidationFilter = 'ALL' | 'LIQUIDATABLE' | 'AT_RISK' | 'LARGE';

function formatCompactUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0';
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(2)}M`;
  if (amount >= 1_000) return `$${(amount / 1_000).toFixed(1)}k`;
  return formatUsd(amount);
}

interface LiquidationsPanelProps {
  data?: LiquidationMonitorSnapshot;
  now: number;
}

export function LiquidationsPanel({ data, now }: LiquidationsPanelProps) {
  const [filter, setFilter] = useState<LiquidationFilter>('ALL');

  const candidates = data?.candidates ?? [];
  const filtered = useMemo(() => {
    return candidates.filter((item) => {
      if (filter === 'LIQUIDATABLE') return item.status === 'liquidatable';
      if (filter === 'AT_RISK') return item.status === 'liquidatable' || item.status === 'at_risk';
      if (filter === 'LARGE') return item.totalDebtUsd >= 10_000;
      return true;
    });
  }, [candidates, filter]);

  if (!data || !data.enabled) {
    return (
      <section className="panel">
        <h2>Base Aave V3 Liquidation Monitor</h2>
        <p className="muted">
          The liquidation monitor is disabled. Set <code>LIQUIDATION_MONITOR=true</code> in{' '}
          <code>.env</code> and restart the bot to watch Base Aave V3 borrower health factors.
        </p>
      </section>
    );
  }

  return (
    <div className="stack">
      <section className="stat-grid">
        <StatCard
          label="Liquidatable Now"
          value={data.liquidatableCount.toLocaleString('en-US')}
          hint={
            data.liquidatableCount > 0
              ? `Est. ${formatUsd(data.totalPotentialBonusUsd)} total 5% bonus`
              : 'Health Factor < 1.00 triggers immediately'
          }
          helpText="Aave V3 borrowers whose Health Factor is currently below 1.00 and eligible for flash-loan liquidation."
          tone={data.liquidatableCount > 0 ? 'positive' : 'neutral'}
        />
        <StatCard
          label="At Risk (< 1.15 HF)"
          value={data.atRiskCount.toLocaleString('en-US')}
          hint="Within 15% of liquidation threshold"
          helpText="Borrowers whose Health Factor is between 1.00 and 1.15. A sharp ETH or altcoin dip can push them below 1.00."
          tone={data.atRiskCount > 0 ? 'accent' : 'neutral'}
        />
        <StatCard
          label="Borrowers Watched"
          value={data.trackedBorrowers.toLocaleString('en-US')}
          hint={
            data.lastUpdatedAt > 0
              ? `Updated ${timeAgo(data.lastUpdatedAt, now)}`
              : 'Discovering active borrowers…'
          }
          helpText="Active Base Aave V3 accounts with at least $25 in open debt, refreshed every 30 seconds via Multicall3."
        />
        <StatCard
          label="Debt Monitored"
          value={formatCompactUsd(data.totalDebtMonitoredUsd)}
          hint={`Protocol: ${data.protocol} · Base`}
          helpText="Total active USD borrow value across all watched Base Aave V3 accounts."
        />
      </section>

      <section className="panel liq-explainer">
        <div>
          <strong>How flash-loan liquidations work on Aave V3</strong>
          <p className="muted small">
            Every borrower has a <strong>Health Factor (HF)</strong>. Above <code>1.00</code> is
            safe. If collateral prices drop and HF falls below <code>1.00</code>, a liquidator can
            repay up to 50% (or 100% if HF &lt; 0.95) of the debt using a 0%-fee flash loan and
            claim the borrower&apos;s collateral at a <strong>5%–10% liquidation bonus</strong>.
            Telegram alerts fire automatically whenever an account drops below <code>1.00</code>.
          </p>
        </div>
        {data.lastError ? (
          <div className="muted small negative">Last refresh note: {data.lastError}</div>
        ) : null}
      </section>

      <section className="panel table-panel">
        <div className="panel-head">
          <div>
            <h2>Aave V3 Borrower Watchlist (Base)</h2>
            <span className="muted small">
              Sorted by lowest Health Factor first · showing {filtered.length} of{' '}
              {candidates.length} accounts
            </span>
          </div>
          {data.lastBlock ? (
            <span className="muted small mono">Block #{data.lastBlock}</span>
          ) : null}
        </div>

        <div className="filter-bar">
          <div className="filter-group">
            <span className="stat-label">Filter</span>
            <div className="chip-row">
              {(
                [
                  ['ALL', 'All Watched'],
                  ['LIQUIDATABLE', `Liquidatable (${data.liquidatableCount})`],
                  ['AT_RISK', `At Risk < 1.15 (${data.atRiskCount + data.liquidatableCount})`],
                  ['LARGE', 'Large Debt ($10k+)'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`sim-chip ${filter === key ? 'active' : ''}`}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Borrower</th>
                <th>Status</th>
                <th className="num">Health Factor</th>
                <th className="num">Safety Buffer</th>
                <th className="num">Collateral</th>
                <th className="num">Debt</th>
                <th className="num">Est. 5% Bonus</th>
                <th className="num">Liq. Threshold</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="empty">
                    {candidates.length === 0
                      ? 'Scanning Base Aave V3 Borrow events — active borrowers will appear here shortly…'
                      : 'No borrowers match the selected filter right now.'}
                  </td>
                </tr>
              ) : (
                filtered.map((item) => {
                  const isLiq = item.status === 'liquidatable';
                  const isRisk = item.status === 'at_risk';
                  return (
                    <tr key={item.borrower}>
                      <td className="mono">
                        <a
                          href={`${BASESCAN_URL}/address/${item.borrower}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {shortAddress(item.borrower)}
                        </a>
                      </td>
                      <td>
                        <span
                          className={`pill ${
                            isLiq ? 'liq-hot' : isRisk ? 'liq-warn' : 'liq-safe'
                          }`}
                        >
                          {isLiq ? 'LIQUIDATABLE' : isRisk ? 'AT RISK' : 'WATCH'}
                        </span>
                      </td>
                      <td
                        className={`num mono ${
                          isLiq ? 'positive' : isRisk ? 'warning-text' : ''
                        }`}
                      >
                        <strong>
                          {item.healthFactor >= 999 ? '∞' : item.healthFactor.toFixed(4)}
                        </strong>
                      </td>
                      <td className={`num mono ${isLiq ? 'negative' : 'muted'}`}>
                        {item.healthFactor >= 999
                          ? '—'
                          : `${item.bufferPct >= 0 ? '+' : ''}${item.bufferPct.toFixed(1)}%`}
                      </td>
                      <td className="num mono">{formatCompactUsd(item.totalCollateralUsd)}</td>
                      <td className="num mono">{formatCompactUsd(item.totalDebtUsd)}</td>
                      <td className={`num mono ${isLiq ? 'positive' : 'muted'}`}>
                        <strong>{formatUsd(item.estBonusUsd)}</strong>
                      </td>
                      <td className="num mono muted">
                        {item.liquidationThresholdPct.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
