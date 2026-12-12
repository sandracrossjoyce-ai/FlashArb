import type { Address, TokenInfo } from './types';

export const BASE_CHAIN_ID = 8453;
export const BASE_CHAIN = {
  id: BASE_CHAIN_ID,
  name: 'Base',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://mainnet.base.org'] } },
  blockExplorers: { default: { name: 'Basescan', url: 'https://basescan.org' } },
} as const;

export const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';

/**
 * Base mainnet addresses.
 *
 * IMPORTANT: every address is unverified until `npm run verify:addresses`
 * checks bytecode on the target chain. Never go live from a copy-pasted table.
 */
export const BASE_ADDRESSES = {
  weth: '0x4200000000000000000000000000000000000006',
  usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  aavePool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
  morpho: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
  uniswapV3Factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
  uniswapV3SwapRouter02: '0x2626664c2603336E57B271c5C0b26F421741e481',
  uniswapV3QuoterV2: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
  sushiV2Router: '0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891',
  aerodromeRouter: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
} as const satisfies Record<string, Address>;

export const BASE_TOKENS: Record<'WETH' | 'USDC', TokenInfo> = {
  WETH: {
    address: BASE_ADDRESSES.weth,
    symbol: 'WETH',
    decimals: 18,
  },
  USDC: {
    address: BASE_ADDRESSES.usdc,
    symbol: 'USDC',
    decimals: 6,
  },
};

export const WETH_USDC_PAIR = {
  id: 'weth-usdc',
  label: 'WETH/USDC',
  base: 'WETH' as const,
  quote: 'USDC' as const,
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const POOL_TARGETS = [WETH_USDC_PAIR];

export const AAVE_FLASH_FEE_BPS = 5n;
export const MORPHO_FLASH_FEE_BPS = 0n;

export const BASESCAN_URL = 'https://basescan.org';
