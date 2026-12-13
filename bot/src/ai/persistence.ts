import type { AiFeaturesV1, AiLabelsV1, AiOpportunityScore, Opportunity } from '@fla/shared';

export interface PendingPersistence {
  features: AiFeaturesV1;
  opportunity: Opportunity;
  minProfitUsd: number;
  gasCostUsd: number;
  selectedByPolicy: boolean;
  attempts: number;
  model?: {
    version: string;
    probability: number;
    expectedNetUsd: number;
  };
}

/**
 * Re-quotes a previously detected route at the same loan size and returns its
 * new net profit in USD. Return null for an unavailable quote; an unsuccessful
 * or negative-profit quote is still a valid observation.
 */
export type PersistenceQuoteFn = (pending: PendingPersistence) => Promise<number | null>;

export function persistenceSample<T>(items: T[], count: number, seed: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (count >= items.length) return [...items];

  // Evenly spaced, rotating by scan number: this is less biased than always
  // labelling only the highest quoted-profit candidates.
  const selected: T[] = [];
  const indices = new Set<number>();
  const step = items.length / count;
  const offset = ((seed % items.length) + items.length) % items.length;

  for (let i = 0; i < count; i++) {
    const index = Math.floor(offset + i * step) % items.length;
    if (indices.has(index)) continue;
    indices.add(index);
    selected.push(items[index]!);
  }

  return selected;
}

/**
 * Tracks one-scan persistence checks for a bounded sample of candidates. A
 * label is emitted when the route is re-quoted, or after repeated failures so
 * the training pipeline can distinguish missing labels from negative labels.
 */
export class PersistenceTracker {
  private readonly pending = new Map<string, PendingPersistence>();

  constructor(
    private readonly maxAttempts = 2,
    private readonly maxPending = 100,
  ) {}

  get size(): number {
    return this.pending.size;
  }

  add(input: {
    features: AiFeaturesV1;
    opportunity: Opportunity;
    minProfitUsd: number;
    gasCostUsd: number;
    score?: AiOpportunityScore | null;
  }): void {
    if (this.pending.size >= this.maxPending) return;
    const { features, opportunity, score } = input;
    if (this.pending.has(opportunity.id)) return;

    this.pending.set(opportunity.id, {
      features,
      opportunity,
      minProfitUsd: input.minProfitUsd,
      gasCostUsd: input.gasCostUsd,
      selectedByPolicy: false,
      attempts: 0,
      ...(score
        ? {
            model: {
              version: score.modelVersion,
              probability: score.probability,
              expectedNetUsd: score.expectedNetUsd,
            },
          }
        : {}),
    });
  }

  markSelected(opportunityId: string): void {
    const pending = this.pending.get(opportunityId);
    if (pending) pending.selectedByPolicy = true;
  }

  async resolveAll(
    quote: PersistenceQuoteFn,
    currentBlock: bigint,
    now = Date.now(),
  ): Promise<AiLabelsV1[]> {
    const labels: AiLabelsV1[] = [];

    for (const [id, pending] of [...this.pending]) {
      let nextNetProfitUsd: number | null = null;
      let error: unknown;

      try {
        nextNetProfitUsd = await quote(pending);
      } catch (cause) {
        error = cause;
      }

      if (nextNetProfitUsd !== null && Number.isFinite(nextNetProfitUsd)) {
        this.pending.delete(id);
        const { features } = pending;
        const threshold = pending.minProfitUsd + pending.gasCostUsd;
        labels.push({
          schemaVersion: 1,
          opportunityId: id,
          mode: features.mode,
          kind: 'persistence',
          persistenceHorizonBlocks: Math.max(
            0,
            Number(currentBlock - BigInt(features.decisionBlock)),
          ),
          nextNetProfitUsd,
          persisted: nextNetProfitUsd >= threshold,
          profitDecayBps:
            features.loanAmountUsd > 0
              ? ((features.netProfitUsd - nextNetProfitUsd) / features.loanAmountUsd) * 10_000
              : 0,
          selectedByPolicy: pending.selectedByPolicy,
          shadow: features.mode !== 'live',
          ...(pending.model
            ? {
                modelVersion: pending.model.version,
                modelProbability: pending.model.probability,
                modelExpectedNetUsd: pending.model.expectedNetUsd,
              }
            : {}),
          labelTs: now,
        });
        continue;
      }

      pending.attempts++;
      if (pending.attempts < this.maxAttempts) continue;

      this.pending.delete(id);
      labels.push({
        schemaVersion: 1,
        opportunityId: id,
        mode: pending.features.mode,
        kind: 'persistence',
        selectedByPolicy: pending.selectedByPolicy,
        shadow: pending.features.mode !== 'live',
        error:
          error instanceof Error
            ? error.message.slice(0, 300)
            : nextNetProfitUsd === null
              ? 're-quote unavailable after maximum attempts'
              : String(error).slice(0, 300),
        labelTs: now,
      });
    }

    return labels;
  }
}
