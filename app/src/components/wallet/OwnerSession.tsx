"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { base58Encode } from "@/lib/encoding/base58";

// Owner session (Sign-In With Solana style, T-M4-16). The connected wallet signs a short
// message (free, no transaction); the server sets an HttpOnly cookie. Spending through the
// shared agent then requires: session wallet == the policy's ON-CHAIN owner.

interface OwnerSessionState {
  /** Wallet of the server session (may differ from the connected wallet). */
  sessionWallet: string | null;
  /** True when the session belongs to the currently connected wallet. */
  signedIn: boolean;
  /** Server requires an owner session for spending (always in public mode). */
  required: boolean;
  /** Server has SESSION_SECRET configured. */
  configured: boolean;
  signing: boolean;
  error: string | null;
  canSign: boolean;
  signIn: () => Promise<boolean>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<OwnerSessionState | null>(null);

async function json(path: string, init?: RequestInit) {
  const res = await fetch(`/api/v1${path}`, { cache: "no-store", ...init });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok && body.ok !== false, data: body.data ?? {}, error: body.error as { code?: string; message?: string } | undefined };
}

export function OwnerSessionProvider({ children }: { children: ReactNode }) {
  const { publicKey, signMessage } = useWallet();
  const [sessionWallet, setSessionWallet] = useState<string | null>(null);
  const [required, setRequired] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await json("/auth/session").catch(() => null);
    if (!r) return;
    setSessionWallet((r.data.wallet as string | null) ?? null);
    setRequired(r.data.ownerSessionRequired !== false);
    setConfigured(r.data.sessionConfigured !== false);
  }, []);

  useEffect(() => {
    // Re-read the server session on mount and whenever the connected wallet changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh, publicKey]);

  const signIn = useCallback(async () => {
    setError(null);
    if (!publicKey) {
      setError("Connect a wallet first.");
      return false;
    }
    if (!signMessage) {
      setError("This wallet cannot sign messages. Use Phantom or Solflare.");
      return false;
    }
    setSigning(true);
    try {
      const wallet = publicKey.toBase58();
      const challenge = await json(`/auth/nonce?wallet=${encodeURIComponent(wallet)}`);
      if (!challenge.ok) throw new Error(challenge.error?.message ?? "could not start sign-in");
      const message = challenge.data.message as string;
      const signature = await signMessage(new TextEncoder().encode(message));
      const verified = await json("/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet, message, signature: base58Encode(signature) }),
      });
      if (!verified.ok) throw new Error(verified.error?.message ?? "sign-in failed");
      setSessionWallet(verified.data.wallet as string);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|declin|denied/i.test(msg) ? "You declined the signature request. Nothing was signed." : msg);
      return false;
    } finally {
      setSigning(false);
    }
  }, [publicKey, signMessage]);

  const signOut = useCallback(async () => {
    await json("/auth/logout", { method: "POST" }).catch(() => null);
    setSessionWallet(null);
  }, []);

  const value = useMemo<OwnerSessionState>(
    () => ({
      sessionWallet,
      signedIn: Boolean(publicKey && sessionWallet === publicKey.toBase58()),
      required,
      configured,
      signing,
      error,
      canSign: Boolean(publicKey && signMessage),
      signIn,
      signOut,
      refresh,
    }),
    [sessionWallet, publicKey, signMessage, required, configured, signing, error, signIn, signOut, refresh],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useOwnerSession(): OwnerSessionState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useOwnerSession must be used inside <OwnerSessionProvider>");
  return ctx;
}
