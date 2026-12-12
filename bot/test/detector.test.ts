import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import { detectOpportunities } from '../src/core/detector';
import type { PoolState, QuoteV3Fn } from '../src/core/types';

const WETH = '0x4200000000000000000000000000000000000006' as Address;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address;

const baseToken = { address: WETH, symbol: 'WETH', decimals: 18 };
const quoteToken = { address: USDC, symbol: 'USDC', decimals: 6 };
const pair = { id: 'weth-usdc', label: 'WETH/USDC', base: 'WETH', quote: 'USDC' };

function pool(id: string, fee: number, liquidity: bigint): PoolState {
  return {
    id,
    kind: 'univ3',
    address: `0x${id.padStart(40, '0')}` as Address,
    token0: WETH,
    token1: USDC,
    token0Symbol: 'WETH',
    token1Symbol: 'USDC',
    fee,
    label: `WETH/USDC ${(fee / 10_000).toFixed(2)}%`,
    liquidity,
    updatedAt: Date.now(),
  };
}

/** Linear mock quotes: WETH -> USDC at `rate`, USDC -> WETH at `rate`. */
function makeQuote(rateBps: bigint): QuoteV3Fn {
  return async (_pool, tokenIn, _tokenOut, amountIn) => {
    if (tokenIn.toLowerCase() === WETH.toLowerCase()) {
      // 1 WETH (1e18) -> 3000 USDC (3000e6) at 10000 bps.
      return (amountIn * 3_000n * 1_000_000n * rateBps) / (10_000n * 10n ** 18n);
    }
    // 3000 USDC (3000e6) -> 1 WETH (1e18) at 10000 bps.
    return (amountIn * 10n ** 18n * rateBps) / (3_000n * 1_000_000n * 10_000n);
  };
}

describe('detectOpportunities', () => {
  it('finds a profitable two-pool route', async () => {
    const cheap = pool('1', 500, 10n ** 24n);
    const expensive = pool('2', 3_000, 10n ** 24n);

    const quoteFn: QuoteV3Fn = async (selected, tokenIn, tokenOut, amountIn, blockNumber) => {
      const rate = selected.id === '1' ? 10_000n : 10_100n;
      return makeQuote(rate)(selected, tokenIn, tokenOut, amountIn, blockNumber);
    };

    const opportunities = await detectOpportunities({
      pair,
      base: baseToken,
      quote: quoteToken,
      pools: [cheap, expensive],
      basePriceUsd: 3_000,
      maxLoanUsd: 10_000,
      minProfitUsd: 0.01,
      gasCostUsd: 0.01,
      preferredProvider: 'aave',
      blockNumber: 1n,
      quoteFn: quoteFn,
    });

    expect(opportunities.length).toBeGreaterThan(0);
    const best = opportunities[0]!;
    expect(best.buyVenue).toContain('0.05');
    expect(best.sellVenue).toContain('0.30');
    expect(best.expectedProfitUsd).toBeGreaterThan(0);
    expect(best.legs).toHaveLength(2);
    expect(best.spreadBps).toBeGreaterThan(0);
  });

  it('returns nothing when pools are in sync', async () => {
    const first = pool('1', 500, 10n ** 24n);
    const second = pool('2', 3_000, 10n ** 24n);
    const quoteFn = makeQuote(10_000n);

    const opportunities = await detectOpportunities({
      pair,
      base: baseToken,
      quote: quoteToken,
      pools: [first, second],
      basePriceUsd: 3_000,
      maxLoanUsd: 10_000,
      minProfitUsd: 0.01,
      gasCostUsd: 0.01,
      preferredProvider: 'aave',
      blockNumber: 1n,
      quoteFn: quoteFn,
    });

    expect(opportunities).toHaveLength(0);
  });

  it('skips quotes that revert', async () => {
    const first = pool('1', 500, 10n ** 24n);
    const second = pool('2', 3_000, 10n ** 24n);
    const quoteFn: QuoteV3Fn = async () => {
      throw new Error('quoter reverted');
    };

    const opportunities = await detectOpportunities({
      pair,
      base: baseToken,
      quote: quoteToken,
      pools: [first, second],
      basePriceUsd: 3_000,
      maxLoanUsd: 10_000,
      minProfitUsd: 0.01,
      gasCostUsd: 0.01,
      preferredProvider: 'aave',
      blockNumber: 1n,
      quoteFn: quoteFn,
    });

    expect(opportunities).toHaveLength(0);
  });
});
