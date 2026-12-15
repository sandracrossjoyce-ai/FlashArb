import type { Trade } from '@fla/shared';
import { PROVIDER_LABELS, formatUsd, shortHash, timeAgo } from '@fla/shared';

interface TradesTableProps {
  trades: Trade[];
  now: number;
}

export function TradesTable({ trades, now }: TradesTableProps) {
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <h2>Trades</h2>
        <span className="muted">latest {trades.length}</span>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Pair</th>
              <th>Provider</th>
              <th className="num">Loan</th>
              <th className="num">Profit</th>
              <th className="num">Gas</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {trades.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  No executions recorded.
                </td>
              </tr>
            ) : (
              trades.map((trade) => (
                <tr key={trade.id}>
                  <td className="nowrap muted">{timeAgo(trade.createdAt, now)}</td>
                  <td>{trade.pair}</td>
                  <td>
                    <span className={`pill provider-${trade.provider}`}>
                      {PROVIDER_LABELS[trade.provider]}
                    </span>
                  </td>
                  <td className="num">{formatUsd(trade.loanAmountUsd)}</td>
                  <td className={`num ${trade.profitUsd > 0 ? 'positive' : trade.profitUsd < 0 ? 'negative' : ''}`}>
                    {formatUsd(trade.profitUsd)}
                  </td>
                  <td className="num muted">{formatUsd(trade.gasCostUsd)}</td>
                  <td>
                    <span
                      className={`status ${
                        trade.status === 'confirmed'
                          ? 'status-positive'
                          : trade.status === 'reverted'
                            ? 'status-negative'
                            : 'status-accent'
                      }`}
                    >
                      {trade.status}
                    </span>
                    {trade.txHash ? (
                      <a
                        className="tx mono"
                        href={`https://basescan.org/tx/${trade.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {shortHash(trade.txHash)}
                      </a>
                    ) : null}
                    {trade.error ? <div className="muted small reason">{trade.error}</div> : null}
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
