import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { createClient } from 'redis';
import type {
  BotMode,
  BotStatus,
  DashboardData,
  Opportunity,
  PnlPoint,
  Stats,
  Trade,
} from '@fla/shared';
import { logger } from '../logger';
import { resolveRuntimeDir } from '../env';

interface PersistedStore {
  opportunities: Opportunity[];
  trades: Trade[];
  totalOpportunities: number;
  totalTrades: number;
}

interface SharedSnapshot {
  opportunities: Opportunity[];
  trades: Trade[];
  totalOpportunities: number;
  totalTrades: number;
  stats: Stats;
  pnlSeries: PnlPoint[];
  potentialPnlSeries?: PnlPoint[];
  updatedAt: number;
}

export interface StoreOptions {
  databaseUrl?: string;
  redisUrl?: string;
  runtimeDir?: string;
}

const MAX_OPPORTUNITIES = 100;
const MAX_TRADES = 250;
const BURST_WINDOW_MS = 4_000;
const REDIS_SNAPSHOT_TTL_SEC = 300;
const REDIS_SNAPSHOT_MAX_AGE_MS = 60_000;

/**
 * Recent history is always mirrored in memory for the dashboard. JSON is the
 * zero-dependency default; setting DATABASE_URL switches to Postgres and
 * REDIS_URL adds a shared dashboard cache plus a cross-instance scan lock.
 *
 * Writes stay synchronous for callers: Postgres work is queued and drained in
 * the background, then awaited by `flush()` on shutdown. If the database is
 * unavailable, the in-memory dashboard keeps working and the failure is logged.
 */
export class Store {
  private opportunities: Opportunity[] = [];
  private trades: Trade[] = [];
  private totalOpportunities = 0;
  private totalTrades = 0;
  private readonly mode: BotMode;
  private readonly file: string;
  private readonly databaseUrl?: string;
  private readonly redisUrl?: string;
  private pool?: Pool;
  private redis?: ReturnType<typeof createClient>;
  private persistTimer?: NodeJS.Timeout;
  private writeQueue: Array<(client: PoolClient) => Promise<void>> = [];
  private drainPromise?: Promise<void>;
  private redisPublishing = false;
  private redisDirty = false;
  private scanLockToken?: string;
  private sharedWriter = false;
  private initialized = false;
  private closed = false;

  constructor(
    mode: BotMode,
    runtimeDirOrOptions: string | StoreOptions = resolveRuntimeDir(),
  ) {
    const options =
      typeof runtimeDirOrOptions === 'string'
        ? { runtimeDir: runtimeDirOrOptions }
        : runtimeDirOrOptions;

    this.mode = mode;
    this.databaseUrl = options.databaseUrl;
    this.redisUrl = options.redisUrl;
    this.file = path.join(
      options.runtimeDir ?? resolveRuntimeDir(),
      `store-${mode}.json`,
    );

    // Postgres is authoritative when configured; do not mix in a stale file.
    if (!this.databaseUrl) this.loadJson();
  }

  async init(): Promise<void> {
    if (this.initialized || this.closed) return;
    this.initialized = true;

    if (this.databaseUrl) {
      const pool = new Pool({
        connectionString: this.databaseUrl,
        max: 5,
        application_name: 'flash-arb-bot',
      });
      pool.on('error', (error) => {
        logger.error({ error: error.message }, 'Postgres pool error');
      });
      this.pool = pool;

      try {
        await pool.query('SELECT 1');
        await this.ensureSchema();
        await this.loadPostgres();
      } catch (error) {
        this.pool = undefined;
        await pool.end().catch(() => undefined);
        throw error;
      }
    }

    if (this.redisUrl) {
      const redis = createClient({ url: this.redisUrl });
      redis.on('error', (error) => {
        logger.warn({ error: error.message }, 'Redis error');
      });
      try {
        await redis.connect();
      } catch (error) {
        redis.destroy();
        throw error;
      }
      this.redis = redis;
    }
  }

  /** Flush pending Postgres writes and refresh the shared Redis snapshot. */
  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    this.persistNow();
    await this.drainWrites();
    if (this.writeQueue.length > 0) {
      logger.warn(
        { pending: this.writeQueue.length },
        'Postgres unavailable; dropping queued writes on shutdown',
      );
      this.writeQueue.length = 0;
    }
    await this.publishRedisSnapshot();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.flush();
    this.closed = true;

    const redis = this.redis;
    this.redis = undefined;
    if (redis) {
      try {
        await redis.quit();
      } catch {
        redis.destroy();
      }
    }

    const pool = this.pool;
    this.pool = undefined;
    if (pool) await pool.end();
  }

  addOpportunity(opportunity: Opportunity): void {
    this.opportunities.unshift(opportunity);
    if (this.opportunities.length > MAX_OPPORTUNITIES) {
      this.opportunities.length = MAX_OPPORTUNITIES;
    }
    this.totalOpportunities++;
    this.schedulePersist();

    this.enqueueWrite(async (client) => {
      await this.transaction(client, async () => {
        await client.query(
          `INSERT INTO fla_opportunities (id, mode, created_at, payload)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (id) DO UPDATE
             SET payload = EXCLUDED.payload, created_at = EXCLUDED.created_at`,
          [opportunity.id, this.mode, opportunity.createdAt, JSON.stringify(opportunity)],
        );
        await client.query(
          `INSERT INTO fla_store_meta (mode, total_opportunities)
           VALUES ($1, 1)
           ON CONFLICT (mode) DO UPDATE
             SET total_opportunities = fla_store_meta.total_opportunities + 1,
                 updated_at = now()`,
          [this.mode],
        );
        await client.query(
          `DELETE FROM fla_opportunities
           WHERE mode = $1 AND id NOT IN (
             SELECT id FROM fla_opportunities
             WHERE mode = $1
             ORDER BY created_at DESC
             LIMIT $2
           )`,
          [this.mode, MAX_OPPORTUNITIES],
        );
      });
    });
  }

  updateOpportunity(id: string, patch: Partial<Opportunity>): void {
    const index = this.opportunities.findIndex((opportunity) => opportunity.id === id);
    if (index === -1) return;
    const updated = { ...this.opportunities[index]!, ...patch };
    this.opportunities[index] = updated;
    this.schedulePersist();

    this.enqueueWrite(async (client) => {
      await client.query(
        `UPDATE fla_opportunities
         SET payload = $2::jsonb
         WHERE id = $1 AND mode = $3`,
        [id, JSON.stringify(updated), this.mode],
      );
    });
  }

  recordTrade(trade: Trade): void {
    this.trades.unshift(trade);
    if (this.trades.length > MAX_TRADES) this.trades.length = MAX_TRADES;
    this.totalTrades++;
    this.schedulePersist();

    this.enqueueWrite(async (client) => {
      await this.transaction(client, async () => {
        await client.query(
          `INSERT INTO fla_trades (id, mode, created_at, payload)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (id) DO UPDATE
             SET payload = EXCLUDED.payload, created_at = EXCLUDED.created_at`,
          [trade.id, this.mode, trade.createdAt, JSON.stringify(trade)],
        );
        await client.query(
          `INSERT INTO fla_store_meta (mode, total_trades)
           VALUES ($1, 1)
           ON CONFLICT (mode) DO UPDATE
             SET total_trades = fla_store_meta.total_trades + 1,
                 updated_at = now()`,
          [this.mode],
        );
        await client.query(
          `DELETE FROM fla_trades
           WHERE mode = $1 AND id NOT IN (
             SELECT id FROM fla_trades
             WHERE mode = $1
             ORDER BY created_at DESC
             LIMIT $2
           )`,
          [this.mode, MAX_TRADES],
        );
      });
    });
  }

  get opportunityCount(): number {
    return this.totalOpportunities;
  }

  get tradeCount(): number {
    return this.totalTrades;
  }

  snapshot(status: BotStatus): DashboardData {
    const stats = this.buildStats(status.uptimeSec);
    return {
      status: { ...status, opportunities: this.totalOpportunities, trades: this.totalTrades },
      stats,
      opportunities: this.opportunities.slice(0, 50),
      trades: this.trades.slice(0, 50),
      pnlSeries: this.buildPnlSeries(),
      potentialPnlSeries: this.buildPotentialPnlSeries(),
      generatedAt: Date.now(),
    };
  }

  /**
   * Prefer the Redis snapshot so a non-scanning instance can serve the latest
   * history. Falls back to local memory when Redis is absent or stale.
   */
  async snapshotAsync(status: BotStatus): Promise<DashboardData> {
    if (!this.redis || this.sharedWriter) return this.snapshot(status);

    const shared = await this.readSharedSnapshot();
    if (!shared) return this.snapshot(status);

    return {
      status: {
        ...status,
        opportunities: shared.totalOpportunities,
        trades: shared.totalTrades,
      },
      stats: {
        ...shared.stats,
        uptimeSec: status.uptimeSec,
        opportunities: shared.totalOpportunities,
        totalTrades: shared.totalTrades,
      },
      opportunities: shared.opportunities.slice(0, 50),
      trades: shared.trades.slice(0, 50),
      pnlSeries: shared.pnlSeries,
      potentialPnlSeries: shared.potentialPnlSeries ?? this.buildPotentialPnlSeries(),
      generatedAt: Date.now(),
    };
  }

  /** Cross-instance scan lock. Returns true when Redis is not configured. */
  async acquireScanLock(ttlMs: number): Promise<boolean> {
    if (!this.redis) return true;
    if (this.scanLockToken) return true;
    if (!this.redis.isReady) return false;

    const token = randomUUID();
    try {
      const result = await this.redis.set(this.scanLockKey(), token, {
        NX: true,
        PX: Math.max(1_000, ttlMs),
      });
      if (result !== 'OK') return false;
      this.scanLockToken = token;
      this.sharedWriter = true;
      return true;
    } catch (error) {
      // Fail closed: two instances scanning at once can submit duplicate trades.
      logger.warn({ error: errorMessage(error) }, 'Scan lock failed; skipping scan');
      return false;
    }
  }

  async releaseScanLock(): Promise<void> {
    const token = this.scanLockToken;
    this.scanLockToken = undefined;
    if (!this.redis || !token || !this.redis.isReady) return;

    try {
      await this.redis.eval(
        `if redis.call('get', KEYS[1]) == ARGV[1]
         then return redis.call('del', KEYS[1])
         else return 0 end`,
        { keys: [this.scanLockKey()], arguments: [token] },
      );
    } catch (error) {
      logger.warn({ error: errorMessage(error) }, 'Scan unlock failed');
    }
  }

  private collectBursts(): Array<{ opp: Opportunity; netUsd: number }> {
    const ordered = this.opportunities
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt);
    if (ordered.length === 0) return [];

    const bursts: Array<{ opp: Opportunity; netUsd: number }> = [];
    let burstStart = ordered[0]!.createdAt;
    let bestOpp = ordered[0]!;
    let bestNet = Math.max(0, bestOpp.expectedProfitUsd - bestOpp.gasCostUsd);

    for (let i = 1; i < ordered.length; i++) {
      const current = ordered[i]!;
      const currentNet = Math.max(0, current.expectedProfitUsd - current.gasCostUsd);
      if (current.createdAt - burstStart <= BURST_WINDOW_MS) {
        if (currentNet > bestNet) {
          bestOpp = current;
          bestNet = currentNet;
        }
      } else {
        if (bestNet > 0) bursts.push({ opp: bestOpp, netUsd: bestNet });
        burstStart = current.createdAt;
        bestOpp = current;
        bestNet = currentNet;
      }
    }
    if (bestNet > 0) bursts.push({ opp: bestOpp, netUsd: bestNet });
    return bursts;
  }

  private buildStats(uptimeSec: number): Stats {
    const isPaper = this.mode === 'paper';
    const confirmed = this.trades.filter((trade) => trade.status === 'confirmed');
    const simulated = this.trades.filter((trade) => trade.status === 'simulated');
    const reverted = this.trades.filter((trade) => trade.status === 'reverted');

    // In paper mode, winning outcomes are `simulated` (Practice OK) minus est. gas.
    // In live mode, strictly count on-chain `confirmed` receipts minus real ETH gas.
    const winners = isPaper ? simulated : confirmed;
    const resolved = this.trades.filter((trade) =>
      isPaper
        ? trade.status === 'simulated' || trade.status === 'reverted'
        : trade.status === 'confirmed' || trade.status === 'reverted',
    );

    const totalProfitUsd = winners.reduce((sum, trade) => sum + trade.profitUsd, 0);
    const totalGasUsd = resolved.reduce((sum, trade) => sum + trade.gasCostUsd, 0);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startOfDayMs = startOfDay.getTime();

    const todayProfitUsd = resolved
      .filter((trade) => trade.createdAt >= startOfDayMs)
      .reduce((sum, trade) => {
        const isWin = isPaper ? trade.status === 'simulated' : trade.status === 'confirmed';
        return sum + (isWin ? trade.profitUsd : 0) - trade.gasCostUsd;
      }, 0);

    const bursts = this.collectBursts();
    const detectedPotentialUsd = bursts.reduce((sum, burst) => sum + burst.netUsd, 0);
    const todayDetectedPotentialUsd = bursts
      .filter((burst) => burst.opp.createdAt >= startOfDayMs)
      .reduce((sum, burst) => sum + burst.netUsd, 0);

    return {
      totalTrades: this.totalTrades,
      confirmed: confirmed.length,
      simulated: simulated.length,
      reverted: reverted.length,
      winRate: resolved.length > 0 ? winners.length / resolved.length : 0,
      totalProfitUsd,
      totalGasUsd,
      netProfitUsd: totalProfitUsd - totalGasUsd,
      todayProfitUsd,
      detectedPotentialUsd,
      todayDetectedPotentialUsd,
      detectedBursts: bursts.length,
      opportunities: this.totalOpportunities,
      uptimeSec,
    };
  }

  private buildPnlSeries(): PnlPoint[] {
    const isPaper = this.mode === 'paper';
    const resolved = this.trades
      .filter((trade) =>
        isPaper
          ? trade.status === 'simulated' || trade.status === 'reverted'
          : trade.status === 'confirmed' || trade.status === 'reverted',
      )
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt);

    if (resolved.length === 0) return [];

    const points: PnlPoint[] = [{ t: resolved[0]!.createdAt - 60_000, pnl: 0, status: 'start' }];
    let cumulative = 0;
    for (const trade of resolved) {
      const isWin = isPaper ? trade.status === 'simulated' : trade.status === 'confirmed';
      const deltaUsd = (isWin ? trade.profitUsd : 0) - trade.gasCostUsd;
      cumulative += deltaUsd;
      points.push({
        t: trade.createdAt,
        pnl: cumulative,
        deltaUsd,
        gasUsd: trade.gasCostUsd,
        pair: trade.pair,
        status: trade.status,
      });
    }
    return points;
  }

  private buildPotentialPnlSeries(): PnlPoint[] {
    const bursts = this.collectBursts();
    if (bursts.length === 0) return [];

    const points: PnlPoint[] = [{ t: bursts[0]!.opp.createdAt - 60_000, pnl: 0, status: 'start' }];
    let cumulative = 0;
    for (const burst of bursts) {
      cumulative += burst.netUsd;
      points.push({
        t: burst.opp.createdAt,
        pnl: cumulative,
        deltaUsd: burst.netUsd,
        gasUsd: burst.opp.gasCostUsd,
        pair: burst.opp.pair,
        status: burst.opp.status,
      });
    }
    return points;
  }

  private async ensureSchema(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS fla_opportunities (
        id text PRIMARY KEY,
        mode text NOT NULL,
        created_at bigint NOT NULL,
        payload jsonb NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fla_opportunities_mode_created_idx
        ON fla_opportunities (mode, created_at DESC);

      CREATE TABLE IF NOT EXISTS fla_trades (
        id text PRIMARY KEY,
        mode text NOT NULL,
        created_at bigint NOT NULL,
        payload jsonb NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fla_trades_mode_created_idx
        ON fla_trades (mode, created_at DESC);

      CREATE TABLE IF NOT EXISTS fla_store_meta (
        mode text PRIMARY KEY,
        total_opportunities bigint NOT NULL DEFAULT 0,
        total_trades bigint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }

  private async loadPostgres(): Promise<void> {
    if (!this.pool) return;

    const [opportunityRows, tradeRows, meta, opportunityCount, tradeCount] = await Promise.all([
      this.pool.query(
        `SELECT payload FROM fla_opportunities
         WHERE mode = $1 ORDER BY created_at DESC LIMIT $2`,
        [this.mode, MAX_OPPORTUNITIES],
      ),
      this.pool.query(
        `SELECT payload FROM fla_trades
         WHERE mode = $1 ORDER BY created_at DESC LIMIT $2`,
        [this.mode, MAX_TRADES],
      ),
      this.pool.query(
        `SELECT total_opportunities, total_trades FROM fla_store_meta WHERE mode = $1`,
        [this.mode],
      ),
      this.pool.query(`SELECT count(*)::bigint AS count FROM fla_opportunities WHERE mode = $1`, [
        this.mode,
      ]),
      this.pool.query(`SELECT count(*)::bigint AS count FROM fla_trades WHERE mode = $1`, [
        this.mode,
      ]),
    ]);

    this.opportunities = opportunityRows.rows.map((row) => row.payload as Opportunity);
    this.trades = tradeRows.rows.map((row) => row.payload as Trade);

    if (meta.rows.length > 0) {
      this.totalOpportunities = Number(meta.rows[0].total_opportunities);
      this.totalTrades = Number(meta.rows[0].total_trades);
    } else {
      this.totalOpportunities = Number(opportunityCount.rows[0]?.count ?? 0);
      this.totalTrades = Number(tradeCount.rows[0]?.count ?? 0);
      await this.pool.query(
        `INSERT INTO fla_store_meta (mode, total_opportunities, total_trades)
         VALUES ($1, $2, $3)
         ON CONFLICT (mode) DO NOTHING`,
        [this.mode, this.totalOpportunities, this.totalTrades],
      );
    }
  }

  private enqueueWrite(work: (client: PoolClient) => Promise<void>): void {
    if (!this.pool || this.closed) return;
    this.writeQueue.push(work);
    void this.drainWrites();
  }

  private drainWrites(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;

    this.drainPromise = (async () => {
      while (this.writeQueue.length > 0) {
        const pool = this.pool;
        if (!pool) break;

        let client: PoolClient;
        try {
          client = await pool.connect();
        } catch (error) {
          logger.warn({ error: errorMessage(error) }, 'Postgres connect failed; writes queued');
          break;
        }

        const work = this.writeQueue.shift()!;
        try {
          await work(client);
        } catch (error) {
          logger.warn({ error: errorMessage(error) }, 'Postgres write failed');
        } finally {
          client.release();
        }
      }
    })().finally(() => {
      this.drainPromise = undefined;
      // A write can be queued while the loop is finishing; pick it up.
      if (this.writeQueue.length > 0 && this.pool && !this.closed) {
        void this.drainWrites();
      }
    });

    return this.drainPromise;
  }

  private async transaction(client: PoolClient, work: () => Promise<void>): Promise<void> {
    await client.query('BEGIN');
    try {
      await work();
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  private loadJson(): void {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as PersistedStore;
      this.opportunities = Array.isArray(parsed.opportunities) ? parsed.opportunities : [];
      this.trades = Array.isArray(parsed.trades) ? parsed.trades : [];
      this.totalOpportunities =
        typeof parsed.totalOpportunities === 'number'
          ? parsed.totalOpportunities
          : this.opportunities.length;
      this.totalTrades =
        typeof parsed.totalTrades === 'number' ? parsed.totalTrades : this.trades.length;
    } catch {
      // First run, or the file is corrupt. Start clean.
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      this.persistNow();
      void this.publishRedisSnapshot();
    }, 250);
    this.persistTimer.unref?.();
  }

  private persistNow(): void {
    // Postgres is authoritative when configured; do not leave a stale JSON
    // snapshot that a later run might mistake for current history.
    if (this.databaseUrl) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const payload: PersistedStore = {
        opportunities: this.opportunities,
        trades: this.trades,
        totalOpportunities: this.totalOpportunities,
        totalTrades: this.totalTrades,
      };
      fs.writeFileSync(this.file, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Persistence is best-effort; the dashboard still works in memory.
    }
  }

  /** Keep the shared dashboard snapshot warm even when nothing was written. */
  async refreshSharedSnapshot(): Promise<void> {
    await this.publishRedisSnapshot();
  }

  private async publishRedisSnapshot(): Promise<void> {
    const redis = this.redis;
    // Only the instance that has won the scan lock writes the shared view.
    // A passive instance must never overwrite it with its own empty memory.
    if (!redis || !redis.isReady || !this.sharedWriter) return;
    if (this.redisPublishing) {
      this.redisDirty = true;
      return;
    }

    this.redisPublishing = true;
    try {
      do {
        this.redisDirty = false;
        const snapshot: SharedSnapshot = {
          opportunities: this.opportunities,
          trades: this.trades,
          totalOpportunities: this.totalOpportunities,
          totalTrades: this.totalTrades,
          stats: this.buildStats(0),
          pnlSeries: this.buildPnlSeries(),
          potentialPnlSeries: this.buildPotentialPnlSeries(),
          updatedAt: Date.now(),
        };
        await redis.set(this.redisKey(), JSON.stringify(snapshot), {
          EX: REDIS_SNAPSHOT_TTL_SEC,
        });
      } while (this.redisDirty);
    } catch (error) {
      logger.warn({ error: errorMessage(error) }, 'Redis snapshot write failed');
    } finally {
      this.redisPublishing = false;
    }
  }

  private async readSharedSnapshot(): Promise<SharedSnapshot | null> {
    const redis = this.redis;
    if (!redis || !redis.isReady) return null;

    try {
      const raw = await redis.get(this.redisKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SharedSnapshot;
      if (
        !Array.isArray(parsed.opportunities) ||
        !Array.isArray(parsed.trades) ||
        typeof parsed.updatedAt !== 'number' ||
        Date.now() - parsed.updatedAt > REDIS_SNAPSHOT_MAX_AGE_MS
      ) {
        return null;
      }
      return parsed;
    } catch (error) {
      logger.warn({ error: errorMessage(error) }, 'Redis snapshot read failed');
      return null;
    }
  }

  private redisKey(): string {
    return `fla:dashboard:${this.mode}`;
  }

  private scanLockKey(): string {
    return `fla:scan-lock:${this.mode}`;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
