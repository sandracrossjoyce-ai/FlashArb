import type { Address } from 'viem';
import type { AiFeaturesV1, Opportunity, TokenInfo } from '@fla/shared';
import type { PoolState } from '../src/core/types';

export const WETH = '0x4200000000000000000000000000000000000006' as Address;
export const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address;

export const baseToken: TokenInfo = { address: WETH, symbol: 'WETH', decimals: 18 };
export const quoteToken: TokenInfo = { address: USDC, symbol: 'USDC', decimals: 6 };

export function makeOpportunity(overrides: Partial<Opportunity> = {}): Opportunity {
  return {
    id: 'opportunity-1',
    createdAt: 1_700_000_000_000,
    pair: 'WETH/USDC',
    direction: 'buy → sell',
    buyVenue: 'buy',
    sellVenue: 'sell',
    provider: 'aave',
    loanToken: 'WETH',
    loanAmount: '1000000000000000000',
    loanAmountUsd: 3_000,
    expectedProfit: '2000000000000000',
    expectedProfitUsd: 6,
    spreadBps: 20,
    gasCostUsd: 0.05,
    status: 'detected',
    legs: [
      {
        poolId: 'buy',
        kind: 'univ3',
        venue: 'buy',
        tokenIn: WETH,
        tokenOut: USDC,
        tokenInSymbol: 'WETH',
        tokenOutSymbol: 'USDC',
        amountIn: '1000000000000000000',
        amountOut: '2990000000',
        fee: 500,
      },
      {
        poolId: 'sell',
        kind: 'univ3',
        venue: 'sell',
        tokenIn: USDC,
        tokenOut: WETH,
        tokenInSymbol: 'USDC',
        tokenOutSymbol: 'WETH',
        amountIn: '2990000000',
        amountOut: '1002000000000000000',
        fee: 3_000,
      },
    ],
    ...overrides,
  };
}

export function makePool(id: string, fee = 500): PoolState {
  // Raw token1/token0 price for 1 WETH = 3,000 USDC.
  const rawPrice = (3_000 * 1e6) / 1e18;
  const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(rawPrice) * 2 ** 96));
  return {
    id,
    kind: 'univ3',
    address: `0x${id.padStart(40, '0')}` as Address,
    token0: WETH,
    token1: USDC,
    token0Symbol: 'WETH',
    token1Symbol: 'USDC',
    fee,
    label: id,
    sqrtPriceX96,
    liquidity: 10n ** 24n,
    tick: 0,
    updatedAt: 1_700_000_000_000,
  };
}

export function makeFeatures(overrides: Partial<AiFeaturesV1> = {}): AiFeaturesV1 {
  return {
    schemaVersion: 1,
    opportunityId: 'opportunity-1',
    scanId: 'paper-1',
    mode: 'paper',
    createdAt: 1_700_000_000_000,
    decisionBlock: '100',
    quoteBlock: '100',
    quoteAgeMs: 25,
    quoteAgeBlocks: 0,
    routeKey: 'buy|sell',
    pair: 'WETH/USDC',
    provider: 'aave',
    buy: { poolId: 'buy', kind: 'univ3', feeBps: 5, liquidityRaw: '1000000' },
    sell: { poolId: 'sell', kind: 'univ3', feeBps: 30, liquidityRaw: '2000000' },
    sameFeeTier: false,
    loanAmountRaw: '1000000000000000000',
    loanAmountUsd: 3_000,
    amountOutFirstRaw: '2990000000',
    amountOutFinalRaw: '1002000000000000000',
    grossProfitRaw: '2500000000000000',
    grossProfitUsd: 7.5,
    netProfitUsd: 6,
    netProfitBps: 20,
    spreadBps: 20,
    flashFeeBps: 5,
    minProfitRaw: '1000000000000000',
    minProfitBps: 10,
    slippageBps: 30,
    buyShortfallBps: 2,
    sellShortfallBps: 3,
    edgeOverExecutionBps: 15,
    gasCostUsd: 0.05,
    gasCostBps: 0.1667,
    baseFeeGwei: 0.01,
    wethPriceUsd: 3_000,
    wethMomentumBps5m: null,
    wethVolatilityBps5m: null,
    spreadMeanBps: null,
    spreadStdDevBps: null,
    routeAttempts24h: 0,
    routeSimOk24h: 0,
    routeSimRevert24h: 0,
    routeConfirmed24h: 0,
    routeReverted24h: 0,
    routeRevertRate24h: 0.5,
    routeRealizedNetUsdMean: null,
    secondsSinceLastTrade: null,
    blocksSinceLastTrade: null,
    hourSin: 0,
    hourCos: 1,
    dowSin: 0,
    dowCos: 1,
    ...overrides,
  };
}
