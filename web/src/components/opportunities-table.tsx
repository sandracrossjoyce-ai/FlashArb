import type { Opportunity } from '@fla/shared';
import { PROVIDER_LABELS, formatBps, formatUsd, shortHash, timeAgo } from '@fla/shared';

interface OpportunitiesTableProps {
  opportunities: Opportunity[];
  now: number;
}

const STATUS_TONE: Record<Opportunity['status'], string> = {
  detected: 'neutral',
  simulated: 'accent',
  submitted: 'accent',
  confirmed: 'positive',
  reverted: 'negative',
  skipped: 'muted',
  expired: 'muted',
};

export function OpportunitiesTable({ opportunities, now }: OpportunitiesTableProps) {
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <h2>Opportunities</h2>
        <span className="muted">latest {opportunities.length}</span>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Route</th>
              <th>Provider</th>
              <th className="num">Loan</th>
              <th className="num">Spread</th>
              <th className="num">Est. profit</th>
              <th className="num">AI score</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {opportunities.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty">
                  Waiting for the first opportunity…
                </td>
              </tr>
            ) : (
              opportunities.map((opportunity) => (
                <tr key={opportunity.id}>
                  <td className="nowrap muted">{timeAgo(opportunity.createdAt, now)}</td>
                  <td>
                    <div className="route">{opportunity.direction}</div>
                    <div className="muted small">{opportunity.pair}</div>
                  </td>
                  <td>
                    <span className={`pill provider-${opportunity.provider}`}>
                      {PROVIDER_LABELS[opportunity.provider]}
                    </span>
                  </td>
                  <td className="num">{formatUsd(opportunity.loanAmountUsd)}</td>
                  <td className="num">{formatBps(opportunity.spreadBps)}</td>
                  <td className={`num ${opportunity.expectedProfitUsd >= 0 ? 'positive' : 'negative'}`}>
                    {formatUsd(opportunity.expectedProfitUsd)}
                  </td>
                  <td className="num">
                    {opportunity.ai ? (
                      <div>
                        <span className={opportunity.ai.decision === 'take' ? 'positive' : 'muted'}>
                          {(opportunity.ai.probability * 100).toFixed(0)}%
                        </span>
                        <div className="muted small">
                          {opportunity.ai.shadow ? 'shadow · ' : ''}
                          {opportunity.ai.decision}
                        </div>
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <span className={`status status-${STATUS_TONE[opportunity.status]}`}>
                      {opportunity.status}
                    </span>
                    {opportunity.txHash ? (
                      <a
                        className="tx mono"
                        href={`https://basescan.org/tx/${opportunity.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortHash(opportunity.txHash)}
                      </a>
                    ) : null}
                    {opportunity.reason ? (
                      <div className="muted small reason">{opportunity.reason}</div>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
