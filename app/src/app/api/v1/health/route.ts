import { PublicKey } from "@solana/web3.js";
import { connection as requestTime } from "next/server";
import { checkProgramIdConfig } from "@/lib/anchor/constants";
import { ok } from "@/lib/api/response";
import { getAgentKey, getAgentPublicKey } from "@/lib/server/agentKeypair";
import { getFeePayerPublicKey } from "@/lib/server/feePayer";
import { accessMode, getAllowedOwners, ownerSessionRequired } from "@/lib/server/access";
import { rateLimitRead } from "@/lib/server/guards";
import { sessionConfigured } from "@/lib/server/session";
import { getCluster, getServerConnection } from "@/lib/solana/connection";

function publicKeyOrNull(value: string | undefined): string | null {
  if (!value || value.startsWith("<")) return null;
  try {
    return new PublicKey(value).toBase58();
  } catch {
    return null;
  }
}

// GET /api/v1/health (docs/06 §3.1). Always answers, even when the RPC is down, and never
// returns secrets — only which integrations are configured.
export async function GET(request: Request) {
  await requestTime(); // request-time only: never prerender RPC data at build
  const limited = rateLimitRead(request, "health");
  if (limited) return limited;

  const connection = getServerConnection();
  const agent = getAgentPublicKey();
  const feePayer = getFeePayerPublicKey();
  const programId = checkProgramIdConfig();

  let rpcSlot: number | null = null;
  let agentSolBalanceLamports: string | null = null;
  let feePayerSolBalanceLamports: string | null = null;
  let rpcError: string | null = null;
  try {
    const [slot, balance, feeBalance] = await Promise.all([
      connection.getSlot("confirmed"),
      agent ? connection.getBalance(agent, "confirmed") : Promise.resolve(null),
      feePayer ? connection.getBalance(feePayer, "confirmed") : Promise.resolve(null),
    ]);
    rpcSlot = slot;
    agentSolBalanceLamports = balance === null ? null : String(balance);
    feePayerSolBalanceLamports = feeBalance === null ? null : String(feeBalance);
  } catch {
    rpcError = "RPC request failed";
  }

  return ok({
    cluster: getCluster(),
    programId: programId.idlProgramId,
    programIdConfigOk: programId.ok,
    agentPubkey: agent?.toBase58() ?? null,
    // F-04: "local" (env key) or "aws-kms"; null when not configured.
    agentSigner: agent ? ("kind" in getAgentKey() ? (getAgentKey() as { kind: string }).kind : "local") : null,
    agentSolBalanceLamports,
    // Optional separate fee payer (T-M4-19); null = the agent pays its own fees.
    feePayerPubkey: feePayer?.toBase58() ?? null,
    feePayerSolBalanceLamports,
    rpcSlot,
    rpcError,
    llmConfigured: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
    firecrawlConfigured: Boolean(process.env.FIRECRAWL_API_KEY),
    allowedOwnersConfigured: Boolean(process.env.ALLOWED_POLICY_OWNERS?.trim()),
    // "public": any wallet may use the agent for its OWN policy (owner sign-in required).
    // "allowlist": only owners in ALLOWED_POLICY_OWNERS (operator-run deployment).
    ...(() => {
      try {
        const owners = getAllowedOwners();
        return { accessMode: accessMode(owners), ownerSessionRequired: ownerSessionRequired(owners, process.env.REQUIRE_OWNER_SESSION) };
      } catch {
        return { accessMode: "invalid-config" as const, ownerSessionRequired: true };
      }
    })(),
    sessionConfigured: sessionConfigured(),
    // Public demo configuration (public keys only) for the Security Demo page.
    demo:
      process.env.DEMO_MODE === "true"
        ? {
            enabled: true,
            merchantWallet: publicKeyOrNull(process.env.DEMO_MERCHANT_WALLET),
            attackerWallet: publicKeyOrNull(process.env.DEMO_ATTACKER_WALLET),
          }
        : { enabled: false, merchantWallet: null, attackerWallet: null },
    version: "0.1.0",
  });
}
