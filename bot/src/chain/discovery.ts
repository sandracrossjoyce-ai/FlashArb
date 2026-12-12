import type { Address } from 'viem';
import {
  BASE_ADDRESSES,
  ZERO_ADDRESS,
  uniswapV3FactoryAbi,
  uniswapV3PoolAbi,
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
): Promise<PoolState | null> {
  try {
    const [token0, token1, fee, slot0, liquidity] = await Promise.all([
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
    const pairId = pairFor(token0, token1, config.tokens, config.pairs);

    return {
      id: address.toLowerCase(),
      kind: 'univ3',
      address,
      token0,
      token1,
      token0Symbol,
      token1Symbol,
      fee,
      label: `${token0Symbol}/${token1Symbol} ${(fee / 10_000).toFixed(2)}%`,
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

/** Discover Uniswap V3 pools for every configured pair x fee tier. */
export async function discoverPools(
  client: BotPublicClient,
  config: BotConfig,
  blockNumber: bigint,
): Promise<PoolState[]> {
  const discovered: Address[] = [];

  for (const pair of config.pairs) {
    const base = config.tokens[pair.base];
    const quote = config.tokens[pair.quote];
    if (!base || !quote) continue;

    for (const fee of config.strategy.feeTiers) {
      try {
        const pool = await client.readContract({
          address: BASE_ADDRESSES.uniswapV3Factory,
          abi: uniswapV3FactoryAbi,
          functionName: 'getPool',
          args: [base.address, quote.address, fee],
          blockNumber,
        });
        if (pool !== ZERO_ADDRESS) discovered.push(pool);
      } catch {
        // A missing fee tier should not stop discovery of the others.
      }
    }
  }

  const unique = [...new Set(discovered.map((address) => address.toLowerCase()))] as Address[];
  const pools = await Promise.all(
    unique.map((address) => readV3Pool(client, address, blockNumber, config)),
  );

  return pools.filter((pool): pool is PoolState => pool !== null);
}

/** Refresh slot0/liquidity for all known pools in one multicall. */
export async function refreshPools(
  client: BotPublicClient,
  pools: PoolState[],
  blockNumber: bigint,
): Promise<void> {
  if (pools.length === 0) return;

  const contracts = pools.flatMap((pool) => [
    {
      address: pool.address,
      abi: uniswapV3PoolAbi,
      functionName: 'slot0' as const,
    },
    {
      address: pool.address,
      abi: uniswapV3PoolAbi,
      functionName: 'liquidity' as const,
    },
  ]);

  try {
    const results = await client.multicall({
      contracts,
      blockNumber,
      allowFailure: true,
    });

    pools.forEach((pool, index) => {
      const slot0Result = results[index * 2];
      const liquidityResult = results[index * 2 + 1];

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
        pool.sqrtPriceX96 = slot0[0];
        pool.tick = slot0[1];
      }

      if (liquidityResult?.status === 'success') {
        pool.liquidity = liquidityResult.result as bigint;
      }

      pool.updatedAt = Date.now();
      pool.blockNumber = blockNumber;
    });
  } catch {
    // Keep the previous state; the next scan will retry.
  }
}
