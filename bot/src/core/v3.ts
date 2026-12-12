import type { Address } from 'viem';
import {
  BASE_ADDRESSES,
  ZERO_ADDRESS,
  parseUnits,
  uniswapV3QuoterV2Abi,
} from '@fla/shared';
import type { BotPublicClient } from '../chain/client';
import type { PoolState, QuoteV3Fn } from './types';

export async function quoteV3(
  client: BotPublicClient,
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  blockNumber: bigint,
): Promise<bigint> {
  if (amountIn <= 0n || pool.fee === undefined) return 0n;

  const { result } = await client.simulateContract({
    address: BASE_ADDRESSES.uniswapV3QuoterV2,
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

export function makeQuoteV3(client: BotPublicClient): QuoteV3Fn {
  return (pool, tokenIn, tokenOut, amountIn, blockNumber) =>
    quoteV3(client, pool, tokenIn, tokenOut, amountIn, blockNumber);
}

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
  const candidates = pools
    .filter((pool) => (pool.liquidity ?? 0n) > 0n)
    .sort((a, b) => {
      const left = a.liquidity ?? 0n;
      const right = b.liquidity ?? 0n;
      return left < right ? 1 : left > right ? -1 : 0;
    });

  for (const pool of candidates) {
    try {
      const out = await quoteV3(client, pool, weth, usdc, 10n ** 18n, blockNumber);
      if (out > 0n) return Number(out) / 1e6;
    } catch {
      // Try the next pool.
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
