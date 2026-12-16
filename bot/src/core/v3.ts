import type { Address } from 'viem';
import {
  BASE_ADDRESSES,
  ZERO_ADDRESS,
  aerodromePoolAbi,
  parseUnits,
  slipstreamQuoterAbi,
  uniswapV3QuoterV2Abi,
  type PoolKind,
} from '@fla/shared';
import type { BotPublicClient } from '../chain/client';
import { getAmountOutAerodromeVolatile, getAmountOutV2 } from './amm';
import type { PoolState, QuoteV3Fn } from './types';
import { quoteV3Local } from './v3math';

export function isConcentratedPool(kind: PoolKind): boolean {
  return kind === 'univ3' || kind === 'slipstream' || kind === 'pancakev3';
}

export function isPoolActive(pool: PoolState): boolean {
  if (isConcentratedPool(pool.kind)) return (pool.liquidity ?? 0n) > 0n;
  return (pool.reserve0 ?? 0n) > 0n && (pool.reserve1 ?? 0n) > 0n;
}

function reservesForDirection(
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
): [bigint, bigint] | null {
  const { reserve0, reserve1 } = pool;
  if (reserve0 === undefined || reserve1 === undefined || reserve0 <= 0n || reserve1 <= 0n) {
    return null;
  }
  const inLower = tokenIn.toLowerCase();
  const outLower = tokenOut.toLowerCase();
  const t0 = pool.token0.toLowerCase();
  const t1 = pool.token1.toLowerCase();

  if (inLower === t0 && outLower === t1) return [reserve0, reserve1];
  if (inLower === t1 && outLower === t0) return [reserve1, reserve0];
  return null;
}

/**
 * Pure local quote for any supported pool kind when sufficient state is loaded.
 * Returns `null` when an on-chain fallback is needed (V3 outside tick window,
 * or Aerodrome stable curve).
 */
export function quotePoolLocal(
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
): bigint | null {
  if (amountIn <= 0n) return 0n;

  if (isConcentratedPool(pool.kind)) {
    return quoteV3Local(pool, tokenIn, tokenOut, amountIn);
  }

  if (pool.kind === 'univ2' || pool.kind === 'baseswap') {
    const reserves = reservesForDirection(pool, tokenIn, tokenOut);
    if (!reserves) return 0n;
    const defaultFeePpm = pool.kind === 'baseswap' ? 2_500 : 3_000;
    const feeBps = BigInt(Math.round((pool.fee ?? defaultFeePpm) / 100));
    return getAmountOutV2(amountIn, reserves[0], reserves[1], feeBps);
  }

  // Aerodrome: volatile pools use local constant-product math; stable pools
  // delegate to canonical `pool.getAmountOut` on-chain.
  if (pool.stable) return null;
  const reserves = reservesForDirection(pool, tokenIn, tokenOut);
  if (!reserves) return 0n;
  const feeBps = BigInt(Math.round((pool.fee ?? 3_000) / 100));
  return getAmountOutAerodromeVolatile(amountIn, reserves[0], reserves[1], feeBps);
}

export async function quoteAerodrome(
  client: BotPublicClient,
  pool: PoolState,
  tokenIn: Address,
  amountIn: bigint,
  blockNumber: bigint,
): Promise<bigint> {
  if (amountIn <= 0n) return 0n;
  return client.readContract({
    address: pool.address,
    abi: aerodromePoolAbi,
    functionName: 'getAmountOut',
    args: [amountIn, tokenIn],
    blockNumber,
  });
}

export async function quoteV3(
  client: BotPublicClient,
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  blockNumber: bigint,
): Promise<bigint> {
  if (amountIn <= 0n || pool.fee === undefined) return 0n;

  const quoter =
    pool.kind === 'pancakev3'
      ? BASE_ADDRESSES.pancakeV3QuoterV2
      : BASE_ADDRESSES.uniswapV3QuoterV2;

  const { result } = await client.simulateContract({
    address: quoter,
    abi: uniswapV3QuoterV2Abi,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        tokenIn,
        tokenOut,
        amountIn,
        fee: pool.fee,
        sqrtPriceLimitX96: 0n,
      },
    ],
    blockNumber,
  });

  return result[0];
}

export async function quoteSlipstream(
  client: BotPublicClient,
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  blockNumber: bigint,
): Promise<bigint> {
  if (amountIn <= 0n || pool.tickSpacing === undefined) return 0n;

  const { result } = await client.simulateContract({
    address: BASE_ADDRESSES.slipstreamQuoter,
    abi: slipstreamQuoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        tokenIn,
        tokenOut,
        amountIn,
        tickSpacing: pool.tickSpacing,
        sqrtPriceLimitX96: 0n,
      },
    ],
    blockNumber,
  });

  return result[0];
}

export interface QuotePoolOptions {
  /** When true, skip on-chain RPC fallbacks when local state cannot cover a swap. */
  localOnly?: boolean;
}

export function makeQuoteV3(
  client: BotPublicClient,
  options: QuotePoolOptions = {},
): QuoteV3Fn {
  return async (pool, tokenIn, tokenOut, amountIn, blockNumber) => {
    try {
      const local = quotePoolLocal(pool, tokenIn, tokenOut, amountIn);
      if (local !== null) return local;
    } catch {
      // Incomplete local state or an unsafe path: use the canonical quote.
    }
    if (options.localOnly) return 0n;
    if (pool.kind === 'aerodrome') {
      return quoteAerodrome(client, pool, tokenIn, amountIn, blockNumber);
    }
    if (pool.kind === 'slipstream') {
      return quoteSlipstream(client, pool, tokenIn, tokenOut, amountIn, blockNumber);
    }
    if (pool.kind === 'univ3' || pool.kind === 'pancakev3') {
      return quoteV3(client, pool, tokenIn, tokenOut, amountIn, blockNumber);
    }
    return 0n;
  };
}

export const makeQuotePool = makeQuoteV3;

/** USD ladder, capped by the risk limit and converted to base-token units. */
export function candidateLoanSizes(
  maxLoanUsd: number,
  basePriceUsd: number,
  decimals: number,
): bigint[] {
  if (maxLoanUsd <= 0 || basePriceUsd <= 0) return [];

  const ladder = [50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000]
    .filter((usd) => usd <= maxLoanUsd)
    .map((usd) => parseUnits((usd / basePriceUsd).toFixed(decimals), decimals));

  const maxRaw = parseUnits((maxLoanUsd / basePriceUsd).toFixed(decimals), decimals);
  ladder.push(maxRaw);

  const unique = new Map<string, bigint>();
  for (const amount of ladder) {
    if (amount > 0n && amount <= maxRaw) unique.set(amount.toString(), amount);
  }

  return [...unique.values()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Value one whole unit of `token` in `quoteToken` through the deepest pool
 * that holds both. Quotes include fee and price impact, so this is a reference
 * price, not a manipulation-resistant oracle.
 */
export async function getTokenPriceUsd(
  client: BotPublicClient,
  pools: PoolState[],
  token: Address,
  quoteToken: Address,
  tokenDecimals: number,
  quoteDecimals: number,
  blockNumber: bigint,
): Promise<number> {
  if (token.toLowerCase() === quoteToken.toLowerCase()) return 1;

  const v3Candidates = pools
    .filter(
      (pool) =>
        isConcentratedPool(pool.kind) &&
        (pool.liquidity ?? 0n) > 0n &&
        poolHasTokens(pool, token, quoteToken),
    )
    .sort((a, b) => {
      const left = a.liquidity ?? 0n;
      const right = b.liquidity ?? 0n;
      return left < right ? 1 : left > right ? -1 : 0;
    });

  const probe = 10n ** BigInt(tokenDecimals);
  for (const pool of v3Candidates) {
    try {
      const local = quotePoolLocal(pool, token, quoteToken, probe);
      if (local !== null && local > 0n) return Number(local) / 10 ** quoteDecimals;
      const out =
        pool.kind === 'slipstream'
          ? await quoteSlipstream(client, pool, token, quoteToken, probe, blockNumber)
          : await quoteV3(client, pool, token, quoteToken, probe, blockNumber);
      if (out > 0n) return Number(out) / 10 ** quoteDecimals;
    } catch {
      // Try the next pool.
    }
  }

  const otherCandidates = pools.filter(
    (pool) =>
      !isConcentratedPool(pool.kind) &&
      isPoolActive(pool) &&
      poolHasTokens(pool, token, quoteToken),
  );
  const quoteFn = makeQuotePool(client);
  for (const pool of otherCandidates) {
    try {
      const out = await quoteFn(pool, token, quoteToken, probe, blockNumber);
      if (out > 0n) return Number(out) / 10 ** quoteDecimals;
    } catch {
      // Try the next pool.
    }
  }

  return 0;
}

/**
 * Use the deepest WETH/USDC pool as a USD reference. Callers cache this value
 * for a few seconds; it is not a manipulation-resistant oracle.
 */
export async function getWethPriceUsd(
  client: BotPublicClient,
  pools: PoolState[],
  weth: Address,
  usdc: Address,
  blockNumber: bigint,
): Promise<number> {
  const fromPools = await getTokenPriceUsd(client, pools, weth, usdc, 18, 6, blockNumber);
  if (fromPools > 0) return fromPools;

  // Fallback when WETH/USDC is not in the configured PAIRS list: query
  // canonical V3 fee tiers directly so native ETH gas stays priced in USD.
  const probe = 10n ** 18n;
  for (const fee of [500, 100, 3_000]) {
    try {
      const { result } = await client.simulateContract({
        address: BASE_ADDRESSES.uniswapV3QuoterV2,
        abi: uniswapV3QuoterV2Abi,
        functionName: 'quoteExactInputSingle',
        args: [
          {
            tokenIn: weth,
            tokenOut: usdc,
            amountIn: probe,
            fee,
            sqrtPriceLimitX96: 0n,
          },
        ],
        blockNumber,
      });
      if (result[0] > 0n) return Number(result[0]) / 1e6;
    } catch {
      // Try the next fee tier.
    }
  }

  return 0;
}

export function poolHasTokens(pool: PoolState, tokenA: Address, tokenB: Address): boolean {
  return (
    (pool.token0.toLowerCase() === tokenA.toLowerCase() &&
      pool.token1.toLowerCase() === tokenB.toLowerCase()) ||
    (pool.token0.toLowerCase() === tokenB.toLowerCase() &&
      pool.token1.toLowerCase() === tokenA.toLowerCase())
  );
}

export function emptyPoolLabel(pool: PoolState): string {
  return pool.label || `${pool.token0Symbol}/${pool.token1Symbol}`;
}

export const NO_FACTORY = ZERO_ADDRESS;
