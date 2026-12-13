import fs from 'node:fs';
import path from 'node:path';
import type { AiFeaturesV1, AiLabelsV1, BotMode } from '@fla/shared';

const MAX_LOGGED_IDS = 20_000;

/**
 * Append-only JSONL dataset writer. One file per mode keeps demo/paper/live
 * data separate, matching the runtime store.
 *
 * Writes are synchronous because a scan produces at most a few dozen small
 * records; losing a feature snapshot to a crash is worse than a microsecond of
 * disk latency.
 */
export class AiDataset {
  private readonly featuresFile: string;
  private readonly labelsFile: string;
  private readonly loggedFeatures = new Set<string>();
  private directoryReady = false;
  private errorLogged = false;

  constructor(
    mode: BotMode,
    runtimeDir = process.env.RUNTIME_DIR ?? path.resolve(process.cwd(), 'runtime'),
    private readonly onError?: (error: unknown) => void,
  ) {
    const directory = path.join(runtimeDir, 'ai');
    this.featuresFile = path.join(directory, `features-${mode}.jsonl`);
    this.labelsFile = path.join(directory, `labels-${mode}.jsonl`);
  }

  appendFeatures(features: AiFeaturesV1): void {
    if (this.loggedFeatures.has(features.opportunityId)) return;
    this.loggedFeatures.add(features.opportunityId);
    if (this.loggedFeatures.size > MAX_LOGGED_IDS) {
      // Sets preserve insertion order; dropping the oldest half keeps memory
      // bounded without affecting rows that are still pending a label.
      let removed = 0;
      for (const id of this.loggedFeatures) {
        this.loggedFeatures.delete(id);
        if (++removed >= MAX_LOGGED_IDS / 2) break;
      }
    }
    this.append(this.featuresFile, features);
  }

  appendLabel(label: AiLabelsV1): void {
    this.append(this.labelsFile, label);
  }

  private append(file: string, value: unknown): void {
    try {
      if (!this.directoryReady) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        this.directoryReady = true;
      }
      fs.appendFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
    } catch (error) {
      if (!this.errorLogged) {
        this.errorLogged = true;
        this.onError?.(error);
      }
    }
  }
}
