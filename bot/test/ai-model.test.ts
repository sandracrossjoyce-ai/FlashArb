import { describe, expect, it } from 'vitest';
import { parseAiModel, predictProbability } from '../src/ai/model';

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

describe('AI model', () => {
  it('parses and evaluates standardized numeric and categorical terms', () => {
    const model = parseAiModel({
      schemaVersion: 1,
      version: 'test-v1',
      target: 'persisted',
      intercept: 0.25,
      numeric: [{ name: 'netProfitBps', mean: 10, scale: 2, weight: 0.5, fill: 10 }],
      categorical: [{ name: 'provider', values: { aave: 0.75 }, other: -0.5 }],
      threshold: 0.6,
    });

    expect(model.version).toBe('test-v1');
    expect(model.threshold).toBe(0.6);

    // (20 - 10) / 2 * 0.5 + 0.75 + 0.25 = 3.5
    expect(
      predictProbability(model, { netProfitBps: 20 }, { provider: 'aave' }),
    ).toBeCloseTo(sigmoid(3.5), 12);

    // Missing numeric uses fill=10; unseen category uses other=-0.5.
    expect(predictProbability(model, {}, { provider: 'unknown' })).toBeCloseTo(
      sigmoid(-0.25),
      12,
    );
  });

  it('rejects malformed models instead of guessing', () => {
    expect(() => parseAiModel({ schemaVersion: 2 })).toThrow('schemaVersion');
    expect(() =>
      parseAiModel({
        schemaVersion: 1,
        version: 'bad',
        target: 'persisted',
        intercept: 0,
        numeric: [{ name: 'x', mean: 0, scale: 0, weight: 1, fill: 0 }],
        categorical: [],
      }),
    ).toThrow('scale');
  });
});
