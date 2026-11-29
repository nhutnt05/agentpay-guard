"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { type Connection, PublicKey, Transaction } from "@solana/web3.js";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { IconCheck, IconExternal } from "@/components/ui/icons";
import { explorerAddressUrl } from "@/lib/solana/explorer";

/** The token program that owns the mint (classic SPL Token or Token-2022). */
async function mintTokenProgram(connection: Connection, mint: PublicKey): Promise<PublicKey> {
  const info = await connection.getAccountInfo(mint, "confirmed");
  if (!info) throw new Error("Token mint not found on this cluster");
  return info.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

interface CreateMerchantATAProps {
  merchantAddress: string;
  mint: string;
  onSuccess?: () => void;
}

export function CreateMerchantATA({ merchantAddress, mint, onSuccess }: CreateMerchantATAProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [checking, setChecking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [hasAta, setHasAta] = useState<boolean | null>(null);
  const [ataAddress, setAtaAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function checkATA() {
    setChecking(true);
    setError(null);
    try {
      const mintPubkey = new PublicKey(mint);
      const merchantPubkey = new PublicKey(merchantAddress);
      const tokenProgram = await mintTokenProgram(connection, mintPubkey);
      // allowOwnerOffCurve: a merchant may be a PDA (e.g. a program-owned wallet).
      const ata = getAssociatedTokenAddressSync(mintPubkey, merchantPubkey, true, tokenProgram);

      setAtaAddress(ata.toBase58());
      
      const accountInfo = await connection.getAccountInfo(ata);
      setHasAta(accountInfo !== null);
      
      if (accountInfo) {
        setSuccess("✅ Merchant already has a token account for this mint");
      }
    } catch (err) {
      console.error("Check ATA failed:", err);
      setError(err instanceof Error ? err.message : "Failed to check token account");
      setHasAta(null);
    } finally {
      setChecking(false);
    }
  }

  async function createATA() {
    if (!publicKey) {
      setError("Please connect your wallet");
      return;
    }

    setCreating(true);
    setError(null);
    setSuccess(null);

    try {
      const mintPubkey = new PublicKey(mint);
      const merchantPubkey = new PublicKey(merchantAddress);
      const tokenProgram = await mintTokenProgram(connection, mintPubkey);
      const ata = getAssociatedTokenAddressSync(mintPubkey, merchantPubkey, true, tokenProgram);

      // Idempotent: succeeds even if the account was created meanwhile.
      const createAtaIx = createAssociatedTokenAccountIdempotentInstruction(
        publicKey,      // payer (you pay the rent)
        ata,            // ata address
        merchantPubkey, // owner (merchant)
        mintPubkey,     // mint
        tokenProgram,
      );

      const transaction = new Transaction().add(createAtaIx);
      
      // Get recent blockhash
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      transaction.recentBlockhash = blockhash;
      transaction.feePayer = publicKey;

      // Send transaction
      const signature = await sendTransaction(transaction, connection, {
        skipPreflight: false,
        preflightCommitment: "confirmed",
      });

      // Wait for confirmation
      const confirmation = await connection.confirmTransaction(
        {
          signature,
          blockhash,
          lastValidBlockHeight,
        },
        "confirmed"
      );

      if (confirmation.value.err) {
        throw new Error("Transaction failed");
      }

      setSuccess(`✅ Token account created! Transaction: ${signature.slice(0, 8)}...`);
      setHasAta(true);
      
      if (onSuccess) {
        setTimeout(onSuccess, 1000);
      }
    } catch (err) {
      console.error("Create ATA failed:", err);
      setError(err instanceof Error ? err.message : "Failed to create token account");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-3">
      <Alert tone="info" title="Token account required">
        <p>
          Merchants need an Associated Token Account (ATA) to receive payments. 
          This is a one-time setup that costs ~0.002 SOL (rent-exempt).
        </p>
      </Alert>

      {hasAta === null && (
        <Button
          onClick={checkATA}
          loading={checking}
          variant="secondary"
          size="sm"
          className="w-full"
        >
          Check if merchant has token account
        </Button>
      )}

      {hasAta === false && (
        <div className="space-y-3">
          <Alert tone="warning" title="Token account not found">
            This merchant doesn&apos;t have a token account for this mint yet. 
            You can create it now (you&apos;ll pay ~0.002 SOL rent).
          </Alert>
          
          <Button
            onClick={createATA}
            loading={creating}
            variant="primary"
            size="sm"
            className="w-full"
            icon={<IconCheck size={16} />}
          >
            Create token account for merchant
          </Button>
          
          <p className="text-xs text-subtle text-center">
            Cost: ~0.002 SOL (rent-exempt minimum). The merchant will own the account.
          </p>
        </div>
      )}

      {hasAta === true && ataAddress && (
        <Alert tone="success" title="Token account exists">
          <div className="space-y-2">
            <p>✅ Merchant can receive payments.</p>
            <div className="rounded-lg bg-canvas/40 p-2">
              <p className="text-xs text-subtle mb-1">Token account address:</p>
              <code className="block text-xs font-mono break-all">
                {ataAddress}
              </code>
              <a
                href={explorerAddressUrl(ataAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-brand hover:text-brand-strong mt-2"
              >
                View in Explorer <IconExternal size={12} />
              </a>
            </div>
          </div>
        </Alert>
      )}

      {error && (
        <Alert tone="danger" title="Error">
          {error}
        </Alert>
      )}

      {success && (
        <Alert tone="success" title="Success">
          {success}
        </Alert>
      )}
    </div>
  );
}
