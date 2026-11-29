import "server-only";
import { PublicKey } from "@solana/web3.js";

// Who may make this server's agent sign a payment for a policy (docs/06 §1.1, threat T-19).
// Everything is decided from ON-CHAIN data, never from the request body:
//
//  1. policy.agent == this server's agent key   (the owner chose this agent on-chain)
//  2. the caller is the policy's owner           (owner session: wallet-signed sign-in, and
//                                                 session.wallet == on-chain policy.owner)
//  3. optional operator allowlist                (ALLOWED_POLICY_OWNERS; empty = public)
//
// Public mode (no allowlist): any wallet can create a policy and use the agent for ITS OWN
// policy. The owner session is then mandatory — otherwise anyone could make the agent spend
// from someone else's policy (within that policy's on-chain limits, but without consent).
// Allowlist mode (operator-run, trusted owners) keeps the previous behaviour: the session is
// only required when REQUIRE_OWNER_SESSION=true.
// The program re-checks every spending rule on-chain regardless (signer, allowlist, limits,
// pause, replay, merchant != agent).

export class AccessConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessConfigError";
  }
}

/** Parses a comma-separated list of owner public keys. Invalid entries are a config error. */
export function parseAllowedOwners(raw: string | undefined): ReadonlySet<string> {
  const owners = new Set<string>();
  for (const entry of (raw ?? "").split(",")) {
    const value = entry.trim();
    if (!value) continue;
    try {
      owners.add(new PublicKey(value).toBase58());
    } catch {
      throw new AccessConfigError(`ALLOWED_POLICY_OWNERS contains an invalid public key: '${value}'`);
    }
  }
  return owners;
}

export type PolicyAccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: "AGENT_NOT_CONFIGURED" | "AGENT_MISMATCH" | "OWNER_NOT_ALLOWED";
    };

/** Pure decision: can this server's agent sign for the policy at all? (on-chain owner/agent in) */
export function checkPolicyServed(
  policy: { owner: PublicKey; agent: PublicKey },
  serverAgent: PublicKey | null,
  allowedOwners: ReadonlySet<string>,
): PolicyAccessDecision {
  if (!serverAgent) return { allowed: false, reason: "AGENT_NOT_CONFIGURED" };
  if (!policy.agent.equals(serverAgent)) return { allowed: false, reason: "AGENT_MISMATCH" };
  // Empty allowlist = public mode (any owner; the owner session is then mandatory, see
  // ownerSessionRequired). Non-empty = operator allowlist.
  if (allowedOwners.size > 0 && !allowedOwners.has(policy.owner.toBase58())) {
    return { allowed: false, reason: "OWNER_NOT_ALLOWED" };
  }
  return { allowed: true };
}

/**
 * Whether spending/agent routes require a signed-in owner. Always true in public mode
 * (no allowlist); in allowlist mode only when REQUIRE_OWNER_SESSION=true.
 */
export function ownerSessionRequired(allowedOwners: ReadonlySet<string>, requireFlag: string | undefined): boolean {
  return allowedOwners.size === 0 || requireFlag === "true";
}

export interface OwnerSession {
  required: boolean;
  /** Wallet of a valid session cookie, or null. */
  wallet: string | null;
}

export type OwnerCheck =
  | { ok: true }
  | { ok: false; status: 401 | 403; code: "OWNER_SESSION_REQUIRED" | "NOT_POLICY_OWNER"; message: string };

/** Pure decision: is the caller allowed to act for a policy owned by `policyOwner` (on-chain)? */
export function checkOwnerSession(policyOwner: PublicKey, session: OwnerSession | undefined): OwnerCheck {
  if (!session?.required) return { ok: true };
  if (!session.wallet) {
    return { ok: false, status: 401, code: "OWNER_SESSION_REQUIRED", message: "sign in with the policy owner's wallet first" };
  }
  if (session.wallet !== policyOwner.toBase58()) {
    return { ok: false, status: 403, code: "NOT_POLICY_OWNER", message: "the signed-in wallet is not the owner of this policy" };
  }
  return { ok: true };
}

let cachedOwners: ReadonlySet<string> | undefined;

/** `ALLOWED_POLICY_OWNERS` from the environment (parsed once). Empty = public mode. */
export function getAllowedOwners(): ReadonlySet<string> {
  cachedOwners ??= parseAllowedOwners(process.env.ALLOWED_POLICY_OWNERS);
  return cachedOwners;
}

/** "public" when no operator allowlist is configured, else "allowlist". */
export function accessMode(allowedOwners: ReadonlySet<string> = getAllowedOwners()): "public" | "allowlist" {
  return allowedOwners.size === 0 ? "public" : "allowlist";
}
