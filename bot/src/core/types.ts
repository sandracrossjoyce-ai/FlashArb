import type { Address, PoolInfo, TokenInfo } from '@fla/shared';

export interface PoolState extends PoolInfo {
  pairId?: string;
  sqrtPriceX96?: bigint;
  liquidity?: bigint;
  tick?: number;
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
