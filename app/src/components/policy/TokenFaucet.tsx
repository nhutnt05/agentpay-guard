"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, createAssociatedTokenAccountInstruction, createMintToInstruction } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { IconCoins } from "@/components/ui/icons";
import { formatBaseUnits } from "@/lib/solana/amounts";

interface TokenFaucetProps {
  mint: string;
  decimals: number;
  faucetAmount?: string; // In base units, e.g., "1000000000" for 1000 tokens (6 decimals)
  disabled?: boolean;
  onSuccess?: () => void;
}

export function TokenFaucet({ mint, decimals, faucetAmount = "1000000000", disabled, onSuccess }: TokenFaucetProps) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const amount = BigInt(faucetAmount);
  const displayAmount = formatBaseUnits(amount, decimals);

  async function handleAirdrop() {
    if (!publicKey || disabled) return;

    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const mintPubkey = new PublicKey(mint);
      
      // Check if this is a test mint by trying to get mint info
      const mintInfo = await connection.getAccountInfo(mintPubkey);
      if (!mintInfo) {
        throw new Error("Mint not found");
      }

      // Get or derive user's ATA
      const userAta = getAssociatedTokenAddressSync(mintPubkey, publicKey, false, TOKEN_PROGRAM_ID);
      
      // Check if ATA exists
      const ataInfo = await connection.getAccountInfo(userAta);
      
      const transaction = new Transaction();

      // Create ATA if it doesn't exist
      if (!ataInfo) {
        transaction.add(
          createAssociatedTokenAccountInstruction(
            publicKey,     // payer
            userAta,       // ata
            publicKey,     // owner
            mintPubkey,    // mint
            TOKEN_PROGRAM_ID
          )
        );
      }

      // Note: This will only work if the connected wallet is the mint authority
      // For production, you'd need a backend faucet service
      transaction.add(
        createMintToInstruction(
          mintPubkey,    // mint
          userAta,       // destination
          publicKey,     // authority (must be mint authority)
          amount,        // amount
          [],            // multi-signers
          TOKEN_PROGRAM_ID
        )
      );

      // Get recent blockhash
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      transaction.recentBlockhash = blockhash;
      transaction.feePayer = publicKey;

      setError(
        "⚠️ Faucet requires you to be the mint authority. Use CLI faucet or request tokens from the mint authority."
      );
      setLoading(false);
      
      // For demo purposes, we show the error but in production you'd have a backend faucet
      
    } catch (err) {
      console.error("Faucet failed:", err);
      setError(
        err instanceof Error 
          ? err.message 
          : "Faucet request failed. This feature requires a backend service or you must be the mint authority."
      );
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader
        icon={<IconCoins size={18} />}
        title="Token faucet"
        description={`Get ${displayAmount} test tokens. Only works on devnet with test tokens.`}
      />
      <div className="space-y-4">
        <Alert tone="info" title="Test tokens only">
          This faucet only works for test tokens where you control the mint authority. For mainnet tokens, use a DEX or transfer from another wallet.
        </Alert>

        {error && (
          <Alert tone="warning" title="Faucet not available">
            {error}
            <div className="mt-3 space-y-2 text-xs">
              <p className="font-medium">Alternative ways to get tokens:</p>
              <div className="rounded-lg bg-canvas/40 p-2 font-mono text-[11px]">
                <p className="text-muted"># If you have mint authority (CLI):</p>
                <code className="block">
                  spl-token mint {mint.slice(0, 8)}... {displayAmount} --owner ~/.config/solana/id.json -u devnet
                </code>
              </div>
              <ul className="ml-4 list-disc space-y-1">
                <li>Use scripts/create-test-mint.mjs to create a new test mint</li>
                <li>Request tokens from the policy owner</li>
                <li>Transfer from another wallet with this token</li>
              </ul>
            </div>
          </Alert>
        )}

        {success && (
          <Alert tone="success" title="Tokens received!">
            {success}
          </Alert>
        )}

        <Button
          onClick={handleAirdrop}
          className="w-full"
          loading={loading}
          disabled={!publicKey || disabled || Boolean(error)}
          icon={<IconCoins size={16} />}
          variant="secondary"
        >
          Request {displayAmount} tokens
        </Button>

        <p className="text-xs text-subtle text-center">
          Real faucets require a backend service. Contact the mint authority to get test tokens.
        </p>
      </div>
    </Card>
  );
}
