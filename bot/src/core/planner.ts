import {
  BASE_ADDRESSES,
  PROVIDER_FEE_BPS,
  PROVIDER_INDEX,
  SWAP_KIND,
  ZERO_ADDRESS,
  type Address,
  type ArbParams,
  type Opportunity,
  type RouteLeg,
  type SwapCall,
  type TokenInfo,
} from '@fla/shared';
import { applySlippage, ceilDiv } from './amm';

export interface PlanInput {
  opportunity: Opportunity;
  baseToken: TokenInfo;
  quoteToken: TokenInfo;
  basePriceUsd: number;
  slippageBps: number;
  gasCostUsd: number;
  router?: Address;
  deadlineSeconds?: number;
  nowMs?: number;
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function toSwapCall(
  leg: RouteLeg,
  tokenIn: Address,
  tokenOut: Address,
  minAmountOut: bigint,
  v3RouterOverride?: Address,
): SwapCall | null {
  if (minAmountOut <= 0n) return null;

  if (leg.kind === 'univ3' || leg.kind === 'pancakev3') {
    if (leg.fee === undefined) return null;
    const defaultRouter =
      leg.kind === 'pancakev3'
        ? BASE_ADDRESSES.pancakeV3Router
        : (v3RouterOverride ?? BASE_ADDRESSES.uniswapV3SwapRouter02);
    return {
      kind: SWAP_KIND.uniswapV3,
      router: leg.router ?? defaultRouter,
      tokenIn,
      tokenOut,
      amountIn: 0n,
      minAmountOut,
      fee: leg.fee,
      stable: false,
      factory: ZERO_ADDRESS,
    };
  }

  if (leg.kind === 'slipstream') {
    if (leg.tickSpacing === undefined || leg.tickSpacing <= 0) return null;
    return {
      kind: SWAP_KIND.slipstream,
      router: leg.router ?? BASE_ADDRESSES.slipstreamRouter,
      tokenIn,
      tokenOut,
      amountIn: 0n,
      minAmountOut,
      fee: leg.tickSpacing,
      stable: false,
      factory: ZERO_ADDRESS,
    };
  }

  if (leg.kind === 'univ2' || leg.kind === 'baseswap') {
    const defaultRouter =
      leg.kind === 'baseswap'
        ? BASE_ADDRESSES.baseswapV2Router
        : BASE_ADDRESSES.sushiV2Router;
    return {
      kind: SWAP_KIND.uniswapV2,
      router: leg.router ?? defaultRouter,
      tokenIn,
      tokenOut,
      amountIn: 0n,
      minAmountOut,
      fee: 0,
      stable: false,
      factory: ZERO_ADDRESS,
    };
  }

  const factory = leg.factory ?? BASE_ADDRESSES.aerodromeFactory;
  if (factory === ZERO_ADDRESS) return null;

  return {
    kind: SWAP_KIND.aerodrome,
    router: leg.router ?? BASE_ADDRESSES.aerodromeRouter,
    tokenIn,
    tokenOut,
    amountIn: 0n,
    minAmountOut,
    fee: 0,
    stable: leg.stable ?? false,
    factory,
  };
}

/**
 * Convert a detected opportunity (2-leg direct or 3+-leg triangular) into the
 * exact calldata shape the executor expects. Returns null if the route cannot
 * satisfy the on-chain profit gate.
 */
export function buildArbPlan(input: PlanInput): ArbParams | null {
  const { opportunity, baseToken } = input;
  const { legs } = opportunity;
  if (legs.length < 2) return null;

  const firstLeg = legs[0]!;
  const lastLeg = legs[legs.length - 1]!;
  if (
    !sameAddress(firstLeg.tokenIn, baseToken.address) ||
    !sameAddress(lastLeg.tokenOut, baseToken.address)
  ) {
    return null;
  }

  for (let i = 0; i < legs.length - 1; i++) {
    if (!sameAddress(legs[i]!.tokenOut, legs[i + 1]!.tokenIn)) {
      return null;
    }
  }

  // For standard 2-leg routes, still ensure the intermediate token matches `quoteToken`.
  if (legs.length === 2 && !sameAddress(firstLeg.tokenOut, input.quoteToken.address)) {
    return null;
  }

  const loan = BigInt(opportunity.loanAmount);
  if (loan <= 0n) return null;

  const minOuts = legs.map((leg) =>
    applySlippage(BigInt(leg.amountOut), input.slippageBps),
  );
  const minOutFinal = minOuts[minOuts.length - 1]!;

  const feeBps = BigInt(PROVIDER_FEE_BPS[opportunity.provider]);
  const owed = loan + ceilDiv(loan * feeBps, 10_000n);

  const price = input.basePriceUsd > 0 ? input.basePriceUsd : 1;
  const gasBufferRaw =
    input.gasCostUsd > 0 && price > 0
      ? BigInt(
          Math.ceil(
            (input.gasCostUsd / price) * 10 ** baseToken.decimals,
          ),
        )
      : 0n;

  // Worst-case output allowed by the slippage checks, minus repayment and an
  // estimated gas buffer. This is the number enforced on-chain.
  const minProfit = minOutFinal - owed - gasBufferRaw;
  if (minProfit <= 0n) return null;

  const deadline = BigInt(
    Math.floor((input.nowMs ?? Date.now()) / 1000) + (input.deadlineSeconds ?? 90),
  );

  const swaps: SwapCall[] = [];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!;
    const swap = toSwapCall(
      leg,
      leg.tokenIn,
      leg.tokenOut,
      minOuts[i]!,
      input.router,
    );
    if (!swap) return null;
    swaps.push(swap);
  }

  return {
    provider: PROVIDER_INDEX[opportunity.provider],
    asset: baseToken.address,
    amount: loan,
    minProfit,
    deadline,
    swaps,
  };
}

/** Gas buffer helper exposed for tests and future strategy tuning. */
export function usdToTokenRaw(usd: number, priceUsd: number, decimals: number): bigint {
  if (usd <= 0 || priceUsd <= 0) return 0n;
  return BigInt(Math.ceil((usd / priceUsd) * 10 ** decimals));
}
