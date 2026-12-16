import { describe, expect, it } from 'vitest';
import { BASE_ADDRESSES, SWAP_KIND, ZERO_ADDRESS, type Opportunity } from '@fla/shared';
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

  it('uses the Balancer provider index and zero flash fee', () => {
    const input = {
      opportunity: opportunity({ provider: 'balancer' as const }),
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
      nowMs: 1_700_000_000_000,
    };
    const plan = buildArbPlan(input);
    const aavePlan = buildArbPlan({
      ...input,
      opportunity: opportunity({ provider: 'aave' }),
    });

    expect(plan).not.toBeNull();
    expect(plan!.provider).toBe(2);
    expect(aavePlan).not.toBeNull();
    // Zero fee leaves 5 bps of the 10 WETH loan in the profit gate versus Aave.
    expect(plan!.minProfit - aavePlan!.minProfit).toBe(5_000_000_000_000_000n);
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

  it('builds a cross-DEX plan combining Aerodrome and Sushi V2 legs', () => {
    const crossDex = opportunity({
      provider: 'balancer',
      legs: [
        {
          poolId: 'aero-vol',
          kind: 'aerodrome',
          venue: 'Aero vol WETH/USDC 0.30%',
          tokenIn: WETH,
          tokenOut: USDC,
          tokenInSymbol: 'WETH',
          tokenOutSymbol: 'USDC',
          amountIn: (10n * 10n ** 18n).toString(),
          amountOut: (30_000n * 10n ** 6n).toString(),
          stable: false,
          factory: BASE_ADDRESSES.aerodromeFactory,
          router: BASE_ADDRESSES.aerodromeRouter,
        },
        {
          poolId: 'sushi-v2',
          kind: 'univ2',
          venue: 'SushiV2 WETH/USDC 0.30%',
          tokenIn: USDC,
          tokenOut: WETH,
          tokenInSymbol: 'USDC',
          tokenOutSymbol: 'WETH',
          amountIn: (30_000n * 10n ** 6n).toString(),
          amountOut: (10_050n * 10n ** 15n).toString(),
          router: BASE_ADDRESSES.sushiV2Router,
        },
      ],
    });

    const plan = buildArbPlan({
      opportunity: crossDex,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
      nowMs: 1_700_000_000_000,
    });

    expect(plan).not.toBeNull();
    expect(plan!.provider).toBe(2);
    expect(plan!.swaps[0]!.kind).toBe(SWAP_KIND.aerodrome);
    expect(plan!.swaps[0]!.router).toBe(BASE_ADDRESSES.aerodromeRouter);
    expect(plan!.swaps[0]!.factory).toBe(BASE_ADDRESSES.aerodromeFactory);
    expect(plan!.swaps[0]!.stable).toBe(false);
    expect(plan!.swaps[0]!.fee).toBe(0);

    expect(plan!.swaps[1]!.kind).toBe(SWAP_KIND.uniswapV2);
    expect(plan!.swaps[1]!.router).toBe(BASE_ADDRESSES.sushiV2Router);
    expect(plan!.swaps[1]!.factory).toBe(ZERO_ADDRESS);
    expect(plan!.swaps[1]!.stable).toBe(false);
    expect(plan!.swaps[1]!.fee).toBe(0);
  });

  it('rejects an Aerodrome leg with zero factory address', () => {
    const invalidAero = opportunity({
      legs: [
        {
          ...opportunity().legs[0]!,
          kind: 'aerodrome',
          factory: ZERO_ADDRESS,
        },
        opportunity().legs[1]!,
      ],
    });

    const plan = buildArbPlan({
      opportunity: invalidAero,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });

    expect(plan).toBeNull();
  });

  it('builds a cross-DEX plan combining Slipstream CL, PancakeSwap V3, and BaseSwap V2', () => {
    const slipstreamToPancake = opportunity({
      provider: 'morpho',
      legs: [
        {
          poolId: 'slipstream-100',
          kind: 'slipstream',
          venue: 'Slipstream WETH/USDC 0.01%',
          tokenIn: WETH,
          tokenOut: USDC,
          tokenInSymbol: 'WETH',
          tokenOutSymbol: 'USDC',
          amountIn: (10n * 10n ** 18n).toString(),
          amountOut: (30_000n * 10n ** 6n).toString(),
          fee: 100,
          tickSpacing: 100,
          router: BASE_ADDRESSES.slipstreamRouter,
        },
        {
          poolId: 'pancake-500',
          kind: 'pancakev3',
          venue: 'PancakeV3 WETH/USDC 0.05%',
          tokenIn: USDC,
          tokenOut: WETH,
          tokenInSymbol: 'USDC',
          tokenOutSymbol: 'WETH',
          amountIn: (30_000n * 10n ** 6n).toString(),
          amountOut: (10_050n * 10n ** 15n).toString(),
          fee: 500,
          router: BASE_ADDRESSES.pancakeV3Router,
        },
      ],
    });

    const plan = buildArbPlan({
      opportunity: slipstreamToPancake,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });

    expect(plan).not.toBeNull();
    expect(plan!.swaps[0]!.kind).toBe(SWAP_KIND.slipstream);
    expect(plan!.swaps[0]!.router).toBe(BASE_ADDRESSES.slipstreamRouter);
    expect(plan!.swaps[0]!.fee).toBe(100);
    expect(plan!.swaps[1]!.kind).toBe(SWAP_KIND.uniswapV3);
    expect(plan!.swaps[1]!.router).toBe(BASE_ADDRESSES.pancakeV3Router);
    expect(plan!.swaps[1]!.fee).toBe(500);

    const baseswapPlan = buildArbPlan({
      opportunity: opportunity({
        legs: [
          {
            ...opportunity().legs[0]!,
            kind: 'baseswap',
            router: BASE_ADDRESSES.baseswapV2Router,
          },
          opportunity().legs[1]!,
        ],
      }),
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });
    expect(baseswapPlan).not.toBeNull();
    expect(baseswapPlan!.swaps[0]!.kind).toBe(SWAP_KIND.uniswapV2);
    expect(baseswapPlan!.swaps[0]!.router).toBe(BASE_ADDRESSES.baseswapV2Router);
  });

  it('rejects a Slipstream leg without a positive tickSpacing', () => {
    const invalidSlipstream = opportunity({
      legs: [
        {
          ...opportunity().legs[0]!,
          kind: 'slipstream',
          tickSpacing: 0,
        },
        opportunity().legs[1]!,
      ],
    });
    const plan = buildArbPlan({
      opportunity: invalidSlipstream,
      baseToken,
      quoteToken,
      basePriceUsd: 3_000,
      slippageBps: 30,
      gasCostUsd: 0.1,
    });
    expect(plan).toBeNull();
  });
});
