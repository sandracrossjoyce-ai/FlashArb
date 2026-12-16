import type { BotStatus } from '@fla/shared';
import { formatDuration, shortAddress, timeAgo } from '@fla/shared';

interface StatusPanelProps {
  status: BotStatus;
  generatedAt: number;
}

export function StatusPanel({ status, generatedAt }: StatusPanelProps) {
  const isLive = status.mode === 'live' && !status.dryRun;
  const aiLabel = status.ai?.enabled
    ? `${status.ai.scorerMode === 'enforce' ? 'Filtering' : 'Observing'} (${status.ai.modelVersion})`
    : status.ai?.featureLog
      ? 'Collecting data'
      : 'Off';

  return (
    <section className="panel status-panel">
      <div className="panel-head">
        <div>
          <h2>System Health</h2>
          <span className="muted small">Live bot &amp; smart contract status</span>
        </div>
        <span className={`pill ${isLive ? 'mode-live' : 'mode-paper'}`}>
          {isLive ? 'LIVE' : 'PRACTICE'}
        </span>
      </div>

      <dl className="status-grid">
        <div>
          <dt>Bot Status</dt>
          <dd>
            <span className={`dot ${status.online ? 'online' : 'offline'}`} />
            {status.online ? 'Running' : 'Offline'}
          </dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd>
            {status.chainName} <span className="muted">#{status.chainId}</span>
          </dd>
        </div>
        <div>
          <dt>Latest Block</dt>
          <dd className="mono">{status.lastBlock ? `#${status.lastBlock}` : '—'}</dd>
        </div>
        <div>
          <dt>Running For</dt>
          <dd>{formatDuration(status.uptimeSec)}</dd>
        </div>
        <div>
          <dt>Markets Watched</dt>
          <dd>
            {status.pairs?.length ?? 0} pairs · {status.poolCount} pools
          </dd>
        </div>
        <div>
          <dt>Market Checks</dt>
          <dd>{status.scans.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Smart Contract</dt>
          <dd className="mono">
            {status.executor ? (
              <a
                href={`https://basescan.org/address/${status.executor}`}
                target="_blank"
                rel="noreferrer"
              >
                {shortAddress(status.executor)} ↗
              </a>
            ) : (
              <span className="muted">Not configured</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Safety Guard</dt>
          <dd className={status.paused ? 'negative' : 'positive'}>
            {status.paused ? 'Paused' : 'Active'}
          </dd>
        </div>
        {status.ai ? (
          <div>
            <dt>AI Filter</dt>
            <dd title={status.ai.lastError ?? 'Optional ML opportunity filter'}>{aiLabel}</dd>
          </div>
        ) : null}
      </dl>

      {status.lastError ? (
        <div className="alert">
          <strong>Latest Warning</strong>
          <span>{status.lastError}</span>
        </div>
      ) : null}

      <div className="panel-foot">
        <span className="muted">
          {isLive ? 'Real transactions enabled' : 'Simulations only — no gas spent'}
        </span>
        <span className="muted">Updated {timeAgo(generatedAt)}</span>
      </div>
    </section>
  );
}
