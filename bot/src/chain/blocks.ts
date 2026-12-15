import type { BotWsClient } from './client';

export type BlockSourceMode = 'websocket' | 'poll';

export interface BlockSourceOptions {
  /** Dedicated WebSocket client. When omitted, the source polls. */
  wsClient?: BotWsClient;
  /** Polling cadence used as the fallback and when no WS client is supplied. */
  pollIntervalMs: number;
  /** Treat the subscription as dead after this long without a header. */
  staleAfterMs?: number;
  onBlock: (blockNumber?: bigint, baseFeePerGas?: bigint | null) => void;
  onError?: (error: Error) => void;
  onModeChange?: (mode: BlockSourceMode) => void;
}

const DEFAULT_STALE_MS = 30_000;
const WATCHDOG_INTERVAL_MS = 10_000;

/**
 * Emits block events from `newHeads` over WebSocket, falling back to interval
 * polling when the subscription errors, closes, or goes silent.
 */
export class BlockSource {
  private mode: BlockSourceMode = 'poll';
  private unwatch?: () => void;
  private pollTimer?: NodeJS.Timeout;
  private watchdogTimer?: NodeJS.Timeout;
  private lastBlockAt = 0;
  private lastBlockNumber?: bigint;
  private stopped = false;

  constructor(private readonly options: BlockSourceOptions) {}

  start(): void {
    if (this.stopped) return;
    if (this.options.wsClient) {
      this.subscribe();
    } else {
      this.usePolling();
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    this.unsubscribe();
    this.closeSocket();
  }

  get currentMode(): BlockSourceMode {
    return this.mode;
  }

  private subscribe(): void {
    const client = this.options.wsClient;
    if (!client) return;

    this.mode = 'websocket';
    this.lastBlockAt = Date.now();

    try {
      this.unwatch = client.watchBlocks({
        poll: false,
        onBlock: (block) => this.handleBlock(block.number, block.baseFeePerGas ?? null),
        onError: (error) => this.fallback(error),
      });
    } catch (error) {
      this.fallback(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    this.options.onModeChange?.('websocket');
    this.watchdogTimer = setInterval(() => this.checkStale(), WATCHDOG_INTERVAL_MS);
    this.watchdogTimer.unref?.();
  }

  private handleBlock(blockNumber: bigint | null, baseFeePerGas?: bigint | null): void {
    if (this.stopped) return;
    this.lastBlockAt = Date.now();

    if (blockNumber !== null) {
      if (this.lastBlockNumber !== undefined && blockNumber <= this.lastBlockNumber) return;
      this.lastBlockNumber = blockNumber;
    }

    this.options.onBlock(blockNumber ?? undefined, baseFeePerGas);
  }

  private checkStale(): void {
    const staleAfterMs = this.options.staleAfterMs ?? DEFAULT_STALE_MS;
    if (Date.now() - this.lastBlockAt < staleAfterMs) return;

    this.fallback(new Error(`No block headers for ${staleAfterMs}ms; using polling`));
  }

  private fallback(error: Error): void {
    if (this.stopped || this.mode === 'poll') return;

    this.options.onError?.(error);
    this.clearTimers();
    this.unsubscribe();
    this.usePolling();
  }

  private usePolling(): void {
    if (this.stopped) return;

    this.mode = 'poll';
    this.options.onModeChange?.('poll');
    this.pollTimer = setInterval(
      () => this.options.onBlock(),
      Math.max(1_000, this.options.pollIntervalMs),
    );
    this.pollTimer.unref?.();
  }

  private clearTimers(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = undefined;
  }

  private unsubscribe(): void {
    if (!this.unwatch) return;
    try {
      this.unwatch();
    } catch {
      // The socket may already be closed.
    }
    this.unwatch = undefined;
  }

  private closeSocket(): void {
    const client = this.options.wsClient;
    if (!client) return;

    try {
      void client.transport
        .getRpcClient()
        .then((rpc) => rpc.close())
        .catch(() => {
          // Already closed.
        });
    } catch {
      // Transport does not expose a socket.
    }
  }
}
