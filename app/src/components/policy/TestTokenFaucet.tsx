"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from "@solana/spl-token";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { useCallback, useEffect, useState } from "react";
import { Address } from "@/components/ui/Address";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { IconBolt, IconCoins, IconExternal } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { useOwnerSession } from "@/components/wallet/OwnerSession";
import { useSendTransaction } from "@/lib/wallet/useSendTransaction";
import { TxFeedback } from "./shared";

const SOL_FAUCET_URL = "https://faucet.solana.com";

interface FaucetInfo {
  enabled: boolean;
  mint: string | null;
  amount?: number;
  reason?: string;
}

const DISABLED_REASON: Record<string, string> = {
  NOT_CONFIGURED: "The test-token faucet is not configured on this server.",
  MINT_NOT_FOUND: "The configured test mint does not exist on devnet.",
  NOT_MINT_AUTHORITY: "The server's faucet key is not the mint authority of this token.",
};

function SolFaucetLink() {
  return (
    <a href={SOL_FAUCET_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-brand hover:underline">
      faucet.solana.com <IconExternal size={12} />
    </a>
  );
}

/** Wrapped SOL: get devnet SOL (airdrop) and wrap it into wSOL so it can be deposited. */
function WrappedSolFaucet({ onFunded }: { onFunded?: () => void }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const wrapTx = useSendTransaction();
  const [sol, setSol] = useState<number | null>(null);
  const [wrapAmount, setWrapAmount] = useState("0.5");
  const [airdropping, setAirdropping] = useState(false);
  const [airdrop, setAirdrop] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  const refreshSol = useCallback(async () => {
    if (!publicKey) return;
    setSol((await connection.getBalance(publicKey, "confirmed")) / LAMPORTS_PER_SOL);
  }, [connection, publicKey]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshSol();
  }, [refreshSol]);

  async function requestAirdrop() {
    if (!publicKey) return;
    setAirdropping(true);
    setAirdrop(null);
    try {
      const sig = await connection.requestAirdrop(publicKey, LAMPORTS_PER_SOL);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      setAirdrop({ ok: true, text: "1 devnet SOL received.", sig });
      await refreshSol();
    } catch {
      setAirdrop({ ok: false, text: "The public devnet faucet refused the request (it is heavily rate-limited)." });
    } finally {
      setAirdropping(false);
    }
  }

  const lamports = (() => {
    const n = Number(wrapAmount);
    return Number.isFinite(n) && n > 0 ? Math.round(n * LAMPORTS_PER_SOL) : 0;
  })();
  // Keep ~0.01 SOL for fees and the wSOL account rent.
  const wrapError = !wrapAmount.trim() ? null : !lamports ? "Enter an amount greater than 0." : sol !== null && lamports / LAMPORTS_PER_SOL > sol - 0.01 ? "Leave about 0.01 SOL for fees." : null;

  async function wrap(e: React.FormEvent) {
    e.preventDefault();
    if (!publicKey || !lamports || wrapError) return;
    const ata = getAssociatedTokenAddressSync(NATIVE_MINT, publicKey);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(publicKey, ata, publicKey, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: ata, lamports }),
      createSyncNativeInstruction(ata),
    );
    if (await wrapTx.sendTransaction(tx)) {
      await refreshSol();
      onFunded?.();
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        This policy uses <span className="font-medium text-fg">wrapped SOL</span>. Get devnet SOL, then wrap it into wSOL to deposit it.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas/40 px-3 py-2 text-sm">
        <span className="text-muted">Your SOL</span>
        <span className="font-mono tabular-nums text-fg">{sol === null ? "—" : sol.toFixed(4)} SOL</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={requestAirdrop} loading={airdropping} disabled={!publicKey} icon={<IconBolt size={14} />}>
          Airdrop 1 SOL (devnet)
        </Button>
        <span className="text-xs text-subtle">
          or use <SolFaucetLink />
        </span>
      </div>
      {airdrop &&
        (airdrop.ok ? (
          <Alert tone="success" title={airdrop.text}>
            {airdrop.sig && <Address value={airdrop.sig} kind="tx" />}
          </Alert>
        ) : (
          <Alert tone="warning" title="Airdrop failed">
            {airdrop.text} Try again in a minute, or request SOL at <SolFaucetLink /> with your wallet address{" "}
            {publicKey && <Address value={publicKey.toBase58()} />}.
          </Alert>
        ))}
      <form onSubmit={wrap} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="flex-1">
          <Input
            aria-label="SOL to wrap"
            inputMode="decimal"
            value={wrapAmount}
            onChange={(e) => setWrapAmount(e.target.value)}
            error={wrapError}
            suffix="SOL"
            disabled={!publicKey || wrapTx.loading}
          />
        </div>
        <Button type="submit" size="md" loading={wrapTx.loading} disabled={!publicKey || !lamports || Boolean(wrapError)}>
          Wrap to wSOL
        </Button>
      </form>
      <TxFeedback error={wrapTx.error} signature={wrapTx.signature} successTitle="SOL wrapped into wSOL" onDismiss={wrapTx.reset} />
    </div>
  );
}

/** Custom test mint: the server faucet mints test tokens to the signed-in wallet. */
function TestMintFaucet({ mint, onFunded }: { mint: string; onFunded?: () => void }) {
  const { publicKey } = useWallet();
  const session = useOwnerSession();
  const [info, setInfo] = useState<FaucetInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);

  useEffect(() => {
    void fetch("/api/v1/faucet", { cache: "no-store" })
      .then((r) => r.json())
      .then((b) => setInfo((b.data as FaucetInfo) ?? { enabled: false, mint: null, reason: "NOT_CONFIGURED" }))
      .catch(() => setInfo({ enabled: false, mint: null, reason: "NOT_CONFIGURED" }));
  }, []);

  const available = Boolean(info?.enabled && info.mint === mint);

  async function claim() {
    if (!publicKey) return;
    setBusy(true);
    setResult(null);
    try {
      if (!session.signedIn && !(await session.signIn())) {
        setResult({ ok: false, text: session.error ?? "Sign-in is required to use the faucet." });
        return;
      }
      const res = await fetch("/api/v1/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        setResult({ ok: false, text: body.error?.message ?? "Faucet request failed." });
        return;
      }
      setResult({ ok: true, text: `${body.data.amount} test tokens sent to your wallet.`, sig: body.data.signature });
      onFunded?.();
    } finally {
      setBusy(false);
    }
  }

  if (!info) return <p className="text-xs text-subtle">Checking the test-token faucet…</p>;

  return (
    <div className="space-y-3">
      {available ? (
        <>
          <p className="text-xs text-muted">
            This is a devnet test token. Get {info.amount} free tokens (once every 10 minutes per wallet). You sign a free message first; no SOL needed.
          </p>
          <Button type="button" size="sm" onClick={claim} loading={busy} disabled={!publicKey} icon={<IconCoins size={14} />}>
            Get {info.amount} test tokens
          </Button>
        </>
      ) : (
        <p className="text-xs text-muted">
          {info.mint && info.mint !== mint
            ? "The server faucet mints a different token than this policy uses."
            : (DISABLED_REASON[info.reason ?? ""] ?? "The test-token faucet is not available.")}{" "}
          Ask the policy owner or another wallet to transfer tokens of this mint to you.
        </p>
      )}
      {result &&
        (result.ok ? (
          <Alert tone="success" title={result.text}>
            {result.sig && <Address value={result.sig} kind="tx" />}
          </Alert>
        ) : (
          <Alert tone="danger" title="Faucet request failed">
            {result.text}
          </Alert>
        ))}
      <p className="text-xs text-subtle">
        Need devnet SOL for network fees? <SolFaucetLink />
      </p>
    </div>
  );
}

/** "Get test funds" helper for the deposit panel. */
export function TestTokenFaucet({ mint, onFunded }: { mint: string; onFunded?: () => void }) {
  let isNative = false;
  try {
    isNative = new PublicKey(mint).equals(NATIVE_MINT);
  } catch {
    isNative = false;
  }
  return (
    <div className="rounded-xl border border-brand/25 bg-brand/5 p-3">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
        <IconCoins size={16} className="text-brand" /> Get test funds (devnet)
      </div>
      {isNative ? <WrappedSolFaucet onFunded={onFunded} /> : <TestMintFaucet mint={mint} onFunded={onFunded} />}
    </div>
  );
}
