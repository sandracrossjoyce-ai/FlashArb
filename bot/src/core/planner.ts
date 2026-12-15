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

  if (leg.kind === 'univ3') {
    if (leg.fee === undefined) return null;
    return {
      kind: SWAP_KIND.uniswapV3,
      router: leg.router ?? v3RouterOverride ?? BASE_ADDRESSES.uniswapV3SwapRouter02,
      tokenIn,
      tokenOut,
      amountIn: 0n,
      minAmountOut,
      fee: leg.fee,
      stable: false,
      factory: ZERO_ADDRESS,
    };
  }

  if (leg.kind === 'univ2') {
    return {
      kind: SWAP_KIND.uniswapV2,
      router: leg.router ?? BASE_ADDRESSES.sushiV2Router,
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
 * Convert a detected opportunity into the exact calldata shape the executor
 * expects. Returns null if the route cannot satisfy the on-chain profit gate.
 */
export function buildArbPlan(input: PlanInput): ArbParams | null {
  const { opportunity, baseToken, quoteToken } = input;
  if (opportunity.legs.length < 2) return null;

  const buyLeg = opportunity.legs[0];
  const sellLeg = opportunity.legs[1];
  if (!buyLeg || !sellLeg) return null;

  if (
    !sameAddress(buyLeg.tokenIn, baseToken.address) ||
    !sameAddress(buyLeg.tokenOut, quoteToken.address) ||
    !sameAddress(sellLeg.tokenIn, quoteToken.address) ||
    !sameAddress(sellLeg.tokenOut, baseToken.address)
  ) {
    return null;
  }

  const loan = BigInt(opportunity.loanAmount);
  if (loan <= 0n) return null;

  const minOutFirst = applySlippage(BigInt(buyLeg.amountOut), input.slippageBps);
  const minOutFinal = applySlippage(BigInt(sellLeg.amountOut), input.slippageBps);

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

  // Worst-case output allowed by the two slippage checks, minus repayment and
  // an estimated gas buffer. This is the number enforced on-chain.
  const minProfit = minOutFinal - owed - gasBufferRaw;
  if (minProfit <= 0n) return null;

  const deadline = BigInt(
    Math.floor((input.nowMs ?? Date.now()) / 1000) + (input.deadlineSeconds ?? 90),
  );

  const firstSwap = toSwapCall(
    buyLeg,
    baseToken.address,
    quoteToken.address,
    minOutFirst,
    input.router,
  );
  const secondSwap = toSwapCall(
    sellLeg,
    quoteToken.address,
    baseToken.address,
    minOutFinal,
    input.router,
  );
  if (!firstSwap || !secondSwap) return null;

  const swaps: SwapCall[] = [firstSwap, secondSwap];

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
