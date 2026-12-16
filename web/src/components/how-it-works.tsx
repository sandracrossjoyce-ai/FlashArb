'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'fla_hide_how_it_works';

export function HowItWorks() {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === '1') setOpen(false);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '0' : '1');
    } catch {
      // Ignore storage access errors.
    }
  };

  return (
    <section className="panel guide-panel">
      <div className="panel-head guide-head">
        <div>
          <h2>How This Bot Works</h2>
          <span className="muted small">
            Plain-English overview — no borrowed money is ever at risk
          </span>
        </div>
        <button type="button" className="sim-chip" onClick={toggle}>
          {open ? 'Hide Guide' : 'Show Guide'}
        </button>
      </div>

      {open ? (
        <div className="guide-steps">
          <div className="guide-step">
            <span className="guide-num">1</span>
            <div>
              <strong>Watch Prices Across Exchanges</strong>
              <p className="muted">
                Every few seconds, the bot compares token prices across Uniswap V3, Aerodrome
                Slipstream, PancakeSwap V3, Aerodrome V2, SushiSwap, and BaseSwap on Base, checking
                both direct 2-step and triangular 3-step loops.
              </p>
            </div>
          </div>

          <div className="guide-step">
            <span className="guide-num">2</span>
            <div>
              <strong>Borrow a Free Flash Loan</strong>
              <p className="muted">
                When a price gap is larger than exchange fees and gas, the smart contract borrows
                capital (preferring 0%-fee Morpho or Balancer, with Aave as backup) with zero upfront
                collateral.
              </p>
            </div>
          </div>

          <div className="guide-step">
            <span className="guide-num">3</span>
            <div>
              <strong>Swap, Repay &amp; Keep Profit</strong>
              <p className="muted">
                Everything happens in one atomic blockchain transaction. If prices move and profit
                disappears, the contract cancels automatically — borrowed funds are returned and you
                never end up in debt.
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
