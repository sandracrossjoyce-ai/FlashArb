import 'dotenv/config';

import { isAddress, getAddress, type Address, type Hex } from 'viem';
import type { BotMode, ProviderName } from '@fla/shared';
import { BASE_ADDRESSES, BASE_CHAIN_ID, BASE_CHAIN, BASE_TOKENS, POOL_TARGETS } from '@fla/shared';

export interface BotConfig {
  mode: BotMode;
  dryRun: boolean;
  chainId: number;
  chainName: string;
  rpcUrl?: string;
  wsUrl?: string;
  api: {
    host: string;
    port: number;
    adminToken?: string;
  };
  strategy: {
    minProfitUsd: number;
    maxLoanUsd: number;
    gasCostUsd: number;
    slippageBps: number;
    scanIntervalMs: number;
    cooldownMs: number;
    dailyLossLimitUsd: number;
    preferredProvider: ProviderName;
    feeTiers: number[];
  };
  executor?: Address;
  privateKey?: Hex;
  profitRecipient?: Address;
  telegram?: {
    token: string;
    chatId: string;
  };
  addresses: typeof BASE_ADDRESSES;
  tokens: typeof BASE_TOKENS;
  pairs: typeof POOL_TARGETS;
  version: string;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function num(name: string, fallback: number): number {
  const value = env(name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a finite number, received "${value}"`);
  }
  return parsed;
}

function int(name: string, fallback: number): number {
  return Math.trunc(num(name, fallback));
}

function address(name: string): Address | undefined {
  const value = env(name);
  if (value === undefined) return undefined;
  if (!isAddress(value)) throw new Error(`${name} is not a valid EVM address: ${value}`);
  return getAddress(value);
}

function privateKey(): Hex | undefined {
  const value = env('BOT_PRIVATE_KEY');
  if (value === undefined) return undefined;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error('BOT_PRIVATE_KEY must be a 32-byte hex string (0x + 64 hex chars)');
  }
  return value as Hex;
}

function parseFeeTiers(value: string | undefined): number[] {
  const fallback = [100, 500, 3000, 10_000];
  if (value === undefined) return fallback;
  const tiers = value
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 1_000_000);
  return tiers.length > 0 ? [...new Set(tiers)] : fallback;
}

function parseMode(): BotMode {
  const value = env('BOT_MODE') ?? 'demo';
  if (value === 'demo' || value === 'paper' || value === 'live') return value;
  throw new Error('BOT_MODE must be one of: demo, paper, live');
}

export function loadConfig(): BotConfig {
  const mode = parseMode();
  const rpcUrl = env('RPC_URL');
  const wsUrl = env('WS_URL');
  const executor = address('EXECUTOR_ADDRESS');
  const privateKeyValue = privateKey();
  const adminToken = env('ADMIN_TOKEN');
  const telegramToken = env('TELEGRAM_BOT_TOKEN');
  const telegramChat = env('TELEGRAM_CHAT_ID');

  if (mode !== 'demo' && rpcUrl === undefined) {
    throw new Error(`RPC_URL is required when BOT_MODE=${mode}`);
  }
  if (mode === 'live') {
    if (env('CONFIRM_LIVE') !== 'YES') {
      throw new Error('Refusing live mode: set CONFIRM_LIVE=YES once you have read docs/RUNBOOK.md');
    }
    if (executor === undefined) throw new Error('EXECUTOR_ADDRESS is required in live mode');
    if (privateKeyValue === undefined) throw new Error('BOT_PRIVATE_KEY is required in live mode');
  }

  const preferred = env('PREFERRED_PROVIDER') ?? 'aave';
  if (preferred !== 'aave' && preferred !== 'morpho') {
    throw new Error('PREFERRED_PROVIDER must be "aave" or "morpho"');
  }

  return {
    mode,
    dryRun: mode !== 'live',
    chainId: int('CHAIN_ID', BASE_CHAIN_ID),
    chainName: env('CHAIN_NAME') ?? BASE_CHAIN.name,
    rpcUrl,
    wsUrl,
    api: {
      host: env('BOT_API_HOST') ?? '127.0.0.1',
      port: int('BOT_API_PORT', 8787),
      adminToken,
    },
    strategy: {
      minProfitUsd: num('MIN_PROFIT_USD', 1),
      maxLoanUsd: num('MAX_LOAN_USD', 25_000),
      gasCostUsd: num('GAS_COST_USD', 0.05),
      slippageBps: int('SLIPPAGE_BPS', 30),
      scanIntervalMs: Math.max(1_000, int('SCAN_INTERVAL_MS', 4_000)),
      cooldownMs: Math.max(1, int('COOLDOWN_SECONDS', 20)) * 1_000,
      dailyLossLimitUsd: num('DAILY_LOSS_LIMIT_USD', 25),
      preferredProvider: preferred,
      feeTiers: parseFeeTiers(env('UNIV3_FEE_TIERS')),
    },
    executor,
    privateKey: privateKeyValue,
    profitRecipient: address('PROFIT_RECIPIENT'),
    telegram:
      telegramToken !== undefined && telegramChat !== undefined
        ? { token: telegramToken, chatId: telegramChat }
        : undefined,
    addresses: BASE_ADDRESSES,
    tokens: BASE_TOKENS,
    pairs: POOL_TARGETS,
    version: '0.1.0',
  };
}
