import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlockSource } from '../src/chain/blocks';
import type { BotWsClient } from '../src/chain/client';

afterEach(() => {
  vi.useRealTimers();
});

describe('BlockSource', () => {
  it('polls at the configured interval when no WebSocket client is configured', () => {
    vi.useFakeTimers();
    const blocks: Array<bigint | undefined> = [];
    const modes: string[] = [];

    const source = new BlockSource({
      pollIntervalMs: 1_000,
      onBlock: (blockNumber) => blocks.push(blockNumber),
      onModeChange: (mode) => modes.push(mode),
    });

    source.start();
    vi.advanceTimersByTime(3_000);
    expect(blocks).toHaveLength(3);
    expect(modes).toEqual(['poll']);

    source.stop();
    vi.advanceTimersByTime(3_000);
    expect(blocks).toHaveLength(3);
  });

  it('emits subscription blocks once and falls back to polling on error', () => {
    vi.useFakeTimers();

    let emitBlock: ((block: { number: bigint }) => void) | undefined;
    let emitError: ((error: Error) => void) | undefined;
    const unwatch = vi.fn();

    const wsClient = {
      watchBlocks: (params: {
        onBlock: (block: { number: bigint }) => void;
        onError: (error: Error) => void;
      }) => {
        emitBlock = params.onBlock;
        emitError = params.onError;
        return unwatch;
      },
    } as unknown as BotWsClient;

    const blocks: Array<bigint | undefined> = [];
    const modes: string[] = [];
    const errors: string[] = [];

    const source = new BlockSource({
      wsClient,
      pollIntervalMs: 1_000,
      onBlock: (blockNumber) => blocks.push(blockNumber),
      onError: (error) => errors.push(error.message),
      onModeChange: (mode) => modes.push(mode),
    });

    source.start();
    expect(modes).toEqual(['websocket']);

    emitBlock!({ number: 100n });
    emitBlock!({ number: 100n });
    emitBlock!({ number: 101n });
    expect(blocks).toEqual([100n, 101n]);

    emitError!(new Error('socket closed'));
    expect(unwatch).toHaveBeenCalledOnce();
    expect(modes).toEqual(['websocket', 'poll']);
    expect(errors).toEqual(['socket closed']);

    vi.advanceTimersByTime(2_000);
    expect(blocks).toEqual([100n, 101n, undefined, undefined]);

    source.stop();
    vi.advanceTimersByTime(2_000);
    expect(blocks).toHaveLength(4);
  });

  it('automatically reconnects WebSocket after backoff when fallback occurs', () => {
    vi.useFakeTimers();

    let emitBlock: ((block: { number: bigint }) => void) | undefined;
    let emitError: ((error: Error) => void) | undefined;
    let watchCalls = 0;

    const wsClient = {
      watchBlocks: (params: {
        onBlock: (block: { number: bigint }) => void;
        onError: (error: Error) => void;
      }) => {
        watchCalls++;
        emitBlock = params.onBlock;
        emitError = params.onError;
        return vi.fn();
      },
    } as unknown as BotWsClient;

    const modes: string[] = [];
    const blocks: Array<bigint | undefined> = [];

    const source = new BlockSource({
      wsClient,
      pollIntervalMs: 2_000,
      reconnectDelayMs: 5_000,
      onBlock: (blockNumber) => blocks.push(blockNumber),
      onModeChange: (mode) => modes.push(mode),
    });

    source.start();
    expect(modes).toEqual(['websocket']);

    emitError!(new Error('transient disconnect'));
    expect(modes).toEqual(['websocket', 'poll']);

    // Polling runs while disconnected, then WS automatically reconnects at 5s.
    vi.advanceTimersByTime(5_000);
    expect(watchCalls).toBe(2);
    expect(modes).toEqual(['websocket', 'poll', 'websocket']);

    emitBlock!({ number: 200n });
    expect(blocks).toContain(200n);

    source.stop();
  });
});
