import type { Trade } from '@fla/shared';
import { PROVIDER_LABELS, formatUsd, shortHash, timeAgo } from '@fla/shared';

interface TradesTableProps {
  trades: Trade[];
  now: number;
}

const TRADE_LABEL: Record<Trade['status'], string> = {
  simulated: 'Practice OK',
  submitted: 'Pending',
  confirmed: 'Confirmed',
  reverted: 'Reverted (Gas Only)',
};

export function TradesTable({ trades, now }: TradesTableProps) {
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <div>
          <h2>Simulated &amp; Executed Trades</h2>
          <span className="muted small">
            Practice-mode simulations and live Base mainnet transactions
          </span>
        </div>
        <span className="muted small">{trades.length} recorded</span>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Market</th>
              <th>Flash Loan</th>
              <th className="num">Loan Size</th>
              <th className="num">Profit</th>
              <th className="num">Gas Fee</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {trades.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  <strong>No trades executed yet.</strong>
                  <div className="muted small">
                    Trades appear here automatically once a profitable opportunity passes all safety
                    checks.
                  </div>
                </td>
              </tr>
            ) : (
              trades.map((trade) => (
                <tr key={trade.id}>
                  <td className="nowrap muted">{timeAgo(trade.createdAt, now)}</td>
                  <td>
                    <strong>{trade.pair}</strong>
                  </td>
                  <td>
                    <span className={`pill provider-${trade.provider}`}>
                      {PROVIDER_LABELS[trade.provider]}
                    </span>
                  </td>
                  <td className="num mono">{formatUsd(trade.loanAmountUsd)}</td>
                  <td
                    className={`num mono ${trade.profitUsd > 0 ? 'positive' : trade.profitUsd < 0 ? 'negative' : ''}`}
                  >
                    <strong>{formatUsd(trade.profitUsd)}</strong>
                  </td>
                  <td className="num mono muted">{formatUsd(trade.gasCostUsd)}</td>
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
                      {TRADE_LABEL[trade.status]}
                    </span>
                    {trade.txHash ? (
                      <a
                        className="tx mono"
                        href={`https://basescan.org/tx/${trade.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View tx {shortHash(trade.txHash)} ↗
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
