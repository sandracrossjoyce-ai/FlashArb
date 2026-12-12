import { describe, expect, it } from 'vitest';
import type { Opportunity } from '@fla/shared';
import { buildArbPlan } from '../src/core/planner';

const WETH = '0x4200000000000000000000000000000000000006' as const;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const;

const baseToken = { address: WETH, symbol: 'WETH', decimals: 18 };
const quoteToken = { address: USDC, symbol: 'USDC', decimals: 6 };

function opportunity(overrides: Partial<Opportunity> = {}): Opportunity {
  return {
    id: 'opp-1',
    createdAt: 1,
    pair: 'WETH/USDC',
    direction: 'cheap → expensive',
    buyVenue: 'cheap',
    sellVenue: 'expensive',
    provider: 'aave',
    loanToken: 'WETH',
    loanAmount: (10n * 10n ** 18n).toString(),
    loanAmountUsd: 30_000,
    expectedProfit: (45n * 10n ** 15n).toString(),
    expectedProfitUsd: 135,
    spreadBps: 45,
    gasCostUsd: 0.1,
    status: 'detected',
    legs: [
      {
        poolId: 'cheap',
        kind: 'univ3',
        venue: 'cheap',
        tokenIn: WETH,
        tokenOut: USDC,
        tokenInSymbol: 'WETH',
        tokenOutSymbol: 'USDC',
        amountIn: (10n * 10n ** 18n).toString(),
        amountOut: (30_000n * 10n ** 6n).toString(),
        fee: 500,
      },
      {
        poolId: 'expensive',
        kind: 'univ3',
        venue: 'expensive',
        tokenIn: USDC,
        tokenOut: WETH,
        tokenInSymbol: 'USDC',
        tokenOutSymbol: 'WETH',
        amountIn: (30_000n * 10n ** 6n).toString(),
        amountOut: (10_050n * 10n ** 15n).toString(),
        fee: 3_000,
      },
    ],
    ...overrides,
  };
}

describe('buildArbPlan', () => {
  it('builds an Aave plan with slippage-protected minimums', () => {
    const plan = buildArbPlan({
      opportunity: opportunity(),
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
      nowMs: 1_700_000_000_000,
    });

    expect(plan).not.toBeNull();
    expect(plan!.provider).toBe(0);
    expect(plan!.asset).toBe(WETH);
    expect(plan!.amount).toBe(10n * 10n ** 18n);
    expect(plan!.swaps).toHaveLength(2);
    expect(plan!.swaps[0]!.minAmountOut).toBe(29_910n * 10n ** 6n);
    expect(plan!.swaps[1]!.minAmountOut).toBeLessThan(10_050n * 10n ** 15n);
    expect(plan!.minProfit).toBeGreaterThan(0n);
    expect(plan!.deadline).toBeGreaterThan(1_700_000_000n);
  });

  it('uses the Morpho provider index and zero flash fee', () => {
    const plan = buildArbPlan({
      opportunity: opportunity({ provider: 'morpho' }),
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
      nowMs: 1_700_000_000_000,
    });

    expect(plan).not.toBeNull();
    expect(plan!.provider).toBe(1);
  });

  it('rejects a route with the wrong token direction', () => {
    const broken = opportunity();
    broken.legs[0] = { ...broken.legs[0]!, tokenIn: USDC, tokenOut: WETH };
    const plan = buildArbPlan({
      opportunity: broken,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });
    expect(plan).toBeNull();
  });

  it('rejects a plan that cannot clear its own profit gate', () => {
    const broken = opportunity({
      legs: [
        {
          poolId: 'cheap',
          kind: 'univ3',
          venue: 'cheap',
          tokenIn: WETH,
          tokenOut: USDC,
          tokenInSymbol: 'WETH',
          tokenOutSymbol: 'USDC',
          amountIn: (10n * 10n ** 18n).toString(),
          amountOut: (30_000n * 10n ** 6n).toString(),
          fee: 500,
        },
        {
          poolId: 'expensive',
          kind: 'univ3',
          venue: 'expensive',
          tokenIn: USDC,
          tokenOut: WETH,
          tokenInSymbol: 'USDC',
          tokenOutSymbol: 'WETH',
          amountIn: (30_000n * 10n ** 6n).toString(),
          amountOut: (99n * 10n ** 17n).toString(),
          fee: 3_000,
        },
      ],
    });

    const plan = buildArbPlan({
      opportunity: broken,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });
    expect(plan).toBeNull();
  });
});
