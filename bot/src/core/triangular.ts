import { randomUUID } from 'node:crypto';
import {
  PROVIDER_FEE_BPS,
  type Opportunity,
  type ProviderName,
  type RouteBreakdownSnapshot,
  type RouteLeg,
  type TokenInfo,
} from '@fla/shared';
import { selectFlashProvider, type ProviderLiquidity } from '../chain/liquidity';
import { BPS, ceilDiv, priceFromSqrtPriceX96 } from './amm';
import type { PoolState, QuoteV3Fn } from './types';
import { candidateLoanSizes, isConcentratedPool, isPoolActive, poolHasTokens } from './v3';

export interface TriangularDetectInput {
  weth: TokenInfo;
  usdc: TokenInfo;
  intermediates: TokenInfo[];
  pools: PoolState[];
  wethPriceUsd: number;
  maxLoanUsd: number;
  minProfitUsd: number;
  gasCostUsd: number;
  preferredProvider: ProviderName;
  /** Flash-loan liquidity for WETH (used on WETH-borrowed triangles). */
  providerLiquidity?: ProviderLiquidity;
  /** Optional flash-loan liquidity for USDC (enables USDC-borrowed 3-hop triangles). */
  usdcProviderLiquidity?: ProviderLiquidity;
  blockNumber: bigint;
  maxCandidates?: number;
  quoteFn: QuoteV3Fn;
  onObservedRoutes?: (routes: RouteBreakdownSnapshot[]) => void;
}

interface HopSpec {
  pool: PoolState;
  tokenIn: TokenInfo;
  tokenOut: TokenInfo;
}

interface TriEvaluation {
  provider: ProviderName;
  amountIn: bigint;
  out1: bigint;
  out2: bigint;
  out3: bigint;
  netProfit: bigint;
  netProfitUsd: number;
  spreadBps: number;
}

interface TriCandidate extends TriEvaluation {
  pairLabel: string;
  loanToken: TokenInfo;
  loanPriceUsd: number;
  hops: [HopSpec, HopSpec, HopSpec];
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

function edgeSpotPrice(pool: PoolState, tokenA: TokenInfo, tokenB: TokenInfo): number {
  if (!pool.sqrtPriceX96 || pool.sqrtPriceX96 <= 0n) return 0;
  const aIsToken0 = pool.token0.toLowerCase() === tokenA.address.toLowerCase();
  const decimals0 = aIsToken0 ? tokenA.decimals : tokenB.decimals;
  const decimals1 = aIsToken0 ? tokenB.decimals : tokenA.decimals;
  const p = priceFromSqrtPriceX96(pool.sqrtPriceX96, decimals0, decimals1);
  if (!Number.isFinite(p) || p <= 0) return 0;
  return aIsToken0 ? p : 1 / p;
}

function selectEdgePools(pools: PoolState[], tokenA: TokenInfo, tokenB: TokenInfo): PoolState[] {
  const matching = pools.filter(
    (pool) => isPoolActive(pool) && poolHasTokens(pool, tokenA.address, tokenB.address),
  );
  const sortedV3 = matching
    .filter((pool) => isConcentratedPool(pool.kind))
    .sort((a, b) => {
      const left = a.liquidity ?? 0n;
      const right = b.liquidity ?? 0n;
      return left < right ? 1 : left > right ? -1 : 0;
    });

  const chosenV3 = new Map<string, PoolState>();
  for (const pool of sortedV3.slice(0, 3)) {
    chosenV3.set(pool.id, pool);
  }
  if (sortedV3.length > 3) {
    const priced = sortedV3
      .map((pool) => ({ pool, spot: edgeSpotPrice(pool, tokenA, tokenB) }))
      .filter((entry) => entry.spot > 0);
    if (priced.length > 0) {
      const spots = priced.map((e) => e.spot).sort((a, b) => a - b);
      const median = spots[Math.floor(spots.length / 2)]!;
      const outliers = priced
        .filter((e) => !chosenV3.has(e.pool.id))
        .sort(
          (a, b) =>
            Math.abs(b.spot - median) / median - Math.abs(a.spot - median) / median,
        );
      for (const entry of outliers.slice(0, 1)) {
        chosenV3.set(entry.pool.id, entry.pool);
      }
    }
  }

  const nonV3 = matching.filter((pool) => !isConcentratedPool(pool.kind)).slice(0, 2);
  return [...chosenV3.values(), ...nonV3];
}

async function evaluateTriangle(
  input: TriangularDetectInput,
  quoteFn: QuoteV3Fn,
  hops: [HopSpec, HopSpec, HopSpec],
  amountIn: bigint,
  loanToken: TokenInfo,
  loanPriceUsd: number,
  liquidity?: ProviderLiquidity,
): Promise<TriEvaluation | null> {
  if (amountIn <= 0n) return null;

  const provider = selectFlashProvider(
    amountIn,
    input.preferredProvider,
    liquidity,
  );
  if (!provider) return null;

  try {
    const out1 = await quoteFn(
      hops[0].pool,
      hops[0].tokenIn.address,
      hops[0].tokenOut.address,
      amountIn,
      input.blockNumber,
    );
    if (out1 <= 0n) return null;

    const out2 = await quoteFn(
      hops[1].pool,
      hops[1].tokenIn.address,
      hops[1].tokenOut.address,
      out1,
      input.blockNumber,
    );
    if (out2 <= 0n) return null;

    const out3 = await quoteFn(
      hops[2].pool,
      hops[2].tokenIn.address,
      hops[2].tokenOut.address,
      out2,
      input.blockNumber,
    );
    if (out3 <= 0n) return null;

    const flashFee = ceilDiv(amountIn * BigInt(PROVIDER_FEE_BPS[provider]), BPS);
    const owed = amountIn + flashFee;
    const netProfit = out3 - owed;
    const netProfitUsd = (Number(netProfit) / 10 ** loanToken.decimals) * loanPriceUsd;
    const spreadBps = (Number(out3) / Number(amountIn) - 1) * 10_000;

    return {
      provider,
      amountIn,
      out1,
      out2,
      out3,
      netProfit,
      netProfitUsd,
      spreadBps,
    };
  } catch {
    return null;
  }
}

function toLeg(hop: HopSpec, amountIn: bigint, amountOut: bigint): RouteLeg {
  return {
    poolId: hop.pool.id,
    kind: hop.pool.kind,
    venue: hop.pool.label,
    tokenIn: hop.tokenIn.address,
    tokenOut: hop.tokenOut.address,
    tokenInSymbol: hop.tokenIn.symbol,
    tokenOutSymbol: hop.tokenOut.symbol,
    amountIn: amountIn.toString(),
    amountOut: amountOut.toString(),
    ...(hop.pool.fee !== undefined ? { fee: hop.pool.fee } : {}),
    ...(hop.pool.tickSpacing !== undefined ? { tickSpacing: hop.pool.tickSpacing } : {}),
    ...(hop.pool.stable !== undefined ? { stable: hop.pool.stable } : {}),
    ...(hop.pool.factory ? { factory: hop.pool.factory } : {}),
    ...(hop.pool.router ? { router: hop.pool.router } : {}),
  };
}

function toOpportunity(input: TriangularDetectInput, candidate: TriCandidate): Opportunity {
  const [h0, h1, h2] = candidate.hops;
  return {
    id: randomUUID(),
    createdAt: Date.now(),
    pair: candidate.pairLabel,
    direction: `${h0.pool.label} → ${h1.pool.label} → ${h2.pool.label}`,
    buyVenue: h0.pool.label,
    sellVenue: h2.pool.label,
    provider: candidate.provider,
    loanToken: candidate.loanToken.symbol,
    loanAmount: candidate.amountIn.toString(),
    loanAmountUsd:
      (Number(candidate.amountIn) / 10 ** candidate.loanToken.decimals) * candidate.loanPriceUsd,
    expectedProfit: candidate.netProfit.toString(),
    expectedProfitUsd: candidate.netProfitUsd,
    spreadBps: candidate.spreadBps,
    gasCostUsd: input.gasCostUsd,
    status: 'detected',
    legs: [
      toLeg(h0, candidate.amountIn, candidate.out1),
      toLeg(h1, candidate.out1, candidate.out2),
      toLeg(h2, candidate.out2, candidate.out3),
    ],
  };
}

/**
 * 3-hop triangular arbitrage detector: scans both WETH-borrowed cycles
 * (`WETH → mid → USDC → WETH`, `WETH → USDC → mid → WETH`) and USDC-borrowed
 * cycles (`USDC → mid → WETH → USDC`, `USDC → WETH → mid → USDC`) across all
 * discovered DEX venues.
 */
export async function detectTriangularOpportunities(
  input: TriangularDetectInput,
): Promise<Opportunity[]> {
  if (input.wethPriceUsd <= 0 || input.intermediates.length === 0) return [];

  const wethUsdcPools = selectEdgePools(input.pools, input.weth, input.usdc);
  if (wethUsdcPools.length === 0) return [];

  const wethSizes = candidateLoanSizes(
    input.maxLoanUsd,
    input.wethPriceUsd,
    input.weth.decimals,
  );
  const usdcSizes = candidateLoanSizes(input.maxLoanUsd, 1, input.usdc.decimals);
  if (wethSizes.length === 0 && usdcSizes.length === 0) return [];

  const quoteFn = memoizeQuoteFn(input.quoteFn);
  interface TriRouteSpec {
    pairLabel: string;
    loanToken: TokenInfo;
    loanPriceUsd: number;
    sizes: bigint[];
    liquidity?: ProviderLiquidity;
    hops: [HopSpec, HopSpec, HopSpec];
  }
  const routes: TriRouteSpec[] = [];

  for (const mid of input.intermediates) {
    if (
      mid.address.toLowerCase() === input.weth.address.toLowerCase() ||
      mid.address.toLowerCase() === input.usdc.address.toLowerCase()
    ) {
      continue;
    }

    const midWethPools = selectEdgePools(input.pools, mid, input.weth);
    const midUsdcPools = selectEdgePools(input.pools, mid, input.usdc);
    if (midWethPools.length === 0 || midUsdcPools.length === 0) continue;

    const wethPairLabel = `${input.weth.symbol}↔${mid.symbol}↔${input.usdc.symbol}`;
    const usdcPairLabel = `${input.usdc.symbol}↔${mid.symbol}↔${input.weth.symbol}`;

    for (const mw of midWethPools) {
      for (const mu of midUsdcPools) {
        for (const wu of wethUsdcPools) {
          if (wethSizes.length > 0) {
            // Clockwise: WETH -> mid -> USDC -> WETH
            routes.push({
              pairLabel: wethPairLabel,
              loanToken: input.weth,
              loanPriceUsd: input.wethPriceUsd,
              sizes: wethSizes,
              ...(input.providerLiquidity ? { liquidity: input.providerLiquidity } : {}),
              hops: [
                { pool: mw, tokenIn: input.weth, tokenOut: mid },
                { pool: mu, tokenIn: mid, tokenOut: input.usdc },
                { pool: wu, tokenIn: input.usdc, tokenOut: input.weth },
              ],
            });
            // Counter-clockwise: WETH -> USDC -> mid -> WETH
            routes.push({
              pairLabel: wethPairLabel,
              loanToken: input.weth,
              loanPriceUsd: input.wethPriceUsd,
              sizes: wethSizes,
              ...(input.providerLiquidity ? { liquidity: input.providerLiquidity } : {}),
              hops: [
                { pool: wu, tokenIn: input.weth, tokenOut: input.usdc },
                { pool: mu, tokenIn: input.usdc, tokenOut: mid },
                { pool: mw, tokenIn: mid, tokenOut: input.weth },
              ],
            });
          }

          if (usdcSizes.length > 0 && input.usdcProviderLiquidity !== undefined) {
            // Clockwise USDC-borrowed: USDC -> mid -> WETH -> USDC
            routes.push({
              pairLabel: usdcPairLabel,
              loanToken: input.usdc,
              loanPriceUsd: 1,
              sizes: usdcSizes,
              liquidity: input.usdcProviderLiquidity,
              hops: [
                { pool: mu, tokenIn: input.usdc, tokenOut: mid },
                { pool: mw, tokenIn: mid, tokenOut: input.weth },
                { pool: wu, tokenIn: input.weth, tokenOut: input.usdc },
              ],
            });
            // Counter-clockwise USDC-borrowed: USDC -> WETH -> mid -> USDC
            routes.push({
              pairLabel: usdcPairLabel,
              loanToken: input.usdc,
              loanPriceUsd: 1,
              sizes: usdcSizes,
              liquidity: input.usdcProviderLiquidity,
              hops: [
                { pool: wu, tokenIn: input.usdc, tokenOut: input.weth },
                { pool: mw, tokenIn: input.weth, tokenOut: mid },
                { pool: mu, tokenIn: mid, tokenOut: input.usdc },
              ],
            });
          }
        }
      }
    }
  }

  if (routes.length === 0) return [];

  const candidates: TriCandidate[] = [];
  const observedAll: TriCandidate[] = [];
  let cursor = 0;
  const concurrency = Math.min(4, routes.length);

  async function worker(): Promise<void> {
    while (cursor < routes.length) {
      const route = routes[cursor++]!;
      const evaluations = await Promise.all(
        route.sizes.map((size) =>
          evaluateTriangle(
            input,
            quoteFn,
            route.hops,
            size,
            route.loanToken,
            route.loanPriceUsd,
            route.liquidity,
          ),
        ),
      );
      let best: TriEvaluation | null = null;
      for (const evaluation of evaluations) {
        if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
          best = evaluation;
        }
      }
      if (!best) continue;

      if (best.spreadBps > -10) {
        const refinePcts = [50n, 75n, 125n, 150n];
        const refineSizes = new Map<string, bigint>();
        const maxSize = route.sizes[route.sizes.length - 1]!;
        for (const pct of refinePcts) {
          const size = (best.amountIn * pct) / 100n;
          if (size > 0n && size <= maxSize) {
            refineSizes.set(size.toString(), size);
          }
        }
        const refined = await Promise.all(
          [...refineSizes.values()].map((size) =>
            evaluateTriangle(
              input,
              quoteFn,
              route.hops,
              size,
              route.loanToken,
              route.loanPriceUsd,
              route.liquidity,
            ),
          ),
        );
        for (const evaluation of refined) {
          if (evaluation && (!best || evaluation.netProfitUsd > best.netProfitUsd)) {
            best = evaluation;
          }
        }
      }

      if (!best) continue;
      const withRoute: TriCandidate = {
        ...best,
        pairLabel: route.pairLabel,
        loanToken: route.loanToken,
        loanPriceUsd: route.loanPriceUsd,
        hops: route.hops,
      };
      observedAll.push(withRoute);

      // 3-hop uses slightly more gas (~1.5x); require clearing minProfitUsd + gasCostUsd.
      if (best.netProfitUsd <= input.minProfitUsd + input.gasCostUsd) continue;
      candidates.push(withRoute);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (input.onObservedRoutes && observedAll.length > 0) {
    const ranked: RouteBreakdownSnapshot[] = observedAll
      .slice()
      .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
      .slice(0, 5)
      .map((candidate) => {
        const loanAmountUsd =
          (Number(candidate.amountIn) / 10 ** candidate.loanToken.decimals) * candidate.loanPriceUsd;
        const flashFeeUsd =
          (loanAmountUsd * PROVIDER_FEE_BPS[candidate.provider]) / 10_000;
        const [h0, h1, h2] = candidate.hops;
        return {
          pair: candidate.pairLabel,
          buyPoolId: h0.pool.id,
          sellPoolId: h2.pool.id,
          buyVenue: h0.pool.label,
          sellVenue: h2.pool.label,
          routeLabel: `${h0.pool.label} → ${h1.pool.label} → ${h2.pool.label}`,
          hops: 3,
          provider: candidate.provider,
          loanAmountUsd,
          spreadBps: candidate.spreadBps,
          grossProfitUsd: candidate.netProfitUsd + flashFeeUsd,
          flashFeeUsd,
          gasCostUsd: input.gasCostUsd,
          netProfitUsd: candidate.netProfitUsd - input.gasCostUsd,
        };
      });
    input.onObservedRoutes(ranked);
  }

  const maxCandidates = Math.min(25, Math.max(1, Math.trunc(input.maxCandidates ?? 3)));
  return candidates
    .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
    .slice(0, maxCandidates)
    .map((candidate) => toOpportunity(input, candidate));
}
