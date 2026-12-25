export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export type PoolKind =
  | 'univ3'
  | 'univ2'
  | 'aerodrome'
  | 'slipstream'
  | 'pancakev3'
  | 'baseswap';
export type ProviderName = 'aave' | 'morpho' | 'balancer';
export type BotMode = 'paper' | 'live';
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
  tickSpacing?: number;
  stable?: boolean;
  factory?: Address;
  router?: Address;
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
  tickSpacing?: number;
  stable?: boolean;
  factory?: Address;
  router?: Address;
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
  simulated: number;
  reverted: number;
  winRate: number;
  totalProfitUsd: number;
  totalGasUsd: number;
  netProfitUsd: number;
  todayProfitUsd: number;
  /** Best-1-per-scan-burst detected net potential (de-duplicated across overlapping routes). */
  detectedPotentialUsd: number;
  todayDetectedPotentialUsd: number;
  detectedBursts: number;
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
  pairs?: string[];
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
  deltaUsd?: number;
  gasUsd?: number;
  pair?: string;
  status?: string;
}

export interface PoolMarketSnapshot {
  id: string;
  pair: string;
  kind: PoolKind;
  label: string;
  feeBps?: number;
  spotPriceUsd: number;
  active: boolean;
  updatedAt: number;
}

export interface PairSpreadSnapshot {
  pair: string;
  baseSymbol: string;
  referencePriceUsd: number;
  poolCount: number;
  bestRoute?: string;
  bestProvider?: ProviderName;
  bestSpreadBps: number | null;
  bestNetProfitUsd: number | null;
  bestLoanUsd: number | null;
  flashLiquidityUsd?: Record<ProviderName, number>;
  updatedAt: number;
}

export interface RouteBreakdownSnapshot {
  pair: string;
  buyPoolId: string;
  sellPoolId: string;
  buyVenue: string;
  sellVenue: string;
  /** Optional full label for 3+-hop routes (e.g. leg1 → leg2 → leg3). */
  routeLabel?: string;
  hops?: number;
  provider: ProviderName;
  loanAmountUsd: number;
  spreadBps: number;
  grossProfitUsd: number;
  flashFeeUsd: number;
  gasCostUsd: number;
  netProfitUsd: number;
}

export interface SimulateQuoteRequest {
  buyPoolId: string;
  sellPoolId: string;
  provider: ProviderName;
  loanAmountUsd: number;
}

export interface SimulateQuoteResponse {
  pair: string;
  baseSymbol: string;
  quoteSymbol: string;
  buyVenue: string;
  sellVenue: string;
  provider: ProviderName;
  loanAmountFormatted: string;
  loanAmountUsd: number;
  leg1OutFormatted: string;
  leg2OutFormatted: string;
  spreadBps: number;
  grossProfitUsd: number;
  flashFeeBps: number;
  flashFeeUsd: number;
  gasCostUsd: number;
  netProfitUsd: number;
  minProfitUsd: number;
  slippageBps: number;
  executable: boolean;
  blockNumber?: string;
  note?: string;
}

export type LiquidationStatus = 'liquidatable' | 'at_risk' | 'watch';

export interface LiquidationCandidate {
  borrower: Address;
  protocol: 'Aave V3';
  totalCollateralUsd: number;
  totalDebtUsd: number;
  liquidationThresholdPct: number;
  healthFactor: number;
  bufferPct: number;
  status: LiquidationStatus;
  maxCloseableDebtUsd: number;
  estBonusUsd: number;
  updatedAt: number;
}

export interface LiquidationMonitorSnapshot {
  enabled: boolean;
  protocol: 'Aave V3';
  trackedBorrowers: number;
  liquidatableCount: number;
  atRiskCount: number;
  totalDebtMonitoredUsd: number;
  totalPotentialBonusUsd: number;
  candidates: LiquidationCandidate[];
  lastUpdatedAt: number;
  lastBlock?: string;
  lastError?: string;
}

export interface DashboardData {
  status: BotStatus;
  stats: Stats;
  opportunities: Opportunity[];
  trades: Trade[];
  pnlSeries: PnlPoint[];
  /** Cumulative curve of best-1-per-scan-burst detected net potential. */
  potentialPnlSeries?: PnlPoint[];
  markets?: PairSpreadSnapshot[];
  pools?: PoolMarketSnapshot[];
  topRoutes?: RouteBreakdownSnapshot[];
  liquidations?: LiquidationMonitorSnapshot;
  generatedAt: number;
}

export interface SwapCall {
  kind: 0 | 1 | 2 | 3;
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
  provider: 0 | 1 | 2;
  asset: Address;
  amount: bigint;
  minProfit: bigint;
  deadline: bigint;
  swaps: SwapCall[];
}
