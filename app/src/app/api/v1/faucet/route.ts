import { connection as requestTime } from "next/server";
import { z } from "zod";
import { fail, ok } from "@/lib/api/response";
import { faucetConfigFromEnv, FaucetError, faucetStatus, requestTestTokens } from "@/lib/server/faucet";
import { clientIp, rateLimitRead } from "@/lib/server/guards";
import { createRateLimiter } from "@/lib/server/rateLimit";
import { readSessionWallet, SessionConfigError } from "@/lib/server/session";
import { getServerConnection } from "@/lib/solana/connection";
import { PubkeySchema } from "@/lib/validation/common";

// GET  /api/v1/faucet  → whether the devnet test-token faucet is available, for which mint/amount.
// POST /api/v1/faucet  { wallet } → mints FAUCET_AMOUNT test tokens to the SIGNED-IN wallet.
// One request per wallet per 10 minutes, 5 per IP per 10 minutes (per serverless instance).

const walletLimiter = createRateLimiter({ capacity: 1, refillPerSecond: 1 / 600 });
const ipLimiter = createRateLimiter({ capacity: 5, refillPerSecond: 5 / 600 });
const BodySchema = z.object({ wallet: PubkeySchema }).strict();

export async function GET(request: Request) {
  await requestTime();
  const limited = rateLimitRead(request, "faucet");
  if (limited) return limited;
  try {
    return ok(await faucetStatus({ rpc: getServerConnection(), config: faucetConfigFromEnv() }));
  } catch {
    return fail(502, "RPC_ERROR", "could not read the faucet mint");
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "VALIDATION_ERROR", "body must be JSON");
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return fail(400, "VALIDATION_ERROR", "invalid request body", parsed.error.issues);
  try {
    const result = await requestTestTokens(
      {
        rpc: getServerConnection(),
        config: faucetConfigFromEnv(),
        sessionWallet: readSessionWallet(request.headers.get("cookie")),
        walletLimiter,
        ipLimiter,
        ip: clientIp(request),
      },
      parsed.data.wallet,
    );
    return ok(result);
  } catch (e) {
    if (e instanceof FaucetError) return fail(e.httpStatus, e.code, e.message, e.details);
    if (e instanceof SessionConfigError) return fail(500, "CONFIG_ERROR", "owner sign-in is not configured on this server");
    return fail(502, "RPC_ERROR", "faucet request failed");
  }
}
