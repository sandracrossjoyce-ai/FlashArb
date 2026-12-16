import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AiDataset } from '../src/ai/dataset';
import { resolveRuntimeDir, resolveWorkspaceFile } from '../src/env';
import { makeFeatures } from './ai-fixtures';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('AiDataset', () => {
  it('writes mode-scoped JSONL and de-duplicates feature snapshots', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-ai-dataset-'));
    temporaryDirectories.push(directory);
    const dataset = new AiDataset('paper', directory);
    const features = makeFeatures();

    dataset.appendFeatures(features);
    dataset.appendFeatures(features);
    dataset.appendLabel({
      schemaVersion: 1,
      opportunityId: features.opportunityId,
      mode: 'paper',
      kind: 'policy',
      selectedByPolicy: true,
      shadow: true,
      decision: 'take',
      labelTs: 1_700_000_000_000,
    });

    const featureLines = fs
      .readFileSync(path.join(directory, 'ai', 'features-paper.jsonl'), 'utf8')
      .trim()
      .split('\n');
    const labelLines = fs
      .readFileSync(path.join(directory, 'ai', 'labels-paper.jsonl'), 'utf8')
      .trim()
      .split('\n');

    expect(featureLines).toHaveLength(1);
    expect(labelLines).toHaveLength(1);
    expect(JSON.parse(featureLines[0]!).opportunityId).toBe('opportunity-1');
    expect(JSON.parse(labelLines[0]!).kind).toBe('policy');
  });

  it('resolves monorepo root runtime and model paths when started from bot/', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-monorepo-'));
    temporaryDirectories.push(repoRoot);

    const botDir = path.join(repoRoot, 'bot');
    const aiDir = path.join(repoRoot, 'ai');
    const modelsDir = path.join(repoRoot, 'models');
    fs.mkdirSync(botDir);
    fs.mkdirSync(aiDir);
    fs.mkdirSync(modelsDir);
    fs.writeFileSync(path.join(repoRoot, 'package.json'), '{"workspaces":["bot"]}');
    const modelFile = path.join(modelsDir, 'scorer-v1.json');
    fs.writeFileSync(modelFile, '{}');

    const previousRuntimeDir = process.env.RUNTIME_DIR;
    delete process.env.RUNTIME_DIR;
    try {
      expect(resolveRuntimeDir(botDir)).toBe(path.join(repoRoot, 'runtime'));
      expect(resolveWorkspaceFile('./models/scorer-v1.json', botDir)).toBe(modelFile);

      process.env.RUNTIME_DIR = path.join(repoRoot, 'custom-runtime');
      expect(resolveRuntimeDir(botDir)).toBe(path.join(repoRoot, 'custom-runtime'));
    } finally {
      if (previousRuntimeDir === undefined) {
        delete process.env.RUNTIME_DIR;
      } else {
        process.env.RUNTIME_DIR = previousRuntimeDir;
      }
    }
  });
});
