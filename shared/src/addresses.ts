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
  cbBtc: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
  aero: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
  cbEth: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
  wstEth: '0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452',
  weEth: '0x04C0599Ae5A44757c0af6F9eC3b93da8976c150A',
  eurc: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42',
  virtual: '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b',
  brett: '0x532f27101965dd16442E59d40670FaF5eBB142E4',
  degen: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed',
  toshi: '0xAC1Bd2486aAf3B5C0fc3Fd868558b082a531B2B4',
  well: '0xA88594D404727625A9437C3f886C7643872296AE',
  morphoToken: '0xBAa5CC21fd487B8Fcc2F632f3F4E8D37262a0842',
  link: '0x88Fb150BDc53A65fe94Dea0c9BA0a6dAf8C6e196',
  aixbt: '0x4F9Fd6Be4a90f2620860d680c0d4d5Fb53d1A825',
  kaito: '0x98d0baa52b2D063E780DE12F615f963Fe8537553',
  zora: '0x1111111111166b7FE7bd91427724B487980aFc69',
  clanker: '0x1bc0c42215582d5A085795f4baDbaC3ff36d1Bcb',
  uni: '0xc3De830EA07524a0761646a6a4e4be0e114a3C83',
  aavePool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
  morpho: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
  balancerVault: '0xBA12222222228d8Ba445958a75a0704d566BF2C8',
  uniswapV3Factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
  uniswapV3SwapRouter02: '0x2626664c2603336E57B271c5C0b26F421741e481',
  uniswapV3QuoterV2: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
  sushiV2Factory: '0x71524B4f93c58fcbF659783284E38825f0622859',
  sushiV2Router: '0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891',
  aerodromeFactory: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da',
  aerodromeRouter: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43',
  slipstreamFactory: '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A',
  slipstreamRouter: '0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5',
  slipstreamQuoter: '0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0',
  pancakeV3Factory: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865',
  pancakeV3Router: '0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86',
  pancakeV3QuoterV2: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
  baseswapV2Factory: '0xFDa619b6d20975be80A10332cD39b9a4b0FAa8BB',
  baseswapV2Router: '0x327Df1E6de05895d2ab08513aaDD9313Fe505d86',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
} as const satisfies Record<string, Address>;

export const BASE_TOKENS = {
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
  CBBTC: {
    address: BASE_ADDRESSES.cbBtc,
    symbol: 'cbBTC',
    decimals: 8,
  },
  AERO: {
    address: BASE_ADDRESSES.aero,
    symbol: 'AERO',
    decimals: 18,
  },
  CBETH: {
    address: BASE_ADDRESSES.cbEth,
    symbol: 'cbETH',
    decimals: 18,
  },
  WSTETH: {
    address: BASE_ADDRESSES.wstEth,
    symbol: 'wstETH',
    decimals: 18,
  },
  WEETH: {
    address: BASE_ADDRESSES.weEth,
    symbol: 'weETH',
    decimals: 18,
  },
  EURC: {
    address: BASE_ADDRESSES.eurc,
    symbol: 'EURC',
    decimals: 6,
  },
  VIRTUAL: {
    address: BASE_ADDRESSES.virtual,
    symbol: 'VIRTUAL',
    decimals: 18,
  },
  BRETT: {
    address: BASE_ADDRESSES.brett,
    symbol: 'BRETT',
    decimals: 18,
  },
  DEGEN: {
    address: BASE_ADDRESSES.degen,
    symbol: 'DEGEN',
    decimals: 18,
  },
  TOSHI: {
    address: BASE_ADDRESSES.toshi,
    symbol: 'TOSHI',
    decimals: 18,
  },
  WELL: {
    address: BASE_ADDRESSES.well,
    symbol: 'WELL',
    decimals: 18,
  },
  MORPHO: {
    address: BASE_ADDRESSES.morphoToken,
    symbol: 'MORPHO',
    decimals: 18,
  },
  LINK: {
    address: BASE_ADDRESSES.link,
    symbol: 'LINK',
    decimals: 18,
  },
  AIXBT: {
    address: BASE_ADDRESSES.aixbt,
    symbol: 'AIXBT',
    decimals: 18,
  },
  KAITO: {
    address: BASE_ADDRESSES.kaito,
    symbol: 'KAITO',
    decimals: 18,
  },
  ZORA: {
    address: BASE_ADDRESSES.zora,
    symbol: 'ZORA',
    decimals: 18,
  },
  CLANKER: {
    address: BASE_ADDRESSES.clanker,
    symbol: 'CLANKER',
    decimals: 18,
  },
  UNI: {
    address: BASE_ADDRESSES.uni,
    symbol: 'UNI',
    decimals: 18,
  },
} as const satisfies Record<string, TokenInfo>;

export type BaseTokenSymbol = keyof typeof BASE_TOKENS;

/**
 * A tradable pair. `base` is the borrowed flash-loan asset; `quote` is the
 * counter-asset traded on Leg 1 and sold back to `base` on Leg 2.
 * High-volatility Base tokens use `base: 'WETH'` so every trade borrows deep
 * 0%-fee WETH liquidity on Morpho Blue / Balancer V2 and earns pure WETH profit.
 */
export interface PairTarget {
  id: string;
  label: string;
  base: BaseTokenSymbol;
  quote: BaseTokenSymbol;
  univ3FeeTiers: number[];
  /** True only for pegged/stablecoin pairs where Aerodrome stable curves apply. */
  stable?: boolean;
}

export const WETH_USDC_PAIR: PairTarget = {
  id: 'weth-usdc',
  label: 'WETH/USDC',
  base: 'WETH',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const CBBTC_USDC_PAIR: PairTarget = {
  id: 'cbbtc-usdc',
  label: 'cbBTC/USDC',
  base: 'CBBTC',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const AERO_USDC_PAIR: PairTarget = {
  id: 'aero-usdc',
  label: 'AERO/USDC',
  base: 'AERO',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const CBETH_USDC_PAIR: PairTarget = {
  id: 'cbeth-usdc',
  label: 'cbETH/USDC',
  base: 'CBETH',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const WSTETH_USDC_PAIR: PairTarget = {
  id: 'wsteth-usdc',
  label: 'wstETH/USDC',
  base: 'WSTETH',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const WEETH_USDC_PAIR: PairTarget = {
  id: 'weeth-usdc',
  label: 'weETH/USDC',
  base: 'WEETH',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const EURC_USDC_PAIR: PairTarget = {
  id: 'eurc-usdc',
  label: 'EURC/USDC',
  base: 'EURC',
  quote: 'USDC',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const WETH_VIRTUAL_PAIR: PairTarget = {
  id: 'weth-virtual',
  label: 'WETH/VIRTUAL',
  base: 'WETH',
  quote: 'VIRTUAL',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const WETH_BRETT_PAIR: PairTarget = {
  id: 'weth-brett',
  label: 'WETH/BRETT',
  base: 'WETH',
  quote: 'BRETT',
  univ3FeeTiers: [500, 3000, 10000],
};

export const WETH_DEGEN_PAIR: PairTarget = {
  id: 'weth-degen',
  label: 'WETH/DEGEN',
  base: 'WETH',
  quote: 'DEGEN',
  univ3FeeTiers: [100, 500, 3000, 10000],
};

export const WETH_TOSHI_PAIR: PairTarget = {
  id: 'weth-toshi',
  label: 'WETH/TOSHI',
  base: 'WETH',
  quote: 'TOSHI',
  univ3FeeTiers: [3000, 10000],
};

export const WETH_AERO_PAIR: PairTarget = {
  id: 'weth-aero',
  label: 'WETH/AERO',
  base: 'WETH',
  quote: 'AERO',
  univ3FeeTiers: [100, 3000, 10000],
};

export const WETH_WELL_PAIR: PairTarget = {
  id: 'weth-well',
  label: 'WETH/WELL',
  base: 'WETH',
  quote: 'WELL',
  univ3FeeTiers: [10000],
};

export const WETH_MORPHO_PAIR: PairTarget = {
  id: 'weth-morpho',
  label: 'WETH/MORPHO',
  base: 'WETH',
  quote: 'MORPHO',
  univ3FeeTiers: [100, 3000, 10000],
};

export const WETH_LINK_PAIR: PairTarget = {
  id: 'weth-link',
  label: 'WETH/LINK',
  base: 'WETH',
  quote: 'LINK',
  univ3FeeTiers: [3000, 10000],
};

export const WETH_AIXBT_PAIR: PairTarget = {
  id: 'weth-aixbt',
  label: 'WETH/AIXBT',
  base: 'WETH',
  quote: 'AIXBT',
  univ3FeeTiers: [500, 3000, 10000],
};

export const WETH_KAITO_PAIR: PairTarget = {
  id: 'weth-kaito',
  label: 'WETH/KAITO',
  base: 'WETH',
  quote: 'KAITO',
  univ3FeeTiers: [500, 3000, 10000],
};

export const WETH_ZORA_PAIR: PairTarget = {
  id: 'weth-zora',
  label: 'WETH/ZORA',
  base: 'WETH',
  quote: 'ZORA',
  univ3FeeTiers: [500, 3000, 10000],
};

export const WETH_CLANKER_PAIR: PairTarget = {
  id: 'weth-clanker',
  label: 'WETH/CLANKER',
  base: 'WETH',
  quote: 'CLANKER',
  univ3FeeTiers: [500, 3000, 10000],
};

export const WETH_UNI_PAIR: PairTarget = {
  id: 'weth-uni',
  label: 'WETH/UNI',
  base: 'WETH',
  quote: 'UNI',
  univ3FeeTiers: [500, 3000, 10000],
};

export const POOL_TARGETS: PairTarget[] = [
  WETH_USDC_PAIR,
  CBBTC_USDC_PAIR,
  AERO_USDC_PAIR,
  CBETH_USDC_PAIR,
  WSTETH_USDC_PAIR,
  WEETH_USDC_PAIR,
  EURC_USDC_PAIR,
  WETH_VIRTUAL_PAIR,
  WETH_BRETT_PAIR,
  WETH_DEGEN_PAIR,
  WETH_TOSHI_PAIR,
  WETH_AERO_PAIR,
  WETH_WELL_PAIR,
  WETH_MORPHO_PAIR,
  WETH_LINK_PAIR,
  WETH_AIXBT_PAIR,
  WETH_KAITO_PAIR,
  WETH_ZORA_PAIR,
  WETH_CLANKER_PAIR,
  WETH_UNI_PAIR,
];

export const DEFAULT_PAIR_ID = WETH_USDC_PAIR.id;

export const AAVE_FLASH_FEE_BPS = 5n;
export const MORPHO_FLASH_FEE_BPS = 0n;
export const BALANCER_FLASH_FEE_BPS = 0n;

export const BASESCAN_URL = 'https://basescan.org';
