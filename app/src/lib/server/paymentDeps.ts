import "server-only";
import { PublicKey } from "@solana/web3.js";
import { getReadonlyProgram } from "@/lib/anchor/program";
import { getServerConnection } from "@/lib/solana/connection";
import { getAllowedOwners } from "./access";
import { getAgentKey } from "./agentKeypair";
import { getFeePayerKeypair } from "./feePayer";
import { createRateLimiter } from "./rateLimit";
import type { PaymentDeps } from "./payments";
import { ownerSessionFor } from "./session";

// T-19: per-owner cap on signing requests (prepare + submit ≈ 2 per payment): burst 20, then
// 1 every 3 s. Per serverless instance (best effort); the on-chain limits are the real bound.
const ownerLimiter = createRateLimiter({ capacity: 20, refillPerSecond: 1 / 3 });

/** Production dependencies for the payment service, from server-only configuration. */
export function getPaymentDeps(request?: Request): PaymentDeps {
  const connection = getServerConnection();
  let agent: PaymentDeps["agent"] = null;
  try {
    agent = getAgentKey();
  } catch {
    agent = null; // reported as CONFIG_ERROR / POLICY_NOT_SERVED by the service
  }
  return {
    rpc: connection,
    // The program client only builds instructions; signing is done explicitly with `agent`.
    program: getReadonlyProgram(connection, agent?.publicKey ?? PublicKey.default),
    agent,
    // Invalid FEE_PAYER_SECRET_KEY throws here → the route answers 500 CONFIG_ERROR.
    feePayer: getFeePayerKeypair(),
    allowedOwners: getAllowedOwners(),
    demoMode: process.env.DEMO_MODE === "true",
    ownerSession: ownerSessionFor(request),
    ownerLimiter,
  };
}
