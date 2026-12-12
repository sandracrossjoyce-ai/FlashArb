'use client';

import { useDashboard } from '@/lib/use-dashboard';
import { formatUsd } from '@fla/shared';
import { PnlChart } from '@/components/pnl-chart';
import { OpportunitiesTable } from '@/components/opportunities-table';
import { StatCard } from '@/components/stat-card';
import { StatusPanel } from '@/components/status-panel';
import { TradesTable } from '@/components/trades-table';
import { WalletBar } from '@/components/wallet-bar';

export default function Page() {
  const { data, isLoading, error } = useDashboard();
  const now = data?.generatedAt ?? Date.now();
  const offline = !data || !data.status.online;

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            ⌁
          </span>
          <div>
            <h1>Flash Arb</h1>
            <p className="muted">Base-first execution desk</p>
          </div>
        </div>
        <div className="topbar-right">
          <span className={`pill ${offline ? 'mode-live' : 'mode-paper'}`}>
            <span className={`dot ${offline ? 'offline' : 'online'}`} />
            {offline ? 'bot offline' : 'streaming'}
          </span>
          <WalletBar />
        </div>
      </header>

      {error ? (
        <div className="alert banner">
          <strong>Dashboard disconnected.</strong>
          <span>
            {error instanceof Error ? error.message : String(error)} — start the bot with
            <code> npm run dev:bot</code>.
          </span>
        </div>
      ) : null}

      {isLoading && !data ? (
        <div className="skeleton-grid">
          {Array.from({ length: 4 }).map((_, index) => (
            <div className="stat-card skeleton" key={index} />
          ))}
        </div>
      ) : null}

      {data ? (
        <>
          <section className="stat-grid">
            <StatCard
              label="Net PnL"
              value={formatUsd(data.stats.netProfitUsd)}
              hint={`${formatUsd(data.stats.totalProfitUsd)} gross · ${formatUsd(data.stats.totalGasUsd)} gas`}
              tone={data.stats.netProfitUsd >= 0 ? 'positive' : 'negative'}
            />
            <StatCard
              label="Today"
              value={formatUsd(data.stats.todayProfitUsd)}
              hint={`${data.stats.confirmed} confirmed · ${data.stats.reverted} reverted`}
              tone={data.stats.todayProfitUsd >= 0 ? 'accent' : 'negative'}
            />
            <StatCard
              label="Win rate"
              value={`${(data.stats.winRate * 100).toFixed(1)}%`}
              hint={`${data.stats.totalTrades} executions`}
            />
            <StatCard
              label="Opportunities"
              value={data.stats.opportunities.toLocaleString('en-US')}
              hint={`${data.status.scans.toLocaleString('en-US')} scans completed`}
            />
          </section>

          <div className="layout">
            <section className="panel chart-panel">
              <div className="panel-head">
                <h2>PnL</h2>
                <span className="muted">settled trades</span>
              </div>
              <PnlChart points={data.pnlSeries} />
            </section>

            <StatusPanel status={data.status} generatedAt={data.generatedAt} />
          </div>

          <section className="panel market-strip">
            <div>
              <span className="stat-label">Pair</span>
              <strong>WETH / USDC</strong>
            </div>
            <div>
              <span className="stat-label">Pools tracked</span>
              <strong>{data.status.poolCount}</strong>
            </div>
            <div>
              <span className="stat-label">Flash providers</span>
              <strong>Aave · Morpho</strong>
            </div>
            <div>
              <span className="stat-label">Risk</span>
              <strong className={data.status.paused ? 'negative' : 'positive'}>
                {data.status.paused ? 'Paused' : 'Armed'}
              </strong>
            </div>
          </section>

          <OpportunitiesTable opportunities={data.opportunities} now={now} />
          <TradesTable trades={data.trades} now={now} />

          <footer className="footer">
            <span>
              Flash loans repay atomically. A reverted arb costs gas only; it never leaves debt
              behind.
            </span>
            <span className="muted">
              Not investment advice. Verify every address before enabling live mode.
            </span>
          </footer>
        </>
      ) : null}
    </main>
  );
}
