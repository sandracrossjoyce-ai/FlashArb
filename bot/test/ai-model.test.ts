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
    expect(() => parseAiModel({ schemaVersion: 3 })).toThrow('schemaVersion');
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

  it('parses and evaluates a gradient-boosted tree ensemble', () => {
    const model = parseAiModel({
      schemaVersion: 2,
      kind: 'gbdt',
      version: 'test-gbdt',
      target: 'persisted',
      features: {
        numeric: [{ name: 'x', mean: 0, scale: 1, fill: 0 }],
        categorical: [{ name: 'provider', values: ['aave', '__other__'] }],
      },
      trees: [
        {
          nodes: [
            { feature: 0, threshold: 0, left: 1, right: 2 },
            { value: -1 },
            { value: 1 },
          ],
        },
        {
          nodes: [
            { feature: 1, threshold: 0.5, left: 1, right: 2 },
            { value: -0.5 },
            { value: 0.5 },
          ],
        },
      ],
      baseScore: 0,
      learningRate: 1,
    });

    // x=1 and provider=aave: tree 1 -> +1, tree 2 -> +0.5.
    expect(predictProbability(model, { x: 1 }, { provider: 'aave' })).toBeCloseTo(
      sigmoid(1.5),
      12,
    );
    // Missing x uses fill=0, so tree 1 -> -1 (left branch is <=).
    // An unseen provider uses the __other__ column -> tree 2 -> -0.5.
    expect(predictProbability(model, {}, { provider: 'unknown' })).toBeCloseTo(
      sigmoid(-1.5),
      12,
    );
  });

  it('applies Platt calibration to the tree ensemble', () => {
    const model = parseAiModel({
      schemaVersion: 2,
      kind: 'gbdt',
      version: 'test-gbdt-calibrated',
      target: 'persisted',
      features: {
        numeric: [{ name: 'x', mean: 0, scale: 1, fill: 0 }],
        categorical: [{ name: 'provider', values: ['__other__'] }],
      },
      trees: [{ nodes: [{ value: 1 }] }],
      baseScore: 0,
      learningRate: 1,
      calibration: { slope: 2, offset: -1 },
    });

    expect(predictProbability(model, { x: 0 }, {})).toBeCloseTo(sigmoid(1), 12);
  });

  it('rejects malformed tree models', () => {
    const base = {
      schemaVersion: 2,
      kind: 'gbdt',
      version: 'bad',
      target: 'persisted',
      features: {
        numeric: [{ name: 'x', mean: 0, scale: 1, fill: 0 }],
        categorical: [{ name: 'provider', values: ['aave', '__other__'] }],
      },
      baseScore: 0,
      learningRate: 1,
    };

    expect(() =>
      parseAiModel({
        ...base,
        features: { ...base.features, categorical: [{ name: 'provider', values: ['aave'] }] },
        trees: [{ nodes: [{ value: 0 }] }],
      }),
    ).toThrow('__other__');

    expect(() =>
      parseAiModel({
        ...base,
        trees: [
          {
            nodes: [
              { feature: 9, threshold: 0, left: 1, right: 2 },
              { value: -1 },
              { value: 1 },
            ],
          },
        ],
      }),
    ).toThrow('out of range');

    expect(() =>
      parseAiModel({
        ...base,
        trees: [
          {
            nodes: [
              { feature: 0, threshold: 0, left: 1, right: 2 },
              { feature: 0, threshold: 0, left: 0, right: 2 },
              { value: 1 },
            ],
          },
        ],
      }),
    ).toThrow('cycle');
  });
});
