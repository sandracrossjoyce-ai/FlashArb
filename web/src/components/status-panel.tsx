import type { BotStatus } from '@fla/shared';
import { formatDuration, shortAddress, timeAgo } from '@fla/shared';

interface StatusPanelProps {
  status: BotStatus;
  generatedAt: number;
}

export function StatusPanel({ status, generatedAt }: StatusPanelProps) {
  const modeLabel =
    status.mode === 'live' ? 'LIVE' : status.mode === 'paper' ? 'PAPER' : 'DEMO';

  return (
    <section className="panel status-panel">
      <div className="panel-head">
        <h2>Runtime</h2>
        <span className={`pill mode-${status.mode}`}>{modeLabel}</span>
      </div>

      <dl className="status-grid">
        <div>
          <dt>Bot</dt>
          <dd>
            <span className={`dot ${status.online ? 'online' : 'offline'}`} />
            {status.online ? 'Online' : 'Offline'}
          </dd>
        </div>
        <div>
          <dt>Chain</dt>
          <dd>
            {status.chainName} <span className="muted">#{status.chainId}</span>
          </dd>
        </div>
        <div>
          <dt>Block</dt>
          <dd className="mono">{status.lastBlock ?? '—'}</dd>
        </div>
        <div>
          <dt>Pools</dt>
          <dd>{status.poolCount}</dd>
        </div>
        <div>
          <dt>Scans</dt>
          <dd>{status.scans.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{formatDuration(status.uptimeSec)}</dd>
        </div>
        <div>
          <dt>Executor</dt>
          <dd className="mono">{status.executor ? shortAddress(status.executor) : 'not set'}</dd>
        </div>
        <div>
          <dt>Risk</dt>
          <dd className={status.paused ? 'negative' : 'positive'}>
            {status.paused ? 'Paused' : 'Armed'}
          </dd>
        </div>
        {status.ai ? (
          <div>
            <dt>AI scorer</dt>
            <dd title={status.ai.lastError}>
              {status.ai.enabled
                ? `${status.ai.scorerMode} · ${status.ai.modelVersion}`
                : 'off'}
            </dd>
          </div>
        ) : null}
      </dl>

      {status.lastError ? (
        <div className="alert">
          <strong>Last error</strong>
          <span>{status.lastError}</span>
        </div>
      ) : null}

      <div className="panel-foot">
        <span className={`pill ${status.dryRun ? 'mode-paper' : 'mode-live'}`}>
          {status.dryRun ? 'DRY RUN' : 'ORDERS ENABLED'}
        </span>
        <span className="muted">
          v{status.version} · updated {timeAgo(generatedAt)}
        </span>
      </div>
    </section>
  );
}
