'use client';

import { useEffect, useMemo, useState } from 'react';
import type {
  PoolMarketSnapshot,
  ProviderName,
  RouteBreakdownSnapshot,
  SimulateQuoteResponse,
} from '@fla/shared';
import { PROVIDER_LABELS, formatUsd } from '@fla/shared';
import { requestSimulatedQuote } from '@/lib/api';

interface ProfitSimulatorProps {
  pools: PoolMarketSnapshot[];
  preset?: RouteBreakdownSnapshot | null;
  presetPair?: string | null;
}

const PRESET_LOANS = [100, 500, 1_000, 2_500, 10_000];

export function ProfitSimulator({ pools, preset, presetPair }: ProfitSimulatorProps) {
  // Only show pairs that have at least 2 pools (needed for a buy + sell route).
  const pairs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pool of pools) {
      counts.set(pool.pair, (counts.get(pool.pair) ?? 0) + 1);
    }
    return [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .map(([pair]) => pair);
  }, [pools]);

  const [selectedPair, setSelectedPair] = useState<string>('');
  const [buyPoolId, setBuyPoolId] = useState<string>('');
  const [sellPoolId, setSellPoolId] = useState<string>('');
  const [provider, setProvider] = useState<ProviderName>('morpho');
  const [loanUsd, setLoanUsd] = useState<number>(1_000);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimulateQuoteResponse | null>(null);

  const pairPools = useMemo(
    () => pools.filter((pool) => pool.pair === selectedPair),
    [pools, selectedPair],
  );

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
      const nextSell = pairPools.find(
        (pool) => pool.id !== (validBuy ? buyPoolId : pairPools[0]!.id),
      );
      if (nextSell) setSellPoolId(nextSell.id);
    }
  }, [pairPools, buyPoolId, sellPoolId]);

  useEffect(() => {
    if (!preset) return;
    setSelectedPair(preset.pair);
    setBuyPoolId(preset.buyPoolId);
    setSellPoolId(preset.sellPoolId);
    setProvider(preset.provider);
    setLoanUsd(Math.max(10, Math.round(preset.loanAmountUsd)));
  }, [preset]);

  useEffect(() => {
    if (!presetPair) return;
    if (pairs.includes(presetPair)) {
      setSelectedPair(presetPair);
      setBuyPoolId('');
      setSellPoolId('');
    }
  }, [presetPair, pairs]);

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
      setError(response.error ?? 'Could not calculate quote');
      setResult(null);
    } else {
      setResult(response.data);
    }
  }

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
        <div>
          <h2>Test Any Trade (Profit Calculator)</h2>
          <span className="muted small">
            Pick two exchanges and a loan size to see the exact estimated profit or loss using live
            Base prices. Free to run — never spends gas.
          </span>
        </div>
        <span className="muted small mono">
          {result?.blockNumber ? `Block #${result.blockNumber}` : 'Live local math'}
        </span>
      </div>

      {pairs.length === 0 ? (
        <div className="empty">Waiting for live pool prices to load…</div>
      ) : (
        <>
          <div className="sim-controls">
            <label className="sim-field">
              <span className="stat-label">1. Market</span>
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
              <span className="stat-label">2. First Exchange (Sell)</span>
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
                title="Swap the first and second exchange"
              >
                ⇄ Flip
              </button>
            </div>

            <label className="sim-field">
              <span className="stat-label">3. Second Exchange (Buy Back)</span>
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
              <span className="stat-label">4. Flash-Loan Lender</span>
              <select
                value={provider}
                onChange={(event) => setProvider(event.target.value as ProviderName)}
              >
                <option value="morpho">Morpho Blue (0% fee)</option>
                <option value="balancer">Balancer V2 (0% fee)</option>
                <option value="aave">Aave V3 (0.05% fee)</option>
              </select>
            </label>

            <label className="sim-field">
              <span className="stat-label">5. Loan Size (USD)</span>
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
            <span className="muted small">Quick sizes:</span>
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
              {loading ? 'Calculating…' : 'Recalculate'}
            </button>
          </div>

          {error ? (
            <div className="alert">
              <strong>Calculation Notice</strong>
              <span>{error}</span>
            </div>
          ) : null}

          {result ? (
            <div className="sim-result">
              {result.note ? (
                <div className="alert">
                  <strong>Heads up</strong>
                  <span>{result.note}</span>
                </div>
              ) : null}

              <div className={`verdict-box ${result.executable ? 'verdict-go' : 'verdict-skip'}`}>
                <div>
                  <span className="stat-label">Estimated Net Result</span>
                  <div
                    className={`sim-big mono ${
                      result.netProfitUsd > 0 ? 'positive' : 'negative'
                    }`}
                  >
                    {formatUsd(result.netProfitUsd)}
                  </div>
                </div>
                <div>
                  <span className="stat-label">Price Difference</span>
                  <div className={`mono ${result.spreadBps > 0 ? 'positive' : 'muted'}`}>
                    {`${result.spreadBps >= 0 ? '+' : ''}${(result.spreadBps / 100).toFixed(3)}%`}
                  </div>
                </div>
                <div className="verdict-badge">
                  <span
                    className={`status ${
                      result.executable ? 'status-positive' : 'status-muted'
                    }`}
                  >
                    {result.executable
                      ? 'Profitable — Bot would trade'
                      : 'Not profitable right now — Bot skips safely'}
                  </span>
                </div>
              </div>

              <div className="sim-sections">
                <div className="sim-section">
                  <h3>Step-by-Step Trade Flow</h3>
                  <dl className="sim-list">
                    <div>
                      <dt>Borrow from {PROVIDER_LABELS[result.provider]}</dt>
                      <dd className="mono">
                        {result.loanAmountFormatted} ({formatUsd(result.loanAmountUsd)})
                      </dd>
                    </div>
                    <div>
                      <dt>After Step 1 ({result.buyVenue})</dt>
                      <dd className="mono">{result.leg1OutFormatted}</dd>
                    </div>
                    <div>
                      <dt>After Step 2 ({result.sellVenue})</dt>
                      <dd className="mono">{result.leg2OutFormatted}</dd>
                    </div>
                  </dl>
                </div>

                <div className="sim-section">
                  <h3>Profit Math</h3>
                  <dl className="sim-list">
                    <div>
                      <dt>Swap Gain / Loss</dt>
                      <dd className={`mono ${result.grossProfitUsd >= 0 ? 'positive' : 'negative'}`}>
                        {formatUsd(result.grossProfitUsd)}
                      </dd>
                    </div>
                    <div>
                      <dt>Flash-Loan Fee ({(result.flashFeeBps / 100).toFixed(2)}%)</dt>
                      <dd className="mono muted">−{formatUsd(result.flashFeeUsd)}</dd>
                    </div>
                    <div>
                      <dt>Estimated Base Gas Fee</dt>
                      <dd className="mono muted">−{formatUsd(result.gasCostUsd)}</dd>
                    </div>
                    <div>
                      <dt>
                        Worst-Case Profit (with {(result.slippageBps / 100).toFixed(2)}% safety
                        buffer)
                      </dt>
                      <dd className={`mono ${result.minProfitUsd > 0 ? 'positive' : 'negative'}`}>
                        {formatUsd(result.minProfitUsd)}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
