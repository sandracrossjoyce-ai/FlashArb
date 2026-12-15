import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import {
  MAX_TICK,
  MIN_TICK,
  Q96,
  computeSwapStepExactIn,
  getSqrtRatioAtTick,
  quoteV3Local,
  type LocalQuotePool,
} from '../src/core/v3math';

const TOKEN0 = '0x0000000000000000000000000000000000000001' as Address;
const TOKEN1 = '0x0000000000000000000000000000000000000002' as Address;

function makePool(overrides: Partial<LocalQuotePool> = {}): LocalQuotePool {
  return {
    token0: TOKEN0,
    token1: TOKEN1,
    fee: 3_000,
    tickSpacing: 1,
    sqrtPriceX96: Q96,
    tick: 0,
    liquidity: 10n ** 18n,
    ticks: new Map(),
    tickWords: new Map(),
    tickRangeMin: -2_560,
    tickRangeMax: 2_560,
    ...overrides,
  };
}

describe('getSqrtRatioAtTick', () => {
  it('matches the v3-core reference values', () => {
    expect(getSqrtRatioAtTick(0)).toBe(79_228_162_514_264_337_593_543_950_336n);
    expect(getSqrtRatioAtTick(MIN_TICK)).toBe(4_295_128_739n);
    expect(getSqrtRatioAtTick(MIN_TICK + 1)).toBe(4_295_343_490n);
    expect(getSqrtRatioAtTick(MAX_TICK - 1)).toBe(
      1_461_373_636_630_004_318_706_518_188_784_493_106_690_254_656_249n,
    );
    expect(getSqrtRatioAtTick(MAX_TICK)).toBe(
      1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_342n,
    );
  });

  it('rejects ticks outside the valid range', () => {
    expect(() => getSqrtRatioAtTick(MIN_TICK - 1)).toThrow(RangeError);
    expect(() => getSqrtRatioAtTick(MAX_TICK + 1)).toThrow(RangeError);
  });

  it('is monotonic around zero', () => {
    expect(getSqrtRatioAtTick(-1)).toBeLessThan(getSqrtRatioAtTick(0));
    expect(getSqrtRatioAtTick(1)).toBeGreaterThan(getSqrtRatioAtTick(0));
  });
});

describe('computeSwapStepExactIn', () => {
  it('caps one-for-zero input at the price target', () => {
    const step = computeSwapStepExactIn(
      Q96,
      79_623_317_895_830_914_510_639_640_423n,
      2_000_000_000_000_000_000n,
      1_000_000_000_000_000_000n,
      600,
    );

    expect(step.sqrtNext).toBe(79_623_317_895_830_914_510_639_640_423n);
    expect(step.amountIn).toBe(9_975_124_224_178_055n);
    expect(step.amountOut).toBe(9_925_619_580_021_728n);
    expect(step.feeAmount).toBe(5_988_667_735_148n);
  });

  it('spends the whole one-for-zero input before reaching the target', () => {
    const step = computeSwapStepExactIn(
      Q96,
      250_541_448_375_047_931_186_413_801_569n,
      2_000_000_000_000_000_000n,
      1_000_000_000_000_000_000n,
      600,
    );

    expect(step.amountIn).toBe(999_400_000_000_000_000n);
    expect(step.feeAmount).toBe(600_000_000_000_000n);
    expect(step.amountOut).toBe(666_399_946_655_997_866n);
    expect(step.sqrtNext).toBeLessThan(250_541_448_375_047_931_186_413_801_569n);
    expect(step.amountIn + step.feeAmount).toBe(1_000_000_000_000_000_000n);
  });

  it('uses partial zero-for-one input when the target is close', () => {
    const step = computeSwapStepExactIn(
      2n,
      1n,
      1n,
      3_915_081_100_057_732_413_702_495_386_755_767n,
      1,
    );

    expect(step.sqrtNext).toBe(1n);
    expect(step.amountIn).toBe(39_614_081_257_132_168_796_771_975_168n);
    expect(step.feeAmount).toBe(39_614_120_871_253_040_049_813n);
    expect(step.amountOut).toBe(0n);
  });

  it('takes the entire input as fee when the price cannot move', () => {
    const step = computeSwapStepExactIn(
      2_413n,
      79_887_613_182_836_312n,
      1_985_041_575_832_132_834_610_021_537_970n,
      10n,
      1_872,
    );

    expect(step.sqrtNext).toBe(2_413n);
    expect(step.amountIn).toBe(0n);
    expect(step.amountOut).toBe(0n);
    expect(step.feeAmount).toBe(10n);
  });

  it('does nothing when liquidity or input is zero', () => {
    expect(computeSwapStepExactIn(Q96, Q96 * 2n, 0n, 1_000n, 3_000)).toEqual({
      sqrtNext: Q96,
      amountIn: 0n,
      amountOut: 0n,
      feeAmount: 0n,
    });
    expect(computeSwapStepExactIn(Q96, Q96 * 2n, 1_000n, 0n, 3_000)).toEqual({
      sqrtNext: Q96,
      amountIn: 0n,
      amountOut: 0n,
      feeAmount: 0n,
    });
  });
});

describe('quoteV3Local', () => {
  it('quotes a simple token0 -> token1 swap', () => {
    const pool = makePool();
    const amountIn = 1_000_000_000_000_000n;

    const quote = quoteV3Local(pool, TOKEN0, TOKEN1, amountIn);
    expect(quote).not.toBeNull();
    expect(quote!).toBeGreaterThan(0n);
  });

  it('quotes a simple token1 -> token0 swap', () => {
    const pool = makePool();
    const amountIn = 1_000_000_000_000_000n;

    const quote = quoteV3Local(pool, TOKEN1, TOKEN0, amountIn);
    expect(quote).not.toBeNull();
    expect(quote!).toBeGreaterThan(0n);
  });

  it('matches one exact-input step when the price stays inside a word', () => {
    const pool = makePool();
    const amountIn = 1_000_000_000_000_000n;
    const target = getSqrtRatioAtTick(255);
    const step = computeSwapStepExactIn(pool.sqrtPriceX96!, target, pool.liquidity!, amountIn, 3_000);

    expect(quoteV3Local(pool, TOKEN0, TOKEN1, amountIn)).toBe(step.amountOut);
  });

  it('steps one bitmap word at a time instead of jumping to the range edge', () => {
    const pool = makePool();
    const amountIn = 50_000_000_000_000_000n;

    let remaining = amountIn;
    let sqrtCurrent = pool.sqrtPriceX96!;
    let expected = 0n;
    let targetTick = -256;
    let steps = 0;

    while (remaining > 0n) {
      const step = computeSwapStepExactIn(
        sqrtCurrent,
        getSqrtRatioAtTick(targetTick),
        pool.liquidity!,
        remaining,
        3_000,
      );
      expected += step.amountOut;
      remaining -= step.amountIn + step.feeAmount;
      sqrtCurrent = step.sqrtNext;
      targetTick -= 256;
      steps++;
      if (steps > 16) throw new Error('test fixture left the loaded range');
    }

    expect(steps).toBeGreaterThan(1);
    expect(quoteV3Local(pool, TOKEN0, TOKEN1, amountIn)).toBe(expected);
  });

  it('returns null when the swap leaves the loaded tick window', () => {
    const pool = makePool({ tickRangeMin: 0, tickRangeMax: 0 });

    expect(quoteV3Local(pool, TOKEN0, TOKEN1, 1n)).toBeNull();
  });

  it('returns null without usable pool state', () => {
    expect(quoteV3Local(makePool({ ticks: undefined }), TOKEN0, TOKEN1, 1_000n)).toBeNull();
    expect(quoteV3Local(makePool({ liquidity: 0n }), TOKEN0, TOKEN1, 1_000n)).toBeNull();
    expect(
      quoteV3Local(makePool({ sqrtPriceX96: undefined }), TOKEN0, TOKEN1, 1_000n),
    ).toBeNull();
  });

  it('returns null for an unknown token or zero input', () => {
    const pool = makePool();
    const unknown = '0x0000000000000000000000000000000000000003' as Address;

    expect(quoteV3Local(pool, unknown, TOKEN1, 1_000n)).toBeNull();
    expect(quoteV3Local(pool, TOKEN0, unknown, 1_000n)).toBeNull();
    expect(quoteV3Local(pool, TOKEN0, TOKEN1, 0n)).toBeNull();
  });

  it('crosses initialized ticks with the correct liquidity net', () => {
    // Selling token0 into a pool whose only position starts at tick -60
    // removes all liquidity when the price crosses below it, so the rest of
    // the order cannot be quoted locally.
    const pool = makePool({
      liquidity: 10n ** 18n,
      ticks: new Map([[-60, 10n ** 18n]]),
      tickWords: new Map([[-1, [-60]]]),
    });

    expect(quoteV3Local(pool, TOKEN0, TOKEN1, 10n ** 17n)).toBeNull();
  });
});
