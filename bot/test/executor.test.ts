import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, type Account, type Address, type Hash, type WalletClient } from 'viem';
import {
  BASE_ADDRESSES,
  BASE_CHAIN,
  BASE_CHAIN_ID,
  BASE_TOKENS,
  CBBTC_USDC_PAIR,
  ZERO_ADDRESS,
  flashArbExecutorAbi,
  type ArbParams,
  type Opportunity,
} from '@fla/shared';
import type { BotConfig } from '../src/config';
import type { BotPublicClient } from '../src/chain/client';
import { ExecutionService, shortError } from '../src/execution/executor';
import { Notifier } from '../src/ops/telegram';
import { RiskManager } from '../src/state/risk';
import { Store } from '../src/state/store';

function makeConfig(): BotConfig {
  return {
    mode: 'live',
    dryRun: false,
    chainId: BASE_CHAIN_ID,
    chainName: BASE_CHAIN.name,
    rpcUrl: 'http://127.0.0.1:8545',
    api: { host: '127.0.0.1', port: 8787 },
    strategy: {
      minProfitUsd: 1,
      maxLoanUsd: 25_000,
      gasCostUsd: 0.05,
      slippageBps: 30,
      scanIntervalMs: 4_000,
      minScanIntervalMs: 0,
      localQuotesOnly: false,
      maxExecutionsPerScan: 1,
      cooldownMs: 20_000,
      dailyLossLimitUsd: 25,
      preferredProvider: 'balancer',
      feeTiers: [100, 500, 3_000, 10_000],
    },
    ai: {
      scorerMode: 'off',
      minProbability: 0.55,
      minExpectedNetUsd: 0.25,
      featureLog: false,
      persistenceSample: 0,
      maxCandidates: 10,
    },
    liquidations: {
      enabled: false,
      pollIntervalMs: 30_000,
      minAlertBonusUsd: 5,
    },
    executor: '0x000000000000000000000000000000000000dead' as Address,
    addresses: BASE_ADDRESSES,
    tokens: BASE_TOKENS,
    pairs: [CBBTC_USDC_PAIR],
    version: '0.1.0',
  };
}

describe('ExecutionService', () => {
  it('prices live gas in ETH and profit in the borrowed base token for non-WETH pairs', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-executor-'));
    try {
      const config = makeConfig();
      const store = new Store('live', { runtimeDir: tempDir });
      const risk = new RiskManager(25);
      const notifier = new Notifier(undefined);

      const txHash = ('0x' + 'ab'.repeat(32)) as Hash;
      // Profit: 0.001 cbBTC (100_000 raw @ 8 decimals) * $90,000 = $90.00
      const profitRaw = 100_000n;
      const owedRaw = 10_000_000n;
      const topics = encodeEventTopics({
        abi: flashArbExecutorAbi,
        eventName: 'ArbExecuted',
        args: { asset: BASE_TOKENS.CBBTC.address },
      });
      const data = encodeAbiParameters(
        [
          { name: 'amount', type: 'uint256' },
          { name: 'profit', type: 'uint256' },
          { name: 'provider', type: 'uint8' },
        ],
        [owedRaw, profitRaw, 2],
      );

      // Gas: 200_000 gas * 5 gwei = 0.001 ETH * $3,000 = $3.00
      // (If mispriced using cbBTC $90,000, gasCostUsd would wrongly be $90.00!)
      const publicClient = {
        simulateContract: vi.fn().mockResolvedValue({ request: { gas: 200_000n } }),
        waitForTransactionReceipt: vi.fn().mockResolvedValue({
          status: 'success',
          gasUsed: 200_000n,
          effectiveGasPrice: 5_000_000_000n,
          logs: [
            {
              address: config.executor!,
              topics,
              data,
            },
          ],
        }),
      } as unknown as BotPublicClient;

      const wallet = {
        writeContract: vi.fn().mockResolvedValue(txHash),
      } as unknown as WalletClient;

      const account = {
        address: '0x000000000000000000000000000000000000beef' as Address,
      } as Account;

      const service = new ExecutionService(
        config,
        { publicClient, wallet, account },
        store,
        risk,
        notifier,
      );

      const opportunity: Opportunity = {
        id: 'opp-cbbtc-1',
        createdAt: Date.now(),
        pair: 'cbBTC/USDC',
        direction: 'cbBTC/USDC 0.05% → cbBTC/USDC 0.30%',
        buyVenue: 'cbBTC/USDC 0.05%',
        sellVenue: 'cbBTC/USDC 0.30%',
        provider: 'balancer',
        loanToken: 'cbBTC',
        loanAmount: owedRaw.toString(),
        loanAmountUsd: 9_000,
        expectedProfit: profitRaw.toString(),
        expectedProfitUsd: 90,
        spreadBps: 100,
        gasCostUsd: 3,
        status: 'detected',
        legs: [],
      };

      const plan: ArbParams = {
        provider: 2,
        asset: BASE_TOKENS.CBBTC.address,
        amount: owedRaw,
        minProfit: 1_000n,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 90),
        swaps: [
          {
            kind: 0,
            router: BASE_ADDRESSES.uniswapV3SwapRouter02,
            tokenIn: BASE_TOKENS.CBBTC.address,
            tokenOut: BASE_TOKENS.USDC.address,
            amountIn: 0n,
            minAmountOut: 1n,
            fee: 500,
            stable: false,
            factory: ZERO_ADDRESS,
          },
        ],
      };

      const result = await service.execute(opportunity, plan, 90_000, 3_000);

      expect(result.status).toBe('confirmed');
      expect(result.trade).toBeDefined();
      expect(result.trade!.profitUsd).toBeCloseTo(90, 6);
      expect(result.trade!.gasCostUsd).toBeCloseTo(3, 6);
      expect(risk.snapshot().dailyNetUsd).toBeCloseTo(87, 6);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('does not pause the bot on repeated paper simulation reverts', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-executor-paper-'));
    try {
      const config = { ...makeConfig(), mode: 'paper' as const, dryRun: true };
      const store = new Store('paper', { runtimeDir: tempDir });
      const risk = new RiskManager(25, 5);
      const notifier = new Notifier(undefined);

      const publicClient = {
        readContract: vi
          .fn()
          .mockResolvedValue('0x000000000000000000000000000000000000beef' as Address),
        simulateContract: vi.fn().mockRejectedValue(new Error('Too little received')),
      } as unknown as BotPublicClient;

      const service = new ExecutionService(config, { publicClient }, store, risk, notifier);

      const opportunity: Opportunity = {
        id: 'opp-paper-1',
        createdAt: Date.now(),
        pair: 'cbBTC/USDC',
        direction: 'cbBTC/USDC 0.05% → cbBTC/USDC 0.30%',
        buyVenue: 'cbBTC/USDC 0.05%',
        sellVenue: 'cbBTC/USDC 0.30%',
        provider: 'balancer',
        loanToken: 'cbBTC',
        loanAmount: '1000000',
        loanAmountUsd: 900,
        expectedProfit: '1000',
        expectedProfitUsd: 0.9,
        spreadBps: 10,
        gasCostUsd: 0.05,
        status: 'detected',
        legs: [],
      };

      const plan: ArbParams = {
        provider: 2,
        asset: BASE_TOKENS.CBBTC.address,
        amount: 1_000_000n,
        minProfit: 100n,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 90),
        swaps: [],
      };

      for (let i = 0; i < 8; i++) {
        const res = await service.execute({ ...opportunity, id: `opp-paper-${i}` }, plan, 90_000, 3_000);
        expect(res.status).toBe('reverted');
        expect(res.simulation).toBe('revert');
      }

      expect(risk.canTrade().ok).toBe(true);
      expect(risk.snapshot().paused).toBe(false);
      expect(risk.snapshot().consecutiveFailures).toBe(0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('ignores live pre-broadcast simulation reverts for risk pause, but pauses on real on-chain reverts', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-executor-live-revert-'));
    try {
      const config = makeConfig();
      const store = new Store('live', { runtimeDir: tempDir });
      const risk = new RiskManager(25, 3);
      const notifier = new Notifier(undefined);

      const simulateContract = vi.fn().mockRejectedValue(new Error('Too little received'));
      const waitForTransactionReceipt = vi.fn().mockResolvedValue({
        status: 'reverted',
        gasUsed: 100_000n,
        effectiveGasPrice: 1_000_000_000n,
        logs: [],
      });
      const publicClient = {
        simulateContract,
        waitForTransactionReceipt,
      } as unknown as BotPublicClient;
      const wallet = {
        writeContract: vi.fn().mockResolvedValue(('0x' + 'cd'.repeat(32)) as Hash),
      } as unknown as WalletClient;
      const account = {
        address: '0x000000000000000000000000000000000000beef' as Address,
      } as Account;

      const service = new ExecutionService(
        config,
        { publicClient, wallet, account },
        store,
        risk,
        notifier,
      );

      const opportunity: Opportunity = {
        id: 'opp-live-1',
        createdAt: Date.now(),
        pair: 'cbBTC/USDC',
        direction: 'cbBTC/USDC 0.05% → cbBTC/USDC 0.30%',
        buyVenue: 'cbBTC/USDC 0.05%',
        sellVenue: 'cbBTC/USDC 0.30%',
        provider: 'balancer',
        loanToken: 'cbBTC',
        loanAmount: '1000000',
        loanAmountUsd: 900,
        expectedProfit: '1000',
        expectedProfitUsd: 0.9,
        spreadBps: 10,
        gasCostUsd: 0.05,
        status: 'detected',
        legs: [],
      };
      const plan: ArbParams = {
        provider: 2,
        asset: BASE_TOKENS.CBBTC.address,
        amount: 1_000_000n,
        minProfit: 100n,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 90),
        swaps: [],
      };

      // 5 pre-broadcast simulation reverts should NOT trip the circuit breaker
      for (let i = 0; i < 5; i++) {
        const res = await service.execute({ ...opportunity, id: `opp-sim-${i}` }, plan, 90_000, 3_000);
        expect(res.status).toBe('reverted');
        expect(res.simulation).toBe('revert');
      }
      expect(risk.canTrade().ok).toBe(true);
      expect(wallet.writeContract).not.toHaveBeenCalled();

      // 3 real on-chain reverted transactions SHOULD trip the circuit breaker
      simulateContract.mockResolvedValue({ request: { gas: 150_000n } });
      for (let i = 0; i < 3; i++) {
        const res = await service.execute({ ...opportunity, id: `opp-tx-${i}` }, plan, 90_000, 3_000);
        expect(res.status).toBe('reverted');
        expect(res.simulation).toBe('ok');
      }
      expect(risk.canTrade().ok).toBe(false);
      expect(risk.snapshot().reason).toBe('consecutive-failures');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('formats known revert signatures and custom errors into readable messages', () => {
    expect(
      shortError({
        shortMessage: 'The contract function "execute" reverted with the following signature: 0x42301c23',
      }),
    ).toContain('Aerodrome InsufficientOutputAmount');

    expect(
      shortError({
        shortMessage: 'The contract function "execute" reverted.',
        cause: { data: { errorName: 'NotProfitable' } },
      }),
    ).toContain('NotProfitable');

    expect(
      shortError({
        shortMessage: 'The contract function "execute" reverted with the following reason:\nToo little received',
      }),
    ).toContain('Too little received');

    expect(
      shortError({ shortMessage: 'The contract function "execute" reverted.' }),
    ).toContain('spread/slippage check failed');
  });
});
