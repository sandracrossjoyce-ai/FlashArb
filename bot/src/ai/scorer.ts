import fs from 'node:fs';
import path from 'node:path';
import type {
  AiFeaturesV1,
  AiOpportunityScore,
  AiScorerMode,
  BotMode,
} from '@fla/shared';
import type { BotConfig } from '../config';
import { logger } from '../logger';
import { categoricalFeatureValues, numericFeatureValues } from './features';
import { parseAiModel, predictProbability, type AiModel } from './model';

export interface AiScorerStatus {
  scorerMode: AiScorerMode;
  modelVersion: string;
  featureLog: boolean;
  enabled: boolean;
  lastError?: string;
}

function loadModel(modelPath: string): AiModel {
  const absolute = path.resolve(modelPath);
  const raw = fs.readFileSync(absolute, 'utf8');
  return parseAiModel(JSON.parse(raw) as unknown);
}

/**
 * Advisory scorer. It can only rank or skip candidates; it never sizes up a
 * trade, changes a router, or bypasses the planner, risk manager, or on-chain
 * profit gate.
 *
 * Missing or invalid models disable scoring in `shadow` mode. In `enforce`
 * mode startup fails: running with an unloaded scorer there would silently
 * change the execution policy.
 */
export class AiScorer {
  private model?: AiModel;
  private lastError?: string;

  constructor(
    private readonly config: BotConfig['ai'],
    mode: BotMode,
  ) {
    if (config.scorerMode === 'off') {
      this.model = undefined;
      return;
    }

    if (mode === 'demo') {
      // Demo opportunities are synthetic; a model trained on them would teach
      // the bot nothing about real Base market structure.
      return;
    }

    if (config.modelPath === undefined) {
      this.lastError = 'AI_MODEL_PATH is not set';
      if (config.scorerMode === 'enforce') {
        throw new Error('AI_SCORER_MODE=enforce requires AI_MODEL_PATH');
      }
      logger.warn('AI scorer has no model path; shadow scoring is disabled');
      return;
    }

    try {
      this.model = loadModel(config.modelPath);
      logger.info(
        {
          modelVersion: this.model.version,
          target: this.model.target,
          features: this.model.numeric.length + this.model.categorical.length,
        },
        'AI scorer loaded',
      );
    } catch (error) {
      this.lastError = error instanceof Error ? error.message.slice(0, 300) : String(error);
      if (config.scorerMode === 'enforce') {
        throw new Error(`AI scorer failed to load ${config.modelPath}: ${this.lastError}`);
      }
      logger.warn(
        { modelPath: config.modelPath, error: this.lastError },
        'AI scorer could not load; shadow scoring is disabled',
      );
    }
  }

  get enabled(): boolean {
    return this.model !== undefined;
  }

  get enforcing(): boolean {
    return this.config.scorerMode === 'enforce' && this.model !== undefined;
  }

  get status(): AiScorerStatus {
    return {
      scorerMode: this.config.scorerMode,
      modelVersion: this.model?.version ?? 'none',
      featureLog: this.config.featureLog,
      enabled: this.model !== undefined,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  /**
   * Return a calibrated probability and an expected-net-USD estimate. Any
   * unexpected error disables this opportunity rather than failing the scan.
   */
  score(features: AiFeaturesV1): AiOpportunityScore | null {
    if (!this.model) return null;

    try {
      const probability = predictProbability(
        this.model,
        numericFeatureValues(features),
        categoricalFeatureValues(features),
      );
      const expectedNetUsd = probability * features.netProfitUsd - features.gasCostUsd;
      if (!Number.isFinite(expectedNetUsd)) return null;

      const decision =
        probability >= this.config.minProbability &&
        expectedNetUsd >= this.config.minExpectedNetUsd
          ? 'take'
          : 'skip';

      return {
        probability,
        probabilityTarget: this.model.target,
        expectedNetUsd,
        modelVersion: this.model.version,
        decision,
        shadow: this.config.scorerMode === 'shadow',
      };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message.slice(0, 300) : String(error);
      logger.warn({ error: this.lastError }, 'AI scoring failed for opportunity');
      return null;
    }
  }
}
