import { slipstreamPoolAbi, uniswapV3PoolAbi } from '@fla/shared';
import type { PoolState } from '../core/types';
import { isConcentratedPool } from '../core/v3';
import type { BotPublicClient } from './client';

/**
 * How many 256-tick bitmap words to load on each side of the current tick.
 * Two words is ±512 compressed ticks: ±5% for a 0.01% pool, ±2.5% for a 0.3%
 * pool, and ±0.85% for a 1% pool. A swap that leaves this window falls back to
 * QuoterV2, which also keeps RPC usage bounded on deep pools.
 */
const WORDS_EACH_SIDE = 2;
/** Safety cap so a pathological bitmap cannot turn into thousands of calls. */
const MAX_INITIALIZED_TICKS = 2_048;
/**
 * Reload the window periodically so LP changes deeper in the book are seen.
 * Price movement toward either edge still triggers an immediate reload.
 */
const REFRESH_INTERVAL_MS = 1_800_000;
/** Public RPCs throttle wide bursts; load four pools at a time. */
const CONCURRENCY = 4;

/** Load initialized ticks around each pool's current price for local quoting. */
export async function refreshTicks(
  client: BotPublicClient,
  pools: PoolState[],
  blockNumber: bigint,
): Promise<void> {
  const now = Date.now();
  const pending = pools.filter((pool) => needsRefresh(pool, now));
  let next = 0;

  async function worker(): Promise<void> {
    while (next < pending.length) {
      const pool = pending[next++]!;
      if (pool.tick === undefined || pool.liquidity === undefined) continue;
      // A pool with no active liquidity still has ticks, but nothing quotable.
      try {
        await loadPoolTicks(client, pool, blockNumber);
        pool.ticksUpdatedAt = Date.now();
      } catch {
        // Local quoting is an optimization; QuoterV2 remains the fallback.
        // Keep any previous window: it may still cover this price.
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()),
  );
}

function needsRefresh(pool: PoolState, now: number): boolean {
  if (!isConcentratedPool(pool.kind)) return false;
  if (pool.liquidity === undefined || pool.liquidity <= 0n) return false;
  if (
    pool.tick === undefined ||
    pool.ticks === undefined ||
    pool.tickRangeMin === undefined ||
    pool.tickRangeMax === undefined ||
    pool.ticksUpdatedAt === undefined
  ) {
    return true;
  }

  if (now - pool.ticksUpdatedAt > REFRESH_INTERVAL_MS) return true;

  // Reload before the price reaches an edge, so the next block still has room.
  const quarter = (pool.tickRangeMax - pool.tickRangeMin) / 4;
  return pool.tick < pool.tickRangeMin + quarter || pool.tick > pool.tickRangeMax - quarter;
}

async function loadPoolTicks(
  client: BotPublicClient,
  pool: PoolState,
  blockNumber: bigint,
): Promise<void> {
  const tick = pool.tick!;
  const spacing = pool.tickSpacing ?? 1;

  // Uniswap stores positions against compressed ticks (tick / tickSpacing).
  // Reading words at the raw tick works only when spacing is 1.
  const compressedTick = Math.floor(tick / spacing);
  const startWord = compressedTick >> 8;
  const positions: number[] = [];

  for (let offset = -WORDS_EACH_SIDE; offset <= WORDS_EACH_SIDE; offset++) {
    positions.push(startWord + offset);
  }

  const bitmapResults = await client.multicall({
    contracts: positions.map((position) => ({
      address: pool.address,
      abi: uniswapV3PoolAbi,
      functionName: 'tickBitmap' as const,
      args: [position] as const,
    })),
    blockNumber,
    allowFailure: true,
  });

  if (bitmapResults.some((result) => result.status !== 'success')) {
    throw new Error('tickBitmap multicall failed');
  }

  const initialized: number[] = [];
  bitmapResults.forEach((result, index) => {
    if (result.status !== 'success') return;
    const bitmap = result.result as bigint;
    if (bitmap === 0n) return;

    const base = positions[index]! * 256;
    for (let bit = 0; bit < 256; bit++) {
      if (((bitmap >> BigInt(bit)) & 1n) === 1n) {
        initialized.push((base + bit) * spacing);
      }
    }
  });

  initialized.sort((a, b) => a - b);
  if (initialized.length > MAX_INITIALIZED_TICKS) {
    throw new Error(`too many initialized ticks (${initialized.length})`);
  }

  const ticks = new Map<number, bigint>();
  if (initialized.length > 0) {
    const tickAbi = pool.kind === 'slipstream' ? slipstreamPoolAbi : uniswapV3PoolAbi;
    const tickResults = await client.multicall({
      contracts: initialized.map((initializedTick) => ({
        address: pool.address,
        abi: tickAbi,
        functionName: 'ticks' as const,
        args: [initializedTick] as const,
      })),
      blockNumber,
      allowFailure: true,
    });

    if (tickResults.some((result) => result.status !== 'success')) {
      throw new Error('ticks multicall failed');
    }

    tickResults.forEach((result, index) => {
      if (result.status !== 'success') return;
      const liquidityNet = result.result[1] as bigint;
      ticks.set(initialized[index]!, liquidityNet);
    });
  }

  pool.ticks = ticks;
  const tickWords = new Map<number, number[]>();
  for (const initializedTick of initialized) {
    const compressed = Math.floor(initializedTick / spacing);
    const word = compressed >> 8;
    const list = tickWords.get(word);
    if (list) list.push(initializedTick);
    else tickWords.set(word, [initializedTick]);
  }
  pool.tickWords = tickWords;
  pool.tickRangeMin = positions[0]! * 256 * spacing;
  pool.tickRangeMax = ((positions[positions.length - 1]! + 1) * 256 - 1) * spacing;
}
