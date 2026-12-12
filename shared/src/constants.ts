import type { ProviderName } from './types';

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  aave: 'Aave V3',
  morpho: 'Morpho Blue',
};

export const PROVIDER_FEE_BPS: Record<ProviderName, number> = {
  aave: 5,
  morpho: 0,
};

export const PROVIDER_INDEX: Record<ProviderName, 0 | 1> = {
  aave: 0,
  morpho: 1,
};

export const SWAP_KIND = {
  uniswapV3: 0,
  uniswapV2: 1,
  aerodrome: 2,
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
