/** Pure AMM math. No network access, so every function here is unit-testable. */

export const BPS = 10_000n;

/**
 * Uniswap V2 constant-product output with fee in basis points.
 * `feeBps` is the LP fee, e.g. 30 for a 0.30% pool.
 */
export function getAmountOutV2(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps = 30n,
): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  if (feeBps < 0n || feeBps >= BPS) return 0n;

  const amountInWithFee = amountIn * (BPS - feeBps);
  return (amountInWithFee * reserveOut) / (reserveIn * BPS + amountInWithFee);
}

/**
 * Aerodrome V2 volatile (`stable = false`) output. Matches Aerodrome Pool.sol:
 * integer fee deduction on `amountIn` before constant-product division.
 */
export function getAmountOutAerodromeVolatile(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps = 30n,
): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  if (feeBps < 0n || feeBps >= BPS) return 0n;

  const amountInAfterFee = amountIn - (amountIn * feeBps) / BPS;
  if (amountInAfterFee <= 0n) return 0n;
  return (amountInAfterFee * reserveOut) / (reserveIn + amountInAfterFee);
}

export interface TwoPoolResult {
  amountOut: bigint;
  profit: bigint;
}

/** Buy on pool A, sell on pool B. Flash-loan premium is applied by the caller. */
export function twoPoolProfit(
  amountIn: bigint,
  buyReserveIn: bigint,
  buyReserveOut: bigint,
  sellReserveIn: bigint,
  sellReserveOut: bigint,
  feeBps = 30n,
): TwoPoolResult {
  if (amountIn <= 0n) return { amountOut: 0n, profit: 0n };
  const intermediate = getAmountOutV2(amountIn, buyReserveIn, buyReserveOut, feeBps);
  if (intermediate <= 0n) return { amountOut: 0n, profit: 0n };
  const amountOut = getAmountOutV2(intermediate, sellReserveIn, sellReserveOut, feeBps);
  return { amountOut, profit: amountOut - amountIn };
}

export interface OptimalV2Params {
  buyReserveIn: bigint;
  buyReserveOut: bigint;
  sellReserveIn: bigint;
  sellReserveOut: bigint;
  maxAmountIn: bigint;
  feeBps?: bigint;
  iterations?: number;
}

export interface OptimalV2Result extends TwoPoolResult {
  amountIn: bigint;
}

/**
 * Ternary search over a unimodal profit curve. Returns the best non-negative
 * input even when the opportunity is unprofitable (profit <= 0).
 */
export function findOptimalV2Arb(params: OptimalV2Params): OptimalV2Result {
  const {
    buyReserveIn,
    buyReserveOut,
    sellReserveIn,
    sellReserveOut,
    maxAmountIn,
    feeBps = 30n,
    iterations = 64,
  } = params;

  if (maxAmountIn <= 0n) return { amountIn: 0n, amountOut: 0n, profit: 0n };

  const score = (amountIn: bigint): TwoPoolResult =>
    twoPoolProfit(
      amountIn,
      buyReserveIn,
      buyReserveOut,
      sellReserveIn,
      sellReserveOut,
      feeBps,
    );

  let lo = 0n;
  let hi = maxAmountIn;

  for (let i = 0; i < iterations; i++) {
    const third = (hi - lo) / 3n;
    if (third === 0n) break;

    const m1 = lo + third;
    const m2 = hi - third;
    if (score(m1).profit < score(m2).profit) {
      lo = m1;
    } else {
      hi = m2;
    }
  }

  const candidates = new Set<bigint>([lo, (lo + hi) / 2n, hi]);
  let best: OptimalV2Result = { amountIn: 0n, amountOut: 0n, profit: 0n };

  for (const amountIn of candidates) {
    if (amountIn <= 0n || amountIn > maxAmountIn) continue;
    const result = score(amountIn);
    if (result.profit > best.profit) {
      best = { amountIn, ...result };
    }
  }

  return best;
}

const Q192 = 1n << 192n;
const PRICE_SCALE = 10n ** 18n;

/**
 * Convert a Uniswap V3 `sqrtPriceX96` into a human price (token1 per token0).
 * Uses bigint math so it stays accurate for 18-decimal tokens.
 */
export function priceFromSqrtPriceX96(
  sqrtPriceX96: bigint,
  decimals0: number,
  decimals1: number,
): number {
  if (sqrtPriceX96 <= 0n) return 0;
  const decimalDiff = decimals0 - decimals1;
  const factor = 10n ** BigInt(Math.abs(decimalDiff));
  const numerator =
    sqrtPriceX96 * sqrtPriceX96 * PRICE_SCALE * (decimalDiff >= 0 ? factor : 1n);
  const denominator = Q192 * (decimalDiff >= 0 ? 1n : factor);
  return Number(numerator / denominator) / 1e18;
}

export function applySlippage(amount: bigint, slippageBps: number): bigint {
  const bps = BigInt(Math.max(0, Math.min(10_000, Math.trunc(slippageBps))));
  return (amount * (BPS - bps)) / BPS;
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) return 0n;
  return (a + b - 1n) / b;
}
