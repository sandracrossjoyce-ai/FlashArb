import type { Address, PoolInfo, TokenInfo } from '@fla/shared';

export interface PoolState extends PoolInfo {
  pairId?: string;
  sqrtPriceX96?: bigint;
  liquidity?: bigint;
  tick?: number;
  /** Initialized ticks are multiples of this spacing (1, 10, 60, or 200). */
  tickSpacing?: number;
  /** Initialized ticks in the loaded window: tick -> liquidityNet. */
  ticks?: Map<number, bigint>;
  /** Initialized ticks grouped by bitmap word, ascending within each word. */
  tickWords?: Map<number, number[]>;
  tickRangeMin?: number;
  tickRangeMax?: number;
  ticksUpdatedAt?: number;
  reserve0?: bigint;
  reserve1?: bigint;
  updatedAt: number;
  blockNumber?: bigint;
}

export interface PairConfig {
  id: string;
  label: string;
  base: string;
  quote: string;
}

export interface PairContext {
  pair: PairConfig;
  base: TokenInfo;
  quote: TokenInfo;
  pools: PoolState[];
}

export interface QuoteEvaluation {
  amountIn: bigint;
  amountOutFirst: bigint;
  amountOutFinal: bigint;
  netProfit: bigint;
  netProfitUsd: number;
  spreadBps: number;
}

export type QuoteV3Fn = (
  pool: PoolState,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  blockNumber: bigint,
) => Promise<bigint>;
