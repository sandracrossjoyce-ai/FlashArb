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
});
