import fs from 'node:fs';
import path from 'node:path';
import type {
  BotMode,
  BotStatus,
  DashboardData,
  Opportunity,
  PnlPoint,
  Stats,
  Trade,
} from '@fla/shared';

interface PersistedStore {
  opportunities: Opportunity[];
  trades: Trade[];
  totalOpportunities: number;
  totalTrades: number;
}

const MAX_OPPORTUNITIES = 100;
const MAX_TRADES = 250;

export class Store {
  private opportunities: Opportunity[] = [];
  private trades: Trade[] = [];
  private totalOpportunities = 0;
  private totalTrades = 0;
  private readonly file: string;
  private persistTimer?: NodeJS.Timeout;

  constructor(
    mode: BotMode,
    runtimeDir = process.env.RUNTIME_DIR ?? path.resolve(process.cwd(), 'runtime'),
  ) {
    // Mode-scoped files keep synthetic demo history out of paper/live runs.
    this.file = path.join(runtimeDir, `store-${mode}.json`);
    this.load();
  }

  /** Flush pending writes synchronously, e.g. on shutdown. */
  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    this.persistNow();
  }

  addOpportunity(opportunity: Opportunity): void {
    this.opportunities.unshift(opportunity);
    if (this.opportunities.length > MAX_OPPORTUNITIES) {
      this.opportunities.length = MAX_OPPORTUNITIES;
    }
    this.totalOpportunities++;
    this.schedulePersist();
  }

  updateOpportunity(id: string, patch: Partial<Opportunity>): void {
    const index = this.opportunities.findIndex((opportunity) => opportunity.id === id);
    if (index === -1) return;
    this.opportunities[index] = { ...this.opportunities[index]!, ...patch };
    this.schedulePersist();
  }

  recordTrade(trade: Trade): void {
    this.trades.unshift(trade);
    if (this.trades.length > MAX_TRADES) this.trades.length = MAX_TRADES;
    this.totalTrades++;
    this.schedulePersist();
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
      generatedAt: Date.now(),
    };
  }

  private buildStats(uptimeSec: number): Stats {
    const resolved = this.trades.filter(
      (trade) => trade.status === 'confirmed' || trade.status === 'reverted',
    );
    const confirmed = this.trades.filter((trade) => trade.status === 'confirmed');
    const reverted = this.trades.filter((trade) => trade.status === 'reverted');

    const totalProfitUsd = confirmed.reduce((sum, trade) => sum + trade.profitUsd, 0);
    const totalGasUsd = resolved.reduce((sum, trade) => sum + trade.gasCostUsd, 0);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayProfitUsd = resolved
      .filter((trade) => trade.createdAt >= startOfDay.getTime())
      .reduce(
        (sum, trade) => sum + (trade.status === 'confirmed' ? trade.profitUsd : 0) - trade.gasCostUsd,
        0,
      );

    return {
      totalTrades: this.totalTrades,
      confirmed: confirmed.length,
      reverted: reverted.length,
      winRate: resolved.length > 0 ? confirmed.length / resolved.length : 0,
      totalProfitUsd,
      totalGasUsd,
      netProfitUsd: totalProfitUsd - totalGasUsd,
      todayProfitUsd,
      opportunities: this.totalOpportunities,
      uptimeSec,
    };
  }

  private buildPnlSeries(): PnlPoint[] {
    const resolved = this.trades
      .filter((trade) => trade.status === 'confirmed' || trade.status === 'reverted')
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt);

    if (resolved.length === 0) return [];

    const points: PnlPoint[] = [{ t: resolved[0]!.createdAt - 60_000, pnl: 0 }];
    let cumulative = 0;
    for (const trade of resolved) {
      cumulative +=
        (trade.status === 'confirmed' ? trade.profitUsd : 0) - trade.gasCostUsd;
      points.push({ t: trade.createdAt, pnl: cumulative });
    }
    return points;
  }

  private load(): void {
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
    }, 250);
    this.persistTimer.unref?.();
  }

  private persistNow(): void {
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
}
