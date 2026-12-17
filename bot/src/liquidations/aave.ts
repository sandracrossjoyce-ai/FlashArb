import fs from 'node:fs';
import path from 'node:path';
import {
  createPublicClient,
  getAddress,
  http,
  parseAbiItem,
  type Address,
} from 'viem';
import { base } from 'viem/chains';
import {
  BASE_ADDRESSES,
  aavePoolAbi,
  type LiquidationCandidate,
  type LiquidationMonitorSnapshot,
  type LiquidationStatus,
} from '@fla/shared';
import type { BotPublicClient } from '../chain/client';
import { resolveRuntimeDir } from '../env';

const BORROW_EVENT = parseAbiItem(
  'event Borrow(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint8 interestRateMode, uint256 borrowRate, uint16 indexed referralCode)',
);

const BASE_USD_SCALE = 1e8;
const HF_SCALE = 1e18;
const MAX_DISPLAY_HF = 999;
const MIN_DEBT_USD = 25;
const CLOSE_FACTOR_HF_THRESHOLD = 0.95;
const CLOSE_FACTOR_DEBT_USD_THRESHOLD = 2_000;
const CONSERVATIVE_BONUS_RATE = 0.05;
const ESTIMATED_SWAP_GAS_USD = 0.15;
const MAX_TRACKED_BORROWERS = 500;
const MAX_SNAPSHOT_CANDIDATES = 60;
const ALERT_COOLDOWN_MS = 15 * 60_000;
const MULTICALL_CHUNK_SIZE = 100;
const LOGS_CHUNK_PUBLIC = 2_000n;
const LOGS_CHUNK_PRIMARY = 9n;
const INITIAL_PUBLIC_CHUNKS = 5;

export interface AaveAccountEvaluationInput {
  borrower: Address;
  totalCollateralBase: bigint;
  totalDebtBase: bigint;
  currentLiquidationThreshold: bigint;
  healthFactorRaw: bigint;
  updatedAt: number;
}

/**
 * Convert Aave V3 `getUserAccountData` outputs into a dashboard candidate.
 * Returns `null` when the account has no meaningful active debt.
 */
export function evaluateAaveAccount(
  input: AaveAccountEvaluationInput,
): LiquidationCandidate | null {
  if (input.totalDebtBase <= 0n) return null;

  const totalCollateralUsd = Number(input.totalCollateralBase) / BASE_USD_SCALE;
  const totalDebtUsd = Number(input.totalDebtBase) / BASE_USD_SCALE;
  if (!Number.isFinite(totalDebtUsd) || totalDebtUsd < MIN_DEBT_USD) return null;

  const liquidationThresholdPct = Number(input.currentLiquidationThreshold) / 100;
  const healthFactor =
    input.healthFactorRaw > 10n ** 22n
      ? MAX_DISPLAY_HF
      : Number(input.healthFactorRaw) / HF_SCALE;

  const bufferPct = (healthFactor - 1) * 100;
  const status: LiquidationStatus =
    healthFactor < 1 ? 'liquidatable' : healthFactor < 1.15 ? 'at_risk' : 'watch';

  // Aave V3 allows 100% close factor when HF < 0.95 or debt < $2,000, else 50%.
  const closeFactor =
    healthFactor < CLOSE_FACTOR_HF_THRESHOLD || totalDebtUsd < CLOSE_FACTOR_DEBT_USD_THRESHOLD
      ? 1
      : 0.5;
  const maxByCollateral =
    totalCollateralUsd > 0 ? totalCollateralUsd / (1 + CONSERVATIVE_BONUS_RATE) : 0;
  const maxCloseableDebtUsd = Math.max(0, Math.min(totalDebtUsd * closeFactor, maxByCollateral));
  const estBonusUsd = Math.max(
    0,
    maxCloseableDebtUsd * CONSERVATIVE_BONUS_RATE - ESTIMATED_SWAP_GAS_USD,
  );

  return {
    borrower: input.borrower,
    protocol: 'Aave V3',
    totalCollateralUsd,
    totalDebtUsd,
    liquidationThresholdPct,
    healthFactor,
    bufferPct,
    status,
    maxCloseableDebtUsd,
    estBonusUsd,
    updatedAt: input.updatedAt,
  };
}

export interface AaveLiquidationMonitorOptions {
  enabled: boolean;
  pollIntervalMs: number;
  logsRpcUrl?: string;
  minAlertBonusUsd: number;
  runtimeDir?: string;
  onLiquidatable?: (candidate: LiquidationCandidate) => void;
  onLog?: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * Read-only Base Aave V3 liquidation monitor.
 *
 * Discovers active borrowers from Aave V3 `Borrow` logs (using an optional
 * wide-range public logs RPC with automatic 10-block fallback on the primary
 * RPC), persists discovered addresses to disk, and refreshes health factors in
 * batched Multicall3 calls without blocking DEX arbitrage scans.
 */
export class AaveLiquidationMonitor {
  private readonly borrowers = new Set<Address>();
  private readonly alertedAt = new Map<string, number>();
  private readonly persistFile: string;
  private readonly logsClient?: BotPublicClient;
  private lastRefreshAt = 0;
  private lastLogsBlock?: bigint;
  private refreshing = false;
  private initializedBackfill = false;
  private snapshot: LiquidationMonitorSnapshot;

  constructor(private readonly options: AaveLiquidationMonitorOptions) {
    const dir = options.runtimeDir ?? resolveRuntimeDir();
    this.persistFile = path.join(dir, 'aave-borrowers.json');
    if (options.enabled && options.logsRpcUrl) {
      this.logsClient = createPublicClient({
        chain: base,
        transport: http(options.logsRpcUrl, { timeout: 10_000, retryCount: 1 }),
        batch: { multicall: { wait: 16 } },
      }) as BotPublicClient;
    }
    this.snapshot = {
      enabled: options.enabled,
      protocol: 'Aave V3',
      trackedBorrowers: 0,
      liquidatableCount: 0,
      atRiskCount: 0,
      totalDebtMonitoredUsd: 0,
      totalPotentialBonusUsd: 0,
      candidates: [],
      lastUpdatedAt: 0,
    };
    if (options.enabled) {
      this.loadPersistedBorrowers();
    }
  }

  getSnapshot(): LiquidationMonitorSnapshot {
    return this.snapshot;
  }

  /** Trigger a non-overlapping refresh when `pollIntervalMs` has elapsed. */
  async maybeRefresh(client: BotPublicClient, blockNumber: bigint): Promise<void> {
    if (!this.options.enabled || this.refreshing) return;
    if (
      this.lastRefreshAt > 0 &&
      Date.now() - this.lastRefreshAt < this.options.pollIntervalMs
    ) {
      return;
    }

    this.refreshing = true;
    try {
      await this.discoverBorrowers(client, blockNumber);
      await this.refreshHealthFactors(client, blockNumber);
      this.lastRefreshAt = Date.now();
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : String(error);
      this.snapshot = {
        ...this.snapshot,
        lastError: message,
      };
      this.options.onLog?.('Aave liquidation refresh failed', { error: message });
    } finally {
      this.refreshing = false;
    }
  }

  private async discoverBorrowers(
    primaryClient: BotPublicClient,
    blockNumber: bigint,
  ): Promise<void> {
    const beforeSize = this.borrowers.size;

    if (!this.initializedBackfill) {
      this.initializedBackfill = true;
      const seededViaPublic = await this.backfillPublic(blockNumber);
      if (!seededViaPublic) {
        await this.scanRange(primaryClient, blockNumber > 45n ? blockNumber - 45n : 0n, blockNumber, LOGS_CHUNK_PRIMARY);
      }
      this.lastLogsBlock = blockNumber;
    } else if (this.lastLogsBlock !== undefined && blockNumber > this.lastLogsBlock) {
      const from = this.lastLogsBlock + 1n;
      const span = blockNumber - from;
      if (this.logsClient && span > LOGS_CHUNK_PRIMARY) {
        const ok = await this.scanRangeSafe(
          this.logsClient,
          span > LOGS_CHUNK_PUBLIC ? blockNumber - LOGS_CHUNK_PUBLIC : from,
          blockNumber,
          LOGS_CHUNK_PUBLIC,
        );
        if (!ok) {
          await this.scanRangeSafe(
            primaryClient,
            blockNumber > LOGS_CHUNK_PRIMARY ? blockNumber - LOGS_CHUNK_PRIMARY : 0n,
            blockNumber,
            LOGS_CHUNK_PRIMARY,
          );
        }
      } else {
        await this.scanRangeSafe(
          primaryClient,
          span > LOGS_CHUNK_PRIMARY ? blockNumber - LOGS_CHUNK_PRIMARY : from,
          blockNumber,
          LOGS_CHUNK_PRIMARY,
        );
      }
      this.lastLogsBlock = blockNumber;
    }

    if (this.borrowers.size > beforeSize) {
      this.savePersistedBorrowers();
    }
  }

  private async backfillPublic(latest: bigint): Promise<boolean> {
    if (!this.logsClient) return false;
    let anySucceeded = false;
    for (let i = 0; i < INITIAL_PUBLIC_CHUNKS; i++) {
      const to = latest - BigInt(i) * LOGS_CHUNK_PUBLIC;
      if (to <= 0n) break;
      const from = to > LOGS_CHUNK_PUBLIC ? to - LOGS_CHUNK_PUBLIC + 1n : 0n;
      const ok = await this.scanRangeSafe(this.logsClient, from, to, LOGS_CHUNK_PUBLIC);
      if (ok) anySucceeded = true;
      else break;
      if (this.borrowers.size >= 150) break;
    }
    return anySucceeded;
  }

  private async scanRangeSafe(
    client: BotPublicClient,
    fromBlock: bigint,
    toBlock: bigint,
    chunkSize: bigint,
  ): Promise<boolean> {
    try {
      await this.scanRange(client, fromBlock, toBlock, chunkSize);
      return true;
    } catch {
      return false;
    }
  }

  private async scanRange(
    client: BotPublicClient,
    fromBlock: bigint,
    toBlock: bigint,
    chunkSize: bigint,
  ): Promise<void> {
    let cursor = fromBlock;
    while (cursor <= toBlock) {
      const end = cursor + chunkSize < toBlock ? cursor + chunkSize : toBlock;
      const logs = await client.getLogs({
        address: BASE_ADDRESSES.aavePool,
        event: BORROW_EVENT,
        fromBlock: cursor,
        toBlock: end,
      });
      for (const log of logs) {
        const borrower = log.args.onBehalfOf;
        if (borrower) {
          this.borrowers.add(getAddress(borrower));
        }
      }
      cursor = end + 1n;
    }
  }

  private async refreshHealthFactors(
    client: BotPublicClient,
    blockNumber: bigint,
  ): Promise<void> {
    const list = [...this.borrowers];
    const now = Date.now();
    if (list.length === 0) {
      this.snapshot = {
        ...this.snapshot,
        trackedBorrowers: 0,
        lastUpdatedAt: now,
        lastBlock: blockNumber.toString(),
      };
      return;
    }

    const candidates: LiquidationCandidate[] = [];
    const inactive: Address[] = [];
    const readClient = this.logsClient ?? client;

    for (let start = 0; start < list.length; start += MULTICALL_CHUNK_SIZE) {
      const slice = list.slice(start, start + MULTICALL_CHUNK_SIZE);
      const contracts = slice.map((user) => ({
        address: BASE_ADDRESSES.aavePool,
        abi: aavePoolAbi,
        functionName: 'getUserAccountData' as const,
        args: [user] as const,
      }));
      let results;
      try {
        results = await readClient.multicall({ contracts, allowFailure: true });
      } catch {
        if (readClient === client) throw new Error('Aave getUserAccountData multicall failed');
        results = await client.multicall({ contracts, allowFailure: true });
      }

      results.forEach((result, index) => {
        if (result.status !== 'success') return;
        const [totalCollateralBase, totalDebtBase, , currentLiquidationThreshold, , healthFactorRaw] =
          result.result as readonly [bigint, bigint, bigint, bigint, bigint, bigint];
        const borrower = slice[index]!;
        const evaluated = evaluateAaveAccount({
          borrower,
          totalCollateralBase,
          totalDebtBase,
          currentLiquidationThreshold,
          healthFactorRaw,
          updatedAt: now,
        });
        if (!evaluated) {
          inactive.push(borrower);
        } else {
          candidates.push(evaluated);
        }
      });
    }

    // Prune closed/dust accounts so the watchlist stays active and compact.
    for (const addr of inactive) this.borrowers.delete(addr);
    candidates.sort((a, b) => a.healthFactor - b.healthFactor);

    if (this.borrowers.size > MAX_TRACKED_BORROWERS) {
      const keep = new Set(
        candidates.slice(0, MAX_TRACKED_BORROWERS).map((item) => item.borrower),
      );
      for (const addr of [...this.borrowers]) {
        if (!keep.has(addr)) this.borrowers.delete(addr);
      }
    }
    if (inactive.length > 0) this.savePersistedBorrowers();

    let liquidatableCount = 0;
    let atRiskCount = 0;
    let totalDebtMonitoredUsd = 0;
    let totalPotentialBonusUsd = 0;

    for (const candidate of candidates) {
      totalDebtMonitoredUsd += candidate.totalDebtUsd;
      if (candidate.status === 'liquidatable') {
        liquidatableCount++;
        totalPotentialBonusUsd += candidate.estBonusUsd;
        this.maybeAlert(candidate, now);
      } else if (candidate.status === 'at_risk') {
        atRiskCount++;
      }
    }

    this.snapshot = {
      enabled: true,
      protocol: 'Aave V3',
      trackedBorrowers: candidates.length,
      liquidatableCount,
      atRiskCount,
      totalDebtMonitoredUsd,
      totalPotentialBonusUsd,
      candidates: candidates.slice(0, MAX_SNAPSHOT_CANDIDATES),
      lastUpdatedAt: now,
      lastBlock: blockNumber.toString(),
    };
  }

  private maybeAlert(candidate: LiquidationCandidate, now: number): void {
    if (candidate.estBonusUsd < this.options.minAlertBonusUsd) return;
    const key = candidate.borrower.toLowerCase();
    const last = this.alertedAt.get(key) ?? 0;
    if (now - last < ALERT_COOLDOWN_MS) return;
    this.alertedAt.set(key, now);
    this.options.onLiquidatable?.(candidate);
  }

  private loadPersistedBorrowers(): void {
    try {
      if (!fs.existsSync(this.persistFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.persistFile, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (typeof item === 'string' && /^0x[0-9a-fA-F]{40}$/.test(item)) {
          this.borrowers.add(getAddress(item));
        }
      }
    } catch {
      // Corrupt or unreadable cache file should never block startup.
    }
  }

  private savePersistedBorrowers(): void {
    try {
      fs.mkdirSync(path.dirname(this.persistFile), { recursive: true });
      fs.writeFileSync(
        this.persistFile,
        JSON.stringify([...this.borrowers].slice(0, MAX_TRACKED_BORROWERS)),
        'utf8',
      );
    } catch {
      // Persistence is best-effort.
    }
  }
}
