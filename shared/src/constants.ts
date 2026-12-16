import type { ProviderName } from './types';

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  aave: 'Aave V3',
  morpho: 'Morpho Blue',
  balancer: 'Balancer V2',
};

export const PROVIDER_FEE_BPS: Record<ProviderName, number> = {
  aave: 5,
  morpho: 0,
  balancer: 0,
};

export const PROVIDER_INDEX: Record<ProviderName, 0 | 1 | 2> = {
  aave: 0,
  morpho: 1,
  balancer: 2,
};

export const SWAP_KIND = {
  uniswapV3: 0,
  uniswapV2: 1,
  aerodrome: 2,
  slipstream: 3,
} as const;

export const OPPORTUNITY_STATUSES = [
  'detected',
  'simulated',
  'submitted',
  'confirmed',
  'reverted',
  'skipped',
  'expired',
] as const;
