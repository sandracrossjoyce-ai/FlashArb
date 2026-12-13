import { describe, expect, it } from 'vitest';
import { buildAiFeatures, numericFeatureValues } from '../src/ai/features';
import { AiHistory } from '../src/ai/history';
import { baseToken, makeFeatures, makeOpportunity, makePool } from './ai-fixtures';

describe('AI feature extraction', () => {
  it('builds point-in-time features from detector output', () => {
    const now = 1_700_000_000_000;
    const opportunity = makeOpportunity();
    const features = buildAiFeatures({
      opportunity,
      pools: [makePool('buy', 500), makePool('sell', 3_000)],
      baseToken,
      basePriceUsd: 3_000,
      mode: 'paper',
      scanId: 'paper-7',
      gasCostUsd: 0.05,
      slippageBps: 30,
      quoteStartedAt: now - 125,
      decisionBlock: 123n,
      quoteBlock: 123n,
      baseFeeGwei: 0.01,
      plan: null,
      now,
      history: new AiHistory(),
    });

    expect(features.opportunityId).toBe(opportunity.id);
    expect(features.scanId).toBe('paper-7');
    expect(features.mode).toBe('paper');
    expect(features.routeKey).toBe('buy|sell');
    expect(features.quoteAgeMs).toBe(125);
    expect(features.quoteAgeBlocks).toBe(0);
    expect(features.netProfitBps).toBeCloseTo(20, 8);
    expect(features.buy.feeBps).toBe(5);
    expect(features.sell.feeBps).toBe(30);
    expect(features.sameFeeTier).toBe(false);
    expect(features.buyShortfallBps).not.toBeNull();
    expect(features.sellShortfallBps).not.toBeNull();
    expect(features.routeRevertRate24h).toBe(0.5);

    const numeric = numericFeatureValues(features);
    expect(numeric.netProfitBps).toBe(features.netProfitBps);
    expect(numeric.buyLiquidityLog).toBeCloseTo(Math.log1p(Number(10n ** 24n)), 8);
  });

  it('uses null for unavailable historical statistics', () => {
    const features = makeFeatures();
    expect(features.wethMomentumBps5m).toBeNull();
    expect(features.spreadMeanBps).toBeNull();
    expect(features.routeRealizedNetUsdMean).toBeNull();
  });
});
