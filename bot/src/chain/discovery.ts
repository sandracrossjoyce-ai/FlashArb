import type { Address } from 'viem';
import {
  BASE_ADDRESSES,
  ZERO_ADDRESS,
  aerodromeFactoryAbi,
  aerodromePoolAbi,
  uniswapV2FactoryAbi,
  uniswapV2PairAbi,
  uniswapV3FactoryAbi,
  uniswapV3PoolAbi,
  type PoolKind,
  type TokenInfo,
} from '@fla/shared';
import type { BotConfig } from '../config';
import type { PoolState } from '../core/types';
import type { BotPublicClient } from './client';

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
  overridePairId?: string,
): Promise<PoolState | null> {
  try {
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
        abi: uniswapV3PoolAbi,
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

    return {
      id: address.toLowerCase(),
      kind: 'univ3',
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee,
      router: BASE_ADDRESSES.uniswapV3SwapRouter02,
      label: `UniV3 ${token0Symbol}/${token1Symbol} ${(fee / 10_000).toFixed(2)}%`,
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

async function readV2Pool(
  client: BotPublicClient,
  address: Address,
  blockNumber: bigint,
  config: BotConfig,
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

    return {
      id: address.toLowerCase(),
      kind: 'univ2',
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee: 3_000,
      router: BASE_ADDRESSES.sushiV2Router,
      label: `SushiV2 ${token0Symbol}/${token1Symbol} 0.30%`,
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
  ): Promise<void> => {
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
        );
      }
    }
  }

  const pools = await Promise.all(
    [...discovered.values()].map((target) => {
      if (target.kind === 'univ3') {
        return readV3Pool(client, target.address, blockNumber, config, target.pairId);
      }
      if (target.kind === 'univ2') {
        return readV2Pool(client, target.address, blockNumber, config, target.pairId);
      }
      return readAerodromePool(
        client,
        target.address,
        target.stable ?? false,
        blockNumber,
        config,
        target.pairId,
      );
    }),
  );

  return pools.filter((pool): pool is PoolState => pool !== null);
}

/** Refresh slot0/liquidity (V3) and reserves (V2/Aerodrome) in one multicall. */
export async function refreshPools(
  client: BotPublicClient,
  pools: PoolState[],
  blockNumber: bigint,
): Promise<void> {
  if (pools.length === 0) return;

  type ContractCall =
    | { address: Address; abi: typeof uniswapV3PoolAbi; functionName: 'slot0' | 'liquidity' }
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
    } else if (pool.kind === 'univ2') {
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
      if (slot.kind === 'univ3') {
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
