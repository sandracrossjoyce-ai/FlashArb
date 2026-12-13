import { describe, expect, it } from 'vitest';
import { AiHistory } from '../src/ai/history';

describe('AiHistory', () => {
  it('uses only prior route outcomes and Laplace-smooths revert rate', () => {
    const history = new AiHistory();
    const now = 1_700_000_000_000;

    history.recordOutcome('buy|sell', { at: now - 2_000, block: 99n, kind: 'sim_revert' });
    history.recordOutcome('buy|sell', {
      at: now - 1_000,
      block: 100n,
      kind: 'confirmed',
      netUsd: 4.5,
    });

    const stats = history.routeStats('buy|sell', now);
    expect(stats.attempts24h).toBe(2);
    expect(stats.simRevert24h).toBe(1);
    expect(stats.simOk24h).toBe(1);
    expect(stats.confirmed24h).toBe(1);
    expect(stats.revertRate24h).toBe(0.5);
    expect(stats.realizedNetUsdMean).toBe(4.5);
    expect(stats.lastAttemptAt).toBe(now - 1_000);
    expect(stats.lastAttemptBlock).toBe(100n);
  });

  it('computes price and spread statistics after enough samples', () => {
    const history = new AiHistory();
    const now = 1_700_000_000_000;
    expect(history.priceStats(now)).toBeNull();

    history.recordPrice(3_000, now - 120_000);
    history.recordPrice(3_030, now - 60_000);
    history.recordPrice(3_015, now);
    const price = history.priceStats(now);
    expect(price).not.toBeNull();
    expect(price!.samples).toBe(3);
    expect(Number.isFinite(price!.momentumBps)).toBe(true);
    expect(price!.volatilityBps).toBeGreaterThan(0);

    expect(history.spreadStats('route', now)).toBeNull();
    history.recordSpread('route', 10, now - 3_000);
    history.recordSpread('route', 20, now - 2_000);
    history.recordSpread('route', 30, now - 1_000);
    const spread = history.spreadStats('route', now);
    expect(spread!.meanBps).toBe(20);
    expect(spread!.stdDevBps).toBeCloseTo(Math.sqrt(200 / 3), 8);
  });
});
