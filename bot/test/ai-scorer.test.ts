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

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('AiScorer', () => {
  it('scores a model in shadow mode without changing execution policy', () => {
    const scorer = new AiScorer(config({ modelPath: writeModel() }), 'paper');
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

  it('can only reject candidates in enforce mode', () => {
    const scorer = new AiScorer(
      config({ scorerMode: 'enforce', modelPath: writeModel() }),
      'paper',
    );
    const score = scorer.score(makeFeatures({ netProfitBps: -10, netProfitUsd: 10 }));

    expect(scorer.enforcing).toBe(true);
    expect(score!.decision).toBe('skip');
    expect(score!.shadow).toBe(false);
  });

  it('disables shadow scoring when the model is unavailable', () => {
    const scorer = new AiScorer(config(), 'paper');
    expect(scorer.enabled).toBe(false);
    expect(scorer.score(makeFeatures())).toBeNull();
    expect(scorer.status.lastError).toContain('AI_MODEL_PATH');
  });

  it('fails closed at startup if enforce mode has no usable model', () => {
    expect(() => new AiScorer(config({ scorerMode: 'enforce' }), 'paper')).toThrow(
      'AI_MODEL_PATH',
    );
    expect(() =>
      new AiScorer(
        config({ scorerMode: 'enforce', modelPath: 'does-not-exist.json' }),
        'paper',
      ),
    ).toThrow('failed to load');
  });

  it('never scores synthetic demo opportunities', () => {
    const scorer = new AiScorer(config({ modelPath: writeModel() }), 'demo');
    expect(scorer.enabled).toBe(false);
    expect(scorer.score(makeFeatures({ mode: 'demo' }))).toBeNull();
  });
});
