import { randomUUID } from 'node:crypto';
import type { Opportunity, ProviderName, TokenInfo } from '@fla/shared';
import { BPS, ceilDiv } from './amm';
import type { PairConfig, PoolState, QuoteEvaluation, QuoteV3Fn } from './types';
import { candidateLoanSizes } from './v3';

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
  blockNumber: bigint;
  /** Number of candidates returned for AI scoring; execution still picks one. */
  maxCandidates?: number;
  quoteFn: QuoteV3Fn;
  debug?: (message: string, meta?: Record<string, unknown>) => void;
}

interface Candidate extends QuoteEvaluation {
  buyPool: PoolState;
  sellPool: PoolState;
}

function spreadBps(amountIn: bigint, amountOut: bigint): number {
  if (amountIn <= 0n) return 0;
  return (Number(amountOut) / Number(amountIn) - 1) * 10_000;
}

function premiumBps(provider: ProviderName): bigint {
  return provider === 'aave' ? 5n : 0n;
}

async function evaluateDirection(
  input: DetectInput,
  buyPool: PoolState,
  sellPool: PoolState,
  amountIn: bigint,
): Promise<QuoteEvaluation | null> {
  if (amountIn <= 0n) return null;

  try {
    const amountOutFirst = await input.quoteFn(
      buyPool,
      input.base.address,
      input.quote.address,
      amountIn,
      input.blockNumber,
    );
    if (amountOutFirst <= 0n) return null;

    const amountOutFinal = await input.quoteFn(
      sellPool,
      input.quote.address,
      input.base.address,
      amountOutFirst,
      input.blockNumber,
    );
    if (amountOutFinal <= 0n) return null;

    const flashFee = ceilDiv(amountIn * premiumBps(input.preferredProvider), BPS);
    const owed = amountIn + flashFee;
    const netProfit = amountOutFinal - owed;
    const netProfitUsd =
      (Number(netProfit) / 10 ** input.base.decimals) * input.basePriceUsd;

    return {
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
    provider: input.preferredProvider,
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
        fee: candidate.buyPool.fee,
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
        fee: candidate.sellPool.fee,
      },
    ],
  };
}

/**
 * Two-pool, two-swap detector. Candidate sizes are quoted in parallel, then the
 * best size is refined with four nearby sizes. A production deployment should
 * move this to local tick math + an in-process EVM to avoid RPC quoting.
 */
export async function detectOpportunities(input: DetectInput): Promise<Opportunity[]> {
  const pools = input.pools
    .filter((pool) => pool.kind === 'univ3' && (pool.liquidity ?? 0n) > 0n)
    .sort((a, b) => {
      const left = a.liquidity ?? 0n;
      const right = b.liquidity ?? 0n;
      return left < right ? 1 : left > right ? -1 : 0;
    })
    .slice(0, 4);

  if (pools.length < 2 || input.basePriceUsd <= 0) return [];

  const sizes = candidateLoanSizes(
    input.maxLoanUsd,
    input.basePriceUsd,
    input.base.decimals,
  );
  if (sizes.length === 0) return [];

  const candidates: Candidate[] = [];

  for (const buyPool of pools) {
    for (const sellPool of pools) {
      if (buyPool.id === sellPool.id) continue;

      const evaluations = await Promise.all(
        sizes.map((size) => evaluateDirection(input, buyPool, sellPool, size)),
      );
      let best: QuoteEvaluation | null = null;
      for (const evaluation of evaluations) {
        if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
          best = evaluation;
        }
      }
      if (!best) continue;

      // Refine around the best ladder point. The profit curve is unimodal for
      // a two-pool constant-product arb; this is a cheap approximation for V3.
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
          evaluateDirection(input, buyPool, sellPool, size),
        ),
      );
      for (const evaluation of refined) {
        if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
          best = evaluation;
        }
      }

      if (!best) continue;
      if (best.netProfitUsd <= input.minProfitUsd + input.gasCostUsd) continue;

      candidates.push({ ...best, buyPool, sellPool });
    }
  }

  const maxCandidates = Math.min(25, Math.max(1, Math.trunc(input.maxCandidates ?? 2)));
  return candidates
    .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
    .slice(0, maxCandidates)
    .map((candidate) => toOpportunity(input, candidate));
}
