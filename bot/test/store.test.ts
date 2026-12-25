import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Opportunity } from '@fla/shared';
import { Store } from '../src/state/store';

const dirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-store-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const opportunity: Opportunity = {
  id: 'opp-1',
  createdAt: Date.now(),
  pair: 'WETH/USDC',
  direction: 'A → B',
  buyVenue: 'A',
  sellVenue: 'B',
  provider: 'aave',
  loanToken: 'WETH',
  loanAmount: '1000000000000000000',
  loanAmountUsd: 3_000,
  expectedProfit: '1000000000000000',
  expectedProfitUsd: 3,
  spreadBps: 10,
  gasCostUsd: 0.01,
  status: 'detected',
  legs: [],
};

describe('Store', () => {
  it('scopes history by bot mode so paper data cannot leak into live', async () => {
    const dir = makeDir();

    const paper = new Store('paper', dir);
    paper.addOpportunity(opportunity);
    await paper.flush();
    expect(fs.existsSync(path.join(dir, 'store-paper.json'))).toBe(true);

    const live = new Store('live', dir);
    expect(live.opportunityCount).toBe(0);

    const paperReloaded = new Store('paper', dir);
    expect(paperReloaded.opportunityCount).toBe(1);
  });

  it('loads trades and totals from its own mode file', async () => {
    const dir = makeDir();
    const store = new Store('live', dir);
    store.recordTrade({
      id: 'trade-1',
      opportunityId: opportunity.id,
      createdAt: Date.now(),
      pair: opportunity.pair,
      provider: 'morpho',
      loanAmountUsd: 1_000,
      profitUsd: 2.5,
      gasCostUsd: 0.02,
      status: 'confirmed',
    });
    await store.flush();

    const reloaded = new Store('live', dir);
    expect(reloaded.tradeCount).toBe(1);
  });

  it('initializes without external services and serves a local snapshot', async () => {
    const dir = makeDir();
    const store = new Store('paper', { runtimeDir: dir });
    await store.init();
    store.addOpportunity(opportunity);

    const dashboard = await store.snapshotAsync({
      online: true,
      mode: 'paper',
      dryRun: true,
      chainId: 8453,
      chainName: 'Base',
      startedAt: Date.now(),
      uptimeSec: 1,
      poolCount: 0,
      scans: 1,
      opportunities: 1,
      trades: 0,
      paused: false,
      version: 'test',
    });

    expect(dashboard.opportunities).toHaveLength(1);
    expect(dashboard.status.mode).toBe('paper');
    expect(await store.acquireScanLock(1_000)).toBe(true);
    await store.releaseScanLock();
    await store.close();
  });

  it('tracks Practice OK net profit and de-duplicates overlapping scan bursts in paper mode', () => {
    const dir = makeDir();
    const store = new Store('paper', dir);
    const t0 = Date.now() - 120_000;

    // Burst 1: 3 overlapping opportunities within 2 seconds (best net = 1.32 - 0.05 = 1.27)
    store.addOpportunity({ ...opportunity, id: 'b1-1', createdAt: t0, expectedProfitUsd: 0.45, gasCostUsd: 0.05 });
    store.addOpportunity({ ...opportunity, id: 'b1-2', createdAt: t0 + 800, expectedProfitUsd: 1.32, gasCostUsd: 0.05 });
    store.addOpportunity({ ...opportunity, id: 'b1-3', createdAt: t0 + 1_500, expectedProfitUsd: 0.90, gasCostUsd: 0.05 });

    // Burst 2: 15 seconds later (best net = 0.85 - 0.05 = 0.80)
    store.addOpportunity({ ...opportunity, id: 'b2-1', createdAt: t0 + 15_000, expectedProfitUsd: 0.85, gasCostUsd: 0.05 });

    // 1 Practice OK win ($1.32 gross, $0.05 est gas => $1.27 net) + 1 reverted ($0)
    store.recordTrade({
      id: 't-sim-1',
      opportunityId: 'b1-2',
      createdAt: t0 + 1_000,
      pair: 'WETH↔LINK↔USDC',
      provider: 'balancer',
      loanAmountUsd: 375,
      profitUsd: 1.32,
      gasCostUsd: 0.05,
      status: 'simulated',
    });
    store.recordTrade({
      id: 't-rev-1',
      opportunityId: 'b2-1',
      createdAt: t0 + 16_000,
      pair: 'WETH/USDC',
      provider: 'balancer',
      loanAmountUsd: 500,
      profitUsd: 0,
      gasCostUsd: 0,
      status: 'reverted',
    });

    const snap = store.snapshot({
      online: true,
      mode: 'paper',
      dryRun: true,
      chainId: 8453,
      chainName: 'Base',
      startedAt: t0,
      uptimeSec: 120,
      poolCount: 10,
      scans: 5,
      opportunities: 4,
      trades: 2,
      paused: false,
      version: 'test',
    });

    expect(snap.stats.simulated).toBe(1);
    expect(snap.stats.reverted).toBe(1);
    expect(snap.stats.netProfitUsd).toBeCloseTo(1.27, 6);
    expect(snap.stats.winRate).toBeCloseTo(0.5, 6);
    expect(snap.stats.detectedBursts).toBe(2);
    expect(snap.stats.detectedPotentialUsd).toBeCloseTo(2.07, 6);
    expect(snap.pnlSeries).toHaveLength(3); // anchor + 2 trades
    expect(snap.pnlSeries[1]!.pnl).toBeCloseTo(1.27, 6);
    expect(snap.pnlSeries[2]!.pnl).toBeCloseTo(1.27, 6);
    expect(snap.potentialPnlSeries).toHaveLength(3); // anchor + 2 bursts
    expect(snap.potentialPnlSeries![2]!.pnl).toBeCloseTo(2.07, 6);
  });

  it('excludes simulated trades from live mode net profit', () => {
    const dir = makeDir();
    const store = new Store('live', dir);
    const now = Date.now();
    store.recordTrade({
      id: 't-sim',
      opportunityId: 'o1',
      createdAt: now,
      pair: 'WETH/USDC',
      provider: 'balancer',
      loanAmountUsd: 500,
      profitUsd: 5,
      gasCostUsd: 0.05,
      status: 'simulated',
    });

    const snap = store.snapshot({
      online: true,
      mode: 'live',
      dryRun: false,
      chainId: 8453,
      chainName: 'Base',
      startedAt: now,
      uptimeSec: 10,
      poolCount: 10,
      scans: 1,
      opportunities: 0,
      trades: 1,
      paused: false,
      version: 'test',
    });

    expect(snap.stats.netProfitUsd).toBe(0);
    expect(snap.pnlSeries).toHaveLength(0);
  });
});
