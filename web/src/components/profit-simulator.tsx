'use client';

import { useEffect, useMemo, useState } from 'react';
import type {
  PoolMarketSnapshot,
  ProviderName,
  RouteBreakdownSnapshot,
  SimulateQuoteResponse,
} from '@fla/shared';
import { PROVIDER_LABELS, formatBps, formatUsd } from '@fla/shared';
import { requestSimulatedQuote } from '@/lib/api';

interface ProfitSimulatorProps {
  pools: PoolMarketSnapshot[];
  preset?: RouteBreakdownSnapshot | null;
}

const PRESET_LOANS = [100, 500, 1_000, 2_500, 10_000];

export function ProfitSimulator({ pools, preset }: ProfitSimulatorProps) {
  const pairs = useMemo(() => [...new Set(pools.map((pool) => pool.pair))], [pools]);

  const [selectedPair, setSelectedPair] = useState<string>('');
  const [buyPoolId, setBuyPoolId] = useState<string>('');
  const [sellPoolId, setSellPoolId] = useState<string>('');
  const [provider, setProvider] = useState<ProviderName>('balancer');
  const [loanUsd, setLoanUsd] = useState<number>(1_000);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimulateQuoteResponse | null>(null);

  const pairPools = useMemo(
    () => pools.filter((pool) => pool.pair === selectedPair),
    [pools, selectedPair],
  );

  // Initialize default pair and two distinct pools once pools arrive.
  useEffect(() => {
    if (!selectedPair && pairs.length > 0) {
      setSelectedPair(pairs[0]!);
    }
  }, [pairs, selectedPair]);

  useEffect(() => {
    if (pairPools.length < 2) return;
    const validBuy = pairPools.some((pool) => pool.id === buyPoolId);
    const validSell = pairPools.some((pool) => pool.id === sellPoolId);
    if (!validBuy) setBuyPoolId(pairPools[0]!.id);
    if (!validSell || buyPoolId === sellPoolId) {
      const nextSell = pairPools.find((pool) => pool.id !== (validBuy ? buyPoolId : pairPools[0]!.id));
      if (nextSell) setSellPoolId(nextSell.id);
    }
  }, [pairPools, buyPoolId, sellPoolId]);

  // Apply preset when user clicks "Inspect" on a top route.
  useEffect(() => {
    if (!preset) return;
    setSelectedPair(preset.pair);
    setBuyPoolId(preset.buyPoolId);
    setSellPoolId(preset.sellPoolId);
    setProvider(preset.provider);
    setLoanUsd(Math.max(10, Math.round(preset.loanAmountUsd)));
  }, [preset]);

  async function runSimulation(
    targetBuy = buyPoolId,
    targetSell = sellPoolId,
    targetProvider = provider,
    targetLoan = loanUsd,
  ): Promise<void> {
    if (!targetBuy || !targetSell || targetBuy === targetSell) return;
    setLoading(true);
    setError(null);
    const response = await requestSimulatedQuote({
      buyPoolId: targetBuy,
      sellPoolId: targetSell,
      provider: targetProvider,
      loanAmountUsd: targetLoan,
    });
    setLoading(false);
    if (response.error || !response.data) {
      setError(response.error ?? 'Simulation failed');
      setResult(null);
    } else {
      setResult(response.data);
    }
  }

  // Auto-simulate whenever a valid pair/route/provider/amount changes.
  useEffect(() => {
    if (!buyPoolId || !sellPoolId || buyPoolId === sellPoolId || loanUsd <= 0) return;
    const timer = setTimeout(() => {
      void runSimulation(buyPoolId, sellPoolId, provider, loanUsd);
    }, 180);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buyPoolId, sellPoolId, provider, loanUsd]);

  const swapDirection = (): void => {
    const prevBuy = buyPoolId;
    setBuyPoolId(sellPoolId);
    setSellPoolId(prevBuy);
  };

  return (
    <section className="panel sim-panel">
      <div className="panel-head">
        <h2>Transaction Profit Estimator</h2>
        <span className="muted">
          {result?.blockNumber ? `live state · block #${result.blockNumber}` : 'local math · 0 RPC cost'}
        </span>
      </div>

      {pools.length < 2 ? (
        <div className="empty">Waiting for pools to load…</div>
      ) : (
        <>
          <div className="sim-controls">
            <label className="sim-field">
              <span className="stat-label">Pair</span>
              <select
                value={selectedPair}
                onChange={(event) => {
                  setSelectedPair(event.target.value);
                  setBuyPoolId('');
                  setSellPoolId('');
                }}
              >
                {pairs.map((pair) => (
                  <option key={pair} value={pair}>
                    {pair}
                  </option>
                ))}
              </select>
            </label>

            <label className="sim-field">
              <span className="stat-label">Leg 1 (Sell Base → Quote)</span>
              <select
                value={buyPoolId}
                onChange={(event) => setBuyPoolId(event.target.value)}
              >
                {pairPools.map((pool) => (
                  <option key={pool.id} value={pool.id}>
                    {pool.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="sim-swap-wrap">
              <button
                type="button"
                className="sim-btn"
                onClick={swapDirection}
                title="Reverse buy and sell venues"
              >
                ⇄ Flip
              </button>
            </div>

            <label className="sim-field">
              <span className="stat-label">Leg 2 (Buy Base ← Quote)</span>
              <select
                value={sellPoolId}
                onChange={(event) => setSellPoolId(event.target.value)}
              >
                {pairPools.map((pool) => (
                  <option key={pool.id} value={pool.id}>
                    {pool.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="sim-field">
              <span className="stat-label">Flash Provider</span>
              <select
                value={provider}
                onChange={(event) => setProvider(event.target.value as ProviderName)}
              >
                <option value="balancer">Balancer V2 (0% fee)</option>
                <option value="morpho">Morpho Blue (0% fee)</option>
                <option value="aave">Aave V3 (0.05% fee)</option>
              </select>
            </label>

            <label className="sim-field">
              <span className="stat-label">Loan Size (USD)</span>
              <input
                type="number"
                min={10}
                max={500_000}
                step={50}
                value={loanUsd}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next) && next > 0) setLoanUsd(next);
                }}
              />
            </label>
          </div>

          <div className="sim-presets">
            {PRESET_LOANS.map((amount) => (
              <button
                key={amount}
                type="button"
                className={`sim-chip ${loanUsd === amount ? 'active' : ''}`}
                onClick={() => setLoanUsd(amount)}
              >
                ${amount.toLocaleString('en-US')}
              </button>
            ))}
            <button
              type="button"
              className="sim-btn"
              onClick={() => void runSimulation()}
              disabled={loading}
            >
              {loading ? 'Quoting…' : 'Refresh Quote'}
            </button>
          </div>

          {error ? (
            <div className="alert">
              <strong>Quote error</strong>
              <span>{error}</span>
            </div>
          ) : null}

          {result ? (
            <div className="sim-result">
              {result.note ? (
                <div className="alert">
                  <strong>Note</strong>
                  <span>{result.note}</span>
                </div>
              ) : null}

              <div className="sim-summary">
                <div>
                  <span className="stat-label">Estimated Net Profit</span>
                  <div
                    className={`sim-big mono ${
                      result.netProfitUsd > 0 ? 'positive' : 'negative'
                    }`}
                  >
                    {formatUsd(result.netProfitUsd)}
                  </div>
                </div>
                <div>
                  <span className="stat-label">Spread</span>
                  <div className={`mono ${result.spreadBps > 0 ? 'positive' : 'muted'}`}>
                    {formatBps(result.spreadBps)}
                  </div>
                </div>
                <div>
                  <span className="stat-label">On-chain Gate</span>
                  <div>
                    <span
                      className={`status ${
                        result.executable ? 'status-positive' : 'status-negative'
                      }`}
                    >
                      {result.executable ? 'Profitable (Executable)' : 'Would Revert (Protected)'}
                    </span>
                  </div>
                </div>
              </div>

              <dl className="sim-breakdown">
                <div>
                  <dt>Flash Loan ({PROVIDER_LABELS[result.provider]})</dt>
                  <dd className="mono">
                    {result.loanAmountFormatted} ({formatUsd(result.loanAmountUsd)})
                  </dd>
                </div>
                <div>
                  <dt>Leg 1 Output ({result.buyVenue})</dt>
                  <dd className="mono">{result.leg1OutFormatted}</dd>
                </div>
                <div>
                  <dt>Leg 2 Output ({result.sellVenue})</dt>
                  <dd className="mono">{result.leg2OutFormatted}</dd>
                </div>
                <div>
                  <dt>Gross Swap PnL</dt>
                  <dd className={`mono ${result.grossProfitUsd >= 0 ? 'positive' : 'negative'}`}>
                    {formatUsd(result.grossProfitUsd)}
                  </dd>
                </div>
                <div>
                  <dt>Flash-Loan Fee ({result.flashFeeBps} bps)</dt>
                  <dd className="mono muted">−{formatUsd(result.flashFeeUsd)}</dd>
                </div>
                <div>
                  <dt>Est. Base Gas</dt>
                  <dd className="mono muted">−{formatUsd(result.gasCostUsd)}</dd>
                </div>
                <div>
                  <dt>Min Profit Gate ({result.slippageBps} bps slippage)</dt>
                  <dd className={`mono ${result.minProfitUsd > 0 ? 'positive' : 'negative'}`}>
                    {formatUsd(result.minProfitUsd)}
                  </dd>
                </div>
              </dl>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
