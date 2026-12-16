import '../env';

import { parseUnits } from 'viem';
import type { Address } from 'viem';
import { createPublicClientFor } from '../chain/client';
import { discoverPools, refreshPools } from '../chain/discovery';
import { refreshTicks } from '../chain/ticks';
import { loadConfig } from '../config';
import { isConcentratedPool, quoteAerodrome, quotePoolLocal, quoteSlipstream, quoteV3 } from '../core/v3';
import type { PoolState } from '../core/types';

const SIZES: Record<string, number[]> = {
  WETH: [0.001, 0.01, 0.1, 1],
  USDC: [1, 10, 100, 1_000],
  cbBTC: [0.0001, 0.001, 0.01, 0.1],
  AERO: [1, 10, 100, 1_000],
  cbETH: [0.001, 0.01, 0.1, 1],
  wstETH: [0.001, 0.01, 0.1, 1],
  weETH: [0.001, 0.01, 0.1, 1],
  EURC: [1, 10, 100, 1_000],
};

function decimalsFor(pool: PoolState, address: Address, tokens: ReturnType<typeof loadConfig>['tokens']): number {
  const token = Object.values(tokens).find(
    (candidate) => candidate.address.toLowerCase() === address.toLowerCase(),
  );
  return token?.decimals ?? 18;
}

async function main(): Promise<void> {
  process.env.BOT_MODE ??= 'paper';
  process.env.RPC_URL ??= 'https://mainnet.base.org';
  const config = loadConfig();
  const client = createPublicClientFor(config);
  const block = await client.getBlockNumber();
  const pools = await discoverPools(client, config, block);
  await refreshPools(client, pools, block);
  await refreshTicks(client, pools, block);

  console.log(`Base block ${block}, ${pools.length} pool(s)`);

  let checked = 0;
  let mismatches = 0;
  let skipped = 0;

  for (const pool of pools) {
    if (pool.kind === 'univ2' || pool.kind === 'baseswap') continue;
    if (isConcentratedPool(pool.kind) && !pool.ticks) {
      console.log(`SKIP ${pool.label} (${pool.address}): no local tick data`);
      continue;
    }
    if (pool.kind === 'aerodrome' && pool.stable) {
      console.log(`SKIP ${pool.label} (${pool.address}): stable curve uses canonical on-chain quote`);
      continue;
    }

    const directions = [
      { tokenIn: pool.token0, symbolIn: pool.token0Symbol, tokenOut: pool.token1 },
      { tokenIn: pool.token1, symbolIn: pool.token1Symbol, tokenOut: pool.token0 },
    ];

    for (const direction of directions) {
      const decimals = decimalsFor(pool, direction.tokenIn, config.tokens);
      for (const size of SIZES[direction.symbolIn] ?? [1]) {
        const amountIn = parseUnits(String(size), decimals);
        const local = quotePoolLocal(pool, direction.tokenIn, direction.tokenOut, amountIn);
        if (local === null) {
          skipped++;
          continue;
        }

        const canonical =
          pool.kind === 'aerodrome'
            ? await quoteAerodrome(client, pool, direction.tokenIn, amountIn, block)
            : pool.kind === 'slipstream'
              ? await quoteSlipstream(
                  client,
                  pool,
                  direction.tokenIn,
                  direction.tokenOut,
                  amountIn,
                  block,
                )
              : await quoteV3(
                  client,
                  pool,
                  direction.tokenIn,
                  direction.tokenOut,
                  amountIn,
                  block,
                );
        checked++;

        const difference = local > canonical ? local - canonical : canonical - local;
        const bps = canonical > 0n ? Number((difference * 10_000n) / canonical) : 0;
        const ok = difference === 0n;
        if (!ok) mismatches++;

        console.log(
          `${ok ? 'OK  ' : 'FAIL'} ${pool.label.padEnd(22)} ` +
            `${size} ${direction.symbolIn} -> ${direction.symbolIn === pool.token0Symbol ? pool.token1Symbol : pool.token0Symbol} ` +
            `local=${local} rpc=${canonical} diff=${difference} (${bps} bps)`,
        );
      }
    }
  }

  console.log(
    `\n${checked} quotes checked, ${mismatches} mismatch(es), ${skipped} skipped (outside local tick window)`,
  );
  process.exit(mismatches > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
