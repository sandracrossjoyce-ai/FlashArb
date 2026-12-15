import { describe, expect, it } from 'vitest';
import {
  applySlippage,
  ceilDiv,
  findOptimalV2Arb,
  getAmountOutAerodromeVolatile,
  getAmountOutV2,
  priceFromSqrtPriceX96,
  twoPoolProfit,
} from '../src/core/amm';

const E18 = 10n ** 18n;

describe('Uniswap V2 math', () => {
  it('applies the LP fee and preserves the invariant direction', () => {
    const out = getAmountOutV2(1_000n * E18, 1_000_000n * E18, 1_000_000n * E18, 30n);
    expect(out).toBeGreaterThan(990n * E18);
    expect(out).toBeLessThan(1_000n * E18);
    expect(getAmountOutV2(0n, 1n, 1n)).toBe(0n);
    expect(getAmountOutV2(1n, 0n, 1n)).toBe(0n);
  });

  it('computes Aerodrome volatile output matching Pool.sol fee deduction', () => {
    // 1000 input, 30 bps fee -> 997 after fee; (997 * 1_000_000) / (1_000_000 + 997)
    const out = getAmountOutAerodromeVolatile(1_000n, 1_000_000n, 1_000_000n, 30n);
    expect(out).toBe((997n * 1_000_000n) / 1_000_997n);
    expect(getAmountOutAerodromeVolatile(0n, 1n, 1n)).toBe(0n);
    expect(getAmountOutAerodromeVolatile(1n, 0n, 1n)).toBe(0n);
  });

  it('computes a profitable two-pool round trip', () => {
    const result = twoPoolProfit(
      1_000n * E18,
      1_000_000n * E18,
      1_000_000n * E18,
      1_000_000n * E18,
      1_020_000n * E18,
      30n,
    );
    expect(result.amountOut).toBeGreaterThan(1_000n * E18);
    expect(result.profit).toBeGreaterThan(0n);
  });

  it('finds a positive optimal size', () => {
    const result = findOptimalV2Arb({
      buyReserveIn: 1_000_000n * E18,
      buyReserveOut: 1_000_000n * E18,
      sellReserveIn: 1_000_000n * E18,
      sellReserveOut: 1_020_000n * E18,
      maxAmountIn: 100_000n * E18,
    });

    expect(result.amountIn).toBeGreaterThan(0n);
    expect(result.profit).toBeGreaterThan(0n);
    expect(result.amountIn).toBeLessThanOrEqual(100_000n * E18);
  });

  it('returns zero when the pools are in sync', () => {
    const result = findOptimalV2Arb({
      buyReserveIn: 1_000_000n * E18,
      buyReserveOut: 1_000_000n * E18,
      sellReserveIn: 1_000_000n * E18,
      sellReserveOut: 1_000_000n * E18,
      maxAmountIn: 100_000n * E18,
    });
    expect(result.profit).toBeLessThanOrEqual(0n);
  });
});

describe('price helpers', () => {
  it('converts sqrtPriceX96 to a human price', () => {
    const sqrtPriceX96 = BigInt(Math.round(Math.sqrt(3_000 / 1e12) * 2 ** 96));
    const price = priceFromSqrtPriceX96(sqrtPriceX96, 18, 6);
    expect(price).toBeGreaterThan(2_900);
    expect(price).toBeLessThan(3_100);
  });

  it('applies slippage in basis points', () => {
    expect(applySlippage(1_000_000n, 30)).toBe(997_000n);
    expect(applySlippage(1_000_000n, 0)).toBe(1_000_000n);
  });

  it('rounds division up', () => {
    expect(ceilDiv(10n, 3n)).toBe(4n);
    expect(ceilDiv(9n, 3n)).toBe(3n);
  });
});
