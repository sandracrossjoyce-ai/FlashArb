export type RouteOutcomeKind = 'sim_ok' | 'sim_revert' | 'confirmed' | 'reverted' | 'not_landed';

export interface RouteOutcome {
  at: number;
  block?: bigint;
  kind: RouteOutcomeKind;
  netUsd?: number;
}

export interface PriceStats {
  momentumBps: number;
  volatilityBps: number;
  samples: number;
}

export interface SpreadStats {
  meanBps: number;
  stdDevBps: number;
  samples: number;
}

export interface RouteStats {
  attempts24h: number;
  simOk24h: number;
  simRevert24h: number;
  confirmed24h: number;
  reverted24h: number;
  revertRate24h: number;
  realizedNetUsdMean: number | null;
  lastAttemptAt: number | null;
  lastAttemptBlock: bigint | null;
}

interface PriceSample {
  t: number;
  price: number;
}

interface SpreadSample {
  t: number;
  bps: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / values.length);
}

/**
 * Lightweight in-process history used to build point-in-time features.
 *
 * Everything here is prior data: the feature builder reads these stats before
 * recording the current observation. Nothing is derived from future outcomes.
 */
export class AiHistory {
  private readonly prices: PriceSample[] = [];
  private readonly spreads = new Map<string, SpreadSample[]>();
  private readonly outcomes = new Map<string, RouteOutcome[]>();
  private readonly lastAttemptAt = new Map<string, number>();
  private readonly lastAttemptBlock = new Map<string, bigint>();

  recordPrice(price: number, at = Date.now()): void {
    if (!Number.isFinite(price) || price <= 0) return;
    const last = this.prices[this.prices.length - 1];
    if (last && last.t === at && last.price === price) return;
    this.prices.push({ t: at, price });
    const cutoff = at - 2 * HOUR;
    while (this.prices.length > 0 && this.prices[0]!.t < cutoff) this.prices.shift();
    if (this.prices.length > 2_000) this.prices.splice(0, this.prices.length - 2_000);
  }

  priceStats(now = Date.now(), windowMs = 5 * 60_000): PriceStats | null {
    const samples = this.prices.filter((sample) => sample.t >= now - windowMs);
    if (samples.length < 3) return null;

    const returns: number[] = [];
    for (let i = 1; i < samples.length; i++) {
      const previous = samples[i - 1]!.price;
      const current = samples[i]!.price;
      if (previous > 0 && current > 0) returns.push(Math.log(current / previous));
    }
    if (returns.length < 2) return null;

    return {
      momentumBps: Math.log(samples[samples.length - 1]!.price / samples[0]!.price) * 10_000,
      volatilityBps: stdDev(returns) * 10_000,
      samples: samples.length,
    };
  }

  recordSpread(routeKey: string, spreadBps: number, at = Date.now()): void {
    if (!Number.isFinite(spreadBps)) return;
    const list = this.spreads.get(routeKey) ?? [];
    list.push({ t: at, bps: spreadBps });
    const cutoff = at - HOUR;
    while (list.length > 0 && list[0]!.t < cutoff) list.shift();
    if (list.length > 200) list.splice(0, list.length - 200);
    this.spreads.set(routeKey, list);
  }

  spreadStats(routeKey: string, now = Date.now()): SpreadStats | null {
    const list = (this.spreads.get(routeKey) ?? []).filter((sample) => sample.t >= now - HOUR);
    if (list.length < 3) return null;
    const values = list.map((sample) => sample.bps);
    return { meanBps: mean(values), stdDevBps: stdDev(values), samples: values.length };
  }

  recordOutcome(routeKey: string, outcome: RouteOutcome): void {
    const list = this.outcomes.get(routeKey) ?? [];
    list.push(outcome);
    const cutoff = outcome.at - DAY;
    while (list.length > 0 && list[0]!.at < cutoff) list.shift();
    if (list.length > 1_000) list.splice(0, list.length - 1_000);
    this.outcomes.set(routeKey, list);
    this.lastAttemptAt.set(routeKey, outcome.at);
    if (outcome.block !== undefined) this.lastAttemptBlock.set(routeKey, outcome.block);
  }

  routeStats(routeKey: string, now = Date.now()): RouteStats {
    const events = (this.outcomes.get(routeKey) ?? []).filter((event) => event.at >= now - DAY);
    const simRevert24h = events.filter((event) => event.kind === 'sim_revert').length;
    const confirmed24h = events.filter((event) => event.kind === 'confirmed').length;
    const reverted24h = events.filter(
      (event) => event.kind === 'reverted' || event.kind === 'not_landed',
    ).length;
    const attempts24h = events.length;
    const resolved = events
      .map((event) => event.netUsd)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

    return {
      attempts24h,
      // A confirmed trade necessarily had a successful simulation.
      simOk24h: events.filter((event) => event.kind === 'sim_ok' || event.kind === 'confirmed')
        .length,
      simRevert24h,
      confirmed24h,
      reverted24h,
      revertRate24h: (simRevert24h + reverted24h + 1) / (attempts24h + 2),
      realizedNetUsdMean: resolved.length > 0 ? mean(resolved) : null,
      lastAttemptAt: this.lastAttemptAt.get(routeKey) ?? null,
      lastAttemptBlock: this.lastAttemptBlock.get(routeKey) ?? null,
    };
  }
}
