import { randomUUID } from 'node:crypto';
import { PROVIDER_FEE_BPS, type Opportunity, type ProviderName, type TokenInfo } from '@fla/shared';
import { selectFlashProvider, type ProviderLiquidity } from '../chain/liquidity';
import { BPS, ceilDiv, priceFromSqrtPriceX96 } from './amm';
import type { PairConfig, PoolState, QuoteEvaluation, QuoteV3Fn } from './types';
import { candidateLoanSizes, isConcentratedPool, isPoolActive } from './v3';

export interface BestSpreadObservation {
  buyPoolId: string;
  sellPoolId: string;
  buyVenue: string;
  sellVenue: string;
  provider: ProviderName;
  spreadBps: number;
  grossProfitUsd: number;
  flashFeeUsd: number;
  netProfitUsd: number;
  loanAmountUsd: number;
}

export interface DetectInput {
  pair: PairConfig;
  base: TokenInfo;
  quote: TokenInfo;
  pools: PoolState[];
  basePriceUsd: number;
  maxLoanUsd: number;
  minProfitUsd: number;
  gasCostUsd: number;
  preferredProvider: ProviderName;
  /** Optional on-chain available liquidity per flash-loan provider for `base`. */
  providerLiquidity?: ProviderLiquidity;
  blockNumber: bigint;
  /** Number of candidates returned for AI scoring; execution still picks one. */
  maxCandidates?: number;
  quoteFn: QuoteV3Fn;
  onBestSpread?: (best: BestSpreadObservation) => void;
  onObservedRoutes?: (routes: BestSpreadObservation[]) => void;
  debug?: (message: string, meta?: Record<string, unknown>) => void;
}

interface SizedEvaluation extends QuoteEvaluation {
  provider: ProviderName;
}

interface Candidate extends SizedEvaluation {
  buyPool: PoolState;
  sellPool: PoolState;
}

function spreadBps(amountIn: bigint, amountOut: bigint): number {
  if (amountIn <= 0n) return 0;
  return (Number(amountOut) / Number(amountIn) - 1) * 10_000;
}

function memoizeQuoteFn(quoteFn: QuoteV3Fn): QuoteV3Fn {
  const cache = new Map<string, Promise<bigint>>();
  return (pool, tokenIn, tokenOut, amountIn, blockNumber) => {
    const key = `${pool.id}|${tokenIn.toLowerCase()}|${tokenOut.toLowerCase()}|${amountIn.toString()}`;
    const existing = cache.get(key);
    if (existing) return existing;
    const promise = quoteFn(pool, tokenIn, tokenOut, amountIn, blockNumber);
    cache.set(key, promise);
    return promise;
  };
}

async function evaluateDirection(
  input: DetectInput,
  quoteFn: QuoteV3Fn,
  buyPool: PoolState,
  sellPool: PoolState,
  amountIn: bigint,
): Promise<SizedEvaluation | null> {
  if (amountIn <= 0n) return null;

  const provider = selectFlashProvider(
    amountIn,
    input.preferredProvider,
    input.providerLiquidity,
  );
  if (!provider) return null;

  try {
    const amountOutFirst = await quoteFn(
      buyPool,
      input.base.address,
      input.quote.address,
      amountIn,
      input.blockNumber,
    );
    if (amountOutFirst <= 0n) return null;

    const amountOutFinal = await quoteFn(
      sellPool,
      input.quote.address,
      input.base.address,
      amountOutFirst,
      input.blockNumber,
    );
    if (amountOutFinal <= 0n) return null;

    const flashFee = ceilDiv(
      amountIn * BigInt(PROVIDER_FEE_BPS[provider]),
      BPS,
    );
    const owed = amountIn + flashFee;
    const netProfit = amountOutFinal - owed;
    const netProfitUsd =
      (Number(netProfit) / 10 ** input.base.decimals) * input.basePriceUsd;

    return {
      provider,
      amountIn,
      amountOutFirst,
      amountOutFinal,
      netProfit,
      netProfitUsd,
      spreadBps: spreadBps(amountIn, amountOutFinal),
    };
  } catch (error) {
    input.debug?.('quote failed', {
      buy: buyPool.label,
      sell: sellPool.label,
      error: error instanceof Error ? error.message.slice(0, 160) : String(error),
    });
    return null;
  }
}

function toOpportunity(input: DetectInput, candidate: Candidate): Opportunity {
  return {
    id: randomUUID(),
    createdAt: Date.now(),
    pair: input.pair.label,
    direction: `${candidate.buyPool.label} → ${candidate.sellPool.label}`,
    buyVenue: candidate.buyPool.label,
    sellVenue: candidate.sellPool.label,
    provider: candidate.provider,
    loanToken: input.base.symbol,
    loanAmount: candidate.amountIn.toString(),
    loanAmountUsd:
      (Number(candidate.amountIn) / 10 ** input.base.decimals) * input.basePriceUsd,
    expectedProfit: candidate.netProfit.toString(),
    expectedProfitUsd: candidate.netProfitUsd,
    spreadBps: candidate.spreadBps,
    gasCostUsd: input.gasCostUsd,
    status: 'detected',
    legs: [
      {
        poolId: candidate.buyPool.id,
        kind: candidate.buyPool.kind,
        venue: candidate.buyPool.label,
        tokenIn: input.base.address,
        tokenOut: input.quote.address,
        tokenInSymbol: input.base.symbol,
        tokenOutSymbol: input.quote.symbol,
        amountIn: candidate.amountIn.toString(),
        amountOut: candidate.amountOutFirst.toString(),
        ...(candidate.buyPool.fee !== undefined ? { fee: candidate.buyPool.fee } : {}),
        ...(candidate.buyPool.tickSpacing !== undefined
          ? { tickSpacing: candidate.buyPool.tickSpacing }
          : {}),
        ...(candidate.buyPool.stable !== undefined ? { stable: candidate.buyPool.stable } : {}),
        ...(candidate.buyPool.factory ? { factory: candidate.buyPool.factory } : {}),
        ...(candidate.buyPool.router ? { router: candidate.buyPool.router } : {}),
      },
      {
        poolId: candidate.sellPool.id,
        kind: candidate.sellPool.kind,
        venue: candidate.sellPool.label,
        tokenIn: input.quote.address,
        tokenOut: input.base.address,
        tokenInSymbol: input.quote.symbol,
        tokenOutSymbol: input.base.symbol,
        amountIn: candidate.amountOutFirst.toString(),
        amountOut: candidate.amountOutFinal.toString(),
        ...(candidate.sellPool.fee !== undefined ? { fee: candidate.sellPool.fee } : {}),
        ...(candidate.sellPool.tickSpacing !== undefined
          ? { tickSpacing: candidate.sellPool.tickSpacing }
          : {}),
        ...(candidate.sellPool.stable !== undefined ? { stable: candidate.sellPool.stable } : {}),
        ...(candidate.sellPool.factory ? { factory: candidate.sellPool.factory } : {}),
        ...(candidate.sellPool.router ? { router: candidate.sellPool.router } : {}),
      },
    ],
  };
}

function spotPriceForPool(pool: PoolState, base: TokenInfo, quote: TokenInfo): number {
  if (!pool.sqrtPriceX96 || pool.sqrtPriceX96 <= 0n) return 0;
  const baseIsToken0 = pool.token0.toLowerCase() === base.address.toLowerCase();
  const decimals0 = baseIsToken0 ? base.decimals : quote.decimals;
  const decimals1 = baseIsToken0 ? quote.decimals : base.decimals;
  const token1PerToken0 = priceFromSqrtPriceX96(pool.sqrtPriceX96, decimals0, decimals1);
  if (!Number.isFinite(token1PerToken0) || token1PerToken0 <= 0) return 0;
  return baseIsToken0 ? token1PerToken0 : 1 / token1PerToken0;
}

/**
 * Keep top concentrated pools by liquidity AND the pools whose current spot
 * price deviates most from the pair median so lagging 0.30%/1.00% pools are
 * never silently discarded before quoting (zero extra RPC calls).
 */
function selectConcentratedPools(
  pools: PoolState[],
  base: TokenInfo,
  quote: TokenInfo,
  topByLiquidity = 5,
  topByDivergence = 4,
): PoolState[] {
  const sortedByLiq = pools.slice().sort((a, b) => {
    const left = a.liquidity ?? 0n;
    const right = b.liquidity ?? 0n;
    return left < right ? 1 : left > right ? -1 : 0;
  });

  if (sortedByLiq.length <= topByLiquidity + topByDivergence) {
    return sortedByLiq;
  }

  const chosen = new Map<string, PoolState>();
  for (const pool of sortedByLiq.slice(0, topByLiquidity)) {
    chosen.set(pool.id, pool);
  }

  const priced = sortedByLiq
    .map((pool) => ({ pool, spot: spotPriceForPool(pool, base, quote) }))
    .filter((entry) => entry.spot > 0);

  if (priced.length > 0) {
    const spots = priced.map((entry) => entry.spot).sort((a, b) => a - b);
    const median = spots[Math.floor(spots.length / 2)]!;
    const byDivergence = priced
      .filter((entry) => !chosen.has(entry.pool.id))
      .sort(
        (a, b) =>
          Math.abs(b.spot - median) / median - Math.abs(a.spot - median) / median,
      );
    for (const entry of byDivergence.slice(0, topByDivergence)) {
      chosen.set(entry.pool.id, entry.pool);
    }
  }

  return [...chosen.values()];
}

/**
 * Two-pool, two-swap detector. Candidate sizes are quoted in parallel, then the
 * best size is refined with four nearby sizes.
 */
export async function detectOpportunities(input: DetectInput): Promise<Opportunity[]> {
  const pairPools = input.pools.filter(
    (pool) => pool.pairId === input.pair.id && isPoolActive(pool),
  );
  const v3Pools = selectConcentratedPools(
    pairPools.filter((pool) => isConcentratedPool(pool.kind)),
    input.base,
    input.quote,
  );
  const nonV3Pools = pairPools.filter((pool) => !isConcentratedPool(pool.kind));
  const pools = [...v3Pools, ...nonV3Pools];

  if (pools.length < 2 || input.basePriceUsd <= 0) return [];

  const sizes = candidateLoanSizes(
    input.maxLoanUsd,
    input.basePriceUsd,
    input.base.decimals,
  );
  if (sizes.length === 0) return [];

  const quoteFn = memoizeQuoteFn(input.quoteFn);
  const directions: Array<{ buyPool: PoolState; sellPool: PoolState }> = [];
  for (const buyPool of pools) {
    for (const sellPool of pools) {
      if (buyPool.id !== sellPool.id) directions.push({ buyPool, sellPool });
    }
  }

  const candidates: Candidate[] = [];
  const observedAll: Candidate[] = [];
  let bestObserved: Candidate | null = null;
  let cursor = 0;
  const concurrency = Math.min(4, directions.length);

  async function worker(): Promise<void> {
    while (cursor < directions.length) {
      const { buyPool, sellPool } = directions[cursor++]!;

      const evaluations = await Promise.all(
        sizes.map((size) => evaluateDirection(input, quoteFn, buyPool, sellPool, size)),
      );
      let best: SizedEvaluation | null = null;
      for (const evaluation of evaluations) {
        if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
          best = evaluation;
        }
      }
      if (!best) continue;

      // Refine around the best ladder point only when the route is profitable
      // or near break-even, avoiding wasted RPC fallback calls on deep losses.
      if (best.spreadBps > -10) {
        const refinePcts = [50n, 75n, 125n, 150n];
        const refineSizes = new Map<string, bigint>();
        for (const pct of refinePcts) {
          const size = (best.amountIn * pct) / 100n;
          if (size > 0n && size <= sizes[sizes.length - 1]!) {
            refineSizes.set(size.toString(), size);
          }
        }

        const refined = await Promise.all(
          [...refineSizes.values()].map((size) =>
            evaluateDirection(input, quoteFn, buyPool, sellPool, size),
          ),
        );
        for (const evaluation of refined) {
          if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
            best = evaluation;
          }
        }
      }

      if (!best) continue;
      const withPools: Candidate = { ...best, buyPool, sellPool };
      observedAll.push(withPools);
      if (!bestObserved || best.spreadBps > bestObserved.spreadBps) {
        bestObserved = withPools;
      }
      if (best.netProfitUsd <= input.minProfitUsd + input.gasCostUsd) continue;

      candidates.push(withPools);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const toObservation = (observed: Candidate): BestSpreadObservation => {
    const loanAmountUsd =
      (Number(observed.amountIn) / 10 ** input.base.decimals) * input.basePriceUsd;
    const flashFeeUsd =
      (loanAmountUsd * PROVIDER_FEE_BPS[observed.provider]) / 10_000;
    return {
      buyPoolId: observed.buyPool.id,
      sellPoolId: observed.sellPool.id,
      buyVenue: observed.buyPool.label,
      sellVenue: observed.sellPool.label,
      provider: observed.provider,
      spreadBps: observed.spreadBps,
      grossProfitUsd: observed.netProfitUsd + flashFeeUsd,
      flashFeeUsd,
      netProfitUsd: observed.netProfitUsd - input.gasCostUsd,
      loanAmountUsd,
    };
  };

  if (bestObserved && input.onBestSpread) {
    input.onBestSpread(toObservation(bestObserved));
  }
  if (input.onObservedRoutes && observedAll.length > 0) {
    const ranked = observedAll
      .slice()
      .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
      .slice(0, 5)
      .map(toObservation);
    input.onObservedRoutes(ranked);
  }

  const maxCandidates = Math.min(25, Math.max(1, Math.trunc(input.maxCandidates ?? 2)));
  return candidates
    .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
    .slice(0, maxCandidates)
    .map((candidate) => toOpportunity(input, candidate));
}
