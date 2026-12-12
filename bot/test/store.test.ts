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
  it('scopes history by bot mode so demo data cannot leak into paper', () => {
    const dir = makeDir();

    const demo = new Store('demo', dir);
    demo.addOpportunity(opportunity);
    demo.flush();
    expect(fs.existsSync(path.join(dir, 'store-demo.json'))).toBe(true);

    const paper = new Store('paper', dir);
    expect(paper.opportunityCount).toBe(0);

    const demoReloaded = new Store('demo', dir);
    expect(demoReloaded.opportunityCount).toBe(1);
  });

  it('loads trades and totals from its own mode file', () => {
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
    store.flush();

    const reloaded = new Store('live', dir);
    expect(reloaded.tradeCount).toBe(1);
  });
});
