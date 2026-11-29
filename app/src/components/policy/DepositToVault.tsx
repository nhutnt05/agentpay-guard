"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, createTransferCheckedInstruction } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { IconCoins, IconVault } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { parseDecimalAmount } from "@/lib/solana/amounts";
import { useSendTransaction } from "@/lib/wallet/useSendTransaction";
import { TxFeedback } from "./shared";
import { TestTokenFaucet } from "./TestTokenFaucet";

function short(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

interface DepositToVaultProps {
  mint: string;
  vault: string;
  decimals: number;
  disabled?: boolean;
  onSuccess?: () => void;
}

function parseAmount(value: string, decimals: number): bigint | null {
  if (!value.trim()) return null;
  try {
    const v = parseDecimalAmount(value.trim(), decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

export function DepositToVault({ mint, vault, decimals, disabled, onSuccess }: DepositToVaultProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const depositTx = useSendTransaction();
  const [depositAmount, setDepositAmount] = useState("");
  const [userBalance, setUserBalance] = useState<bigint | null>(null);
  const [loadingBalance, setLoadingBalance] = useState(false);

  // Get user's token balance
  const checkBalance = async () => {
    if (!publicKey) return;
    setLoadingBalance(true);
    try {
      const mintPubkey = new PublicKey(mint);
      const userAta = getAssociatedTokenAddressSync(mintPubkey, publicKey, false, TOKEN_PROGRAM_ID);
      
      // Check if ATA exists first
      const accountInfo = await connection.getAccountInfo(userAta);
      if (!accountInfo) {
        // ATA doesn't exist - balance is 0
        setUserBalance(0n);
      } else {
        const balance = await connection.getTokenAccountBalance(userAta);
        setUserBalance(BigInt(balance.value.amount));
      }
    } catch (err) {
      console.error("Failed to get balance:", err);
      // Set to 0 on error (most likely account doesn't exist)
      setUserBalance(0n);
    } finally {
      setLoadingBalance(false);
    }
  };

  // Load the balance as soon as a wallet is connected (and when it changes).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (publicKey) void checkBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicKey, mint]);

  // Validate deposit amount
  const depositUnits = parseAmount(depositAmount, decimals);
  const hasNoTokens = userBalance !== null && userBalance === 0n;
  const depositError =
    depositAmount.trim() === ""
      ? null
      : !depositUnits
        ? "Enter an amount greater than 0."
        : hasNoTokens
          ? "You don't have any tokens of this mint. Get some tokens first."
          : userBalance !== null && depositUnits > userBalance
            ? "Insufficient balance."
            : null;

  async function handleDeposit(e: React.FormEvent) {
    e.preventDefault();
    if (!publicKey || !depositUnits || depositError || disabled) return;

    depositTx.reset();
    try {
      const mintPubkey = new PublicKey(mint);
      const vaultPubkey = new PublicKey(vault);
      
      // Get user's token account
      const userAta = getAssociatedTokenAddressSync(mintPubkey, publicKey, false, TOKEN_PROGRAM_ID);

      // Create transfer instruction
      const transferIx = createTransferCheckedInstruction(
        userAta,           // source
        mintPubkey,        // mint
        vaultPubkey,       // destination (vault is an ATA owned by policy PDA)
        publicKey,         // owner
        depositUnits,      // amount
        decimals,          // decimals
        [],                // multi-signers
        TOKEN_PROGRAM_ID   // program id
      );

      const transaction = new Transaction().add(transferIx);
      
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

      depositTx.setSuccess(signature);
      setDepositAmount("");
      setUserBalance(null); // Reset balance to trigger reload
      
      // Trigger parent reload
      if (onSuccess) {
        setTimeout(onSuccess, 1500); // Delay to allow chain to update
      }
    } catch (err) {
      console.error("Deposit failed:", err);
      depositTx.setError(err instanceof Error ? err.message : "Failed to deposit tokens");
    }
  }

  const formatBalance = (balance: bigint | null) => {
    if (balance === null) return "—";
    const num = Number(balance) / Math.pow(10, decimals);
    return num.toLocaleString(undefined, { maximumFractionDigits: decimals });
  };

  return (
    <Card>
      <CardHeader
        icon={<IconCoins size={18} />}
        title="Deposit to vault"
        description="Transfer tokens from your wallet to fund the vault. This is a standard SPL token transfer."
      />
      <form onSubmit={handleDeposit} noValidate className="space-y-4">
        <div className="rounded-xl border border-line bg-canvas/40 p-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-subtle">Token mint</span>
            <code className="font-mono text-fg">{short(mint)}</code>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-canvas/40 p-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-muted">Your balance</span>
            {publicKey ? (
              loadingBalance ? (
                <span className="text-subtle">Loading...</span>
              ) : userBalance === null ? (
                <button
                  type="button"
                  onClick={checkBalance}
                  className="text-xs text-brand hover:text-brand-strong"
                >
                  Check balance
                </button>
              ) : (
                <span className={`font-mono ${userBalance === 0n ? 'text-warning' : 'text-fg'}`}>
                  {formatBalance(userBalance)} tokens
                </span>
              )
            ) : (
              <span className="text-subtle">Connect wallet</span>
            )}
          </div>
          {userBalance === 0n && (
            <p className="mt-2 text-xs font-medium text-warning">You don&apos;t have any tokens of this mint yet — get some below.</p>
          )}
        </div>

        {publicKey && <TestTokenFaucet mint={mint} onFunded={() => void checkBalance()} />}

        <Input
          label="Amount to deposit"
          inputMode="decimal"
          placeholder="0.00"
          value={depositAmount}
          onChange={(e) => setDepositAmount(e.target.value)}
          disabled={!publicKey || disabled || depositTx.loading}
          error={depositError}
          hint="Tokens will be transferred directly to the vault address"
          suffix="tokens"
          labelAction={
            publicKey && userBalance && userBalance > 0n ? (
              <button
                type="button"
                className="text-xs font-medium text-brand hover:text-brand-strong"
                onClick={() => setDepositAmount(formatBalance(userBalance).replace(/,/g, ""))}
              >
                Max
              </button>
            ) : undefined
          }
        />

        <Button
          type="submit"
          className="w-full"
          loading={depositTx.loading}
          disabled={!publicKey || disabled || !depositUnits || Boolean(depositError)}
          icon={<IconVault size={16} />}
        >
          Deposit to vault
        </Button>

        <TxFeedback
          error={depositTx.error}
          signature={depositTx.signature}
          successTitle="Deposit confirmed"
          onDismiss={depositTx.reset}
        />
      </form>
    </Card>
  );
}
