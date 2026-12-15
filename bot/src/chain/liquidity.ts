import {
  BASE_ADDRESSES,
  PROVIDER_FEE_BPS,
  ZERO_ADDRESS,
  aavePoolAbi,
  erc20Abi,
  type Address,
  type ProviderName,
  type TokenInfo,
} from '@fla/shared';
import type { BotPublicClient } from './client';

export type ProviderLiquidity = Record<ProviderName, bigint>;

const ALL_PROVIDERS: ProviderName[] = ['balancer', 'morpho', 'aave'];
const REFRESH_INTERVAL_MS = 120_000;

/**
 * Pick the lowest-fee flash-loan provider with enough liquidity for `loanAmount`.
 *
 * - Fee-free providers (`balancer`, `morpho`) are checked first, breaking ties
 *   in favor of `preferredProvider`.
 * - Falls back to `aave` (5 bps) when neither fee-free provider holds enough.
 * - Returns `null` when liquidity was checked and no provider can cover the loan.
 * - When `liquidity` is omitted (not yet loaded), returns `preferredProvider`.
 */
export function selectFlashProvider(
  loanAmount: bigint,
  preferredProvider: ProviderName,
  liquidity?: ProviderLiquidity,
): ProviderName | null {
  if (!liquidity) return preferredProvider;
  if (loanAmount <= 0n) return null;

  const ordered = ALL_PROVIDERS.slice().sort((a, b) => {
    const feeDiff = PROVIDER_FEE_BPS[a] - PROVIDER_FEE_BPS[b];
    if (feeDiff !== 0) return feeDiff;
    if (a === preferredProvider) return -1;
    if (b === preferredProvider) return 1;
    return 0;
  });

  for (const provider of ordered) {
    if ((liquidity[provider] ?? 0n) >= loanAmount) {
      return provider;
    }
  }

  return null;
}

/**
 * Tracks available flash-loan liquidity across Balancer V2, Morpho Blue, and
 * Aave V3 (via each reserve's `aToken` balance) in a single periodic multicall.
 */
export class FlashLiquidityTracker {
  private readonly aTokens = new Map<string, Address>();
  private readonly liquidity = new Map<string, ProviderLiquidity>();
  private initialized = false;
  private lastRefreshAt = 0;

  async refresh(
    client: BotPublicClient,
    tokens: TokenInfo[],
    blockNumber: bigint,
    force = false,
  ): Promise<void> {
    if (tokens.length === 0) return;

    const unique = new Map<string, TokenInfo>();
    for (const token of tokens) {
      unique.set(token.address.toLowerCase(), token);
    }
    const list = [...unique.values()];

    if (!this.initialized) {
      await this.discoverAaveTokens(client, list, blockNumber);
      this.initialized = true;
    }

    const now = Date.now();
    if (!force && this.lastRefreshAt > 0 && now - this.lastRefreshAt < REFRESH_INTERVAL_MS) {
      return;
    }

    type BalanceCall = {
      address: Address;
      abi: typeof erc20Abi;
      functionName: 'balanceOf';
      args: readonly [Address];
    };

    const contracts: BalanceCall[] = [];
    const slots: Array<{ key: string; provider: ProviderName; index: number }> = [];

    for (const token of list) {
      const key = token.address.toLowerCase();

      slots.push({ key, provider: 'balancer', index: contracts.length });
      contracts.push({
        address: token.address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [BASE_ADDRESSES.balancerVault],
      });

      slots.push({ key, provider: 'morpho', index: contracts.length });
      contracts.push({
        address: token.address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [BASE_ADDRESSES.morpho],
      });

      const aToken = this.aTokens.get(key);
      if (aToken && aToken !== ZERO_ADDRESS) {
        slots.push({ key, provider: 'aave', index: contracts.length });
        contracts.push({
          address: token.address,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [aToken],
        });
      }
    }

    try {
      const results = await client.multicall({
        contracts,
        blockNumber,
        allowFailure: true,
      });

      const updated = new Map<string, ProviderLiquidity>();
      for (const token of list) {
        updated.set(token.address.toLowerCase(), { balancer: 0n, morpho: 0n, aave: 0n });
      }

      for (const slot of slots) {
        const result = results[slot.index];
        if (result?.status === 'success' && typeof result.result === 'bigint') {
          updated.get(slot.key)![slot.provider] = result.result;
        }
      }

      for (const [key, entry] of updated) {
        this.liquidity.set(key, entry);
      }
      this.lastRefreshAt = now;
    } catch {
      // Keep the previous snapshot; the next scan will retry.
    }
  }

  get(tokenAddress: Address): ProviderLiquidity | undefined {
    return this.liquidity.get(tokenAddress.toLowerCase());
  }

  private async discoverAaveTokens(
    client: BotPublicClient,
    tokens: TokenInfo[],
    blockNumber: bigint,
  ): Promise<void> {
    try {
      const results = await client.multicall({
        contracts: tokens.map((token) => ({
          address: BASE_ADDRESSES.aavePool,
          abi: aavePoolAbi,
          functionName: 'getReserveData' as const,
          args: [token.address] as const,
        })),
        blockNumber,
        allowFailure: true,
      });

      results.forEach((result, index) => {
        if (result.status !== 'success') return;
        const data = result.result as { aTokenAddress?: Address };
        if (data?.aTokenAddress && data.aTokenAddress !== ZERO_ADDRESS) {
          this.aTokens.set(tokens[index]!.address.toLowerCase(), data.aTokenAddress);
        }
      });
    } catch {
      // Non-fatal: Aave balances will simply read as 0 until retried.
    }
  }
}
