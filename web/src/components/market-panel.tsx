import type {
  PairSpreadSnapshot,
  PoolMarketSnapshot,
  RouteBreakdownSnapshot,
} from '@fla/shared';
import { PROVIDER_LABELS, formatBps, formatUsd, timeAgo } from '@fla/shared';

interface MarketPanelProps {
  markets: PairSpreadSnapshot[];
  pools: PoolMarketSnapshot[];
  topRoutes: RouteBreakdownSnapshot[];
  now: number;
  onSelectRoute?: (route: RouteBreakdownSnapshot) => void;
}

function formatSpotPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '—';
  const decimals = price >= 100 ? 2 : price >= 1 ? 4 : 5;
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

function kindLabel(kind: PoolMarketSnapshot['kind']): string {
  if (kind === 'univ3') return 'UniV3';
  if (kind === 'univ2') return 'SushiV2';
  return 'Aero';
}

export function MarketPanel({
  markets,
  pools,
  topRoutes,
  now,
  onSelectRoute,
}: MarketPanelProps) {
  return (
    <>
      <section className="panel table-panel">
        <div className="panel-head">
          <h2>Live Market Spreads</h2>
          <span className="muted">
            {markets.length} {markets.length === 1 ? 'pair' : 'pairs'} · best observed round-trip
          </span>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Pair</th>
                <th className="num">Spot</th>
                <th>Flash Liquidity (Bal / Mor / Aave)</th>
                <th>Best Route</th>
                <th className="num">Best Spread</th>
                <th className="num">Best Est. Net</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {markets.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty">
                    Waiting for the first scan…
                  </td>
                </tr>
              ) : (
                markets.map((market) => (
                  <tr key={market.pair}>
                    <td>
                      <strong>{market.pair}</strong>
                      <div className="muted small">{market.poolCount} pools</div>
                    </td>
                    <td className="num mono">{formatSpotPrice(market.referencePriceUsd)}</td>
                    <td className="mono small">
                      {market.flashLiquidityUsd ? (
                        <div>
                          <span>
                            {formatCompactUsd(market.flashLiquidityUsd.balancer)} /{' '}
                            {formatCompactUsd(market.flashLiquidityUsd.morpho)} /{' '}
                            {formatCompactUsd(market.flashLiquidityUsd.aave)}
                          </span>
                          {market.bestProvider ? (
                            <div>
                              <span className={`pill provider-${market.bestProvider}`}>
                                Auto: {PROVIDER_LABELS[market.bestProvider]}
                              </span>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <div className="route">{market.bestRoute ?? '—'}</div>
                      {market.bestLoanUsd !== null ? (
                        <div className="muted small">at {formatUsd(market.bestLoanUsd)} loan</div>
                      ) : null}
                    </td>
                    <td
                      className={`num mono ${
                        market.bestSpreadBps !== null && market.bestSpreadBps > 0
                          ? 'positive'
                          : 'muted'
                      }`}
                    >
                      {market.bestSpreadBps !== null ? formatBps(market.bestSpreadBps) : '—'}
                    </td>
                    <td
                      className={`num mono ${
                        market.bestNetProfitUsd !== null && market.bestNetProfitUsd > 0
                          ? 'positive'
                          : market.bestNetProfitUsd !== null && market.bestNetProfitUsd < 0
                            ? 'negative'
                            : 'muted'
                      }`}
                    >
                      {market.bestNetProfitUsd !== null
                        ? formatUsd(market.bestNetProfitUsd)
                        : '—'}
                    </td>
                    <td className="nowrap muted">{timeAgo(market.updatedAt, now)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel table-panel">
        <div className="panel-head">
          <h2>Top Cross-DEX Routes (Profit Breakdown)</h2>
          <span className="muted">top {topRoutes.length} by net USD · click Simulate to test size</span>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Pair</th>
                <th>Route</th>
                <th>Provider</th>
                <th className="num">Loan</th>
                <th className="num">Spread</th>
                <th className="num">Gross</th>
                <th className="num">Fees + Gas</th>
                <th className="num">Est. Net</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {topRoutes.length === 0 ? (
                <tr>
                  <td colSpan={9} className="empty">
                    Waiting for route breakdown…
                  </td>
                </tr>
              ) : (
                topRoutes.map((route) => (
                  <tr key={`${route.buyPoolId}-${route.sellPoolId}`}>
                    <td>
                      <strong>{route.pair}</strong>
                    </td>
                    <td>
                      <div className="route">
                        {route.buyVenue} → {route.sellVenue}
                      </div>
                    </td>
                    <td>
                      <span className={`pill provider-${route.provider}`}>
                        {PROVIDER_LABELS[route.provider]}
                      </span>
                    </td>
                    <td className="num mono">{formatUsd(route.loanAmountUsd)}</td>
                    <td className={`num mono ${route.spreadBps > 0 ? 'positive' : 'muted'}`}>
                      {formatBps(route.spreadBps)}
                    </td>
                    <td
                      className={`num mono ${route.grossProfitUsd >= 0 ? 'positive' : 'negative'}`}
                    >
                      {formatUsd(route.grossProfitUsd)}
                    </td>
                    <td className="num mono muted">
                      {formatUsd(route.flashFeeUsd + route.gasCostUsd)}
                    </td>
                    <td
                      className={`num mono ${route.netProfitUsd > 0 ? 'positive' : 'negative'}`}
                    >
                      {formatUsd(route.netProfitUsd)}
                    </td>
                    <td className="num">
                      {onSelectRoute ? (
                        <button
                          type="button"
                          className="sim-chip"
                          onClick={() => onSelectRoute(route)}
                        >
                          Simulate
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel table-panel">
        <div className="panel-head">
          <h2>Tracked Pools</h2>
          <span className="muted">{pools.length} active</span>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Venue</th>
                <th>DEX</th>
                <th>Pair</th>
                <th className="num">Fee</th>
                <th className="num">Implied Price</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {pools.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty">
                    Discovering pools…
                  </td>
                </tr>
              ) : (
                pools.map((pool) => (
                  <tr key={pool.id}>
                    <td>{pool.label}</td>
                    <td>
                      <span className="pill">{kindLabel(pool.kind)}</span>
                    </td>
                    <td className="muted">{pool.pair}</td>
                    <td className="num mono">
                      {pool.feeBps !== undefined ? `${pool.feeBps.toFixed(2)} bps` : '—'}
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
    </>
  );
}
