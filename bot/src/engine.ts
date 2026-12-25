import {
  formatUnits,
  formatUsd,
  parseUnits,
  PROVIDER_FEE_BPS,
  PROVIDER_LABELS,
  type AiFeaturesV1,
  type AiLabelsV1,
  type ArbParams,
  type BotStatus,
  type DashboardData,
  type LiquidationMonitorSnapshot,
  type Opportunity,
  type PairSpreadSnapshot,
  type PairTarget,
  type PoolMarketSnapshot,
  type ProviderName,
  type RouteBreakdownSnapshot,
  type SimulateQuoteRequest,
  type SimulateQuoteResponse,
  type TokenInfo,
} from '@fla/shared';
import { AiDataset } from './ai/dataset';
import { buildAiFeatures } from './ai/features';
import { AiHistory, type RouteOutcomeKind } from './ai/history';
import {
  PersistenceTracker,
  persistenceSample,
  type PendingPersistence,
} from './ai/persistence';
import { AiScorer } from './ai/scorer';
import { BlockSource } from './chain/blocks';
import {
  createPublicClientFor,
  createWalletFor,
  createWsClientFor,
  type BotPublicClient,
} from './chain/client';
import { discoverPools, refreshPools } from './chain/discovery';
import { FlashLiquidityTracker, selectFlashProvider } from './chain/liquidity';
import { AaveLiquidationMonitor } from './liquidations/aave';
import { refreshTicks } from './chain/ticks';
import { ApiServer } from './api/server';
import type { BotConfig } from './config';
import { applySlippage, ceilDiv, priceFromSqrtPriceX96 } from './core/amm';
import { buildArbPlan } from './core/planner';
import { detectOpportunities, type BestSpreadObservation } from './core/detector';
import { detectTriangularOpportunities } from './core/triangular';
import type { PoolState } from './core/types';
import {
  getTokenPriceUsd,
  getWethPriceUsd,
  isConcentratedPool,
  isPoolActive,
  makeQuotePool,
  quotePoolLocal,
} from './core/v3';
import { ExecutionService, type ExecutionResult } from './execution/executor';
import { logger } from './logger';
import { Notifier } from './ops/telegram';
import { RiskManager } from './state/risk';
import { Store } from './state/store';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
}

/**
 * Pick up to `limit` highest-profit opportunities that do not share any poolId
 * so independent pairs profitable in the same block can each be verified
 * without double-counting overlapping liquidity.
 */
export function selectDisjointOpportunities(
  ordered: Opportunity[],
  limit: number,
): Opportunity[] {
  const max = Math.max(1, Math.trunc(limit));
  const selected: Opportunity[] = [];
  const usedPools = new Set<string>();

  for (const opportunity of ordered) {
    if (selected.length >= max) break;
    const poolIds = opportunity.legs.map((leg) => leg.poolId.toLowerCase());
    if (poolIds.some((id) => usedPools.has(id))) continue;
    selected.push(opportunity);
    for (const id of poolIds) usedPools.add(id);
  }

  return selected;
}

interface ScanContext {
  pair: PairTarget;
  base: TokenInfo;
  quote: TokenInfo;
  pools: PoolState[];
  basePriceUsd: number;
}

export class ArbEngine {
  private readonly store: Store;
  private readonly risk: RiskManager;
  private readonly notifier: Notifier;

  private publicClient?: BotPublicClient;
  private execution?: ExecutionService;
  private api?: ApiServer;
  private blocks?: BlockSource;

  private pools: PoolState[] = [];
  private readonly startedAt = Date.now();
  private lastBlock?: bigint;
  private scans = 0;
  private running = false;
  private scanning = false;
  private lastScanAt = 0;
  private lastError?: string;
  private lastPriceUsd = 3_000;
  private lastEthPriceUsd = 3_000;
  private readonly priceCache = new Map<string, { price: number; at: number }>();
  private readonly lastExecutionAt = new Map<string, number>();
  private readonly aiHistory = new AiHistory();
  private readonly aiScorer: AiScorer;
  private readonly aiDataset?: AiDataset;
  private readonly persistence = new PersistenceTracker();
  private readonly flashLiquidity = new FlashLiquidityTracker();
  private readonly liquidations: AaveLiquidationMonitor;
  private latestMarkets: PairSpreadSnapshot[] = [];
  private latestPools: PoolMarketSnapshot[] = [];
  private latestTopRoutes: RouteBreakdownSnapshot[] = [];

  constructor(private readonly config: BotConfig) {
    this.store = new Store(config.mode, {
      databaseUrl: config.databaseUrl,
      redisUrl: config.redisUrl,
    });
    this.risk = new RiskManager(config.strategy.dailyLossLimitUsd);
    this.notifier = new Notifier(config.telegram);
    this.aiScorer = new AiScorer(config.ai);
    if (config.ai.featureLog) {
      this.aiDataset = new AiDataset(config.mode, undefined, (error) => {
        logger.warn({ error: errorMessage(error) }, 'AI dataset write failed');
      });
    }
    this.liquidations = new AaveLiquidationMonitor({
      enabled: config.liquidations.enabled,
      pollIntervalMs: config.liquidations.pollIntervalMs,
      logsRpcUrl: config.liquidations.logsRpcUrl,
      minAlertBonusUsd: config.liquidations.minAlertBonusUsd,
      onLiquidatable: (candidate) => {
        logger.info(
          {
            borrower: candidate.borrower,
            healthFactor: candidate.healthFactor.toFixed(4),
            debtUsd: formatUsd(candidate.totalDebtUsd),
            estBonusUsd: formatUsd(candidate.estBonusUsd),
          },
          'Aave V3 liquidatable account detected',
        );
        void this.notifier.send(
          `Aave V3 Liquidation Alert (Base)\n` +
            `Borrower: ${candidate.borrower}\n` +
            `Health Factor: ${candidate.healthFactor.toFixed(4)}\n` +
            `Debt: ${formatUsd(candidate.totalDebtUsd)} · Collateral: ${formatUsd(candidate.totalCollateralUsd)}\n` +
            `Est. 5% Bonus: ${formatUsd(candidate.estBonusUsd)}`,
        );
      },
      onLog: (message, meta) => logger.warn({ ...meta }, message),
    });
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    await this.store.init();

    this.api = new ApiServer(this, this.config);
    await this.api.start();

    const publicClient = createPublicClientFor(this.config);
    this.publicClient = publicClient;
    const chainId = await publicClient.getChainId();
    if (chainId !== this.config.chainId) {
      throw new Error(`RPC chain ${chainId} does not match CHAIN_ID ${this.config.chainId}`);
    }

    const block = await publicClient.getBlockNumber();
    this.pools = await discoverPools(publicClient, this.config, block);
    if (this.pools.length === 0) {
      throw new Error(
        'No pools discovered across Uniswap V3, Sushi V2, or Aerodrome. Check RPC_URL, PAIRS, and token addresses.',
      );
    }

    this.lastBlock = block;
    this.latestPools = this.buildPoolSnapshots(this.pools);

    const walletContext = createWalletFor(this.config);
    this.execution = new ExecutionService(
      this.config,
      {
        publicClient,
        wallet: walletContext?.wallet,
        account: walletContext?.account,
      },
      this.store,
      this.risk,
      this.notifier,
    );

    await this.scan();

    this.blocks = new BlockSource({
      ...(this.config.wsUrl ? { wsClient: createWsClientFor(this.config) } : {}),
      pollIntervalMs: this.config.strategy.scanIntervalMs,
      onBlock: (blockNumber, baseFeePerGas) =>
        void this.scan({
          ...(blockNumber !== undefined ? { blockNumber } : {}),
          ...(baseFeePerGas !== undefined ? { baseFeePerGas } : {}),
        }),
      onError: (error) =>
        logger.warn({ error: error.message }, 'Block subscription unavailable'),
      onModeChange: (mode) =>
        logger.info(
          { mode, pollIntervalMs: this.config.strategy.scanIntervalMs },
          mode === 'websocket' ? 'Watching new block headers' : 'Polling for new blocks',
        ),
    });
    this.blocks.start();

    logger.info(
      {
        mode: this.config.mode,
        dryRun: this.config.dryRun,
        pools: this.pools.length,
        pairs: this.config.pairs.map((pair) => pair.label),
        wethPriceUsd: this.lastEthPriceUsd,
        dashboard: `http://${this.config.api.host}:${this.config.api.port}`,
      },
      'Flash arb bot started',
    );

    await this.notifier.send(
      `Flash arb bot started on ${this.config.chainName} in ${this.config.mode.toUpperCase()} mode. ` +
        `Pools: ${this.pools.length}.`,
    );
  }

  async stop(): Promise<void> {
    this.blocks?.stop();
    this.blocks = undefined;
    try {
      await this.api?.close();
    } finally {
      this.api = undefined;
      this.running = false;
      await this.store.close();
    }
  }

  getStatus(): BotStatus {
    const risk = this.risk.snapshot();
    const uptimeSec = Math.floor((Date.now() - this.startedAt) / 1_000);
    return {
      online: this.running,
      mode: this.config.mode,
      dryRun: this.config.dryRun,
      chainId: this.config.chainId,
      chainName: this.config.chainName,
      startedAt: this.startedAt,
      uptimeSec,
      ...(this.lastBlock !== undefined ? { lastBlock: this.lastBlock.toString() } : {}),
      poolCount: this.pools.length,
      pairs: this.config.pairs.map((pair) => pair.label),
      scans: this.scans,
      opportunities: this.store.opportunityCount,
      trades: this.store.tradeCount,
      paused: risk.paused,
      version: this.config.version,
      ai: this.aiScorer.status,
      ...(this.config.executor ? { executor: this.config.executor } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  getLiquidations(): LiquidationMonitorSnapshot {
    return this.liquidations.getSnapshot();
  }

  async getDashboard(): Promise<DashboardData> {
    const base = await this.store.snapshotAsync(this.getStatus());
    return {
      ...base,
      markets: this.latestMarkets,
      pools: this.latestPools,
      topRoutes: this.latestTopRoutes,
      liquidations: this.liquidations.getSnapshot(),
    };
  }

  async simulateQuote(request: SimulateQuoteRequest): Promise<SimulateQuoteResponse> {
    if (!(request.provider in PROVIDER_LABELS)) {
      throw new Error('Invalid flash-loan provider');
    }
    if (!Number.isFinite(request.loanAmountUsd) || request.loanAmountUsd <= 0 || request.loanAmountUsd > 500_000) {
      throw new Error('loanAmountUsd must be between 1 and 500,000');
    }

    const buyPool = this.pools.find((pool) => pool.id === request.buyPoolId.toLowerCase());
    const sellPool = this.pools.find((pool) => pool.id === request.sellPoolId.toLowerCase());
    if (!buyPool || !sellPool) {
      throw new Error('Selected pool not found — wait for initial pool discovery');
    }
    if (buyPool.id === sellPool.id) {
      throw new Error('Buy venue and sell venue must be different pools');
    }
    if (!buyPool.pairId || buyPool.pairId !== sellPool.pairId) {
      throw new Error('Buy and sell pools must belong to the same pair');
    }

    const pair = this.config.pairs.find((candidate) => candidate.id === buyPool.pairId);
    if (!pair) throw new Error('Pair configuration not found');
    const base = this.config.tokens[pair.base];
    const quote = this.config.tokens[pair.quote];
    if (!base || !quote) throw new Error('Pair token metadata not found');

    const basePriceUsd =
      this.priceCache.get(base.address.toLowerCase())?.price ??
      (base.symbol === 'WETH'
        ? this.lastEthPriceUsd
        : base.symbol === 'USDC'
          ? 1
          : this.impliedSpotPriceUsd(buyPool, base, quote));
    if (!Number.isFinite(basePriceUsd) || basePriceUsd <= 0) {
      throw new Error('USD reference price unavailable yet');
    }

    const loanRaw = parseUnits(
      (request.loanAmountUsd / basePriceUsd).toFixed(base.decimals),
      base.decimals,
    );
    if (loanRaw <= 0n) throw new Error('Loan amount is too small');

    const block = this.lastBlock ?? 0n;
    const quoteFn = this.publicClient
      ? makeQuotePool(this.publicClient, {
          localOnly: this.config.strategy.localQuotesOnly,
        })
      : async (pool: PoolState, tokenIn: typeof base.address, tokenOut: typeof quote.address, amountIn: bigint) =>
          quotePoolLocal(pool, tokenIn, tokenOut, amountIn) ?? 0n;

    const leg1Out = await quoteFn(buyPool, base.address, quote.address, loanRaw, block);
    const leg2Out =
      leg1Out > 0n
        ? await quoteFn(sellPool, quote.address, base.address, leg1Out, block)
        : 0n;

    const flashFeeBps = PROVIDER_FEE_BPS[request.provider as ProviderName];
    const flashFeeRaw = ceilDiv(loanRaw * BigInt(flashFeeBps), 10_000n);
    const gasCostUsd = this.config.strategy.gasCostUsd;
    const slippageBps = this.config.strategy.slippageBps;

    const baseScale = 10 ** base.decimals;
    const grossProfitRaw = leg2Out > 0n ? leg2Out - loanRaw : -loanRaw;
    const grossProfitUsd = (Number(grossProfitRaw) / baseScale) * basePriceUsd;
    const flashFeeUsd = (Number(flashFeeRaw) / baseScale) * basePriceUsd;
    const netProfitUsd = leg2Out > 0n ? grossProfitUsd - flashFeeUsd - gasCostUsd : 0;
    const spreadBps =
      leg2Out > 0n ? (Number(leg2Out) / Number(loanRaw) - 1) * 10_000 : 0;

    const minOutFinal = applySlippage(leg2Out, slippageBps);
    const gasBufferRaw = BigInt(Math.ceil((gasCostUsd / basePriceUsd) * baseScale));
    const minProfitRaw = leg2Out > 0n ? minOutFinal - loanRaw - flashFeeRaw - gasBufferRaw : 0n;
    const minProfitUsd = (Number(minProfitRaw) / baseScale) * basePriceUsd;

    const liquidityMap = this.flashLiquidity.get(base.address);
    const availableOnSelected = liquidityMap?.[request.provider];
    const suggestedProvider = liquidityMap
      ? selectFlashProvider(loanRaw, request.provider, liquidityMap)
      : request.provider;

    let note: string | undefined;
    if (leg1Out <= 0n || leg2Out <= 0n) {
      note =
        'Swap exceeds the pool’s local liquidity/tick window at this loan size (try a smaller amount).';
    } else if (availableOnSelected !== undefined && availableOnSelected < loanRaw) {
      const availableUsd =
        (Number(availableOnSelected) / baseScale) * basePriceUsd;
      note = suggestedProvider
        ? `${PROVIDER_LABELS[request.provider]} only holds ${formatUsd(availableUsd)} of ${base.symbol}; auto-router would use ${PROVIDER_LABELS[suggestedProvider]} instead.`
        : `No flash-loan provider currently holds ${formatUsd(request.loanAmountUsd)} of ${base.symbol} on Base (max available on ${PROVIDER_LABELS[request.provider]}: ${formatUsd(availableUsd)}).`;
    }

    const hasLiquidity =
      availableOnSelected === undefined || availableOnSelected >= loanRaw;

    return {
      pair: pair.label,
      baseSymbol: base.symbol,
      quoteSymbol: quote.symbol,
      buyVenue: buyPool.label,
      sellVenue: sellPool.label,
      provider: request.provider,
      loanAmountFormatted: `${Number(formatUnits(loanRaw, base.decimals)).toFixed(6)} ${base.symbol}`,
      loanAmountUsd: request.loanAmountUsd,
      leg1OutFormatted:
        leg1Out > 0n
          ? `${Number(formatUnits(leg1Out, quote.decimals)).toFixed(4)} ${quote.symbol}`
          : '0',
      leg2OutFormatted:
        leg2Out > 0n
          ? `${Number(formatUnits(leg2Out, base.decimals)).toFixed(6)} ${base.symbol}`
          : '0',
      spreadBps,
      grossProfitUsd: leg2Out > 0n ? grossProfitUsd : 0,
      flashFeeBps,
      flashFeeUsd,
      gasCostUsd,
      netProfitUsd,
      minProfitUsd,
      slippageBps,
      executable: leg2Out > 0n && hasLiquidity && netProfitUsd > 0 && minProfitRaw > 0n,
      ...(this.lastBlock !== undefined ? { blockNumber: this.lastBlock.toString() } : {}),
      ...(note ? { note } : {}),
    };
  }

  pause(reason = 'manual'): BotStatus {
    this.risk.pause(reason);
    void this.notifier.send(`Bot paused: ${reason}`);
    logger.warn({ reason }, 'Bot paused');
    return this.getStatus();
  }

  resume(): BotStatus {
    this.risk.resume();
    void this.notifier.send('Bot resumed');
    logger.info('Bot resumed');
    return this.getStatus();
  }

  private async buildScanContexts(
    client: BotPublicClient,
    block: bigint,
  ): Promise<ScanContext[]> {
    const contexts: ScanContext[] = [];

    await Promise.all(
      this.config.pairs.map(async (pair) => {
        const base = this.config.tokens[pair.base];
        const quote = this.config.tokens[pair.quote];
        if (!base || !quote) return;

        const pools = this.pools.filter(
          (pool) => pool.pairId === pair.id && isPoolActive(pool),
        );
        if (pools.length < 2) return;

        const basePriceUsd = await this.resolvePrice(client, base, quote, pools, block);
        if (basePriceUsd <= 0) {
          logger.warn({ pair: pair.label }, 'No USD price for pair; skipping it');
          return;
        }

        contexts.push({ pair, base, quote, pools, basePriceUsd });
      }),
    );

    const order = new Map(this.config.pairs.map((pair, index) => [pair.id, index]));
    return contexts.sort(
      (a, b) => (order.get(a.pair.id) ?? 0) - (order.get(b.pair.id) ?? 0),
    );
  }

  private async resolvePrice(
    client: BotPublicClient,
    base: TokenInfo,
    quote: TokenInfo,
    pools: PoolState[],
    block: bigint,
  ): Promise<number> {
    if (base.symbol === 'USDC') return 1;

    const key = base.address.toLowerCase();
    const cached = this.priceCache.get(key);
    if (cached && Date.now() - cached.at < 30_000) return cached.price;

    // For WETH-borrowed pairs against a non-USDC counter-asset (e.g. WETH/VIRTUAL,
    // WETH/DEGEN), price the borrowed WETH in USD via the WETH/USDC pools.
    const price =
      base.symbol === 'WETH' && quote.symbol !== 'USDC'
        ? await getWethPriceUsd(
            client,
            this.pools,
            base.address,
            this.config.tokens.USDC.address,
            block,
          )
        : await getTokenPriceUsd(
            client,
            pools,
            base.address,
            quote.address,
            base.decimals,
            quote.decimals,
            block,
          );
    if (price > 0) {
      this.priceCache.set(key, { price, at: Date.now() });
      return price;
    }
    return cached?.price ?? (base.symbol === 'WETH' ? this.lastEthPriceUsd : 0);
  }

  private async resolveEthPrice(
    client: BotPublicClient,
    contexts: ScanContext[],
    block: bigint,
  ): Promise<number> {
    const wethContext = contexts.find((context) => context.base.symbol === 'WETH');
    if (wethContext && wethContext.basePriceUsd > 0) {
      this.lastEthPriceUsd = wethContext.basePriceUsd;
      return wethContext.basePriceUsd;
    }

    const weth = this.config.tokens.WETH;
    const usdc = this.config.tokens.USDC;
    const key = weth.address.toLowerCase();
    const cached = this.priceCache.get(key);
    if (cached && Date.now() - cached.at < 30_000) {
      this.lastEthPriceUsd = cached.price;
      return cached.price;
    }

    const price = await getWethPriceUsd(client, this.pools, weth.address, usdc.address, block);
    if (price > 0) {
      this.priceCache.set(key, { price, at: Date.now() });
      this.lastEthPriceUsd = price;
      return price;
    }

    return cached?.price ?? this.lastEthPriceUsd;
  }

  private async scan(hint?: {
    blockNumber?: bigint;
    baseFeePerGas?: bigint | null;
  }): Promise<void> {
    const publicClient = this.publicClient;
    if (!publicClient || this.scanning || !this.running) return;
    if (
      hint !== undefined &&
      this.config.strategy.minScanIntervalMs > 0 &&
      Date.now() - this.lastScanAt < this.config.strategy.minScanIntervalMs
    ) {
      return;
    }
    const lockAcquired = await this.store.acquireScanLock(120_000);
    if (!lockAcquired) {
      logger.debug({ mode: this.config.mode }, 'Skipping scan; another instance holds the lock');
      return;
    }
    this.scanning = true;
    this.lastScanAt = Date.now();
    const quoteStartedAt = Date.now();

    try {
      const block = hint?.blockNumber ?? (await publicClient.getBlockNumber());
      const hasHeaderFee = hint?.baseFeePerGas !== undefined;
      const [, blockData] = await Promise.all([
        refreshPools(publicClient, this.pools, block),
        // Reuse the WebSocket block header's baseFeePerGas when present to
        // avoid an extra eth_getBlockByNumber call on every scan.
        hasHeaderFee
          ? Promise.resolve(null)
          : publicClient.getBlock({ blockNumber: block }).catch(() => null),
      ]);
      const baseFeeRaw = hasHeaderFee ? hint.baseFeePerGas : blockData?.baseFeePerGas;
      const baseFeeGwei =
        typeof baseFeeRaw === 'bigint' ? Number(baseFeeRaw) / 1e9 : null;
      this.lastBlock = block;

      // Refresh Aave V3 liquidation monitor asynchronously on its own cadence
      // so DEX block scans are never delayed.
      void this.liquidations.maybeRefresh(publicClient, block);

      await refreshTicks(publicClient, this.pools, block);

      const quoteFn = makeQuotePool(publicClient, {
        localOnly: this.config.strategy.localQuotesOnly,
      });
      const contexts = await this.buildScanContexts(publicClient, block);
      if (contexts.length === 0) {
        throw new Error('No configured pair has two quotable pools and a USD price');
      }

      const flashTokens = new Map<string, TokenInfo>();
      for (const context of contexts) {
        flashTokens.set(context.base.address.toLowerCase(), context.base);
      }
      if (this.config.tokens.USDC) {
        flashTokens.set(this.config.tokens.USDC.address.toLowerCase(), this.config.tokens.USDC);
      }
      await this.flashLiquidity.refresh(publicClient, [...flashTokens.values()], block);

      const ethPriceUsd = await this.resolveEthPrice(publicClient, contexts, block);
      const reference =
        contexts.find((context) => context.base.symbol === 'WETH')?.basePriceUsd ??
        contexts[0]!.basePriceUsd;
      this.lastPriceUsd = reference;
      this.aiHistory.recordPrice(reference);

      // Resolve the previous scan's persistence sample before detecting new
      // candidates. These labels use only information available at this block.
      const persistenceLabels = await this.persistence.resolveAll(
        (pending) => this.requotePersistence(pending, quoteFn, block),
        block,
      );
      for (const label of persistenceLabels) this.aiDataset?.appendLabel(label);

      const opportunities: Opportunity[] = [];
      const contextById = new Map<string, ScanContext>();
      const markets: PairSpreadSnapshot[] = [];
      const topRoutes: RouteBreakdownSnapshot[] = [];

      for (const context of contexts) {
        let bestSpread: BestSpreadObservation | undefined;
        let pairRoutes: BestSpreadObservation[] = [];
        const providerLiquidity = this.flashLiquidity.get(context.base.address);
        const found = await detectOpportunities({
          pair: context.pair,
          base: context.base,
          quote: context.quote,
          pools: context.pools,
          basePriceUsd: context.basePriceUsd,
          maxLoanUsd: this.config.strategy.maxLoanUsd,
          minProfitUsd: this.config.strategy.minProfitUsd,
          gasCostUsd: this.config.strategy.gasCostUsd,
          preferredProvider: this.config.strategy.preferredProvider,
          ...(providerLiquidity ? { providerLiquidity } : {}),
          blockNumber: block,
          maxCandidates: this.config.ai.maxCandidates,
          quoteFn,
          onBestSpread: (observed) => {
            bestSpread = observed;
          },
          onObservedRoutes: (routes) => {
            pairRoutes = routes;
          },
          debug: (message, meta) => logger.debug({ ...meta, message }, 'Detector'),
        });
        for (const opportunity of found) {
          opportunities.push(opportunity);
          contextById.set(opportunity.id, context);
        }

        for (const route of pairRoutes) {
          topRoutes.push({
            pair: context.pair.label,
            buyPoolId: route.buyPoolId,
            sellPoolId: route.sellPoolId,
            buyVenue: route.buyVenue,
            sellVenue: route.sellVenue,
            provider: route.provider,
            loanAmountUsd: route.loanAmountUsd,
            spreadBps: route.spreadBps,
            grossProfitUsd: route.grossProfitUsd,
            flashFeeUsd: route.flashFeeUsd,
            gasCostUsd: this.config.strategy.gasCostUsd,
            netProfitUsd: route.netProfitUsd,
          });
        }

        const now = Date.now();
        const baseScale = 10 ** context.base.decimals;
        const flashLiquidityUsd = providerLiquidity
          ? {
              balancer: (Number(providerLiquidity.balancer) / baseScale) * context.basePriceUsd,
              morpho: (Number(providerLiquidity.morpho) / baseScale) * context.basePriceUsd,
              aave: (Number(providerLiquidity.aave) / baseScale) * context.basePriceUsd,
            }
          : undefined;
        const displayPriceUsd =
          context.base.symbol === 'WETH' && context.quote.symbol !== 'USDC'
            ? this.medianPoolSpotPriceUsd(context.pools, context.base, context.quote) ||
              context.basePriceUsd
            : context.basePriceUsd;
        markets.push({
          pair: context.pair.label,
          baseSymbol: context.base.symbol,
          referencePriceUsd: displayPriceUsd,
          poolCount: context.pools.length,
          ...(bestSpread
            ? {
                bestRoute: `${bestSpread.buyVenue} → ${bestSpread.sellVenue}`,
                bestProvider: bestSpread.provider,
              }
            : {}),
          bestSpreadBps: bestSpread ? bestSpread.spreadBps : null,
          bestNetProfitUsd: bestSpread ? bestSpread.netProfitUsd : null,
          bestLoanUsd: bestSpread ? bestSpread.loanAmountUsd : null,
          ...(flashLiquidityUsd ? { flashLiquidityUsd } : {}),
          updatedAt: now,
        });
      }

      const wethContext = contexts.find(
        (context) => context.base.symbol === 'WETH' && context.quote.symbol === 'USDC',
      );
      if (wethContext) {
        const intermediateByAddr = new Map<string, TokenInfo>();
        for (const context of contexts) {
          if (context.base.symbol !== 'WETH' && context.quote.symbol === 'USDC') {
            intermediateByAddr.set(context.base.address.toLowerCase(), context.base);
          } else if (context.base.symbol === 'WETH' && context.quote.symbol !== 'USDC') {
            intermediateByAddr.set(context.quote.address.toLowerCase(), context.quote);
          }
        }
        const intermediates = [...intermediateByAddr.values()];
        const wethLiquidity = this.flashLiquidity.get(wethContext.base.address);
        const usdcLiquidity = this.flashLiquidity.get(wethContext.quote.address);
        const triangular = await detectTriangularOpportunities({
          weth: wethContext.base,
          usdc: wethContext.quote,
          intermediates,
          pools: this.pools,
          wethPriceUsd: wethContext.basePriceUsd,
          maxLoanUsd: this.config.strategy.maxLoanUsd,
          minProfitUsd: this.config.strategy.minProfitUsd,
          gasCostUsd: this.config.strategy.gasCostUsd,
          preferredProvider: this.config.strategy.preferredProvider,
          ...(wethLiquidity ? { providerLiquidity: wethLiquidity } : {}),
          ...(usdcLiquidity ? { usdcProviderLiquidity: usdcLiquidity } : {}),
          blockNumber: block,
          maxCandidates: this.config.ai.maxCandidates,
          quoteFn,
          onObservedRoutes: (triRoutes) => {
            topRoutes.push(...triRoutes);
          },
        });
        const wethTriContext: ScanContext = { ...wethContext, pools: this.pools };
        const usdcTriContext: ScanContext = {
          pair: wethContext.pair,
          base: wethContext.quote,
          quote: wethContext.base,
          pools: this.pools,
          basePriceUsd: 1,
        };
        for (const opportunity of triangular) {
          opportunities.push(opportunity);
          contextById.set(
            opportunity.id,
            opportunity.loanToken === wethContext.quote.symbol ? usdcTriContext : wethTriContext,
          );
        }
      }

      this.latestMarkets = markets;
      this.latestPools = this.buildPoolSnapshots(this.pools);
      this.latestTopRoutes = topRoutes
        .sort((a, b) => b.netProfitUsd - a.netProfitUsd)
        .slice(0, 10);

      opportunities.sort((a, b) => b.expectedProfitUsd - a.expectedProfitUsd);

      this.scans++;
      this.lastError = undefined;
      const scanId = `${this.config.mode}-${this.scans}`;
      const buildFeatures = this.aiScorer.enabled || this.aiDataset !== undefined;
      const featuresById = new Map<string, AiFeaturesV1>();
      const plans = new Map<string, ArbParams | null>();
      const planFor = (opportunity: Opportunity): ArbParams | null => {
        if (!plans.has(opportunity.id)) {
          const context = contextById.get(opportunity.id);
          plans.set(
            opportunity.id,
            context
              ? buildArbPlan({
                  opportunity,
                  baseToken: context.base,
                  quoteToken: context.quote,
                  basePriceUsd: context.basePriceUsd,
                  slippageBps: this.config.strategy.slippageBps,
                  gasCostUsd: this.config.strategy.gasCostUsd,
                })
              : null,
          );
        }
        return plans.get(opportunity.id) ?? null;
      };

      for (const opportunity of opportunities) {
        this.store.addOpportunity(opportunity);
        logger.info(
          {
            pair: opportunity.pair,
            route: opportunity.direction,
            loanUsd: formatUsd(opportunity.loanAmountUsd),
            profitUsd: formatUsd(opportunity.expectedProfitUsd),
            spreadBps: opportunity.spreadBps.toFixed(1),
          },
          'Opportunity detected',
        );

        if (!buildFeatures) continue;
        const context = contextById.get(opportunity.id);
        if (!context) continue;
        try {
          const features = buildAiFeatures({
            opportunity,
            pools: context.pools,
            baseToken: context.base,
            basePriceUsd: context.basePriceUsd,
            referencePriceUsd: reference,
            mode: this.config.mode,
            scanId,
            gasCostUsd: this.config.strategy.gasCostUsd,
            slippageBps: this.config.strategy.slippageBps,
            quoteStartedAt,
            decisionBlock: block,
            quoteBlock: block,
            baseFeeGwei,
            plan: planFor(opportunity),
            now: Date.now(),
            history: this.aiHistory,
          });
          featuresById.set(opportunity.id, features);
          const score = this.aiScorer.score(features);
          if (score) {
            opportunity.ai = score;
            this.store.updateOpportunity(opportunity.id, { ai: score });
          }
          this.aiDataset?.appendFeatures(features);
          // Record after building features so spread statistics contain only
          // observations that were available before this decision.
          this.aiHistory.recordSpread(features.routeKey, features.spreadBps);
        } catch (error) {
          logger.warn(
            { opportunityId: opportunity.id, error: errorMessage(error) },
            'AI feature extraction failed',
          );
        }
      }

      const baseline = opportunities[0];
      // Shadow mode never changes selection. Enforce mode can only reject a
      // candidate or fall through to the next one; it cannot loosen any gate.
      const eligible = this.aiScorer.enforcing
        ? opportunities.filter((opportunity) => opportunity.ai?.decision === 'take')
        : opportunities;
      const selectedList = selectDisjointOpportunities(
        eligible,
        this.config.strategy.maxExecutionsPerScan,
      );
      const selectedIds = new Set(selectedList.map((item) => item.id));
      const selected = selectedList[0];

      if (this.aiDataset) {
        for (const opportunity of persistenceSample(
          opportunities,
          this.config.ai.persistenceSample,
          this.scans,
        )) {
          const features = featuresById.get(opportunity.id);
          if (!features) continue;
          this.persistence.add({
            features,
            opportunity,
            minProfitUsd: this.config.strategy.minProfitUsd,
            gasCostUsd: this.config.strategy.gasCostUsd,
            score: opportunity.ai ?? null,
          });
        }

        for (const opportunity of opportunities) {
          const isSelected = selectedIds.has(opportunity.id);
          const score = opportunity.ai;
          const label: AiLabelsV1 = {
            schemaVersion: 1,
            opportunityId: opportunity.id,
            mode: this.config.mode,
            kind: 'policy',
            selectedByPolicy: isSelected,
            shadow: this.config.mode !== 'live',
            decision: isSelected ? 'take' : 'skip',
            reason: isSelected
              ? 'selected'
              : this.aiScorer.enforcing && score?.decision === 'skip'
                ? 'ai_scorer'
                : 'not_selected',
            ...(score
              ? {
                  modelVersion: score.modelVersion,
                  modelProbability: score.probability,
                  modelExpectedNetUsd: score.expectedNetUsd,
                }
              : {}),
            labelTs: Date.now(),
          };
          this.aiDataset.appendLabel(label);
        }
      }

      for (const item of selectedList) {
        this.persistence.markSelected(item.id);
      }
      if (baseline && selected?.id !== baseline.id && this.aiScorer.enforcing) {
        this.store.updateOpportunity(baseline.id, {
          status: 'skipped',
          reason: 'ai_scorer',
        });
      }

      for (const item of selectedList) {
        const context = contextById.get(item.id);
        await this.maybeExecute(
          item,
          planFor(item),
          context?.basePriceUsd ?? this.lastPriceUsd,
          ethPriceUsd,
        );
      }
    } catch (error) {
      this.lastError = errorMessage(error);
      logger.error({ error: this.lastError }, 'Scan failed');
    } finally {
      this.scanning = false;
      await this.store.releaseScanLock();
      void this.store.refreshSharedSnapshot();
    }
  }

  private async maybeExecute(
    opportunity: Opportunity,
    plan: ArbParams | null,
    basePriceUsd: number,
    ethPriceUsd: number,
  ): Promise<void> {
    if (!this.execution) return;

    const decision = this.risk.canTrade();
    if (!decision.ok) {
      this.store.updateOpportunity(opportunity.id, {
        status: 'skipped',
        reason: decision.reason ?? 'risk pause',
      });
      return;
    }

    const key = `${opportunity.buyVenue}|${opportunity.sellVenue}`;
    const last = this.lastExecutionAt.get(key) ?? 0;
    if (Date.now() - last < this.config.strategy.cooldownMs) {
      this.store.updateOpportunity(opportunity.id, {
        status: 'skipped',
        reason: 'cooldown',
      });
      return;
    }

    if (!plan) {
      this.store.updateOpportunity(opportunity.id, {
        status: 'skipped',
        reason: 'profit gate failed after slippage/gas',
      });
      return;
    }

    this.lastExecutionAt.set(key, Date.now());
    const result = await this.execution.execute(opportunity, plan, basePriceUsd, ethPriceUsd);
    this.recordExecutionFeedback(opportunity, result);
    this.store.updateOpportunity(opportunity.id, {
      status: result.status,
      ...(result.trade?.txHash ? { txHash: result.trade.txHash } : {}),
      ...(result.trade?.error
        ? { reason: result.trade.error }
        : result.reason
          ? { reason: result.reason }
          : {}),
    });
  }

  private buildPoolSnapshots(pools: PoolState[]): PoolMarketSnapshot[] {
    const pairById = new Map(this.config.pairs.map((pair) => [pair.id, pair]));
    const snapshots: PoolMarketSnapshot[] = [];

    for (const pool of pools) {
      const pair = pool.pairId ? pairById.get(pool.pairId) : undefined;
      const base = pair ? this.config.tokens[pair.base] : undefined;
      const quote = pair ? this.config.tokens[pair.quote] : undefined;
      snapshots.push({
        id: pool.id,
        pair: pair?.label ?? `${pool.token0Symbol}/${pool.token1Symbol}`,
        kind: pool.kind,
        label: pool.label,
        ...(pool.fee !== undefined ? { feeBps: pool.fee / 100 } : {}),
        spotPriceUsd:
          base && quote ? this.impliedSpotPriceUsd(pool, base, quote) : 0,
        active: isPoolActive(pool),
        updatedAt: pool.updatedAt,
      });
    }

    return snapshots;
  }

  private medianPoolSpotPriceUsd(
    pools: PoolState[],
    base: TokenInfo,
    quote: TokenInfo,
  ): number {
    const prices = pools
      .map((pool) => this.impliedSpotPriceUsd(pool, base, quote))
      .filter((price) => Number.isFinite(price) && price > 0)
      .sort((a, b) => a - b);
    if (prices.length === 0) return 0;
    return prices[Math.floor(prices.length / 2)]!;
  }

  private impliedSpotPriceUsd(
    pool: PoolState,
    base: TokenInfo,
    quote: TokenInfo,
  ): number {
    const baseIsToken0 = pool.token0.toLowerCase() === base.address.toLowerCase();
    let quotePerBase = 0;

    if (isConcentratedPool(pool.kind) && pool.sqrtPriceX96 && pool.sqrtPriceX96 > 0n) {
      const decimals0 = baseIsToken0 ? base.decimals : quote.decimals;
      const decimals1 = baseIsToken0 ? quote.decimals : base.decimals;
      const token1PerToken0 = priceFromSqrtPriceX96(pool.sqrtPriceX96, decimals0, decimals1);
      if (Number.isFinite(token1PerToken0) && token1PerToken0 > 0) {
        quotePerBase = baseIsToken0 ? token1PerToken0 : 1 / token1PerToken0;
      }
    } else if (
      pool.reserve0 !== undefined &&
      pool.reserve1 !== undefined &&
      pool.reserve0 > 0n &&
      pool.reserve1 > 0n
    ) {
      const reserveBase = Number(baseIsToken0 ? pool.reserve0 : pool.reserve1) / 10 ** base.decimals;
      const reserveQuote =
        Number(baseIsToken0 ? pool.reserve1 : pool.reserve0) / 10 ** quote.decimals;
      if (reserveBase > 0 && Number.isFinite(reserveQuote / reserveBase)) {
        quotePerBase = reserveQuote / reserveBase;
      }
    }

    if (quotePerBase <= 0) return 0;
    if (quote.symbol === 'USDC') return quotePerBase;
    if (base.symbol === 'WETH') {
      const ethPriceUsd =
        this.priceCache.get(base.address.toLowerCase())?.price ?? this.lastEthPriceUsd;
      return ethPriceUsd > 0 ? ethPriceUsd / quotePerBase : 0;
    }
    return quotePerBase;
  }

  private async requotePersistence(
    pending: PendingPersistence,
    quoteFn: ReturnType<typeof makeQuotePool>,
    block: bigint,
  ): Promise<number | null> {
    const { opportunity } = pending;
    const firstLeg = opportunity.legs[0];
    if (!firstLeg || opportunity.legs.length < 2) return null;

    const baseToken = Object.values(this.config.tokens).find(
      (token) => token.address.toLowerCase() === firstLeg.tokenIn.toLowerCase(),
    );
    if (!baseToken) return null;
    const price = this.priceCache.get(baseToken.address.toLowerCase())?.price;
    if (price === undefined || price <= 0) return null;

    const loan = BigInt(opportunity.loanAmount);
    let current = loan;
    for (const leg of opportunity.legs) {
      const pool = this.pools.find((candidate) => candidate.id === leg.poolId);
      if (!pool) return null;
      current = await quoteFn(pool, leg.tokenIn, leg.tokenOut, current, block);
      if (current <= 0n) return null;
    }

    const premium = ceilDiv(
      loan * BigInt(PROVIDER_FEE_BPS[opportunity.provider]),
      10_000n,
    );
    const netProfit = current - loan - premium;
    return (Number(netProfit) / 10 ** baseToken.decimals) * price;
  }

  private recordExecutionFeedback(opportunity: Opportunity, result: ExecutionResult): void {
    const trade = result.trade;
    if (!trade || opportunity.legs.length < 2) return;

    const routeKey = opportunity.legs.map((leg) => leg.poolId).join('|');
    const realizedNetUsd = trade.profitUsd - trade.gasCostUsd;
    let outcome: RouteOutcomeKind | null = null;

    if (this.config.mode === 'live') {
      if (result.status === 'confirmed') outcome = 'confirmed';
      else if (result.status === 'submitted') outcome = 'not_landed';
      else if (result.status === 'reverted' && result.simulation === 'ok') outcome = 'reverted';
      else if (result.status === 'reverted') outcome = 'sim_revert';
    } else if (result.status === 'simulated') {
      outcome = 'sim_ok';
    } else if (result.status === 'reverted') {
      outcome = 'sim_revert';
    }

    if (outcome) {
      this.aiHistory.recordOutcome(routeKey, {
        at: trade.createdAt,
        ...(this.lastBlock !== undefined ? { block: this.lastBlock } : {}),
        kind: outcome,
        netUsd: realizedNetUsd,
      });
    }

    if (!this.aiDataset) return;
    const score = opportunity.ai;
    const execution =
      result.status === 'confirmed'
        ? 'confirmed'
        : result.status === 'submitted'
          ? 'not_landed'
          : result.status === 'reverted' && result.simulation === 'ok'
            ? 'reverted'
            : 'skipped';

    const label: AiLabelsV1 = {
      schemaVersion: 1,
      opportunityId: opportunity.id,
      mode: this.config.mode,
      kind: this.config.mode === 'live' ? 'execution' : 'simulation',
      simulation: result.simulation,
      ...(this.config.mode === 'live' ? { execution } : {}),
      realizedGrossProfitUsd: trade.profitUsd,
      realizedGasUsd: trade.gasCostUsd,
      realizedNetUsd,
      selectedByPolicy: true,
      shadow: this.config.mode !== 'live',
      decision: 'take',
      ...(score
        ? {
            modelVersion: score.modelVersion,
            modelProbability: score.probability,
            modelExpectedNetUsd: score.expectedNetUsd,
          }
        : {}),
      ...(trade.error ?? result.reason
        ? { error: (trade.error ?? result.reason)!.slice(0, 300) }
        : {}),
      labelTs: Date.now(),
    };
    this.aiDataset.appendLabel(label);
  }
}
