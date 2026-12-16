import type { Address } from 'viem';
import {
  BASE_ADDRESSES,
  ZERO_ADDRESS,
  aerodromeFactoryAbi,
  aerodromePoolAbi,
  pancakeV3PoolAbi,
  slipstreamFactoryAbi,
  slipstreamPoolAbi,
  uniswapV2FactoryAbi,
  uniswapV2PairAbi,
  uniswapV3FactoryAbi,
  uniswapV3PoolAbi,
  type PoolKind,
  type TokenInfo,
} from '@fla/shared';
import type { BotConfig } from '../config';
import type { PoolState } from '../core/types';
import { isPoolActive } from '../core/v3';
import type { BotPublicClient } from './client';

const SLIPSTREAM_TICK_SPACINGS = [1, 10, 50, 100, 200, 2_000] as const;
const SLIPSTREAM_BRIDGE_SPACINGS = [1, 50, 100, 200] as const;
const PANCAKE_V3_FEE_TIERS = [100, 500, 2_500, 10_000] as const;

function symbolFor(address: string, tokens: Record<string, TokenInfo>): string {
  for (const token of Object.values(tokens)) {
    if (token.address.toLowerCase() === address.toLowerCase()) return token.symbol;
  }
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function pairFor(
  token0: string,
  token1: string,
  tokens: Record<string, TokenInfo>,
  pairs: BotConfig['pairs'],
): string | undefined {
  for (const pair of pairs) {
    const base = tokens[pair.base];
    const quote = tokens[pair.quote];
    if (!base || !quote) continue;
    const addresses = new Set([token0.toLowerCase(), token1.toLowerCase()]);
    if (addresses.has(base.address.toLowerCase()) && addresses.has(quote.address.toLowerCase())) {
      return pair.id;
    }
  }
  return undefined;
}

async function readV3Pool(
  client: BotPublicClient,
  address: Address,
  blockNumber: bigint,
  config: BotConfig,
  kind: 'univ3' | 'pancakev3',
  overridePairId?: string,
): Promise<PoolState | null> {
  try {
    const slot0Abi = kind === 'pancakev3' ? pancakeV3PoolAbi : uniswapV3PoolAbi;
    const [token0, token1, fee, tickSpacing, slot0, liquidity] = await Promise.all([
      client.readContract({
        address,
        abi: uniswapV3PoolAbi,
        functionName: 'token0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV3PoolAbi,
        functionName: 'token1',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV3PoolAbi,
        functionName: 'fee',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV3PoolAbi,
        functionName: 'tickSpacing',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slot0Abi,
        functionName: 'slot0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV3PoolAbi,
        functionName: 'liquidity',
        blockNumber,
      }),
    ]);

    const token0Symbol = symbolFor(token0, config.tokens);
    const token1Symbol = symbolFor(token1, config.tokens);
    const pairId = overridePairId ?? pairFor(token0, token1, config.tokens, config.pairs);
    const venuePrefix = kind === 'pancakev3' ? 'PancakeV3' : 'UniV3';
    const router =
      kind === 'pancakev3'
        ? BASE_ADDRESSES.pancakeV3Router
        : BASE_ADDRESSES.uniswapV3SwapRouter02;

    return {
      id: address.toLowerCase(),
      kind,
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee,
      router,
      label: `${venuePrefix} ${token0Symbol}/${token1Symbol} ${(fee / 10_000).toFixed(2)}%`,
      pairId,
      sqrtPriceX96: slot0[0],
      tick: slot0[1],
      tickSpacing,
      liquidity,
      updatedAt: Date.now(),
      blockNumber,
    };
  } catch {
    return null;
  }
}

async function readSlipstreamPool(
  client: BotPublicClient,
  address: Address,
  blockNumber: bigint,
  config: BotConfig,
  overridePairId?: string,
): Promise<PoolState | null> {
  try {
    const [token0, token1, fee, tickSpacing, slot0, liquidity] = await Promise.all([
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'token0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'token1',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'fee',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'tickSpacing',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'slot0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: slipstreamPoolAbi,
        functionName: 'liquidity',
        blockNumber,
      }),
    ]);

    const token0Symbol = symbolFor(token0, config.tokens);
    const token1Symbol = symbolFor(token1, config.tokens);
    const pairId = overridePairId ?? pairFor(token0, token1, config.tokens, config.pairs);

    return {
      id: address.toLowerCase(),
      kind: 'slipstream',
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee,
      tickSpacing,
      router: BASE_ADDRESSES.slipstreamRouter,
      label: `Slipstream ${token0Symbol}/${token1Symbol} ${(fee / 10_000).toFixed(2)}%`,
      pairId,
      sqrtPriceX96: slot0[0],
      tick: slot0[1],
      liquidity,
      updatedAt: Date.now(),
      blockNumber,
    };
  } catch {
    return null;
  }
}

async function readV2Pool(
  client: BotPublicClient,
  address: Address,
  blockNumber: bigint,
  config: BotConfig,
  kind: 'univ2' | 'baseswap',
  overridePairId?: string,
): Promise<PoolState | null> {
  try {
    const [token0, token1, reserves] = await Promise.all([
      client.readContract({
        address,
        abi: uniswapV2PairAbi,
        functionName: 'token0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV2PairAbi,
        functionName: 'token1',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: uniswapV2PairAbi,
        functionName: 'getReserves',
        blockNumber,
      }),
    ]);

    const token0Symbol = symbolFor(token0, config.tokens);
    const token1Symbol = symbolFor(token1, config.tokens);
    const pairId = overridePairId ?? pairFor(token0, token1, config.tokens, config.pairs);
    const isBaseSwap = kind === 'baseswap';

    return {
      id: address.toLowerCase(),
      kind,
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee: isBaseSwap ? 2_500 : 3_000,
      router: isBaseSwap ? BASE_ADDRESSES.baseswapV2Router : BASE_ADDRESSES.sushiV2Router,
      label: isBaseSwap
        ? `BaseSwap ${token0Symbol}/${token1Symbol} 0.25%`
        : `SushiV2 ${token0Symbol}/${token1Symbol} 0.30%`,
      pairId,
      reserve0: reserves[0],
      reserve1: reserves[1],
      updatedAt: Date.now(),
      blockNumber,
    };
  } catch {
    return null;
  }
}

async function readAerodromePool(
  client: BotPublicClient,
  address: Address,
  expectedStable: boolean,
  blockNumber: bigint,
  config: BotConfig,
  overridePairId?: string,
): Promise<PoolState | null> {
  try {
    const [token0, token1, stable, reserves] = await Promise.all([
      client.readContract({
        address,
        abi: aerodromePoolAbi,
        functionName: 'token0',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: aerodromePoolAbi,
        functionName: 'token1',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: aerodromePoolAbi,
        functionName: 'stable',
        blockNumber,
      }),
      client.readContract({
        address,
        abi: aerodromePoolAbi,
        functionName: 'getReserves',
        blockNumber,
      }),
    ]);

    let feeBps = stable ? 5 : 30;
    try {
      const feeRaw = await client.readContract({
        address: BASE_ADDRESSES.aerodromeFactory,
        abi: aerodromeFactoryAbi,
        functionName: 'getFee',
        args: [address, stable],
        blockNumber,
      });
      const parsed = Number(feeRaw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed < 10_000) {
        feeBps = parsed;
      }
    } catch {
      // Keep default Aerodrome fee tier if getFee is unavailable.
    }

    const token0Symbol = symbolFor(token0, config.tokens);
    const token1Symbol = symbolFor(token1, config.tokens);
    const pairId = overridePairId ?? pairFor(token0, token1, config.tokens, config.pairs);

    return {
      id: address.toLowerCase(),
      kind: 'aerodrome',
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee: feeBps * 100,
      stable: stable ?? expectedStable,
      factory: BASE_ADDRESSES.aerodromeFactory,
      router: BASE_ADDRESSES.aerodromeRouter,
      label: `Aero ${stable ? 'stable' : 'vol'} ${token0Symbol}/${token1Symbol} ${(feeBps / 100).toFixed(2)}%`,
      pairId,
      reserve0: reserves[0],
      reserve1: reserves[1],
      updatedAt: Date.now(),
      blockNumber,
    };
  } catch {
    return null;
  }
}

interface DiscoveredTarget {
  kind: PoolKind;
  address: Address;
  pairId?: string;
  stable?: boolean;
}

/**
 * Discover Uniswap V3, Sushi V2, and Aerodrome pools for every configured pair,
 * plus `base/WETH` bridge pools for 3-hop triangular arbitrage whenever
 * `weth-usdc` is configured alongside other tokens.
 */
export async function discoverPools(
  client: BotPublicClient,
  config: BotConfig,
  blockNumber: bigint,
): Promise<PoolState[]> {
  const discovered = new Map<string, DiscoveredTarget>();

  const register = (
    kind: PoolKind,
    address: Address,
    pairId?: string,
    stable?: boolean,
  ): void => {
    if (address === ZERO_ADDRESS) return;
    const key = address.toLowerCase();
    if (!discovered.has(key)) {
      discovered.set(key, {
        kind,
        address,
        ...(pairId ? { pairId } : {}),
        ...(stable !== undefined ? { stable } : {}),
      });
    }
  };

  const discoverPairVenues = async (
    tokenA: Address,
    tokenB: Address,
    pairId: string,
    feeTiers: number[],
    includeAeroStable: boolean,
    isBridge = false,
  ): Promise<void> => {
    const slipSpacings = isBridge ? SLIPSTREAM_BRIDGE_SPACINGS : SLIPSTREAM_TICK_SPACINGS;
    await Promise.all([
      ...feeTiers.map(async (fee) => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.uniswapV3Factory,
            abi: uniswapV3FactoryAbi,
            functionName: 'getPool',
            args: [tokenA, tokenB, fee],
            blockNumber,
          });
          register('univ3', pool, pairId);
        } catch {
          // A missing fee tier should not stop discovery of the others.
        }
      }),
      ...slipSpacings.map(async (tickSpacing) => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.slipstreamFactory,
            abi: slipstreamFactoryAbi,
            functionName: 'getPool',
            args: [tokenA, tokenB, tickSpacing],
            blockNumber,
          });
          register('slipstream', pool, pairId);
        } catch {
          // Ignore unavailable Slipstream tick spacing.
        }
      }),
      ...PANCAKE_V3_FEE_TIERS.map(async (fee) => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.pancakeV3Factory,
            abi: uniswapV3FactoryAbi,
            functionName: 'getPool',
            args: [tokenA, tokenB, fee],
            blockNumber,
          });
          register('pancakev3', pool, pairId);
        } catch {
          // Ignore unavailable PancakeSwap V3 tier.
        }
      }),
      (async () => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.sushiV2Factory,
            abi: uniswapV2FactoryAbi,
            functionName: 'getPair',
            args: [tokenA, tokenB],
            blockNumber,
          });
          register('univ2', pool, pairId);
        } catch {
          // Ignore unavailable Sushi V2 pair.
        }
      })(),
      (async () => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.baseswapV2Factory,
            abi: uniswapV2FactoryAbi,
            functionName: 'getPair',
            args: [tokenA, tokenB],
            blockNumber,
          });
          register('baseswap', pool, pairId);
        } catch {
          // Ignore unavailable BaseSwap V2 pair.
        }
      })(),
      ...(includeAeroStable ? [false, true] : [false]).map(async (stable) => {
        try {
          const pool = await client.readContract({
            address: BASE_ADDRESSES.aerodromeFactory,
            abi: aerodromeFactoryAbi,
            functionName: 'getPool',
            args: [tokenA, tokenB, stable],
            blockNumber,
          });
          register('aerodrome', pool, pairId, stable);
        } catch {
          // Ignore unavailable Aerodrome pool.
        }
      }),
    ]);
  };

  for (const pair of config.pairs) {
    const base = config.tokens[pair.base];
    const quote = config.tokens[pair.quote];
    if (!base || !quote) continue;

    const feeTiers =
      pair.univ3FeeTiers.length > 0 ? pair.univ3FeeTiers : config.strategy.feeTiers;
    await discoverPairVenues(base.address, quote.address, pair.id, feeTiers, Boolean(pair.stable));
  }

  // Discover bridge pools for 3-hop triangular arbitrage (WETH ↔ Token ↔ USDC):
  // - `Token/WETH` bridges for `Token/USDC` pairs
  // - `Token/USDC` bridges for `WETH/Token` pairs
  const hasWethUsdc = config.pairs.some(
    (pair) => pair.base === 'WETH' && pair.quote === 'USDC',
  );
  const weth = config.tokens.WETH;
  const usdc = config.tokens.USDC;
  if (hasWethUsdc && weth && usdc) {
    const bridgeFeeTiers = [100, 500, 3_000, 10_000];
    for (const pair of config.pairs) {
      if (pair.base !== 'WETH' && pair.quote === 'USDC') {
        const mid = config.tokens[pair.base];
        if (!mid) continue;
        await discoverPairVenues(
          mid.address,
          weth.address,
          `${pair.base.toLowerCase()}-weth`,
          [100, 500, 3_000],
          false,
          true,
        );
      } else if (pair.base === 'WETH' && pair.quote !== 'USDC') {
        const mid = config.tokens[pair.quote];
        if (!mid) continue;
        await discoverPairVenues(
          mid.address,
          usdc.address,
          `${pair.quote.toLowerCase()}-usdc`,
          bridgeFeeTiers,
          false,
          true,
        );
      }
    }
  }

  const targets = [...discovered.values()];
  const pools: Array<PoolState | null> = [];
  let cursor = 0;
  const concurrency = Math.min(8, Math.max(1, targets.length));

  async function readWorker(): Promise<void> {
    while (cursor < targets.length) {
      const target = targets[cursor++]!;
      let state: PoolState | null;
      if (target.kind === 'univ3' || target.kind === 'pancakev3') {
        state = await readV3Pool(client, target.address, blockNumber, config, target.kind, target.pairId);
      } else if (target.kind === 'slipstream') {
        state = await readSlipstreamPool(client, target.address, blockNumber, config, target.pairId);
      } else if (target.kind === 'univ2' || target.kind === 'baseswap') {
        state = await readV2Pool(client, target.address, blockNumber, config, target.kind, target.pairId);
      } else {
        state = await readAerodromePool(
          client,
          target.address,
          target.stable ?? false,
          blockNumber,
          config,
          target.pairId,
        );
      }
      pools.push(state);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => readWorker()));

  return pools.filter((pool): pool is PoolState => pool !== null && isPoolActive(pool));
}

/** Refresh slot0/liquidity/fee (CL) and reserves (V2/Aerodrome) in one multicall. */
export async function refreshPools(
  client: BotPublicClient,
  pools: PoolState[],
  blockNumber: bigint,
): Promise<void> {
  if (pools.length === 0) return;

  type ContractCall =
    | { address: Address; abi: typeof uniswapV3PoolAbi; functionName: 'slot0' | 'liquidity' }
    | { address: Address; abi: typeof pancakeV3PoolAbi; functionName: 'slot0' }
    | { address: Address; abi: typeof slipstreamPoolAbi; functionName: 'slot0' | 'liquidity' | 'fee' }
    | { address: Address; abi: typeof uniswapV2PairAbi; functionName: 'getReserves' }
    | { address: Address; abi: typeof aerodromePoolAbi; functionName: 'getReserves' };

  const contracts: ContractCall[] = [];
  const slots: Array<{ pool: PoolState; kind: PoolKind; index: number }> = [];

  for (const pool of pools) {
    const index = contracts.length;
    slots.push({ pool, kind: pool.kind, index });
    if (pool.kind === 'univ3') {
      contracts.push(
        { address: pool.address, abi: uniswapV3PoolAbi, functionName: 'slot0' },
        { address: pool.address, abi: uniswapV3PoolAbi, functionName: 'liquidity' },
      );
    } else if (pool.kind === 'pancakev3') {
      contracts.push(
        { address: pool.address, abi: pancakeV3PoolAbi, functionName: 'slot0' },
        { address: pool.address, abi: uniswapV3PoolAbi, functionName: 'liquidity' },
      );
    } else if (pool.kind === 'slipstream') {
      contracts.push(
        { address: pool.address, abi: slipstreamPoolAbi, functionName: 'slot0' },
        { address: pool.address, abi: slipstreamPoolAbi, functionName: 'liquidity' },
        { address: pool.address, abi: slipstreamPoolAbi, functionName: 'fee' },
      );
    } else if (pool.kind === 'univ2' || pool.kind === 'baseswap') {
      contracts.push({
        address: pool.address,
        abi: uniswapV2PairAbi,
        functionName: 'getReserves',
      });
    } else {
      contracts.push({
        address: pool.address,
        abi: aerodromePoolAbi,
        functionName: 'getReserves',
      });
    }
  }

  try {
    const results = await client.multicall({
      contracts,
      blockNumber,
      allowFailure: true,
    });

    const now = Date.now();
    for (const slot of slots) {
      if (slot.kind === 'univ3' || slot.kind === 'pancakev3') {
        const slot0Result = results[slot.index];
        const liquidityResult = results[slot.index + 1];

        if (slot0Result?.status === 'success') {
          const slot0 = slot0Result.result as readonly [
            bigint,
            number,
            number,
            number,
            number,
            number,
            boolean,
          ];
          slot.pool.sqrtPriceX96 = slot0[0];
          slot.pool.tick = slot0[1];
        }

        if (liquidityResult?.status === 'success') {
          slot.pool.liquidity = liquidityResult.result as bigint;
        }
      } else if (slot.kind === 'slipstream') {
        const slot0Result = results[slot.index];
        const liquidityResult = results[slot.index + 1];
        const feeResult = results[slot.index + 2];

        if (slot0Result?.status === 'success') {
          const slot0 = slot0Result.result as readonly [
            bigint,
            number,
            number,
            number,
            number,
            boolean,
          ];
          slot.pool.sqrtPriceX96 = slot0[0];
          slot.pool.tick = slot0[1];
        }

        if (liquidityResult?.status === 'success') {
          slot.pool.liquidity = liquidityResult.result as bigint;
        }

        if (feeResult?.status === 'success') {
          const dynamicFee = Number(feeResult.result);
          if (Number.isFinite(dynamicFee) && dynamicFee >= 0 && dynamicFee < 1_000_000) {
            slot.pool.fee = dynamicFee;
            slot.pool.label = `Slipstream ${slot.pool.token0Symbol}/${slot.pool.token1Symbol} ${(dynamicFee / 10_000).toFixed(2)}%`;
          }
        }
      } else {
        const reservesResult = results[slot.index];
        if (reservesResult?.status === 'success') {
          const reserves = reservesResult.result as readonly [bigint, bigint, bigint | number];
          slot.pool.reserve0 = reserves[0];
          slot.pool.reserve1 = reserves[1];
        }
      }

      slot.pool.updatedAt = now;
      slot.pool.blockNumber = blockNumber;
    }
  } catch {
    // Keep the previous state; the next scan will retry.
  }
}
