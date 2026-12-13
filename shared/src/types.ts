export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export type PoolKind = 'univ3' | 'univ2';
export type ProviderName = 'aave' | 'morpho';
export type BotMode = 'demo' | 'paper' | 'live';
export type AiScorerMode = 'off' | 'shadow' | 'enforce';

export interface AiOpportunityScore {
  probability: number;
  probabilityTarget: 'persisted' | 'simulated' | 'landed' | 'prior';
  expectedNetUsd: number;
  modelVersion: string;
  decision: 'take' | 'skip';
  shadow: boolean;
}

export type OpportunityStatus =
  | 'detected'
  | 'simulated'
  | 'submitted'
  | 'confirmed'
  | 'reverted'
  | 'skipped'
  | 'expired';

export interface TokenInfo {
  address: Address;
  symbol: string;
  decimals: number;
}

export interface PoolInfo {
  id: string;
  kind: PoolKind;
  address: Address;
  token0: Address;
  token1: Address;
  token0Symbol: string;
  token1Symbol: string;
  fee?: number;
  label: string;
}

export interface RouteLeg {
  poolId: string;
  kind: PoolKind;
  venue: string;
  tokenIn: Address;
  tokenOut: Address;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountIn: string;
  amountOut: string;
  fee?: number;
}

export interface Opportunity {
  id: string;
  createdAt: number;
  pair: string;
  direction: string;
  buyVenue: string;
  sellVenue: string;
  provider: ProviderName;
  loanToken: string;
  loanAmount: string;
  loanAmountUsd: number;
  expectedProfit: string;
  expectedProfitUsd: number;
  spreadBps: number;
  gasCostUsd: number;
  status: OpportunityStatus;
  txHash?: Hex;
  legs: RouteLeg[];
  reason?: string;
  ai?: AiOpportunityScore;
}

export interface Trade {
  id: string;
  opportunityId: string;
  createdAt: number;
  pair: string;
  provider: ProviderName;
  loanAmountUsd: number;
  profitUsd: number;
  gasUsed?: string;
  gasCostUsd: number;
  txHash?: Hex;
  status: 'submitted' | 'simulated' | 'confirmed' | 'reverted';
  error?: string;
}

export interface Stats {
  totalTrades: number;
  confirmed: number;
  reverted: number;
  winRate: number;
  totalProfitUsd: number;
  totalGasUsd: number;
  netProfitUsd: number;
  todayProfitUsd: number;
  opportunities: number;
  uptimeSec: number;
}

export interface BotStatus {
  online: boolean;
  mode: BotMode;
  dryRun: boolean;
  chainId: number;
  chainName: string;
  startedAt: number;
  uptimeSec: number;
  lastBlock?: string;
  poolCount: number;
  scans: number;
  opportunities: number;
  trades: number;
  paused: boolean;
  version: string;
  executor?: Address;
  lastError?: string;
  ai?: {
    scorerMode: AiScorerMode;
    modelVersion: string;
    featureLog: boolean;
    enabled: boolean;
    lastError?: string;
  };
}

export interface PnlPoint {
  t: number;
  pnl: number;
}

export interface DashboardData {
  status: BotStatus;
  stats: Stats;
  opportunities: Opportunity[];
  trades: Trade[];
  pnlSeries: PnlPoint[];
  generatedAt: number;
}

export interface SwapCall {
  kind: 0 | 1 | 2;
  router: Address;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minAmountOut: bigint;
  fee: number;
  stable: boolean;
  factory: Address;
}

export interface ArbParams {
  provider: 0 | 1;
  asset: Address;
  amount: bigint;
  minProfit: bigint;
  deadline: bigint;
  swaps: SwapCall[];
}
