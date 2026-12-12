'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useChainId } from 'wagmi';
import { base } from 'wagmi/chains';

export function WalletBar() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const wrongNetwork = isConnected && chainId !== base.id;

  return (
    <div className="wallet-bar">
      {wrongNetwork ? <span className="pill mode-live">Wrong network</span> : null}
      <ConnectButton
        showBalance={false}
        chainStatus="icon"
        accountStatus={{ smallScreen: 'avatar', largeScreen: 'address' }}
      />
    </div>
  );
}
