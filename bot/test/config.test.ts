import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { loadEnvFiles } from '../src/env';

const original = { ...process.env };

beforeEach(() => {
  process.env = { ...original };
  process.env.BOT_MODE = 'paper';
  process.env.RPC_URL = 'http://127.0.0.1:8545';
});

afterEach(() => {
  process.env = { ...original };
});

describe('loadConfig mode', () => {
  it('defaults to live mode', () => {
    delete process.env.BOT_MODE;
    process.env.CONFIRM_LIVE = 'YES';
    process.env.EXECUTOR_ADDRESS = '0x0000000000000000000000000000000000000001';
    process.env.BOT_PRIVATE_KEY = `0x${'11'.repeat(32)}`;
    expect(loadConfig().mode).toBe('live');
    expect(loadConfig().dryRun).toBe(false);
  });

  it('rejects the removed demo mode', () => {
    process.env.BOT_MODE = 'demo';
    expect(() => loadConfig()).toThrow(/demo mode has been removed/i);
  });

  it('refuses live mode without the explicit confirmation', () => {
    process.env.BOT_MODE = 'live';
    delete process.env.CONFIRM_LIVE;
    expect(() => loadConfig()).toThrow(/CONFIRM_LIVE/);
  });

  it('requires RPC_URL in every mode', () => {
    delete process.env.RPC_URL;
    expect(() => loadConfig()).toThrow(/RPC_URL/);
  });
});

describe('loadConfig pairs', () => {
  it('defaults to WETH/USDC', () => {
    delete process.env.PAIRS;
    expect(loadConfig().pairs.map((pair) => pair.id)).toEqual(['weth-usdc']);
  });

  it('selects configured pairs in order without duplicates', () => {
    process.env.PAIRS = ' cbbtc-usdc, weth-usdc, cbbtc-usdc ';
    expect(loadConfig().pairs.map((pair) => pair.id)).toEqual([
      'cbbtc-usdc',
      'weth-usdc',
    ]);
  });

  it('rejects unknown pair ids', () => {
    process.env.PAIRS = 'doge-usdc';
    expect(() => loadConfig()).toThrow(/unknown pair/i);
  });

  it('accepts high-volatility WETH-borrowed Base pairs', () => {
    process.env.PAIRS =
      'weth-virtual,weth-brett,weth-degen,weth-toshi,weth-aero,weth-well,weth-morpho,weth-link';
    const pairs = loadConfig().pairs;
    expect(pairs).toHaveLength(8);
    expect(pairs.every((pair) => pair.base === 'WETH')).toBe(true);
  });
});

describe('loadConfig storage', () => {
  it('defaults to JSON storage and no Redis', () => {
    delete process.env.DATABASE_URL;
    delete process.env.REDIS_URL;
    const config = loadConfig();
    expect(config.databaseUrl).toBeUndefined();
    expect(config.redisUrl).toBeUndefined();
  });

  it('reads Postgres and Redis connection strings', () => {
    process.env.DATABASE_URL = ' postgres://fla:fla@127.0.0.1:5432/fla ';
    process.env.REDIS_URL = ' redis://127.0.0.1:6379 ';
    const config = loadConfig();
    expect(config.databaseUrl).toBe('postgres://fla:fla@127.0.0.1:5432/fla');
    expect(config.redisUrl).toBe('redis://127.0.0.1:6379');
  });
});

describe('loadConfig flash-loan provider', () => {
  it('accepts all supported providers', () => {
    for (const provider of ['aave', 'morpho', 'balancer']) {
      process.env.PREFERRED_PROVIDER = provider;
      expect(loadConfig().strategy.preferredProvider).toBe(provider);
    }
  });

  it('rejects unknown providers', () => {
    process.env.PREFERRED_PROVIDER = 'dodo';
    expect(() => loadConfig()).toThrow(/PREFERRED_PROVIDER/);
  });

  it('parses RPC throttle and local-only quote flags', () => {
    delete process.env.SCAN_MIN_INTERVAL_MS;
    delete process.env.LOCAL_QUOTES_ONLY;
    expect(loadConfig().strategy.minScanIntervalMs).toBe(0);
    expect(loadConfig().strategy.localQuotesOnly).toBe(false);

    process.env.SCAN_MIN_INTERVAL_MS = '6000';
    process.env.LOCAL_QUOTES_ONLY = 'true';
    expect(loadConfig().strategy.minScanIntervalMs).toBe(6_000);
    expect(loadConfig().strategy.localQuotesOnly).toBe(true);
  });
});

describe('loadEnvFiles', () => {
  it('falls back to the monorepo root .env when run from a workspace directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fla-env-'));
    try {
      const workspace = path.join(root, 'bot');
      fs.mkdirSync(workspace);
      fs.writeFileSync(
        path.join(root, '.env'),
        'BOT_MODE=paper\nRPC_URL=https://rpc.example.invalid\n',
        'utf8',
      );
      delete process.env.BOT_MODE;
      delete process.env.RPC_URL;

      loadEnvFiles(workspace);

      expect(process.env.BOT_MODE).toBe('paper');
      expect(process.env.RPC_URL).toBe('https://rpc.example.invalid');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
