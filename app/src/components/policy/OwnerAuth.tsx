"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { Address } from "@/components/ui/Address";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { IconShield } from "@/components/ui/icons";
import { useOwnerSession } from "@/components/wallet/OwnerSession";
import { WalletButton } from "@/components/wallet/WalletButton";
import type { AnyData } from "@/lib/client/api";
import { reasonLabel } from "@/lib/demo/labels";

export type OwnerAuthState =
  | "NOT_SERVED" // this server's agent cannot sign for the policy (other agent / allowlist mode)
  | "SERVER_MISCONFIGURED" // owner sign-in required but SESSION_SECRET missing
  | "NOT_CONNECTED"
  | "NOT_OWNER" // connected wallet is not the policy's on-chain owner
  | "NEEDS_SIGN_IN"
  | "AUTHORIZED";

/** Whether the connected user may make this server's agent pay for `policy` (mirrors the server rules). */
export function useOwnerAuth(policy: AnyData | null): { state: OwnerAuthState | null; authorized: boolean } {
  const { publicKey } = useWallet();
  const session = useOwnerSession();
  if (!policy) return { state: null, authorized: false };
  const required: boolean = policy.access?.ownerSessionRequired ?? session.required;
  let state: OwnerAuthState;
  if (policy.servedByThisAgent === false) state = "NOT_SERVED";
  else if (required && !session.configured) state = "SERVER_MISCONFIGURED";
  else if (!required) state = "AUTHORIZED"; // allowlist mode without sign-in: the operator vouches for owners
  else if (!publicKey) state = "NOT_CONNECTED";
  else if (publicKey.toBase58() !== policy.owner) state = "NOT_OWNER";
  else if (!session.signedIn) state = "NEEDS_SIGN_IN";
  else state = "AUTHORIZED";
  return { state, authorized: state === "AUTHORIZED" };
}

/** Explains who may use the agent for this policy and offers the next step (connect / sign in). */
export function OwnerAuthPanel({ policy, purpose = "let the agent pay from this policy" }: { policy: AnyData | null; purpose?: string }) {
  const { publicKey } = useWallet();
  const session = useOwnerSession();
  const { state } = useOwnerAuth(policy);
  if (!policy || !state) return null;

  switch (state) {
    case "NOT_SERVED":
      return (
        <Alert tone="info" title="This server's agent cannot pay for this policy">
          {reasonLabel(policy.accessReason) ?? policy.accessReason}.{" "}
          {policy.accessReason === "AGENT_MISMATCH" && "The owner can set this server's agent with “Replace agent” on the policy page."}
        </Alert>
      );
    case "SERVER_MISCONFIGURED":
      return (
        <Alert tone="danger" title="Owner sign-in is not configured on this server">
          The server has no session signing key configured, so it refuses every agent payment (fail-closed). The operator must configure owner sign-in.
        </Alert>
      );
    case "NOT_CONNECTED":
      return (
        <Alert tone="info" title="Connect the owner's wallet" action={<WalletButton />}>
          Only the policy&apos;s on-chain owner can {purpose}. Owner: <Address value={policy.owner} />
        </Alert>
      );
    case "NOT_OWNER":
      return (
        <Alert tone="warning" title="Connected wallet is not the owner">
          <span className="flex flex-wrap items-center gap-1.5">
            Connected <Address value={publicKey!.toBase58()} /> · owner <Address value={policy.owner} />
          </span>
          <span className="mt-1 block">
            Only the owner can {purpose}. Switch wallets, or create your own policy — anyone can.
          </span>
        </Alert>
      );
    case "NEEDS_SIGN_IN":
      return (
        <Alert
          tone="info"
          title="Verify you own this policy"
          action={
            <Button size="sm" onClick={() => void session.signIn()} loading={session.signing} disabled={!session.canSign} icon={<IconShield size={15} />}>
              Sign in with wallet
            </Button>
          }
        >
          Sign a short message (free, no transaction, moves no funds). The server then lets the agent act only for policies this wallet owns.
          {session.error && <span className="mt-1 block text-danger">{session.error}</span>}
        </Alert>
      );
    case "AUTHORIZED":
      return (
        <Alert tone="success" title="Authorized as the policy owner">
          The agent may pay from this policy — and only within its on-chain rules (allowlist, limits, pause, one execution per request).
        </Alert>
      );
  }
}
