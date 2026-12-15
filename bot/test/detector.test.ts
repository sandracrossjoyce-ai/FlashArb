import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { BASE_ADDRESSES } from '@fla/shared';
import type { BotPublicClient } from '../src/chain/client';
import { detectOpportunities } from '../src/core/detector';
import type { PoolState, QuoteV3Fn } from '../src/core/types';
import { makeQuotePool, quotePoolLocal } from '../src/core/v3';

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
    pairId: pair.id,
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

  it('ignores pools that belong to another pair', async () => {
    const first = { ...pool('1', 500, 10n ** 24n), pairId: 'cbbtc-usdc' };
    const second = { ...pool('2', 3_000, 10n ** 24n), pairId: 'cbbtc-usdc' };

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
      quoteFn: makeQuote(10_100n),
    });

    expect(opportunities).toHaveLength(0);
  });

  it('detects cross-DEX arbitrage across Sushi V2 and Aerodrome pools using local reserves', async () => {
    // Sushi V2 pool: 100 WETH / 290,000 USDC (2,900 USDC/WETH -> cheap WETH)
    const sushiV2: PoolState = {
      id: 'sushi-v2',
      kind: 'univ2',
      address: '0x0000000000000000000000000000000000000101' as Address,
      token0: WETH,
      token1: USDC,
      token0Symbol: 'WETH',
      token1Symbol: 'USDC',
      fee: 3_000,
      router: BASE_ADDRESSES.sushiV2Router,
      label: 'SushiV2 WETH/USDC 0.30%',
      pairId: pair.id,
      reserve0: 100n * 10n ** 18n,
      reserve1: 290_000n * 10n ** 6n,
      updatedAt: Date.now(),
    };

    // Aerodrome volatile pool: 100 WETH / 320,000 USDC (3,200 USDC/WETH -> expensive WETH)
    const aeroVol: PoolState = {
      id: 'aero-vol',
      kind: 'aerodrome',
      address: '0x0000000000000000000000000000000000000102' as Address,
      token0: WETH,
      token1: USDC,
      token0Symbol: 'WETH',
      token1Symbol: 'USDC',
      fee: 3_000,
      stable: false,
      factory: BASE_ADDRESSES.aerodromeFactory,
      router: BASE_ADDRESSES.aerodromeRouter,
      label: 'Aero vol WETH/USDC 0.30%',
      pairId: pair.id,
      reserve0: 100n * 10n ** 18n,
      reserve1: 320_000n * 10n ** 6n,
      updatedAt: Date.now(),
    };

    const quoteFn: QuoteV3Fn = async (selected, tokenIn, tokenOut, amountIn) =>
      quotePoolLocal(selected, tokenIn, tokenOut, amountIn) ?? 0n;

    const opportunities = await detectOpportunities({
      pair,
      base: baseToken,
      quote: quoteToken,
      pools: [sushiV2, aeroVol],
      basePriceUsd: 3_000,
      maxLoanUsd: 10_000,
      minProfitUsd: 1,
      gasCostUsd: 0.05,
      preferredProvider: 'balancer',
      blockNumber: 1n,
      quoteFn,
    });

    expect(opportunities.length).toBeGreaterThan(0);
    const best = opportunities[0]!;
    // Borrow WETH -> sell on Aerodrome (higher USDC/WETH) -> buy back WETH on SushiV2 (lower USDC/WETH)
    expect(best.legs[0]!.kind).toBe('aerodrome');
    expect(best.legs[0]!.stable).toBe(false);
    expect(best.legs[0]!.factory).toBe(BASE_ADDRESSES.aerodromeFactory);
    expect(best.legs[0]!.router).toBe(BASE_ADDRESSES.aerodromeRouter);
    expect(best.legs[1]!.kind).toBe('univ2');
    expect(best.legs[1]!.router).toBe(BASE_ADDRESSES.sushiV2Router);
    expect(best.expectedProfitUsd).toBeGreaterThan(10);
  });

  it('skips RPC QuoterV2 fallback when localOnly is enabled', async () => {
    const simulateContract = vi.fn().mockRejectedValue(new Error('should not call RPC'));
    const client = { simulateContract } as unknown as BotPublicClient;
    const quoteFn = makeQuotePool(client, { localOnly: true });

    // V3 pool with no loaded tick window -> local quote returns null
    const uncachedV3 = pool('1', 500, 10n ** 24n);
    const out = await quoteFn(uncachedV3, WETH, USDC, 10n ** 18n, 1n);

    expect(out).toBe(0n);
    expect(simulateContract).not.toHaveBeenCalled();
  });

  it('reports observed routes with gross, flash fee, and net breakdown even when below threshold', async () => {
    const first = pool('1', 500, 10n ** 24n);
    const second = pool('2', 3_000, 10n ** 24n);
    let observedCount = 0;

    const opportunities = await detectOpportunities({
      pair,
      base: baseToken,
      quote: quoteToken,
      pools: [first, second],
      basePriceUsd: 3_000,
      maxLoanUsd: 1_000,
      minProfitUsd: 10,
      gasCostUsd: 0.05,
      preferredProvider: 'aave',
      blockNumber: 1n,
      quoteFn: makeQuote(10_000n),
      onObservedRoutes: (routes) => {
        observedCount = routes.length;
        expect(routes[0]!.flashFeeUsd).toBeGreaterThan(0);
        expect(routes[0]!.netProfitUsd).toBeLessThan(0);
      },
    });

    expect(opportunities).toHaveLength(0);
    expect(observedCount).toBe(2);
  });
});
