import type { Address } from 'viem';
import type { PoolState } from './types';

/**
 * Minimal, exact Uniswap V3 swap math for a single exact-input swap.
 *
 * Ported from v3-core's TickMath / SqrtPriceMath / SwapMath. BigInt has no
 * 256-bit overflow, so the Solidity overflow guards are unnecessary; the
 * rounding directions are preserved because they change the last wei.
 */

export const Q96 = 1n << 96n;
export const MIN_TICK = -887_272;
export const MAX_TICK = 887_272;

const MAX_UINT256 = (1n << 256n) - 1n;

function mulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  return (a * b) / denominator;
}

function mulDivUp(a: bigint, b: bigint, denominator: bigint): bigint {
  const product = a * b;
  if (product === 0n) return 0n;
  return (product + denominator - 1n) / denominator;
}

function divUp(a: bigint, b: bigint): bigint {
  if (a === 0n) return 0n;
  return (a + b - 1n) / b;
}

const TICK_RATIOS = [
  0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n,
  0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n,
  0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n,
  0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n,
  0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n,
  0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n,
  0x48a170391f7dc42444e8fa2n,
];

export function getSqrtRatioAtTick(tick: number): bigint {
  const absTick = BigInt(tick < 0 ? -tick : tick);
  if (absTick > BigInt(MAX_TICK)) throw new RangeError(`tick ${tick} is out of range`);

  let ratio =
    (absTick & 0x1n) === 0n
      ? 0x100000000000000000000000000000000n
      : 0xfffcb933bd6fad37aa2d162d1a594001n;

  for (let i = 0; i < TICK_RATIOS.length; i++) {
    if ((absTick & (1n << BigInt(i + 1))) !== 0n) {
      ratio = (ratio * TICK_RATIOS[i]!) >> 128n;
    }
  }

  if (tick > 0) ratio = MAX_UINT256 / ratio;

  return (ratio >> 32n) + ((ratio & 0xffffffffn) === 0n ? 0n : 1n);
}

/** Amount of token0 needed for a price move, rounded as requested. */
export function getAmount0Delta(
  sqrtRatioAX96: bigint,
  sqrtRatioBX96: bigint,
  liquidity: bigint,
  roundUp: boolean,
): bigint {
  let a = sqrtRatioAX96;
  let b = sqrtRatioBX96;
  if (a > b) [a, b] = [b, a];

  const numerator1 = liquidity << 96n;
  const numerator2 = b - a;
  if (roundUp) {
    return divUp(mulDivUp(numerator1, numerator2, b), a);
  }
  return mulDiv(numerator1, numerator2, b) / a;
}

/** Amount of token1 needed for a price move, rounded as requested. */
export function getAmount1Delta(
  sqrtRatioAX96: bigint,
  sqrtRatioBX96: bigint,
  liquidity: bigint,
  roundUp: boolean,
): bigint {
  let a = sqrtRatioAX96;
  let b = sqrtRatioBX96;
  if (a > b) [a, b] = [b, a];

  const difference = b - a;
  return roundUp
    ? mulDivUp(liquidity, difference, Q96)
    : mulDiv(liquidity, difference, Q96);
}

function getNextSqrtPriceFromAmount0RoundingUp(
  sqrtP: bigint,
  liquidity: bigint,
  amount: bigint,
  add: boolean,
): bigint {
  if (amount === 0n) return sqrtP;
  const numerator1 = liquidity << 96n;
  const product = amount * sqrtP;

  if (add) {
    const denominator = numerator1 + product;
    if (denominator <= 0n) throw new Error('sqrt price denominator underflow');
    return mulDivUp(numerator1, sqrtP, denominator);
  }

  const denominator = numerator1 - product;
  if (denominator <= 0n) throw new Error('sqrt price denominator underflow');
  return mulDivUp(numerator1, sqrtP, denominator);
}

function getNextSqrtPriceFromAmount1RoundingDown(
  sqrtP: bigint,
  liquidity: bigint,
  amount: bigint,
  add: boolean,
): bigint {
  const quotient = (amount << 96n) / liquidity;
  return add ? sqrtP + quotient : sqrtP - quotient;
}

export interface SwapStep {
  sqrtNext: bigint;
  amountIn: bigint;
  amountOut: bigint;
  feeAmount: bigint;
}

/** One exact-input step toward a target sqrt price. */
export function computeSwapStepExactIn(
  sqrtCurrent: bigint,
  sqrtTarget: bigint,
  liquidity: bigint,
  amountRemaining: bigint,
  feePips: number,
): SwapStep {
  if (amountRemaining <= 0n || liquidity <= 0n) {
    return { sqrtNext: sqrtCurrent, amountIn: 0n, amountOut: 0n, feeAmount: 0n };
  }

  const zeroForOne = sqrtCurrent >= sqrtTarget;
  const fee = BigInt(feePips);
  const amountRemainingLessFee =
    (amountRemaining * (1_000_000n - fee)) / 1_000_000n;

  const maxAmountIn = zeroForOne
    ? getAmount0Delta(sqrtTarget, sqrtCurrent, liquidity, true)
    : getAmount1Delta(sqrtCurrent, sqrtTarget, liquidity, true);

  if (amountRemainingLessFee >= maxAmountIn) {
    const amountOut = zeroForOne
      ? getAmount1Delta(sqrtTarget, sqrtCurrent, liquidity, false)
      : getAmount0Delta(sqrtCurrent, sqrtTarget, liquidity, false);
    const feeAmount = mulDivUp(maxAmountIn, fee, 1_000_000n - fee);
    return { sqrtNext: sqrtTarget, amountIn: maxAmountIn, amountOut, feeAmount };
  }

  const sqrtNext = zeroForOne
    ? getNextSqrtPriceFromAmount0RoundingUp(
        sqrtCurrent,
        liquidity,
        amountRemainingLessFee,
        true,
      )
    : getNextSqrtPriceFromAmount1RoundingDown(
        sqrtCurrent,
        liquidity,
        amountRemainingLessFee,
        true,
      );

  const amountIn = zeroForOne
    ? getAmount0Delta(sqrtNext, sqrtCurrent, liquidity, true)
    : getAmount1Delta(sqrtCurrent, sqrtNext, liquidity, true);
  const amountOut = zeroForOne
    ? getAmount1Delta(sqrtNext, sqrtCurrent, liquidity, false)
    : getAmount0Delta(sqrtCurrent, sqrtNext, liquidity, false);

  return {
    sqrtNext,
    amountIn,
    amountOut,
    feeAmount: amountRemaining - amountIn,
  };
}

export interface LocalQuotePool {
  token0: Address;
  token1: Address;
  fee?: number;
  tickSpacing?: number;
  sqrtPriceX96?: bigint;
  tick?: number;
  liquidity?: bigint;
  ticks?: Map<number, bigint>;
  /** Initialized ticks grouped by bitmap word, ascending within each word. */
  tickWords?: Map<number, number[]>;
  tickRangeMin?: number;
  tickRangeMax?: number;
}

function groupTicksByWord(
  ticks: Map<number, bigint> | undefined,
  spacing: number,
): Map<number, number[]> {
  const words = new Map<number, number[]>();
  if (!ticks) return words;

  for (const tick of [...ticks.keys()].sort((a, b) => a - b)) {
    const compressed = Math.floor(tick / spacing);
    const word = compressed >> 8;
    const list = words.get(word);
    if (list) list.push(tick);
    else words.set(word, [tick]);
  }
  return words;
}

/** First index whose value is >= target. */
function lowerBound(sorted: number[], target: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid]! < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function nextTickInWord(
  words: Map<number, number[]>,
  compressed: number,
  spacing: number,
  down: boolean,
): { tick: number; initialized: boolean } {
  const word = compressed >> 8;
  const list = words.get(word);

  if (down) {
    // Highest initialized tick at or below the current compressed tick.
    if (list) {
      const index = lowerBound(list, compressed * spacing + 1) - 1;
      if (index >= 0) return { tick: list[index]!, initialized: true };
    }
    // Otherwise the first tick of the current word. Crossing it moves the
    // search into the previous word on the next iteration.
    return { tick: word * 256 * spacing, initialized: false };
  }

  // Upward search starts one tick past the current compressed tick.
  const nextCompressed = compressed + 1;
  const nextWord = nextCompressed >> 8;
  const nextList = words.get(nextWord);
  if (nextList) {
    const index = lowerBound(nextList, nextCompressed * spacing);
    if (index < nextList.length) {
      return { tick: nextList[index]!, initialized: true };
    }
  }
  // Otherwise step to the last tick of the word; the next iteration starts
  // in the following word.
  return { tick: (nextWord * 256 + 255) * spacing, initialized: false };
}

/**
 * Exact-input quote from cached pool state. Returns null when the swap would
 * leave the loaded tick range (or the state is incomplete), so the caller can
 * fall back to QuoterV2.
 *
 * The step loop mirrors v3-core: it searches for the next initialized tick
 * within the current bitmap word, or steps to the word boundary when empty.
 * That matters because each step rounds the output down.
 */
export function quoteV3Local(
  pool: LocalQuotePool,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
): bigint | null {
  if (
    amountIn <= 0n ||
    pool.fee === undefined ||
    pool.sqrtPriceX96 === undefined ||
    pool.sqrtPriceX96 <= 0n ||
    pool.tick === undefined ||
    pool.liquidity === undefined ||
    pool.liquidity <= 0n ||
    pool.ticks === undefined ||
    pool.tickRangeMin === undefined ||
    pool.tickRangeMax === undefined
  ) {
    return null;
  }

  const zeroForOne = tokenIn.toLowerCase() === pool.token0.toLowerCase();
  const expectedOut = zeroForOne ? pool.token1 : pool.token0;
  if (!zeroForOne && tokenIn.toLowerCase() !== pool.token1.toLowerCase()) return null;
  if (tokenOut.toLowerCase() !== expectedOut.toLowerCase()) return null;

  const spacing = pool.tickSpacing ?? 1;
  const words = pool.tickWords ?? groupTicksByWord(pool.ticks, spacing);

  let tick = pool.tick;
  let sqrtCurrent = pool.sqrtPriceX96;
  let liquidity = pool.liquidity;
  let remaining = amountIn;
  let totalOut = 0n;
  let guard = 0;

  while (remaining > 0n) {
    if (guard++ > 512) return null;

    const compressed = Math.floor(tick / spacing);
    const target = nextTickInWord(words, compressed, spacing, zeroForOne);

    if (target.tick < pool.tickRangeMin || target.tick > pool.tickRangeMax) {
      return null;
    }

    const targetSqrt = getSqrtRatioAtTick(target.tick);
    if (zeroForOne ? targetSqrt > sqrtCurrent : targetSqrt < sqrtCurrent) return null;

    // An initialized tick exactly at the current price needs only a liquidity
    // crossing. Uninitialized boundaries advance the search without moving.
    if (targetSqrt === sqrtCurrent) {
      if (target.initialized) {
        const net = pool.ticks.get(target.tick) ?? 0n;
        liquidity = zeroForOne ? liquidity - net : liquidity + net;
        if (liquidity <= 0n) return null;
      }
      tick = zeroForOne ? target.tick - 1 : target.tick;
      continue;
    }

    const step = computeSwapStepExactIn(
      sqrtCurrent,
      targetSqrt,
      liquidity,
      remaining,
      pool.fee,
    );

    if (step.amountIn === 0n && step.feeAmount === 0n && step.sqrtNext === sqrtCurrent) {
      return null;
    }

    totalOut += step.amountOut;
    const consumed = step.amountIn + step.feeAmount;
    remaining = consumed >= remaining ? 0n : remaining - consumed;
    sqrtCurrent = step.sqrtNext;

    if (step.sqrtNext === targetSqrt) {
      if (target.initialized) {
        const net = pool.ticks.get(target.tick) ?? 0n;
        liquidity = zeroForOne ? liquidity - net : liquidity + net;
        if (liquidity <= 0n && remaining > 0n) return null;
      }
      tick = zeroForOne ? target.tick - 1 : target.tick;
    } else if (remaining > 0n) {
      // The loaded tick range is too shallow for this size.
      return null;
    }
  }

  return totalOut > 0n ? totalOut : null;
}

export function isLocalQuoteSupported(pool: PoolState): boolean {
  return (
    pool.ticks !== undefined &&
    pool.tickRangeMin !== undefined &&
    pool.tickRangeMax !== undefined &&
    pool.sqrtPriceX96 !== undefined &&
    pool.tick !== undefined &&
    (pool.liquidity ?? 0n) > 0n
  );
}
