import type { BotMode, PoolKind, ProviderName } from './types';

export const AI_FEATURE_SCHEMA_VERSION = 1;

/**
 * One pool as observed at decision time. Bigints are strings so a record can
 * be safely written to JSONL and replayed by Python.
 */
export interface AiPoolFeatures {
  poolId: string;
  kind: PoolKind;
  feeBps?: number;
  tick?: number;
  sqrtPriceX96?: string;
  liquidityRaw?: string;
  token0BalanceRaw?: string;
  token1BalanceRaw?: string;
}

/**
 * Point-in-time features for one detected opportunity.
 *
 * IMPORTANT: every field must be known BEFORE execution. Do not add derived
 * fields that use later blocks, later trades, or the eventual outcome.
 */
export interface AiFeaturesV1 {
  schemaVersion: 1;
  opportunityId: string;
  scanId: string;
  mode: BotMode;
  createdAt: number;

  // Decision-time context
  decisionBlock: string;
  quoteBlock: string;
  quoteAgeMs: number;
  quoteAgeBlocks: number;

  // Route
  routeKey: string;
  pair: string;
  provider: ProviderName;
  buy: AiPoolFeatures;
  sell: AiPoolFeatures;
  sameFeeTier: boolean;

  // Quote and plan
  loanAmountRaw: string;
  loanAmountUsd: number;
  amountOutFirstRaw: string;
  amountOutFinalRaw: string;
  grossProfitRaw: string;
  grossProfitUsd: number;
  netProfitUsd: number;
  netProfitBps: number;
  spreadBps: number;
  flashFeeBps: number;
  minProfitRaw: string;
  minProfitBps: number;
  slippageBps: number;

  // Execution quality / cost
  buyShortfallBps: number | null;
  sellShortfallBps: number | null;
  edgeOverExecutionBps: number | null;
  gasCostUsd: number;
  gasCostBps: number;
  baseFeeGwei: number | null;

  // Market regime
  wethPriceUsd: number;
  wethMomentumBps5m: number | null;
  wethVolatilityBps5m: number | null;
  spreadMeanBps: number | null;
  spreadStdDevBps: number | null;

  // Prior route outcomes only
  routeAttempts24h: number;
  routeSimOk24h: number;
  routeSimRevert24h: number;
  routeConfirmed24h: number;
  routeReverted24h: number;
  routeRevertRate24h: number;
  routeRealizedNetUsdMean: number | null;
  secondsSinceLastTrade: number | null;
  blocksSinceLastTrade: number | null;

  // Time-of-day, UTC, cyclical
  hourSin: number;
  hourCos: number;
  dowSin: number;
  dowCos: number;
}

/**
 * Outcome labels are appended separately and joined to features by
 * opportunityId. A single opportunity can have several label records
 * (persistence, simulation, execution).
 */
export type AiLabelKind = 'policy' | 'persistence' | 'simulation' | 'execution';

export interface AiLabelsV1 {
  schemaVersion: 1;
  opportunityId: string;
  mode: BotMode;
  kind: AiLabelKind;

  // Persistence check: re-quote at a later scan, same loan size
  persistenceHorizonBlocks?: number;
  nextNetProfitUsd?: number;
  persisted?: boolean;
  profitDecayBps?: number;

  // Simulation
  simulation?: 'ok' | 'revert' | 'skipped';
  simulationReason?: string;

  // Live execution
  execution?: 'confirmed' | 'reverted' | 'not_landed' | 'skipped';
  realizedGrossProfitUsd?: number;
  realizedGasUsd?: number;
  realizedNetUsd?: number;
  includedBlock?: string;

  // Sampling and policy context
  selectedByPolicy: boolean;
  shadow: boolean;
  decision?: 'take' | 'skip';
  reason?: string;
  modelVersion?: string;
  modelProbability?: number;
  modelExpectedNetUsd?: number;

  error?: string;
  labelTs: number;
}
