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

const STATUS_LABEL: Record<Opportunity['status'], string> = {
  detected: 'Found',
  simulated: 'Simulated OK',
  submitted: 'Sent',
  confirmed: 'Profit Locked',
  reverted: 'Cancelled Safely',
  skipped: 'Skipped',
  expired: 'Expired',
};

export function OpportunitiesTable({ opportunities, now }: OpportunitiesTableProps) {
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <div>
          <h2>Profitable Opportunities Found</h2>
          <span className="muted small">
            Only logged when a price gap beats all exchange fees and gas
          </span>
        </div>
        <span className="muted small">{opportunities.length} recorded</span>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Trade Path</th>
              <th>Flash Loan</th>
              <th className="num">Loan Size</th>
              <th className="num">Price Gap</th>
              <th className="num">Est. Profit</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {opportunities.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  <strong>No profitable price gaps yet.</strong>
                  <div className="muted small">
                    The bot is scanning continuously and skips trades whenever fees outweigh the
                    spread.
                  </div>
                </td>
              </tr>
            ) : (
              opportunities.map((opportunity) => (
                <tr key={opportunity.id}>
                  <td className="nowrap muted">{timeAgo(opportunity.createdAt, now)}</td>
                  <td>
                    <div className="route" title={opportunity.direction}>
                      {opportunity.direction}
                    </div>
                    <div className="muted small">{opportunity.pair}</div>
                  </td>
                  <td>
                    <span className={`pill provider-${opportunity.provider}`}>
                      {PROVIDER_LABELS[opportunity.provider]}
                    </span>
                  </td>
                  <td className="num mono">{formatUsd(opportunity.loanAmountUsd)}</td>
                  <td className="num mono" title={formatBps(opportunity.spreadBps)}>
                    {`${opportunity.spreadBps >= 0 ? '+' : ''}${(opportunity.spreadBps / 100).toFixed(2)}%`}
                  </td>
                  <td
                    className={`num mono ${opportunity.expectedProfitUsd >= 0 ? 'positive' : 'negative'}`}
                  >
                    <strong>{formatUsd(opportunity.expectedProfitUsd)}</strong>
                  </td>
                  <td>
                    <span className={`status status-${STATUS_TONE[opportunity.status]}`}>
                      {STATUS_LABEL[opportunity.status]}
                    </span>
                    {opportunity.txHash ? (
                      <a
                        className="tx mono"
                        href={`https://basescan.org/tx/${opportunity.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View tx {shortHash(opportunity.txHash)} ↗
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
