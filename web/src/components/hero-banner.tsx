import type { BotStatus, RouteBreakdownSnapshot } from '@fla/shared';
import { formatUsd, shortAddress, timeAgo } from '@fla/shared';

interface HeroBannerProps {
  status: BotStatus;
  topRoute?: RouteBreakdownSnapshot;
  generatedAt: number;
  now: number;
}

export function HeroBanner({ status, topRoute, generatedAt, now }: HeroBannerProps) {
  const isLive = status.mode === 'live' && !status.dryRun;
  const pairCount = status.pairs?.length ?? 0;

  let summary: string;
  if (!status.online) {
    summary = 'Bot is offline. Start it from your terminal with npm run dev to resume market checks.';
  } else if (status.paused) {
    summary = 'Bot is paused by the safety guard. No trades will be submitted until resumed.';
  } else if (status.scans === 0) {
    summary = `Connected to ${status.chainName}. Loading initial pool prices across ${status.poolCount} pools…`;
  } else if (topRoute && topRoute.netProfitUsd > 0) {
    summary = `Price gap spotted on ${topRoute.pair} (${formatUsd(topRoute.netProfitUsd)} est. net) — evaluating route.`;
  } else if (topRoute) {
    const gap = Math.abs(topRoute.netProfitUsd);
    summary = `Actively watching ${pairCount} ${pairCount === 1 ? 'market' : 'markets'} (${status.poolCount} pools) on ${status.chainName}. Prices are balanced right now — closest route is ${formatUsd(gap)} below profit.`;
  } else {
    summary = `Actively watching ${pairCount} ${pairCount === 1 ? 'market' : 'markets'} (${status.poolCount} pools) on ${status.chainName} and waiting for a profitable price gap.`;
  }

  return (
    <section className={`hero-banner ${isLive ? 'hero-live' : 'hero-paper'}`}>
      <div className="hero-main">
        <div className="hero-badges">
          <span className={`pill ${isLive ? 'mode-live' : 'mode-paper'}`}>
            <span className={`dot ${status.online ? 'online' : 'offline'}`} />
            {isLive ? 'Live Mode · Real Trades' : 'Practice Mode · No Real Funds Used'}
          </span>
          {status.paused ? (
            <span className="pill mode-live">Paused</span>
          ) : (
            <span className="pill mode-ok">Safety Guard Active</span>
          )}
        </div>
        <p className="hero-summary">{summary}</p>
      </div>

      <div className="hero-meta">
        <div className="hero-meta-item">
          <span className="stat-label">Latest Block</span>
          <strong className="mono">{status.lastBlock ? `#${status.lastBlock}` : '—'}</strong>
        </div>
        <div className="hero-meta-item">
          <span className="stat-label">Smart Contract</span>
          {status.executor ? (
            <a
              className="mono"
              href={`https://basescan.org/address/${status.executor}`}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddress(status.executor)} ↗
            </a>
          ) : (
            <span className="muted">Not deployed</span>
          )}
        </div>
        <div className="hero-meta-item">
          <span className="stat-label">Last Update</span>
          <span>{timeAgo(generatedAt, now)}</span>
        </div>
      </div>
    </section>
  );
}
