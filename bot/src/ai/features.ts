import {
  AI_FEATURE_SCHEMA_VERSION,
  PROVIDER_FEE_BPS,
  type Address,
  type AiFeaturesV1,
  type AiPoolFeatures,
  type ArbParams,
  type BotMode,
  type Opportunity,
  type TokenInfo,
} from '@fla/shared';
import type { PoolState } from '../core/types';
import type { AiHistory } from './history';

export interface FeatureInput {
  opportunity: Opportunity;
  pools: PoolState[];
  baseToken: TokenInfo;
  basePriceUsd: number;
  /** Optional market-regime reference (usually WETH). Defaults to basePriceUsd. */
  referencePriceUsd?: number;
  mode: BotMode;
  scanId: string;
  gasCostUsd: number;
  slippageBps: number;
  quoteStartedAt: number;
  decisionBlock: bigint;
  quoteBlock: bigint;
  baseFeeGwei: number | null;
  plan: ArbParams | null;
  now: number;
  history: AiHistory;
}

function poolById(pools: PoolState[], id: string): PoolState | undefined {
  return pools.find((pool) => pool.id.toLowerCase() === id.toLowerCase());
}

function feeBps(pool: PoolState | undefined, legFee: number | undefined): number | undefined {
  const ppm = pool?.fee ?? legFee;
  return ppm === undefined ? undefined : ppm / 100;
}

function poolFeatures(
  pool: PoolState | undefined,
  leg: Opportunity['legs'][number],
): AiPoolFeatures {
  const fee = feeBps(pool, leg.fee);
  return {
    poolId: leg.poolId,
    kind: pool?.kind ?? leg.kind,
    ...(fee !== undefined ? { feeBps: fee } : {}),
    ...(pool?.tick !== undefined ? { tick: pool.tick } : {}),
    ...(pool?.sqrtPriceX96 !== undefined
      ? { sqrtPriceX96: pool.sqrtPriceX96.toString() }
      : {}),
    ...(pool?.liquidity !== undefined ? { liquidityRaw: pool.liquidity.toString() } : {}),
    ...(pool?.reserve0 !== undefined ? { token0BalanceRaw: pool.reserve0.toString() } : {}),
    ...(pool?.reserve1 !== undefined ? { token1BalanceRaw: pool.reserve1.toString() } : {}),
  };
}

/**
 * Shortfall between the pool's instantaneous price (after fee) and the amount
 * actually quoted. Positive means the quote is worse than spot, which is the
 * normal case because the quote includes price impact and tick crossing.
 */
function quoteShortfallBps(
  pool: PoolState | undefined,
  tokenIn: Address,
  amountIn: bigint,
  amountOut: bigint,
): number | null {
  if (!pool || amountIn <= 0n || amountOut <= 0n) return null;

  let spotRaw: number;
  if (pool.sqrtPriceX96) {
    const sqrt = Number(pool.sqrtPriceX96) / 2 ** 96;
    const price = sqrt * sqrt;
    if (!Number.isFinite(price) || price <= 0) return null;

    const amountInNumber = Number(amountIn);
    spotRaw =
      tokenIn.toLowerCase() === pool.token0.toLowerCase()
        ? amountInNumber * price
        : amountInNumber / price;
  } else if (
    !pool.stable &&
    pool.reserve0 !== undefined &&
    pool.reserve1 !== undefined &&
    pool.reserve0 > 0n &&
    pool.reserve1 > 0n
  ) {
    const isToken0 = tokenIn.toLowerCase() === pool.token0.toLowerCase();
    const reserveIn = Number(isToken0 ? pool.reserve0 : pool.reserve1);
    const reserveOut = Number(isToken0 ? pool.reserve1 : pool.reserve0);
    if (!Number.isFinite(reserveIn) || !Number.isFinite(reserveOut) || reserveIn <= 0) {
      return null;
    }
    spotRaw = (Number(amountIn) * reserveOut) / reserveIn;
  } else {
    return null;
  }

  const feePpm = pool.fee ?? 0;
  const spotAfterFee = spotRaw * (1 - feePpm / 1_000_000);
  if (!Number.isFinite(spotAfterFee) || spotAfterFee <= 0) return null;

  const bps = ((spotAfterFee - Number(amountOut)) / spotAfterFee) * 10_000;
  if (!Number.isFinite(bps) || Math.abs(bps) > 100_000) return null;
  return bps;
}

function cyclical(value: number, period: number): [number, number] {
  const radians = (value / period) * 2 * Math.PI;
  return [Math.sin(radians), Math.cos(radians)];
}

export function buildAiFeatures(input: FeatureInput): AiFeaturesV1 {
  const { opportunity, baseToken } = input;
  const buyLeg = opportunity.legs[0]!;
  const sellLeg = opportunity.legs[opportunity.legs.length - 1]!;
  const buyPool = poolById(input.pools, buyLeg.poolId);
  const sellPool = poolById(input.pools, sellLeg.poolId);
  const buy = poolFeatures(buyPool, buyLeg);
  const sell = poolFeatures(sellPool, sellLeg);

  const routeKey = opportunity.legs.map((leg) => leg.poolId).join('|');
  const loanAmountRaw = BigInt(opportunity.loanAmount);
  const loanAmountUsd = opportunity.loanAmountUsd;
  const flashFeeBps = PROVIDER_FEE_BPS[opportunity.provider];
  const flashFeeRaw =
    (loanAmountRaw * BigInt(flashFeeBps) + 9_999n) / 10_000n;
  const grossProfitRaw = BigInt(opportunity.expectedProfit) + flashFeeRaw;
  const flashFeeUsd = (loanAmountUsd * flashFeeBps) / 10_000;
  const grossProfitUsd = opportunity.expectedProfitUsd + flashFeeUsd;
  const netProfitUsd = opportunity.expectedProfitUsd;
  const netProfitBps = loanAmountUsd > 0 ? (netProfitUsd / loanAmountUsd) * 10_000 : 0;
  const gasCostBps = loanAmountUsd > 0 ? (input.gasCostUsd / loanAmountUsd) * 10_000 : 0;

  const minProfitRaw = input.plan?.minProfit ?? 0n;
  const minProfitUsd =
    (Number(minProfitRaw) / 10 ** baseToken.decimals) * input.basePriceUsd;
  const minProfitBps = loanAmountUsd > 0 ? (minProfitUsd / loanAmountUsd) * 10_000 : 0;

  const buyShortfallBps = quoteShortfallBps(
    buyPool,
    buyLeg.tokenIn,
    BigInt(buyLeg.amountIn),
    BigInt(buyLeg.amountOut),
  );
  const sellShortfallBps = quoteShortfallBps(
    sellPool,
    sellLeg.tokenIn,
    BigInt(sellLeg.amountIn),
    BigInt(sellLeg.amountOut),
  );
  const edgeOverExecutionBps =
    buyShortfallBps === null || sellShortfallBps === null
      ? null
      : opportunity.spreadBps - buyShortfallBps - sellShortfallBps;

  const spreadStats = input.history.spreadStats(routeKey, input.now);
  const priceStats = input.history.priceStats(input.now);
  const routeStats = input.history.routeStats(routeKey, input.now);
  const [hourSin, hourCos] = cyclical(
    new Date(input.now).getUTCHours() + new Date(input.now).getUTCMinutes() / 60,
    24,
  );
  const [dowSin, dowCos] = cyclical(new Date(input.now).getUTCDay(), 7);
  const secondsSinceLastTrade =
    routeStats.lastAttemptAt === null
      ? null
      : Math.max(0, (input.now - routeStats.lastAttemptAt) / 1_000);
  const blocksSinceLastTrade =
    routeStats.lastAttemptBlock === null || input.decisionBlock < routeStats.lastAttemptBlock
      ? null
      : Number(input.decisionBlock - routeStats.lastAttemptBlock);

  return {
    schemaVersion: AI_FEATURE_SCHEMA_VERSION,
    opportunityId: opportunity.id,
    scanId: input.scanId,
    mode: input.mode,
    createdAt: input.now,

    decisionBlock: input.decisionBlock.toString(),
    quoteBlock: input.quoteBlock.toString(),
    quoteAgeMs: Math.max(0, input.now - input.quoteStartedAt),
    quoteAgeBlocks: Math.max(0, Number(input.decisionBlock - input.quoteBlock)),

    routeKey,
    pair: opportunity.pair,
    provider: opportunity.provider,
    buy,
    sell,
    sameFeeTier:
      buy.feeBps !== undefined && sell.feeBps !== undefined && buy.feeBps === sell.feeBps,

    loanAmountRaw: opportunity.loanAmount,
    loanAmountUsd,
    amountOutFirstRaw: buyLeg.amountOut,
    amountOutFinalRaw: sellLeg.amountOut,
    grossProfitRaw: grossProfitRaw.toString(),
    grossProfitUsd,
    netProfitUsd,
    netProfitBps,
    spreadBps: opportunity.spreadBps,
    flashFeeBps,
    minProfitRaw: minProfitRaw.toString(),
    minProfitBps,
    slippageBps: input.slippageBps,

    buyShortfallBps,
    sellShortfallBps,
    edgeOverExecutionBps,
    gasCostUsd: input.gasCostUsd,
    gasCostBps,
    baseFeeGwei: input.baseFeeGwei,

    wethPriceUsd: input.referencePriceUsd ?? input.basePriceUsd,
    wethMomentumBps5m: priceStats?.momentumBps ?? null,
    wethVolatilityBps5m: priceStats?.volatilityBps ?? null,
    spreadMeanBps: spreadStats?.meanBps ?? null,
    spreadStdDevBps: spreadStats?.stdDevBps ?? null,

    routeAttempts24h: routeStats.attempts24h,
    routeSimOk24h: routeStats.simOk24h,
    routeSimRevert24h: routeStats.simRevert24h,
    routeConfirmed24h: routeStats.confirmed24h,
    routeReverted24h: routeStats.reverted24h,
    routeRevertRate24h: routeStats.revertRate24h,
    routeRealizedNetUsdMean: routeStats.realizedNetUsdMean,
    secondsSinceLastTrade,
    blocksSinceLastTrade,

    hourSin,
    hourCos,
    dowSin,
    dowCos,
  };
}

/**
 * Flatten the feature object into the numeric names used by the model JSON.
 * The Python trainer mirrors this list; keep them in sync.
 */
export function numericFeatureValues(
  features: AiFeaturesV1,
): Record<string, number | null> {
  const buyLiquidity = features.buy.liquidityRaw
    ? Math.log1p(Number(features.buy.liquidityRaw))
    : null;
  const sellLiquidity = features.sell.liquidityRaw
    ? Math.log1p(Number(features.sell.liquidityRaw))
    : null;

  return {
    netProfitBps: features.netProfitBps,
    spreadBps: features.spreadBps,
    minProfitBps: features.minProfitBps,
    gasCostBps: features.gasCostBps,
    loanAmountUsd: features.loanAmountUsd,
    quoteAgeMs: features.quoteAgeMs,
    quoteAgeBlocks: features.quoteAgeBlocks,
    baseFeeGwei: features.baseFeeGwei,
    buyShortfallBps: features.buyShortfallBps,
    sellShortfallBps: features.sellShortfallBps,
    edgeOverExecutionBps: features.edgeOverExecutionBps,
    buyLiquidityLog: buyLiquidity,
    sellLiquidityLog: sellLiquidity,
    buyTick: features.buy.tick ?? null,
    sellTick: features.sell.tick ?? null,
    wethMomentumBps5m: features.wethMomentumBps5m,
    wethVolatilityBps5m: features.wethVolatilityBps5m,
    spreadMeanBps: features.spreadMeanBps,
    spreadStdDevBps: features.spreadStdDevBps,
    routeAttempts24h: features.routeAttempts24h,
    routeRevertRate24h: features.routeRevertRate24h,
    routeRealizedNetUsdMean: features.routeRealizedNetUsdMean,
    secondsSinceLastTrade: features.secondsSinceLastTrade,
    blocksSinceLastTrade: features.blocksSinceLastTrade,
    hourSin: features.hourSin,
    hourCos: features.hourCos,
    dowSin: features.dowSin,
    dowCos: features.dowCos,
  };
}

export function categoricalFeatureValues(features: AiFeaturesV1): Record<string, string> {
  return {
    pair: features.pair,
    provider: features.provider,
    buyFeeBps: features.buy.feeBps !== undefined ? String(features.buy.feeBps) : 'unknown',
    sellFeeBps:
      features.sell.feeBps !== undefined ? String(features.sell.feeBps) : 'unknown',
    sameFeeTier: String(features.sameFeeTier),
  };
}
