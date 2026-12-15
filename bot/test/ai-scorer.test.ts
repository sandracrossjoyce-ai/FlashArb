import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotConfig } from '../src/config';
import { AiScorer } from '../src/ai/scorer';
import { makeFeatures } from './ai-fixtures';

const temporaryDirectories: string[] = [];

function config(overrides: Partial<BotConfig['ai']> = {}): BotConfig['ai'] {
  return {
    scorerMode: 'shadow',
    minProbability: 0.5,
    minExpectedNetUsd: 0,
    featureLog: true,
    persistenceSample: 3,
    maxCandidates: 10,
    ...overrides,
  };
}

function writeModel(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-ai-scorer-'));
  temporaryDirectories.push(directory);
  const file = path.join(directory, 'model.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      version: 'test-logreg',
      target: 'persisted',
      intercept: 0,
      numeric: [{ name: 'netProfitBps', mean: 0, scale: 1, weight: 2, fill: 0 }],
      categorical: [],
    }),
  );
  return file;
}

function writeGbdtModel(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-ai-scorer-'));
  temporaryDirectories.push(directory);
  const file = path.join(directory, 'model-gbdt.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 2,
      kind: 'gbdt',
      version: 'test-gbdt',
      target: 'persisted',
      features: {
        numeric: [{ name: 'netProfitBps', mean: 0, scale: 1, fill: 0 }],
        categorical: [{ name: 'provider', values: ['__other__'] }],
      },
      trees: [
        {
          nodes: [
            { feature: 0, threshold: 0, left: 1, right: 2 },
            { value: -1 },
            { value: 1 },
          ],
        },
      ],
      baseScore: 0,
      learningRate: 5,
    }),
  );
  return file;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('AiScorer', () => {
  it('scores a model in shadow mode without changing execution policy', () => {
    const scorer = new AiScorer(config({ modelPath: writeModel() }));
    const score = scorer.score(makeFeatures({ netProfitBps: 10, netProfitUsd: 10 }));

    expect(scorer.enabled).toBe(true);
    expect(scorer.enforcing).toBe(false);
    expect(score).not.toBeNull();
    expect(score!.probability).toBeGreaterThan(0.99);
    expect(score!.expectedNetUsd).toBeCloseTo(9.95, 6);
    expect(score!.decision).toBe('take');
    expect(score!.shadow).toBe(true);
    expect(score!.modelVersion).toBe('test-logreg');
  });

  it('scores a gradient-boosted tree model', () => {
    const scorer = new AiScorer(config({ modelPath: writeGbdtModel() }));
    const score = scorer.score(makeFeatures({ netProfitBps: 10, netProfitUsd: 10 }));

    expect(scorer.enabled).toBe(true);
    expect(score).not.toBeNull();
    expect(score!.probability).toBeGreaterThan(0.99);
    expect(score!.decision).toBe('take');
    expect(score!.modelVersion).toBe('test-gbdt');
  });

  it('can only reject candidates in enforce mode', () => {
    const scorer = new AiScorer(
      config({ scorerMode: 'enforce', modelPath: writeModel() }),
    );
    const score = scorer.score(makeFeatures({ netProfitBps: -10, netProfitUsd: 10 }));

    expect(scorer.enforcing).toBe(true);
    expect(score!.decision).toBe('skip');
    expect(score!.shadow).toBe(false);
  });

  it('disables shadow scoring when the model is unavailable', () => {
    const scorer = new AiScorer(config());
    expect(scorer.enabled).toBe(false);
    expect(scorer.score(makeFeatures())).toBeNull();
    expect(scorer.status.lastError).toContain('AI_MODEL_PATH');
  });

  it('fails closed at startup if enforce mode has no usable model', () => {
    expect(() => new AiScorer(config({ scorerMode: 'enforce' }))).toThrow(
      'AI_MODEL_PATH',
    );
    expect(() =>
      new AiScorer(
        config({ scorerMode: 'enforce', modelPath: 'does-not-exist.json' }),
      ),
    ).toThrow('failed to load');
  });
});
