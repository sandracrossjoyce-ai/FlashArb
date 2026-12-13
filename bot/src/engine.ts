import { randomUUID } from 'node:crypto';
import {
  formatUsd,
  PROVIDER_FEE_BPS,
  type AiFeaturesV1,
  type AiLabelsV1,
  type ArbParams,
  type BotStatus,
  type DashboardData,
  type Opportunity,
  type TokenInfo,
  type Trade,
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
import { createPublicClientFor, createWalletFor, type BotPublicClient } from './chain/client';
import { discoverPools, refreshPools } from './chain/discovery';
import { ApiServer } from './api/server';
import type { BotConfig } from './config';
import { ceilDiv } from './core/amm';
import { buildArbPlan } from './core/planner';
import { detectOpportunities } from './core/detector';
import type { PoolState } from './core/types';
import { getWethPriceUsd, makeQuoteV3 } from './core/v3';
import { ExecutionService, type ExecutionResult } from './execution/executor';
import { logger } from './logger';
import { Notifier } from './ops/telegram';
import { RiskManager } from './state/risk';
import { Store } from './state/store';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
}

export class ArbEngine {
  private readonly store: Store;
  private readonly risk: RiskManager;
  private readonly notifier: Notifier;

  private publicClient?: BotPublicClient;
  private execution?: ExecutionService;
  private api?: ApiServer;

  private pools: PoolState[] = [];
  private readonly startedAt = Date.now();
  private lastBlock?: bigint;
  private scans = 0;
  private running = false;
  private scanning = false;
  private lastError?: string;
  private lastPriceUsd = 3_000;
  private lastPriceAt = 0;
  private timer?: NodeJS.Timeout;
  private demoPoolCount = 0;
  private readonly lastExecutionAt = new Map<string, number>();
  private readonly aiHistory = new AiHistory();
  private readonly aiScorer: AiScorer;
  private readonly aiDataset?: AiDataset;
  private readonly persistence = new PersistenceTracker();

  constructor(private readonly config: BotConfig) {
    this.store = new Store(config.mode);
    this.risk = new RiskManager(config.strategy.dailyLossLimitUsd);
    this.notifier = new Notifier(config.telegram);
    this.aiScorer = new AiScorer(config.ai, config.mode);
    if (config.mode !== 'demo' && config.ai.featureLog) {
      this.aiDataset = new AiDataset(config.mode, undefined, (error) => {
        logger.warn({ error: errorMessage(error) }, 'AI dataset write failed');
      });
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    this.api = new ApiServer(this, this.config);
    await this.api.start();

    if (this.config.mode === 'demo') {
      this.demoPoolCount = 3;
      await this.demoScan();
      this.timer = setInterval(() => void this.demoScan(), 5_000);
      this.timer.unref?.();
      logger.info(
        { mode: 'demo', dashboard: `http://${this.config.api.host}:${this.config.api.port}` },
        'Flash arb bot started with synthetic data',
      );
    } else {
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
          'No Uniswap V3 pools discovered. Check RPC_URL, UNIV3_FEE_TIERS and token addresses.',
        );
      }

      this.lastBlock = block;
      this.demoPoolCount = 0;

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

      const price = await getWethPriceUsd(
        publicClient,
        this.pools,
        this.config.tokens.WETH.address,
        this.config.tokens.USDC.address,
        block,
      );
      if (price > 0) {
        this.lastPriceUsd = price;
        this.lastPriceAt = Date.now();
      }

      await this.scan();
      this.timer = setInterval(
        () => void this.scan(),
        this.config.strategy.scanIntervalMs,
      );
      this.timer.unref?.();

      logger.info(
        {
          mode: this.config.mode,
          dryRun: this.config.dryRun,
          pools: this.pools.length,
          feeTiers: this.config.strategy.feeTiers,
          wethPriceUsd: this.lastPriceUsd,
          dashboard: `http://${this.config.api.host}:${this.config.api.port}`,
        },
        'Flash arb bot started',
      );
    }

    await this.notifier.send(
      `Flash arb bot started on ${this.config.chainName} in ${this.config.mode.toUpperCase()} mode. ` +
        `Pools: ${this.pools.length || this.demoPoolCount}.`,
    );
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.api?.close();
    this.api = undefined;
    this.running = false;
    this.store.flush();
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
      poolCount: this.pools.length || this.demoPoolCount,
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

  getDashboard(): DashboardData {
    return this.store.snapshot(this.getStatus());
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

  private async scan(): Promise<void> {
    const publicClient = this.publicClient;
    if (!publicClient || this.scanning || !this.running) return;
    this.scanning = true;
    const quoteStartedAt = Date.now();

    try {
      const block = await publicClient.getBlockNumber();
      const [, blockData] = await Promise.all([
        refreshPools(publicClient, this.pools, block),
        // Base fee is a feature, not a requirement. Never fail a scan for it.
        publicClient.getBlock({ blockNumber: block }).catch(() => null),
      ]);
      const baseFeeGwei =
        typeof blockData?.baseFeePerGas === 'bigint'
          ? Number(blockData.baseFeePerGas) / 1e9
          : null;
      this.lastBlock = block;

      if (Date.now() - this.lastPriceAt > 30_000) {
        const price = await getWethPriceUsd(
          publicClient,
          this.pools,
          this.config.tokens.WETH.address,
          this.config.tokens.USDC.address,
          block,
        );
        if (price > 0) {
          this.lastPriceUsd = price;
          this.lastPriceAt = Date.now();
        }
      }

      const pair = this.config.pairs[0];
      if (!pair) throw new Error('No pair configured');
      const baseToken = this.config.tokens[pair.base];
      const quoteToken = this.config.tokens[pair.quote];
      if (!baseToken || !quoteToken) throw new Error(`Missing token config for ${pair.label}`);
      if (this.lastPriceUsd <= 0) throw new Error('WETH reference price is unavailable');
      this.aiHistory.recordPrice(this.lastPriceUsd);

      const quoteFn = makeQuoteV3(publicClient);

      // Resolve the previous scan's persistence sample before detecting new
      // candidates. These labels use only information available at this block.
      const persistenceLabels = await this.persistence.resolveAll(
        (pending) => this.requotePersistence(pending, quoteFn, block, baseToken),
        block,
      );
      for (const label of persistenceLabels) this.aiDataset?.appendLabel(label);

      const opportunities = await detectOpportunities({
        pair,
        base: baseToken,
        quote: quoteToken,
        pools: this.pools,
        basePriceUsd: this.lastPriceUsd,
        maxLoanUsd: this.config.strategy.maxLoanUsd,
        minProfitUsd: this.config.strategy.minProfitUsd,
        gasCostUsd: this.config.strategy.gasCostUsd,
        preferredProvider: this.config.strategy.preferredProvider,
        blockNumber: block,
        maxCandidates: this.config.ai.maxCandidates,
        quoteFn,
        debug: (message, meta) => logger.debug({ ...meta, message }, 'Detector'),
      });

      this.scans++;
      this.lastError = undefined;
      const scanId = `${this.config.mode}-${this.scans}`;
      const buildFeatures = this.aiScorer.enabled || this.aiDataset !== undefined;
      const featuresById = new Map<string, AiFeaturesV1>();
      const plans = new Map<string, ArbParams | null>();
      const planFor = (opportunity: Opportunity): ArbParams | null => {
        if (!plans.has(opportunity.id)) {
          plans.set(
            opportunity.id,
            buildArbPlan({
              opportunity,
              baseToken,
              quoteToken,
              basePriceUsd: this.lastPriceUsd,
              slippageBps: this.config.strategy.slippageBps,
              gasCostUsd: this.config.strategy.gasCostUsd,
            }),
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
        try {
          const features = buildAiFeatures({
            opportunity,
            pools: this.pools,
            baseToken,
            basePriceUsd: this.lastPriceUsd,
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
      const selected = this.aiScorer.enforcing
        ? opportunities.find((opportunity) => opportunity.ai?.decision === 'take')
        : baseline;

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
          const isSelected = selected?.id === opportunity.id;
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

      if (selected) this.persistence.markSelected(selected.id);
      if (baseline && selected?.id !== baseline.id && this.aiScorer.enforcing) {
        this.store.updateOpportunity(baseline.id, {
          status: 'skipped',
          reason: 'ai_scorer',
        });
      }

      if (selected) await this.maybeExecute(selected, planFor(selected));
    } catch (error) {
      this.lastError = errorMessage(error);
      logger.error({ error: this.lastError }, 'Scan failed');
    } finally {
      this.scanning = false;
    }
  }

  private async maybeExecute(
    opportunity: Opportunity,
    plan: ArbParams | null,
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
    const result = await this.execution.execute(opportunity, plan, this.lastPriceUsd);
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

  private async requotePersistence(
    pending: PendingPersistence,
    quoteFn: ReturnType<typeof makeQuoteV3>,
    block: bigint,
    baseToken: TokenInfo,
  ): Promise<number | null> {
    const { opportunity } = pending;
    const buyLeg = opportunity.legs[0];
    const sellLeg = opportunity.legs[1];
    if (!buyLeg || !sellLeg) return null;

    const buyPool = this.pools.find((pool) => pool.id === buyLeg.poolId);
    const sellPool = this.pools.find((pool) => pool.id === sellLeg.poolId);
    if (!buyPool || !sellPool) return null;

    const loan = BigInt(opportunity.loanAmount);
    const first = await quoteFn(buyPool, buyLeg.tokenIn, buyLeg.tokenOut, loan, block);
    if (first <= 0n) return null;
    const final = await quoteFn(sellPool, sellLeg.tokenIn, sellLeg.tokenOut, first, block);
    if (final <= 0n) return null;

    const premium = ceilDiv(
      loan * BigInt(PROVIDER_FEE_BPS[opportunity.provider]),
      10_000n,
    );
    const netProfit = final - loan - premium;
    return (Number(netProfit) / 10 ** baseToken.decimals) * this.lastPriceUsd;
  }

  private recordExecutionFeedback(opportunity: Opportunity, result: ExecutionResult): void {
    const trade = result.trade;
    const buyLeg = opportunity.legs[0];
    const sellLeg = opportunity.legs[1];
    if (!trade || !buyLeg || !sellLeg) return;

    const routeKey = `${buyLeg.poolId}|${sellLeg.poolId}`;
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

  private async demoScan(): Promise<void> {
    if (!this.running) return;
    this.scans++;

    const opportunity = this.createDemoOpportunity();
    this.store.addOpportunity(opportunity);

    if (this.scans % 3 === 0) {
      const confirmed = Math.random() > 0.12;
      const trade: Trade = {
        id: randomUUID(),
        opportunityId: opportunity.id,
        createdAt: Date.now(),
        pair: opportunity.pair,
        provider: opportunity.provider,
        loanAmountUsd: opportunity.loanAmountUsd,
        profitUsd: confirmed ? opportunity.expectedProfitUsd : 0,
        gasCostUsd: 0.01 + Math.random() * 0.04,
        status: confirmed ? 'confirmed' : 'reverted',
        ...(confirmed ? {} : { error: 'Demo: simulated revert' }),
      };
      this.store.recordTrade(trade);
      this.store.updateOpportunity(opportunity.id, {
        status: confirmed ? 'confirmed' : 'reverted',
      });
    }
  }

  private createDemoOpportunity(): Opportunity {
    const price = 3_000 + (Math.random() - 0.5) * 40;
    const loanUsd = 5_000 + Math.random() * 20_000;
    const spread = 4 + Math.random() * 18;
    const loanRaw = BigInt(Math.round((loanUsd / price) * 1e18));
    const halfSpread = BigInt(Math.max(1, Math.round(spread * 50)));
    const midRaw = loanRaw + (loanRaw * halfSpread) / 1_000_000n;
    const finalRaw = midRaw + (midRaw * halfSpread) / 1_000_000n;
    const netRaw = finalRaw - loanRaw;
    const expectedProfitUsd = (Number(netRaw) / 1e18) * price - 0.05;

    const venues = [
      { label: 'Uniswap V3 WETH/USDC 0.05%', fee: 500 },
      { label: 'Uniswap V3 WETH/USDC 0.30%', fee: 3_000 },
      { label: 'Aerodrome WETH/USDC volatile', fee: 3_000 },
    ];
    const buyIndex = Math.floor(Math.random() * venues.length);
    let sellIndex = Math.floor(Math.random() * venues.length);
    if (sellIndex === buyIndex) sellIndex = (sellIndex + 1) % venues.length;
    const buy = venues[buyIndex]!;
    const sell = venues[sellIndex]!;
    const provider = Math.random() > 0.5 ? 'aave' : 'morpho';

    return {
      id: randomUUID(),
      createdAt: Date.now(),
      pair: 'WETH/USDC',
      direction: `${buy.label} → ${sell.label}`,
      buyVenue: buy.label,
      sellVenue: sell.label,
      provider,
      loanToken: 'WETH',
      loanAmount: loanRaw.toString(),
      loanAmountUsd: (Number(loanRaw) / 1e18) * price,
      expectedProfit: netRaw.toString(),
      expectedProfitUsd,
      spreadBps: spread,
      gasCostUsd: 0.03,
      status: 'detected',
      legs: [
        {
          poolId: `demo-buy-${buy.fee}`,
          kind: 'univ3',
          venue: buy.label,
          tokenIn: this.config.tokens.WETH.address,
          tokenOut: this.config.tokens.USDC.address,
          tokenInSymbol: 'WETH',
          tokenOutSymbol: 'USDC',
          amountIn: loanRaw.toString(),
          amountOut: midRaw.toString(),
          fee: buy.fee,
        },
        {
          poolId: `demo-sell-${sell.fee}`,
          kind: 'univ3',
          venue: sell.label,
          tokenIn: this.config.tokens.USDC.address,
          tokenOut: this.config.tokens.WETH.address,
          tokenInSymbol: 'USDC',
          tokenOutSymbol: 'WETH',
          amountIn: midRaw.toString(),
          amountOut: finalRaw.toString(),
          fee: sell.fee,
        },
      ],
    };
  }
}
