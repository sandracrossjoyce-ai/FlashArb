import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import type { BotPublicClient } from '../src/chain/client';
import { refreshTicks } from '../src/chain/ticks';
import type { PoolState } from '../src/core/types';

const TOKEN0 = '0x0000000000000000000000000000000000000001' as Address;
const TOKEN1 = '0x0000000000000000000000000000000000000002' as Address;

function makePool(overrides: Partial<PoolState> = {}): PoolState {
  return {
    id: 'pool',
    kind: 'univ3',
    address: '0x0000000000000000000000000000000000000010' as Address,
    token0: TOKEN0,
    token1: TOKEN1,
    token0Symbol: 'A',
    token1Symbol: 'B',
    fee: 3_000,
    label: 'A/B 0.30%',
    tickSpacing: 200,
    tick: 20_000,
    liquidity: 1_000_000n,
    updatedAt: Date.now(),
    ...overrides,
  };
}

interface Call {
  functionName: string;
  args: readonly unknown[];
}

function fakeClient(options: {
  bitmaps?: Map<number, bigint>;
  nets?: Map<number, bigint>;
  failBitmap?: boolean;
  failTicks?: boolean;
}) {
  const calls: Call[] = [];

  const client = {
    multicall: async ({ contracts }: { contracts: Call[] }) =>
      contracts.map((contract) => {
        calls.push(contract);

        if (contract.functionName === 'tickBitmap') {
          if (options.failBitmap) return { status: 'failure', error: new Error('rpc') };
          return {
            status: 'success',
            result: options.bitmaps?.get(contract.args[0] as number) ?? 0n,
          };
        }

        if (options.failTicks) return { status: 'failure', error: new Error('rpc') };

        const tick = contract.args[0] as number;
        return {
          status: 'success',
          result: [0n, options.nets?.get(tick) ?? 0n, 0n, 0n, 0n, 0n, 0n, 0n],
        };
      }),
  };

  return { client: client as unknown as BotPublicClient, calls };
}

describe('refreshTicks', () => {
  it('reads bitmap words at compressed ticks and stores the loaded window', async () => {
    const bitmaps = new Map([
      [0, 1n << 50n],
      [1, 1n << 44n],
    ]);
    const nets = new Map([
      [10_000, -500n],
      [60_000, 500n],
    ]);
    const { client, calls } = fakeClient({ bitmaps, nets });
    const pool = makePool();

    await refreshTicks(client, [pool], 123n);

    const bitmapCalls = calls.filter((call) => call.functionName === 'tickBitmap');
    expect(bitmapCalls.map((call) => call.args[0])).toEqual([-2, -1, 0, 1, 2]);

    expect(pool.ticks).toEqual(nets);
    expect(pool.tickWords).toEqual(
      new Map([
        [0, [10_000]],
        [1, [60_000]],
      ]),
    );
    expect(pool.tickRangeMin).toBe(-102_400);
    expect(pool.tickRangeMax).toBe(153_400);
    expect(pool.ticksUpdatedAt).toBeTypeOf('number');
  });

  it('handles negative compressed ticks at a word boundary', async () => {
    const bitmaps = new Map([
      [-1, 1n << 255n],
      [0, 1n],
    ]);
    const { client, calls } = fakeClient({ bitmaps });
    const pool = makePool({ tickSpacing: 1, tick: -1 });

    await refreshTicks(client, [pool], 123n);

    expect(calls.filter((call) => call.functionName === 'tickBitmap').map((call) => call.args[0])).toEqual([
      -3, -2, -1, 0, 1,
    ]);
    expect([...pool.ticks!.keys()]).toEqual([-1, 0]);
    expect(pool.tickWords).toEqual(
      new Map([
        [-1, [-1]],
        [0, [0]],
      ]),
    );
    expect(pool.tickRangeMin).toBe(-768);
    expect(pool.tickRangeMax).toBe(511);
  });

  it('keeps the previous window when the load fails', async () => {
    const ticks = new Map([[10_000, -500n]]);
    const updatedAt = Date.now() - 2_000_000;
    const pool = makePool({
      ticks,
      tickWords: new Map([[0, [10_000]]]),
      tickRangeMin: -102_400,
      tickRangeMax: 153_400,
      ticksUpdatedAt: updatedAt,
    });
    const { client } = fakeClient({ failBitmap: true });

    await refreshTicks(client, [pool], 123n);

    expect(pool.ticks).toBe(ticks);
    expect(pool.tickRangeMin).toBe(-102_400);
    expect(pool.tickRangeMax).toBe(153_400);
    expect(pool.ticksUpdatedAt).toBe(updatedAt);
  });

  it('keeps the previous window when only the ticks call fails', async () => {
    const ticks = new Map([[10_000, -500n]]);
    const updatedAt = Date.now() - 2_000_000;
    const pool = makePool({
      ticks,
      tickWords: new Map([[0, [10_000]]]),
      tickRangeMin: -102_400,
      tickRangeMax: 153_400,
      ticksUpdatedAt: updatedAt,
    });
    const { client } = fakeClient({
      bitmaps: new Map([[0, 1n << 50n]]),
      failTicks: true,
    });

    await refreshTicks(client, [pool], 123n);

    expect(pool.ticks).toBe(ticks);
    expect(pool.ticksUpdatedAt).toBe(updatedAt);
  });

  it('skips pools without a current tick or liquidity', async () => {
    const { client, calls } = fakeClient({});
    const noTick = makePool({ tick: undefined });
    const noLiquidity = makePool({ id: 'other', tick: 0, liquidity: undefined });

    await refreshTicks(client, [noTick, noLiquidity], 123n);

    expect(calls).toHaveLength(0);
  });

  it('skips Sushi V2 and Aerodrome pools', async () => {
    const { client, calls } = fakeClient({});
    const v2 = makePool({ id: 'v2', kind: 'univ2', reserve0: 1_000n, reserve1: 1_000n });
    const aero = makePool({
      id: 'aero',
      kind: 'aerodrome',
      stable: false,
      reserve0: 1_000n,
      reserve1: 1_000n,
    });

    await refreshTicks(client, [v2, aero], 123n);

    expect(calls).toHaveLength(0);
  });

  it('does not reload a fresh window that still covers the price', async () => {
    const { client, calls } = fakeClient({});
    const pool = makePool({
      ticks: new Map(),
      tickWords: new Map(),
      tickRangeMin: -102_400,
      tickRangeMax: 153_400,
      ticksUpdatedAt: Date.now(),
    });

    await refreshTicks(client, [pool], 123n);

    expect(calls).toHaveLength(0);
  });

  it('reloads when the price approaches the window edge', async () => {
    const { client, calls } = fakeClient({});
    const pool = makePool({
      tick: 150_000,
      ticks: new Map(),
      tickWords: new Map(),
      tickRangeMin: -102_400,
      tickRangeMax: 153_400,
      ticksUpdatedAt: Date.now(),
    });

    await refreshTicks(client, [pool], 123n);

    expect(calls.some((call) => call.functionName === 'tickBitmap')).toBe(true);
  });
});
