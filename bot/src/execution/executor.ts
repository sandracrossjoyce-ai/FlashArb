import { randomUUID } from 'node:crypto';
import {
  formatEther,
  formatUnits,
  parseEventLogs,
  type Account,
  type Address,
  type Hash,
  type WalletClient,
} from 'viem';
import { base } from 'viem/chains';
import {
  flashArbExecutorAbi,
  type ArbParams,
  type Opportunity,
  type OpportunityStatus,
  type Trade,
} from '@fla/shared';
import type { BotPublicClient } from '../chain/client';
import type { BotConfig } from '../config';
import { logger } from '../logger';
import type { Notifier } from '../ops/telegram';
import type { RiskManager } from '../state/risk';
import type { Store } from '../state/store';

export interface ExecutionResult {
  trade?: Trade;
  status: OpportunityStatus;
  reason?: string;
  /** Whether the pre-broadcast eth_call succeeded, for AI outcome labels. */
  simulation: 'ok' | 'revert' | 'skipped';
}

const KNOWN_REVERT_SIGNATURES: Record<string, string> = {
  '0x42301c23': 'Aerodrome InsufficientOutputAmount (price moved before swap)',
  '0x8199f5f3': 'SlippageCheckFailed (received less than minAmountOut)',
  '0x675cae38': 'NotProfitable (output below loan repayment + minProfit)',
};

export function shortError(error: unknown): string {
  const record = error as {
    shortMessage?: unknown;
    message?: unknown;
    cause?: { data?: { errorName?: unknown; args?: unknown[] }; signature?: unknown };
  };

  const raw =
    typeof record?.shortMessage === 'string' && record.shortMessage.length > 0
      ? record.shortMessage
      : typeof record?.message === 'string' && record.message.length > 0
        ? record.message
        : String(error);

  const errorName = record?.cause?.data?.errorName;
  if (typeof errorName === 'string' && errorName.length > 0) {
    if (errorName === 'NotProfitable') {
      return 'NotProfitable: final output fell below loan repayment + minProfit';
    }
    if (errorName === 'InsufficientOutput') {
      return 'InsufficientOutput: swap received less than minAmountOut (slippage)';
    }
    return `Contract reverted: ${errorName}`;
  }

  for (const [sig, friendly] of Object.entries(KNOWN_REVERT_SIGNATURES)) {
    if (raw.toLowerCase().includes(sig)) {
      return friendly;
    }
  }

  if (/too little received/i.test(raw)) {
    return 'Slippage: Too little received (spread closed before execution)';
  }

  if (/reverted with the following reason:/i.test(raw)) {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    return cleaned.slice(0, 300);
  }

  if (/^The contract function "execute" reverted\.$/i.test(raw.trim())) {
    return 'Reverted without reason (spread/slippage check failed on DEX router)';
  }

  return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
}

export class ExecutionService {
  private keeper?: Address;
  private readonly tokenDecimals: Record<string, number>;

  constructor(
    private readonly config: BotConfig,
    private readonly clients: {
      publicClient: BotPublicClient;
      wallet?: WalletClient;
      account?: Account;
    },
    private readonly store: Store,
    private readonly risk: RiskManager,
    private readonly notifier: Notifier,
  ) {
    this.tokenDecimals = Object.fromEntries(
      Object.values(config.tokens).map((token) => [token.address.toLowerCase(), token.decimals]),
    );
  }

  async execute(
    opportunity: Opportunity,
    plan: ArbParams,
    basePriceUsd: number,
    ethPriceUsd: number = basePriceUsd,
  ): Promise<ExecutionResult> {
    if (!this.config.executor) {
      return this.recordPaperResult(
        opportunity,
        'skipped',
        'EXECUTOR_ADDRESS is not configured; simulation skipped',
      );
    }

    if (this.config.dryRun) {
      return this.simulateOnly(opportunity, plan, basePriceUsd);
    }

    return this.executeLive(opportunity, plan, basePriceUsd, ethPriceUsd);
  }

  private async simulateOnly(
    opportunity: Opportunity,
    plan: ArbParams,
    basePriceUsd: number,
  ): Promise<ExecutionResult> {
    try {
      const account = await this.resolveSimulationAccount();
      if (!account) {
        return this.recordPaperResult(
          opportunity,
          'skipped',
          'No keeper/account available for simulation',
        );
      }

      await this.clients.publicClient.simulateContract({
        account,
        address: this.config.executor!,
        abi: flashArbExecutorAbi,
        functionName: 'execute',
        args: [plan],
      });

      const trade: Trade = {
        id: randomUUID(),
        opportunityId: opportunity.id,
        createdAt: Date.now(),
        pair: opportunity.pair,
        provider: opportunity.provider,
        loanAmountUsd: opportunity.loanAmountUsd,
        profitUsd: opportunity.expectedProfitUsd,
        gasCostUsd: opportunity.gasCostUsd,
        status: 'simulated',
      };
      this.store.recordTrade(trade);
      logger.info(
        { pair: opportunity.pair, profitUsd: opportunity.expectedProfitUsd },
        'Paper simulation succeeded',
      );
      return { trade, status: 'simulated', simulation: 'ok' };
    } catch (error) {
      const message = shortError(error);
      logger.warn({ pair: opportunity.pair, error: message }, 'Paper simulation reverted');
      return this.recordPaperResult(opportunity, 'reverted', message);
    }
  }

  private async executeLive(
    opportunity: Opportunity,
    plan: ArbParams,
    basePriceUsd: number,
    ethPriceUsd: number,
  ): Promise<ExecutionResult> {
    const { publicClient, wallet, account } = this.clients;
    if (!wallet || !account) {
      return this.recordPaperResult(opportunity, 'skipped', 'Wallet is not configured');
    }

    let pendingHash: Hash | undefined;
    let simulationOutcome: 'ok' | 'revert' = 'revert';

    try {
      const simulation = await publicClient.simulateContract({
        account,
        address: this.config.executor!,
        abi: flashArbExecutorAbi,
        functionName: 'execute',
        args: [plan],
      });
      simulationOutcome = 'ok';

      const gas =
        simulation.request.gas ??
        (await publicClient.estimateContractGas({
          account,
          address: this.config.executor!,
          abi: flashArbExecutorAbi,
          functionName: 'execute',
          args: [plan],
        }));

      const hash = await wallet.writeContract({
        address: this.config.executor!,
        abi: flashArbExecutorAbi,
        functionName: 'execute',
        args: [plan],
        account,
        chain: base,
        gas: (gas * 130n) / 100n,
      });
      pendingHash = hash;

      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        timeout: 90_000,
      });

      const events = parseEventLogs({
        abi: flashArbExecutorAbi,
        eventName: 'ArbExecuted',
        logs: receipt.logs,
      });

      const profitRaw = events.length > 0 ? events[0]!.args.profit : 0n;
      const decimals = this.tokenDecimals[plan.asset.toLowerCase()] ?? 18;
      const profitUsd = Number(formatUnits(profitRaw, decimals)) * basePriceUsd;

      const gasCostWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
      const gasCostUsd = Number(formatEther(gasCostWei)) * ethPriceUsd;

      const confirmed = receipt.status === 'success';
      const trade: Trade = {
        id: randomUUID(),
        opportunityId: opportunity.id,
        createdAt: Date.now(),
        pair: opportunity.pair,
        provider: opportunity.provider,
        loanAmountUsd: opportunity.loanAmountUsd,
        profitUsd: confirmed ? profitUsd : 0,
        gasUsed: receipt.gasUsed.toString(),
        gasCostUsd,
        txHash: hash,
        status: confirmed ? 'confirmed' : 'reverted',
        ...(confirmed ? {} : { error: 'Transaction reverted on-chain' }),
      };
      this.store.recordTrade(trade);

      const risk = this.risk.recordResult(
        confirmed ? profitUsd - gasCostUsd : -gasCostUsd,
        confirmed,
      );

      const message = confirmed
        ? `Confirmed arb ${opportunity.pair}: +$${profitUsd.toFixed(2)} profit, $${gasCostUsd.toFixed(2)} gas, ${hash}`
        : `Reverted arb ${opportunity.pair}: $${gasCostUsd.toFixed(2)} gas lost, ${hash}`;
      await this.notifier.send(message);
      if (!risk.ok) {
        await this.notifier.send(`Bot paused: ${risk.reason ?? 'risk limit'}`);
        logger.warn({ reason: risk.reason }, 'Risk manager paused the bot');
      }

      logger.info(
        { pair: opportunity.pair, confirmed, profitUsd, gasCostUsd, hash },
        confirmed ? 'Arbitrage confirmed' : 'Arbitrage reverted',
      );

      return {
        trade,
        status: confirmed ? 'confirmed' : 'reverted',
        simulation: simulationOutcome,
      };
    } catch (error) {
      const message = shortError(error);
      logger.error({ pair: opportunity.pair, error: message }, 'Execution failed');

      // The transaction was broadcast but we never saw a receipt. Do not call
      // it reverted: it may still land. Record it as submitted and let a human
      // (or a future reconciler) resolve it on Basescan before retrying.
      if (pendingHash) {
        const trade: Trade = {
          id: randomUUID(),
          opportunityId: opportunity.id,
          createdAt: Date.now(),
          pair: opportunity.pair,
          provider: opportunity.provider,
          loanAmountUsd: opportunity.loanAmountUsd,
          profitUsd: 0,
          gasCostUsd: 0,
          txHash: pendingHash,
          status: 'submitted',
          error: `Receipt timeout after broadcast: ${message}`,
        };
        this.store.recordTrade(trade);
        await this.notifier.send(
          `Unresolved tx ${opportunity.pair}: ${pendingHash} — check Basescan before resuming`,
        );
        return {
          trade,
          status: 'submitted',
          reason: trade.error,
          simulation: simulationOutcome,
        };
      }

      const trade: Trade = {
        id: randomUUID(),
        opportunityId: opportunity.id,
        createdAt: Date.now(),
        pair: opportunity.pair,
        provider: opportunity.provider,
        loanAmountUsd: opportunity.loanAmountUsd,
        profitUsd: 0,
        gasCostUsd: 0,
        status: 'reverted',
        error: message,
      };
      this.store.recordTrade(trade);
      // Only count failures after a real broadcast attempt (simulation passed).
      // Pre-broadcast eth_call reverts cost zero gas and are normal in DEX arb
      // when another bot closes the spread first.
      if (simulationOutcome === 'ok') {
        const risk = this.risk.recordResult(0, false);
        if (!risk.ok) {
          await this.notifier.send(`Bot paused: ${risk.reason ?? 'risk limit'}`);
          logger.warn({ reason: risk.reason }, 'Risk manager paused the bot');
        }
      }
      await this.notifier.send(`Execution error ${opportunity.pair}: ${message.slice(0, 180)}`);
      return { trade, status: 'reverted', simulation: simulationOutcome };
    }
  }

  private recordPaperResult(
    opportunity: Opportunity,
    status: 'reverted' | 'skipped',
    error: string,
    simulation: 'ok' | 'revert' | 'skipped' = status === 'reverted' ? 'revert' : 'skipped',
  ): ExecutionResult {
    if (status === 'skipped') {
      return { status, reason: error, simulation };
    }

    // Practice-mode simulations spend zero gas and should never trip the live
    // consecutive-failures circuit breaker.
    const trade: Trade = {
      id: randomUUID(),
      opportunityId: opportunity.id,
      createdAt: Date.now(),
      pair: opportunity.pair,
      provider: opportunity.provider,
      loanAmountUsd: opportunity.loanAmountUsd,
      profitUsd: 0,
      gasCostUsd: 0,
      status: 'reverted',
      error,
    };
    this.store.recordTrade(trade);
    return { trade, status, simulation };
  }

  private async resolveSimulationAccount(): Promise<Account | Address | undefined> {
    if (this.clients.account) return this.clients.account;
    if (this.keeper) return this.keeper;
    if (!this.config.executor) return undefined;

    try {
      this.keeper = await this.clients.publicClient.readContract({
        address: this.config.executor,
        abi: flashArbExecutorAbi,
        functionName: 'keeper',
      });
      return this.keeper;
    } catch {
      return undefined;
    }
  }
}
