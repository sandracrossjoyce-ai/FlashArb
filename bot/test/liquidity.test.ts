import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { BASE_TOKENS, ZERO_ADDRESS } from '@fla/shared';
import type { BotPublicClient } from '../src/chain/client';
import { FlashLiquidityTracker, selectFlashProvider } from '../src/chain/liquidity';
import { detectOpportunities } from '../src/core/detector';
import type { PoolState, QuoteV3Fn } from '../src/core/types';

describe('selectFlashProvider', () => {
  it('prefers the configured 0%-fee provider when it has enough liquidity', () => {
    const liq = { balancer: 100n, morpho: 100n, aave: 1_000n };
    expect(selectFlashProvider(50n, 'balancer', liq)).toBe('balancer');
    expect(selectFlashProvider(50n, 'morpho', liq)).toBe('morpho');
  });

  it('falls back to the other 0%-fee provider before paying Aave 5 bps', () => {
    const liq = { balancer: 10n, morpho: 200n, aave: 1_000n };
    expect(selectFlashProvider(100n, 'balancer', liq)).toBe('morpho');
  });

  it('falls back to Aave V3 when neither Balancer nor Morpho has enough liquidity', () => {
    const liq = { balancer: 10n, morpho: 20n, aave: 1_000n };
    expect(selectFlashProvider(500n, 'balancer', liq)).toBe('aave');
  });

  it('returns null when no provider has enough liquidity for the loan', () => {
    const liq = { balancer: 10n, morpho: 20n, aave: 30n };
    expect(selectFlashProvider(100n, 'balancer', liq)).toBeNull();
  });

  it('defaults to preferredProvider when liquidity has not been loaded yet', () => {
    expect(selectFlashProvider(100n, 'aave', undefined)).toBe('aave');
  });
});

describe('FlashLiquidityTracker', () => {
  it('discovers Aave aTokens and reads balances across all three providers in one multicall', async () => {
    const aWeth = '0x000000000000000000000000000000000000a001' as Address;
    const multicall = vi.fn().mockImplementation(async ({ contracts }: { contracts: Array<{ functionName: string; args: readonly unknown[] }> }) => {
      if (contracts[0]?.functionName === 'getReserveData') {
        return [
          { status: 'success', result: { aTokenAddress: aWeth } },
          { status: 'success', result: { aTokenAddress: ZERO_ADDRESS } },
        ];
      }
      // WETH: balancer, morpho, aave; AERO: balancer, morpho (no aToken)
      return [
        { status: 'success', result: 500n },
        { status: 'success', result: 1_500n },
        { status: 'success', result: 10_000n },
        { status: 'success', result: 250n },
        { status: 'success', result: 0n },
      ];
    });

    const client = { multicall } as unknown as BotPublicClient;
    const tracker = new FlashLiquidityTracker();

    await tracker.refresh(client, [BASE_TOKENS.WETH, BASE_TOKENS.AERO], 100n);

    expect(tracker.get(BASE_TOKENS.WETH.address)).toEqual({
      balancer: 500n,
      morpho: 1_500n,
      aave: 10_000n,
    });
    expect(tracker.get(BASE_TOKENS.AERO.address)).toEqual({
      balancer: 250n,
      morpho: 0n,
      aave: 0n,
    });

    // Cached refresh within 2 min should not issue another multicall.
    await tracker.refresh(client, [BASE_TOKENS.WETH, BASE_TOKENS.AERO], 101n);
    expect(multicall).toHaveBeenCalledTimes(2);
  });

  it('auto-selects Aave in detectOpportunities when Balancer and Morpho lack liquidity', async () => {
    const WETH = BASE_TOKENS.WETH.address;
    const USDC = BASE_TOKENS.USDC.address;
    const pair = { id: 'weth-usdc', label: 'WETH/USDC', base: 'WETH', quote: 'USDC' };

    const makePool = (id: string, fee: number): PoolState => ({
      id,
      kind: 'univ3',
      address: `0x${id.padStart(40, '0')}` as Address,
      token0: WETH,
      token1: USDC,
      token0Symbol: 'WETH',
      token1Symbol: 'USDC',
      fee,
      label: `UniV3 WETH/USDC ${(fee / 10_000).toFixed(2)}%`,
      pairId: pair.id,
      liquidity: 10n ** 24n,
      updatedAt: Date.now(),
    });

    const quoteFn: QuoteV3Fn = async (selected, tokenIn, _tokenOut, amountIn) => {
      const rate = selected.id === '1' ? 10_000n : 10_100n;
      if (tokenIn.toLowerCase() === WETH.toLowerCase()) {
        return (amountIn * 3_000n * 1_000_000n * rate) / (10_000n * 10n ** 18n);
      }
      return (amountIn * 10n ** 18n * rate) / (3_000n * 1_000_000n * 10_000n);
    };

    const opportunities = await detectOpportunities({
      pair,
      base: BASE_TOKENS.WETH,
      quote: BASE_TOKENS.USDC,
      pools: [makePool('1', 500), makePool('2', 3_000)],
      basePriceUsd: 3_000,
      maxLoanUsd: 3_000,
      minProfitUsd: 0.01,
      gasCostUsd: 0.01,
      preferredProvider: 'balancer',
      // Balancer & Morpho empty; only Aave can fund the WETH loan.
      providerLiquidity: { balancer: 0n, morpho: 0n, aave: 100n * 10n ** 18n },
      blockNumber: 1n,
      quoteFn,
    });

    expect(opportunities.length).toBeGreaterThan(0);
    expect(opportunities[0]!.provider).toBe('aave');
  });
});
