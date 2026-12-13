import { describe, expect, it } from 'vitest';
import { PersistenceTracker, persistenceSample } from '../src/ai/persistence';
import { makeFeatures, makeOpportunity } from './ai-fixtures';

describe('PersistenceTracker', () => {
  it('emits a positive persistence label with horizon and decay', async () => {
    const tracker = new PersistenceTracker();
    const features = makeFeatures({ netProfitUsd: 10, loanAmountUsd: 1_000 });
    tracker.add({
      features,
      opportunity: makeOpportunity(),
      minProfitUsd: 1,
      gasCostUsd: 0.05,
    });
    tracker.markSelected('opportunity-1');

    const labels = await tracker.resolveAll(async () => 2, 102n, 1_700_000_001_000);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({
      kind: 'persistence',
      opportunityId: 'opportunity-1',
      persisted: true,
      nextNetProfitUsd: 2,
      persistenceHorizonBlocks: 2,
      selectedByPolicy: true,
      shadow: true,
    });
    expect(labels[0]!.profitDecayBps).toBeCloseTo(80, 8);
    expect(tracker.size).toBe(0);
  });

  it('labels a route whose edge fell below the profit gate as not persisted', async () => {
    const tracker = new PersistenceTracker();
    tracker.add({
      features: makeFeatures(),
      opportunity: makeOpportunity(),
      minProfitUsd: 1,
      gasCostUsd: 0.05,
    });

    const labels = await tracker.resolveAll(async () => 0.5, 101n);
    expect(labels[0]!.persisted).toBe(false);
  });

  it('retries a failed re-quote once, then records an error label', async () => {
    const tracker = new PersistenceTracker();
    tracker.add({
      features: makeFeatures(),
      opportunity: makeOpportunity(),
      minProfitUsd: 1,
      gasCostUsd: 0.05,
    });

    expect(await tracker.resolveAll(async () => null, 101n)).toHaveLength(0);
    expect(tracker.size).toBe(1);
    const labels = await tracker.resolveAll(async () => null, 102n);
    expect(labels).toHaveLength(1);
    expect(labels[0]!.persisted).toBeUndefined();
    expect(labels[0]!.error).toContain('re-quote');
    expect(tracker.size).toBe(0);
  });

  it('samples distinct candidates evenly with a rotating offset', () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    const sample = persistenceSample(items, 3, 0);
    expect(sample).toHaveLength(3);
    expect(new Set(sample).size).toBe(3);
    expect(persistenceSample(items, 0, 0)).toEqual([]);
    expect(persistenceSample(items, 20, 0)).toEqual(items);
  });
});
