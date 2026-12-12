import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  webSocket,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import type { BotConfig } from '../config';

export function createPublicClientFor(config: BotConfig) {
  if (config.chainId !== base.id) {
    throw new Error(`This MVP only supports Base (${base.id}); got chain ${config.chainId}`);
  }
  if (!config.rpcUrl) throw new Error('RPC_URL is required for chain access');

  const transport = config.wsUrl
    ? fallback([
        webSocket(config.wsUrl, { retryCount: 4, keepAlive: true }),
        http(config.rpcUrl, { batch: true, retryCount: 4 }),
      ])
    : http(config.rpcUrl, { batch: true, retryCount: 4 });

  return createPublicClient({
    chain: base,
    transport,
    batch: { multicall: true },
  });
}

export type BotPublicClient = ReturnType<typeof createPublicClientFor>;

export interface WalletContext {
  wallet: WalletClient;
  account: ReturnType<typeof privateKeyToAccount>;
}

export function createWalletFor(config: BotConfig): WalletContext | undefined {
  if (!config.privateKey || !config.rpcUrl) return undefined;

  const account = privateKeyToAccount(config.privateKey);
  const wallet = createWalletClient({
    account,
    chain: base,
    transport: http(config.rpcUrl, { retryCount: 4 }),
  });

  return { wallet, account };
}
