'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useChainId } from 'wagmi';
import { base } from 'wagmi/chains';

export function WalletBar() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const wrongNetwork = isConnected && chainId !== base.id;

  return (
    <div
      className="wallet-bar"
      title="View-only wallet connection — the dashboard never signs transactions or moves funds"
    >
      {wrongNetwork ? <span className="pill mode-live">Switch to Base</span> : null}
      <ConnectButton
        label="Connect Wallet (View Only)"
        showBalance={false}
        chainStatus="icon"
        accountStatus={{ smallScreen: 'avatar', largeScreen: 'address' }}
      />
    </div>
  );
}
