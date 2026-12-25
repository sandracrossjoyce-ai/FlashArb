import './env';

import { isAddress, getAddress, type Address, type Hex } from 'viem';
import type { AiScorerMode, BotMode, PairTarget, ProviderName } from '@fla/shared';
import {
  BASE_ADDRESSES,
  BASE_CHAIN_ID,
  BASE_CHAIN,
  BASE_TOKENS,
  DEFAULT_PAIR_ID,
  POOL_TARGETS,
  PROVIDER_LABELS,
} from '@fla/shared';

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
    minScanIntervalMs: number;
    localQuotesOnly: boolean;
    maxExecutionsPerScan: number;
    cooldownMs: number;
    dailyLossLimitUsd: number;
    preferredProvider: ProviderName;
    feeTiers: number[];
  };
  ai: {
    scorerMode: AiScorerMode;
    modelPath?: string;
    minProbability: number;
    minExpectedNetUsd: number;
    featureLog: boolean;
    persistenceSample: number;
    maxCandidates: number;
  };
  liquidations: {
    enabled: boolean;
    pollIntervalMs: number;
    logsRpcUrl?: string;
    minAlertBonusUsd: number;
  };
  executor?: Address;
  privateKey?: Hex;
  profitRecipient?: Address;
  databaseUrl?: string;
  redisUrl?: string;
  telegram?: {
    token: string;
    chatId: string;
  };
  addresses: typeof BASE_ADDRESSES;
  tokens: typeof BASE_TOKENS;
  pairs: PairTarget[];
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

function bool(name: string, fallback: boolean): boolean {
  const value = env(name);
  if (value === undefined) return fallback;
  const normalized = value.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`${name} must be a boolean (true/false), received "${value}"`);
}

function parseAiMode(): AiScorerMode {
  const value = env('AI_SCORER_MODE') ?? 'shadow';
  if (value === 'off' || value === 'shadow' || value === 'enforce') return value;
  throw new Error('AI_SCORER_MODE must be one of: off, shadow, enforce');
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

function parsePairs(): PairTarget[] {
  const byId = new Map(POOL_TARGETS.map((pair) => [pair.id.toLowerCase(), pair]));
  const value = env('PAIRS');

  if (value === undefined) {
    const fallback = byId.get(DEFAULT_PAIR_ID);
    if (!fallback) throw new Error(`Default pair "${DEFAULT_PAIR_ID}" is not registered`);
    return [fallback];
  }

  const selected = new Map<string, PairTarget>();
  for (const part of value.split(',')) {
    const id = part.trim().toLowerCase();
    if (id.length === 0) continue;
    const pair = byId.get(id);
    if (!pair) {
      throw new Error(
        `PAIRS contains unknown pair "${id}". Available: ${[...byId.keys()].join(', ')}`,
      );
    }
    selected.set(pair.id, pair);
  }

  if (selected.size === 0) throw new Error('PAIRS must select at least one pair');
  return [...selected.values()];
}

function parseMode(): BotMode {
  const value = env('BOT_MODE') ?? 'live';
  if (value === 'paper' || value === 'live') return value;
  throw new Error(
    `BOT_MODE must be one of: paper, live (demo mode has been removed), received "${value}"`,
  );
}

export function loadConfig(): BotConfig {
  const mode = parseMode();
  const pairs = parsePairs();
  const rpcUrl = env('RPC_URL');
  const wsUrl = env('WS_URL');
  const executor = address('EXECUTOR_ADDRESS');
  const privateKeyValue = privateKey();
  const databaseUrl = env('DATABASE_URL');
  const redisUrl = env('REDIS_URL');
  const adminToken = env('ADMIN_TOKEN');
  const telegramToken = env('TELEGRAM_BOT_TOKEN');
  const telegramChat = env('TELEGRAM_CHAT_ID');

  if (rpcUrl === undefined) {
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
  if (!(preferred in PROVIDER_LABELS)) {
    throw new Error('PREFERRED_PROVIDER must be one of: aave, morpho, balancer');
  }

  const aiScorerMode = parseAiMode();
  const aiModelPath = env('AI_MODEL_PATH');
  if (aiScorerMode === 'enforce' && aiModelPath === undefined) {
    throw new Error('AI_MODEL_PATH is required when AI_SCORER_MODE=enforce');
  }
  const aiMinProbability = num('AI_MIN_PROBABILITY', 0.55);
  if (aiMinProbability < 0 || aiMinProbability > 1) {
    throw new Error('AI_MIN_PROBABILITY must be between 0 and 1');
  }
  const aiMinExpectedNetUsd = num('AI_MIN_EXPECTED_NET_USD', 0.25);
  if (aiMinExpectedNetUsd < 0) {
    throw new Error('AI_MIN_EXPECTED_NET_USD must be >= 0');
  }
  const aiMaxCandidates = Math.min(25, Math.max(2, int('AI_MAX_CANDIDATES', 10)));
  const aiPersistenceSample = Math.min(
    aiMaxCandidates,
    Math.max(0, int('AI_PERSISTENCE_SAMPLE', 3)),
  );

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
      minScanIntervalMs: Math.max(0, int('SCAN_MIN_INTERVAL_MS', 0)),
      localQuotesOnly: bool('LOCAL_QUOTES_ONLY', false),
      maxExecutionsPerScan: Math.min(
        5,
        Math.max(1, int('MAX_EXECUTIONS_PER_SCAN', mode === 'live' ? 1 : 3)),
      ),
      cooldownMs: Math.max(1, int('COOLDOWN_SECONDS', 20)) * 1_000,
      dailyLossLimitUsd: num('DAILY_LOSS_LIMIT_USD', 25),
      preferredProvider: preferred as ProviderName,
      feeTiers: parseFeeTiers(env('UNIV3_FEE_TIERS')),
    },
    ai: {
      scorerMode: aiScorerMode,
      modelPath: aiModelPath,
      minProbability: aiMinProbability,
      minExpectedNetUsd: aiMinExpectedNetUsd,
      featureLog: bool('AI_FEATURE_LOG', true),
      persistenceSample: aiPersistenceSample,
      maxCandidates: aiMaxCandidates,
    },
    liquidations: {
      enabled: bool('LIQUIDATION_MONITOR', true),
      pollIntervalMs: Math.max(5_000, int('LIQUIDATION_POLL_MS', 30_000)),
      logsRpcUrl:
        env('LIQUIDATION_LOGS_RPC_URL') ?? 'https://base-rpc.publicnode.com',
      minAlertBonusUsd: Math.max(0, num('LIQUIDATION_ALERT_MIN_USD', 5)),
    },
    executor,
    privateKey: privateKeyValue,
    profitRecipient: address('PROFIT_RECIPIENT'),
    databaseUrl,
    redisUrl,
    telegram:
      telegramToken !== undefined && telegramChat !== undefined
        ? { token: telegramToken, chatId: telegramChat }
        : undefined,
    addresses: BASE_ADDRESSES,
    tokens: BASE_TOKENS,
    pairs,
    version: '0.1.0',
  };
}
