'use client';

import { useState } from 'react';
import type { RouteBreakdownSnapshot } from '@fla/shared';
import { formatUsd } from '@fla/shared';
import { useDashboard } from '@/lib/use-dashboard';
import { AiAnalystPanel } from '@/components/ai-analyst-panel';
import { HeroBanner } from '@/components/hero-banner';
import { HowItWorks } from '@/components/how-it-works';
import { LiquidationsPanel } from '@/components/liquidations-panel';
import { MarketsExplorer, TopRoutesCard } from '@/components/market-panel';
import { OpportunitiesTable } from '@/components/opportunities-table';
import { PnlChart } from '@/components/pnl-chart';
import { ProfitSimulator } from '@/components/profit-simulator';
import { StatCard } from '@/components/stat-card';
import { StatusPanel } from '@/components/status-panel';
import { TradesTable } from '@/components/trades-table';
import { WalletBar } from '@/components/wallet-bar';

type DashboardTab =
  | 'overview'
  | 'markets'
  | 'liquidations'
  | 'calculator'
  | 'activity'
  | 'analyst';

export default function Page() {
  const { data, isLoading, error } = useDashboard();
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [selectedRoute, setSelectedRoute] = useState<RouteBreakdownSnapshot | null>(null);
  const [selectedPair, setSelectedPair] = useState<string | null>(null);

  const now = data?.generatedAt ?? Date.now();
  const offline = !data || !data.status.online;
  const topRoutes = data?.topRoutes ?? [];
  const bestRoute = topRoutes[0];
  const markets = data?.markets ?? [];
  const pools = data?.pools ?? [];
  const liquidations = data?.liquidations;
  const liqBadgeCount =
    (liquidations?.liquidatableCount ?? 0) > 0
      ? liquidations!.liquidatableCount
      : (liquidations?.atRiskCount ?? 0);
  const activityCount = (data?.opportunities.length ?? 0) + (data?.trades.length ?? 0);

  const handleTestRoute = (route: RouteBreakdownSnapshot): void => {
    setSelectedPair(null);
    setSelectedRoute(route);
    setActiveTab('calculator');
  };

  const handleInspectPair = (pair: string): void => {
    setSelectedRoute(null);
    setSelectedPair(pair);
    setActiveTab('calculator');
  };

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            ⌁
          </span>
          <div>
            <h1>Flash Arb</h1>
            <p className="muted">Automated Base arbitrage monitor</p>
          </div>
        </div>
        <div className="topbar-right">
          <span className={`pill ${offline ? 'mode-offline' : 'mode-ok'}`}>
            <span className={`dot ${offline ? 'offline' : 'online'}`} />
            {offline ? 'Offline' : 'Connected'}
          </span>
          <WalletBar />
        </div>
      </header>

      {error ? (
        <div className="alert banner">
          <strong>Dashboard disconnected.</strong>
          <span>
            {error instanceof Error ? error.message : String(error)} — start the bot with{' '}
            <code>npm run dev</code>.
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
          <HeroBanner
            status={data.status}
            topRoute={bestRoute}
            generatedAt={data.generatedAt}
            now={now}
          />

          <nav className="tab-bar" aria-label="Dashboard sections">
            <button
              type="button"
              className={`tab-btn ${activeTab === 'overview' ? 'active' : ''}`}
              onClick={() => setActiveTab('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'markets' ? 'active' : ''}`}
              onClick={() => setActiveTab('markets')}
            >
              Markets &amp; Pools
              <span className="tab-count">{pools.length}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'liquidations' ? 'active' : ''}`}
              onClick={() => setActiveTab('liquidations')}
            >
              Liquidations
              <span className={`tab-count ${(liquidations?.liquidatableCount ?? 0) > 0 ? 'tab-count-hot' : ''}`}>
                {liqBadgeCount}
              </span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'calculator' ? 'active' : ''}`}
              onClick={() => setActiveTab('calculator')}
            >
              Profit Calculator
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'activity' ? 'active' : ''}`}
              onClick={() => setActiveTab('activity')}
            >
              Activity Log
              <span className="tab-count">{activityCount}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'analyst' ? 'active' : ''}`}
              onClick={() => setActiveTab('analyst')}
            >
              AI Analyst
              <span className="tab-count tab-count-ai">NVIDIA</span>
            </button>
          </nav>

          {activeTab === 'overview' ? (
            <div className="stack">
              <section className="stat-grid">
                <StatCard
                  label={
                    data.status.dryRun ? 'Could Have Made (Verified)' : 'Total Net Profit'
                  }
                  value={formatUsd(data.stats.netProfitUsd)}
                  hint={
                    data.status.dryRun
                      ? `${data.stats.simulated} sim ${data.stats.simulated === 1 ? 'win' : 'wins'} · ${formatUsd(data.stats.detectedPotentialUsd)} burst potential (${data.stats.detectedBursts} bursts)`
                      : `${formatUsd(data.stats.totalProfitUsd)} won · ${formatUsd(data.stats.totalGasUsd)} gas`
                  }
                  helpText={
                    data.status.dryRun
                      ? 'Cumulative net profit across on-chain Practice OK simulations after subtracting estimated Base gas. Burst potential shows the de-duplicated top-1 detected spread per scan burst.'
                      : 'Realized profit across completed live trades after subtracting actual ETH gas costs.'
                  }
                  tone={
                    data.stats.netProfitUsd > 0
                      ? 'positive'
                      : data.stats.netProfitUsd < 0
                        ? 'negative'
                        : 'neutral'
                  }
                />
                <StatCard
                  label={data.status.dryRun ? 'Today (Simulated)' : "Today's Profit"}
                  value={formatUsd(data.stats.todayProfitUsd)}
                  hint={
                    data.status.dryRun
                      ? `${data.stats.simulated} ok · ${data.stats.reverted} reverted · ${formatUsd(data.stats.todayDetectedPotentialUsd)} potential`
                      : `${data.stats.confirmed} wins · ${data.stats.reverted} reverted`
                  }
                  helpText={
                    data.status.dryRun
                      ? 'Simulated Practice OK net profit since midnight, alongside today’s de-duplicated detected burst potential.'
                      : 'Net profit or gas spent since midnight UTC.'
                  }
                  tone={
                    data.stats.todayProfitUsd > 0
                      ? 'positive'
                      : data.stats.todayProfitUsd < 0
                        ? 'negative'
                        : 'neutral'
                  }
                />
                <StatCard
                  label="Closest Live Trade"
                  value={bestRoute ? formatUsd(bestRoute.netProfitUsd) : 'Scanning…'}
                  hint={
                    bestRoute
                      ? `${bestRoute.pair} · ${(bestRoute.spreadBps / 100).toFixed(2)}% gap`
                      : 'Checking exchanges right now'
                  }
                  helpText="The closest arbitrage opportunity across all watched pools on the latest block. Positive means profitable after fees and gas."
                  tone={
                    bestRoute
                      ? bestRoute.netProfitUsd > 0
                        ? 'positive'
                        : 'accent'
                      : 'neutral'
                  }
                />
                <StatCard
                  label="Market Checks"
                  value={data.status.scans.toLocaleString('en-US')}
                  hint={`${data.status.poolCount} pools across ${data.status.pairs?.length ?? 0} pairs`}
                  helpText="Total full-market price scans completed since the bot started."
                />
              </section>

              <HowItWorks />

              <TopRoutesCard
                routes={topRoutes}
                limit={5}
                onTestRoute={handleTestRoute}
              />

              <div className="layout">
                <section className="panel chart-panel">
                  <div className="panel-head">
                    <div>
                      <h2>{data.status.dryRun ? 'Profit History (Practice)' : 'Profit History'}</h2>
                      <span className="muted small">
                        {data.status.dryRun
                          ? 'Verified Practice OK net profit vs. de-duplicated best-per-scan potential'
                          : 'Completed live trades over time'}
                      </span>
                    </div>
                    <span className="muted small">
                      {data.stats.totalTrades} total{' '}
                      {data.stats.totalTrades === 1 ? 'trade' : 'trades'}
                      {data.status.dryRun && data.stats.detectedBursts > 0
                        ? ` · ${data.stats.detectedBursts} bursts`
                        : ''}
                    </span>
                  </div>
                  <PnlChart
                    points={data.pnlSeries}
                    potentialPoints={data.potentialPnlSeries}
                    isPaperMode={data.status.dryRun}
                  />
                </section>

                <StatusPanel status={data.status} generatedAt={data.generatedAt} />
              </div>
            </div>
          ) : null}

          {activeTab === 'markets' ? (
            <MarketsExplorer
              markets={markets}
              pools={pools}
              now={now}
              onInspectPair={handleInspectPair}
            />
          ) : null}

          {activeTab === 'liquidations' ? (
            <LiquidationsPanel data={liquidations} now={now} />
          ) : null}

          {activeTab === 'calculator' ? (
            <div className="stack">
              <ProfitSimulator
                pools={pools}
                preset={selectedRoute}
                presetPair={selectedPair}
              />
              <TopRoutesCard
                routes={topRoutes}
                limit={10}
                title="Pick a Live Route to Test"
                subtitle="Click Test Trade on any row to load it into the calculator above"
                onTestRoute={handleTestRoute}
              />
            </div>
          ) : null}

          {activeTab === 'activity' ? (
            <div className="stack">
              <OpportunitiesTable opportunities={data.opportunities} now={now} />
              <TradesTable trades={data.trades} now={now} />
            </div>
          ) : null}

          {activeTab === 'analyst' ? <AiAnalystPanel data={data} /> : null}

          <footer className="footer">
            <span>
              Flash loans repay atomically inside the same transaction — a cancelled trade never
              leaves debt behind.
            </span>
            <span className="muted">
              Dashboard is read-only for safety. Experimental software; verify all settings before
              enabling live trades.
            </span>
          </footer>
        </>
      ) : null}
    </main>
  );
}
