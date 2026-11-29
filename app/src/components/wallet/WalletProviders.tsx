/**
 * Wallet adapter provider for Solana wallets
 * Following architecture: Owner signs with Phantom in browser
 * Uses @solana/wallet-adapter-* for Anchor 1.x compatibility (ADR-019)
 */

'use client';

import { useMemo } from 'react';
import {
  ConnectionProvider,
  WalletProvider,
} from '@solana/wallet-adapter-react';
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';
import { getPublicRpcUrl } from '@/lib/solana/connection';
import { OwnerSessionProvider } from './OwnerSession';

// Import wallet adapter CSS
import '@solana/wallet-adapter-react-ui/styles.css';

export function WalletProviders({ children }: { children: React.ReactNode }) {
  const endpoint = useMemo(() => getPublicRpcUrl(), []);

  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    []
  );

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <OwnerSessionProvider>{children}</OwnerSessionProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
