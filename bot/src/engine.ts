import { randomUUID } from 'node:crypto';
import {
  formatUsd,
  type BotStatus,
  type DashboardData,
  type Opportunity,
  type PnlPoint,
  type Stats,
  type TokenInfo,
  type Trade,
} from '@fla/shared';
import { createPublicClientFor, createWalletFor, type BotPublicClient } from './chain/client';
import { discoverPools, refreshPools } from './chain/discovery';
import { ApiServer } from './api/server';
import type { BotConfig } from './config';
import { buildArbPlan } from './core/planner';
import { detectOpportunities } from './core/detector';
import type { PoolState } from './core/types';
import { getWethPriceUsd, makeQuoteV3 } from './core/v3';
import { ExecutionService } from './execution/executor';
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

  constructor(private readonly config: BotConfig) {
    this.store = new Store(config.mode);
    this.risk = new RiskManager(config.strategy.dailyLossLimitUsd);
    this.notifier = new Notifier(config.telegram);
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

    try {
      const block = await publicClient.getBlockNumber();
      await refreshPools(publicClient, this.pools, block);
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

      const quoteFn = makeQuoteV3(publicClient);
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
        quoteFn,
        debug: (message, meta) => logger.debug({ ...meta, message }, 'Detector'),
      });

      this.scans++;
      this.lastError = undefined;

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
      }

      const best = opportunities[0];
      if (best) await this.maybeExecute(best, baseToken, quoteToken);
    } catch (error) {
      this.lastError = errorMessage(error);
      logger.error({ error: this.lastError }, 'Scan failed');
    } finally {
      this.scanning = false;
    }
  }

  private async maybeExecute(
    opportunity: Opportunity,
    baseToken: TokenInfo,
    quoteToken: TokenInfo,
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

    const plan = buildArbPlan({
      opportunity,
      baseToken,
      quoteToken,
      basePriceUsd: this.lastPriceUsd,
      slippageBps: this.config.strategy.slippageBps,
      gasCostUsd: this.config.strategy.gasCostUsd,
    });
    if (!plan) {
      this.store.updateOpportunity(opportunity.id, {
        status: 'skipped',
        reason: 'profit gate failed after slippage/gas',
      });
      return;
    }

    this.lastExecutionAt.set(key, Date.now());
    const result = await this.execution.execute(opportunity, plan, this.lastPriceUsd);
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
