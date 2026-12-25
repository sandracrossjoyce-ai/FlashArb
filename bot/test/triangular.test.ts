import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import { BASE_ADDRESSES, BASE_TOKENS, SWAP_KIND, type TokenInfo } from '@fla/shared';
import { selectDisjointOpportunities } from '../src/engine';
import { buildArbPlan } from '../src/core/planner';
import { detectTriangularOpportunities } from '../src/core/triangular';
import type { PoolState, QuoteV3Fn } from '../src/core/types';
import { quotePoolLocal } from '../src/core/v3';

const WETH = BASE_TOKENS.WETH;
const USDC = BASE_TOKENS.USDC;
const CBBTC = BASE_TOKENS.CBBTC;

function makeV2Pool(
  id: string,
  token0: TokenInfo,
  token1: TokenInfo,
  reserve0: bigint,
  reserve1: bigint,
  kind: 'univ2' | 'aerodrome' = 'univ2',
): PoolState {
  return {
    id,
    kind,
    address: `0x${id.padStart(40, '0')}` as Address,
    token0: token0.address,
    token1: token1.address,
    token0Symbol: token0.symbol,
    token1Symbol: token1.symbol,
    fee: 3_000,
    ...(kind === 'aerodrome'
      ? {
          stable: false,
          factory: BASE_ADDRESSES.aerodromeFactory,
          router: BASE_ADDRESSES.aerodromeRouter,
        }
      : { router: BASE_ADDRESSES.sushiV2Router }),
    label: `${kind === 'aerodrome' ? 'Aero vol' : 'SushiV2'} ${token0.symbol}/${token1.symbol} 0.30%`,
    reserve0,
    reserve1,
    updatedAt: Date.now(),
  };
}

describe('detectTriangularOpportunities', () => {
  it('finds a profitable 3-hop WETH -> cbBTC -> USDC -> WETH loop and builds a 3-swap ArbParams plan', async () => {
    // Fair rates: 1 WETH = 2,000 USDC, 1 cbBTC = 60,000 USDC => 1 cbBTC = 30 WETH.
    // Dislocate cbBTC/USDC upward (1 cbBTC = 66,000 USDC -> +10% on cbBTC/USDC)
    // so WETH -> cbBTC (at 30 WETH) -> USDC (at 66,000 USDC) -> WETH (at 2,000 USDC) = ~33 WETH/30 WETH!
    const wethUsdc = makeV2Pool(
      '1',
      WETH,
      USDC,
      1_000n * 10n ** 18n,
      2_000_000n * 10n ** 6n,
      'univ2',
    );
    const cbBtcWeth = makeV2Pool(
      '2',
      CBBTC,
      WETH,
      100n * 10n ** 8n,
      3_000n * 10n ** 18n,
      'aerodrome',
    );
    const cbBtcUsdc = makeV2Pool(
      '3',
      CBBTC,
      USDC,
      100n * 10n ** 8n,
      6_600_000n * 10n ** 6n,
      'univ2',
    );

    const quoteFn: QuoteV3Fn = async (pool, tokenIn, tokenOut, amountIn) =>
      quotePoolLocal(pool, tokenIn, tokenOut, amountIn) ?? 0n;

    const opportunities = await detectTriangularOpportunities({
      weth: WETH,
      usdc: USDC,
      intermediates: [CBBTC],
      pools: [wethUsdc, cbBtcWeth, cbBtcUsdc],
      wethPriceUsd: 2_000,
      maxLoanUsd: 5_000,
      minProfitUsd: 1,
      gasCostUsd: 0.05,
      preferredProvider: 'morpho',
      providerLiquidity: { balancer: 0n, morpho: 100n * 10n ** 18n, aave: 0n },
      blockNumber: 1n,
      quoteFn,
    });

    expect(opportunities.length).toBeGreaterThan(0);
    const best = opportunities[0]!;
    expect(best.legs).toHaveLength(3);
    expect(best.provider).toBe('morpho');
    expect(best.loanToken).toBe('WETH');
    expect(best.legs[0]!.tokenIn).toBe(WETH.address);
    expect(best.legs[0]!.tokenOut).toBe(CBBTC.address);
    expect(best.legs[1]!.tokenIn).toBe(CBBTC.address);
    expect(best.legs[1]!.tokenOut).toBe(USDC.address);
    expect(best.legs[2]!.tokenIn).toBe(USDC.address);
    expect(best.legs[2]!.tokenOut).toBe(WETH.address);
    expect(best.expectedProfitUsd).toBeGreaterThan(50);

    // Ensure planner converts all 3 legs into FlashArbExecutor SwapCall[] cleanly.
    const plan = buildArbPlan({
      opportunity: best,
      baseToken: WETH,
      quoteToken: USDC,
      basePriceUsd: 2_000,
      slippageBps: 30,
      gasCostUsd: 0.05,
    });

    expect(plan).not.toBeNull();
    expect(plan!.provider).toBe(1); // Morpho
    expect(plan!.asset).toBe(WETH.address);
    expect(plan!.swaps).toHaveLength(3);
    expect(plan!.swaps[0]!.kind).toBe(SWAP_KIND.aerodrome);
    expect(plan!.swaps[0]!.factory).toBe(BASE_ADDRESSES.aerodromeFactory);
    expect(plan!.swaps[1]!.kind).toBe(SWAP_KIND.uniswapV2);
    expect(plan!.swaps[2]!.kind).toBe(SWAP_KIND.uniswapV2);
    expect(plan!.minProfit).toBeGreaterThan(0n);
  });

  it('returns no opportunities and still reports observed 3-hop routes when pools are in sync', async () => {
    const wethUsdc = makeV2Pool('1', WETH, USDC, 1_000n * 10n ** 18n, 2_000_000n * 10n ** 6n);
    const cbBtcWeth = makeV2Pool('2', CBBTC, WETH, 100n * 10n ** 8n, 3_000n * 10n ** 18n);
    const cbBtcUsdc = makeV2Pool('3', CBBTC, USDC, 100n * 10n ** 8n, 6_000_000n * 10n ** 6n);

    const quoteFn: QuoteV3Fn = async (pool, tokenIn, tokenOut, amountIn) =>
      quotePoolLocal(pool, tokenIn, tokenOut, amountIn) ?? 0n;

    let observed = 0;
    const opportunities = await detectTriangularOpportunities({
      weth: WETH,
      usdc: USDC,
      intermediates: [CBBTC],
      pools: [wethUsdc, cbBtcWeth, cbBtcUsdc],
      wethPriceUsd: 2_000,
      maxLoanUsd: 5_000,
      minProfitUsd: 0.1,
      gasCostUsd: 0.05,
      preferredProvider: 'morpho',
      blockNumber: 1n,
      quoteFn,
      onObservedRoutes: (routes) => {
        observed = routes.length;
        expect(routes[0]!.hops).toBe(3);
        expect(routes[0]!.netProfitUsd).toBeLessThan(0);
      },
    });

    expect(opportunities).toHaveLength(0);
    expect(observed).toBeGreaterThan(0);
  });

  it('detects USDC-borrowed 3-hop loops when usdcProviderLiquidity is supplied', async () => {
    const wethUsdc = makeV2Pool('1', WETH, USDC, 1_000n * 10n ** 18n, 2_000_000n * 10n ** 6n, 'univ2');
    const cbBtcWeth = makeV2Pool('2', CBBTC, WETH, 100n * 10n ** 8n, 3_000n * 10n ** 18n, 'aerodrome');
    const cbBtcUsdc = makeV2Pool('3', CBBTC, USDC, 100n * 10n ** 8n, 6_600_000n * 10n ** 6n, 'univ2');

    const quoteFn: QuoteV3Fn = async (pool, tokenIn, tokenOut, amountIn) =>
      quotePoolLocal(pool, tokenIn, tokenOut, amountIn) ?? 0n;

    const opportunities = await detectTriangularOpportunities({
      weth: WETH,
      usdc: USDC,
      intermediates: [CBBTC],
      pools: [wethUsdc, cbBtcWeth, cbBtcUsdc],
      wethPriceUsd: 2_000,
      maxLoanUsd: 5_000,
      minProfitUsd: 1,
      gasCostUsd: 0.05,
      preferredProvider: 'morpho',
      // Force WETH liquidity to 0 so only USDC-borrowed triangles qualify
      providerLiquidity: { balancer: 0n, morpho: 0n, aave: 0n },
      usdcProviderLiquidity: { balancer: 0n, morpho: 50_000n * 10n ** 6n, aave: 0n },
      blockNumber: 1n,
      quoteFn,
    });

    expect(opportunities.length).toBeGreaterThan(0);
    const best = opportunities[0]!;
    expect(best.loanToken).toBe('USDC');
    expect(best.legs[0]!.tokenIn).toBe(USDC.address);
    expect(best.legs[2]!.tokenOut).toBe(USDC.address);
    expect(best.expectedProfitUsd).toBeGreaterThan(50);

    // Verify disjoint multi-route selection picks non-overlapping pool sets only
    const fakeA = { ...best, id: 'a', legs: [{ ...best.legs[0]!, poolId: 'p1' }, { ...best.legs[1]!, poolId: 'p2' }] };
    const fakeOverlap = { ...best, id: 'b', legs: [{ ...best.legs[0]!, poolId: 'p2' }, { ...best.legs[1]!, poolId: 'p3' }] };
    const fakeDisjoint = { ...best, id: 'c', legs: [{ ...best.legs[0]!, poolId: 'p4' }, { ...best.legs[1]!, poolId: 'p5' }] };
    const picked = selectDisjointOpportunities([fakeA, fakeOverlap, fakeDisjoint], 3);
    expect(picked.map((o) => o.id)).toEqual(['a', 'c']);
  });
});
