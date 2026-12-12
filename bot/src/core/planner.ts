import {
  BASE_ADDRESSES,
  PROVIDER_FEE_BPS,
  PROVIDER_INDEX,
  SWAP_KIND,
  ZERO_ADDRESS,
  type Address,
  type ArbParams,
  type Opportunity,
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
  if (buyLeg.fee === undefined || sellLeg.fee === undefined) return null;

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

  const router = input.router ?? BASE_ADDRESSES.uniswapV3SwapRouter02;
  const deadline = BigInt(
    Math.floor((input.nowMs ?? Date.now()) / 1000) + (input.deadlineSeconds ?? 90),
  );

  const swaps: SwapCall[] = [
    {
      kind: SWAP_KIND.uniswapV3,
      router,
      tokenIn: baseToken.address,
      tokenOut: quoteToken.address,
      amountIn: 0n,
      minAmountOut: minOutFirst,
      fee: buyLeg.fee,
      stable: false,
      factory: ZERO_ADDRESS,
    },
    {
      kind: SWAP_KIND.uniswapV3,
      router,
      tokenIn: quoteToken.address,
      tokenOut: baseToken.address,
      amountIn: 0n,
      minAmountOut: minOutFinal,
      fee: sellLeg.fee,
      stable: false,
      factory: ZERO_ADDRESS,
    },
  ];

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
