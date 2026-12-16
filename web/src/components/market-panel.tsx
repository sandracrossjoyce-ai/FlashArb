'use client';

import { useMemo, useState } from 'react';
import type {
  PairSpreadSnapshot,
  PoolKind,
  PoolMarketSnapshot,
  RouteBreakdownSnapshot,
} from '@fla/shared';
import { PROVIDER_LABELS, formatBps, formatUsd, timeAgo } from '@fla/shared';

function formatSpotPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '—';
  const decimals = price >= 100 ? 2 : price >= 1 ? 4 : price >= 0.01 ? 5 : 6;
  return `$${price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatCompactUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0';
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `$${(amount / 1_000).toFixed(1)}k`;
  return `$${amount.toFixed(0)}`;
}

function formatPercentFromBps(bps: number): string {
  const pct = bps / 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

function dexLabel(kind: PoolKind): string {
  if (kind === 'univ3') return 'Uniswap V3';
  if (kind === 'slipstream') return 'Slipstream CL';
  if (kind === 'pancakev3') return 'PancakeSwap V3';
  if (kind === 'aerodrome') return 'Aerodrome V2';
  if (kind === 'univ2') return 'SushiSwap V2';
  return 'BaseSwap V2';
}

interface TopRoutesCardProps {
  routes: RouteBreakdownSnapshot[];
  limit?: number;
  title?: string;
  subtitle?: string;
  onTestRoute?: (route: RouteBreakdownSnapshot) => void;
}

export function TopRoutesCard({
  routes,
  limit = 5,
  title = 'Closest Live Routes',
  subtitle = 'Top trade paths across all watched exchanges right now',
  onTestRoute,
}: TopRoutesCardProps) {
  const visible = routes.slice(0, limit);

  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          <span className="muted small">{subtitle}</span>
        </div>
        <span className="muted small">showing top {visible.length}</span>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Market</th>
              <th>Trade Path (Buy → Sell)</th>
              <th>Flash Loan</th>
              <th className="num">Test Size</th>
              <th className="num">Price Gap</th>
              <th className="num">Est. Profit / Loss</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  Scanning exchanges for live routes…
                </td>
              </tr>
            ) : (
              visible.map((route, idx) => {
                const profitable = route.netProfitUsd > 0;
                return (
                  <tr key={`${route.buyPoolId}-${route.sellPoolId}-${route.hops ?? 2}-${idx}`}>
                    <td>
                      <strong>{route.pair}</strong>
                      {route.hops && route.hops > 2 ? (
                        <div className="badge-row">
                          <span className="pill">{route.hops}-step loop</span>
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="route" title={route.routeLabel ?? `${route.buyVenue} → ${route.sellVenue}`}>
                        {route.routeLabel ?? `${route.buyVenue} → ${route.sellVenue}`}
                      </div>
                      <div className="muted small">
                        Swap {formatUsd(route.grossProfitUsd)} · Fees &amp; gas{' '}
                        {formatUsd(route.flashFeeUsd + route.gasCostUsd)}
                      </div>
                    </td>
                    <td>
                      <span className={`pill provider-${route.provider}`}>
                        {PROVIDER_LABELS[route.provider]}
                      </span>
                    </td>
                    <td className="num mono">{formatUsd(route.loanAmountUsd)}</td>
                    <td
                      className={`num mono ${route.spreadBps > 0 ? 'positive' : 'muted'}`}
                      title={formatBps(route.spreadBps)}
                    >
                      {formatPercentFromBps(route.spreadBps)}
                    </td>
                    <td className={`num mono ${profitable ? 'positive' : 'negative'}`}>
                      <strong>{formatUsd(route.netProfitUsd)}</strong>
                    </td>
                    <td className="num">
                      {onTestRoute && (!route.hops || route.hops === 2) ? (
                        <button
                          type="button"
                          className="sim-chip"
                          onClick={() => onTestRoute(route)}
                        >
                          Test Trade
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface MarketsExplorerProps {
  markets: PairSpreadSnapshot[];
  pools: PoolMarketSnapshot[];
  now: number;
  onInspectPair?: (pair: string) => void;
}

export function MarketsExplorer({
  markets,
  pools,
  now,
  onInspectPair,
}: MarketsExplorerProps) {
  const [pairFilter, setPairFilter] = useState<string>('ALL');
  const [dexFilter, setDexFilter] = useState<PoolKind | 'ALL'>('ALL');

  const pairOptions = useMemo(() => [...new Set(pools.map((pool) => pool.pair))], [pools]);

  const filteredPools = useMemo(
    () =>
      pools.filter((pool) => {
        if (pairFilter !== 'ALL' && pool.pair !== pairFilter) return false;
        if (dexFilter !== 'ALL' && pool.kind !== dexFilter) return false;
        return true;
      }),
    [pools, pairFilter, dexFilter],
  );

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Watched Markets</h2>
            <span className="muted small">
              Live prices, closest arbitrage gap, and ready-to-borrow flash-loan liquidity
            </span>
          </div>
          <span className="muted small">{markets.length} markets active</span>
        </div>

        {markets.length === 0 ? (
          <div className="empty">Waiting for the first market scan to finish…</div>
        ) : (
          <div className="market-card-grid">
            {markets.map((market) => {
              const liq = market.flashLiquidityUsd;
              const maxLiq = liq
                ? Math.max(liq.balancer, liq.morpho, liq.aave)
                : 0;
              const profitable =
                market.bestNetProfitUsd !== null && market.bestNetProfitUsd > 0;

              return (
                <article className="market-card" key={market.pair}>
                  <div className="market-card-top">
                    <div>
                      <strong className="market-card-pair">{market.pair}</strong>
                      <div className="muted small">{market.poolCount} pools watched</div>
                    </div>
                    <div className="market-card-price mono">
                      {formatSpotPrice(market.referencePriceUsd)}
                    </div>
                  </div>

                  <div className="market-card-row">
                    <span className="muted small">Closest Trade</span>
                    <span className={`mono ${profitable ? 'positive' : 'negative'}`}>
                      {market.bestNetProfitUsd !== null
                        ? `${formatUsd(market.bestNetProfitUsd)} (${market.bestSpreadBps !== null ? formatPercentFromBps(market.bestSpreadBps) : '—'})`
                        : '—'}
                    </span>
                  </div>

                  <div className="market-card-route muted small" title={market.bestRoute}>
                    {market.bestRoute ?? 'Waiting for quotes…'}
                  </div>

                  <div className="market-card-foot">
                    <div className="market-card-liq">
                      {market.bestProvider ? (
                        <span className={`pill provider-${market.bestProvider}`}>
                          {PROVIDER_LABELS[market.bestProvider]}
                        </span>
                      ) : null}
                      {liq ? (
                        <span
                          className="muted small mono"
                          title={`Balancer: ${formatCompactUsd(liq.balancer)} · Morpho: ${formatCompactUsd(liq.morpho)} · Aave: ${formatCompactUsd(liq.aave)}`}
                        >
                          Up to {formatCompactUsd(maxLiq)}
                        </span>
                      ) : null}
                    </div>
                    {onInspectPair ? (
                      <button
                        type="button"
                        className="sim-chip"
                        onClick={() => onInspectPair(market.pair)}
                      >
                        Calculate
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel table-panel">
        <div className="panel-head">
          <div>
            <h2>All Tracked Pools</h2>
            <span className="muted small">
              Showing {filteredPools.length} of {pools.length} liquidity pools across exchanges
            </span>
          </div>
        </div>

        <div className="filter-bar">
          <div className="filter-group">
            <span className="stat-label">Exchange</span>
            <div className="chip-row">
              {(['ALL', 'univ3', 'slipstream', 'pancakev3', 'aerodrome', 'univ2', 'baseswap'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`sim-chip ${dexFilter === kind ? 'active' : ''}`}
                  onClick={() => setDexFilter(kind)}
                >
                  {kind === 'ALL' ? 'All Exchanges' : dexLabel(kind)}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <span className="stat-label">Pair</span>
            <div className="chip-row">
              <button
                type="button"
                className={`sim-chip ${pairFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setPairFilter('ALL')}
              >
                All Pairs
              </button>
              {pairOptions.map((pair) => (
                <button
                  key={pair}
                  type="button"
                  className={`sim-chip ${pairFilter === pair ? 'active' : ''}`}
                  onClick={() => setPairFilter(pair)}
                >
                  {pair}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Pool</th>
                <th>Exchange</th>
                <th>Pair</th>
                <th className="num">Swap Fee</th>
                <th className="num">Live Price</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filteredPools.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty">
                    No pools match the selected filters.
                  </td>
                </tr>
              ) : (
                filteredPools.map((pool) => (
                  <tr key={pool.id}>
                    <td>{pool.label}</td>
                    <td>
                      <span className="pill">{dexLabel(pool.kind)}</span>
                    </td>
                    <td className="muted">{pool.pair}</td>
                    <td className="num mono">
                      {pool.feeBps !== undefined ? `${(pool.feeBps / 100).toFixed(2)}%` : '—'}
                    </td>
                    <td className="num mono">{formatSpotPrice(pool.spotPriceUsd)}</td>
                    <td className="nowrap muted">{timeAgo(pool.updatedAt, now)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
