import { connection as requestTime } from "next/server";
import { ok } from "@/lib/api/response";
import { getAllowedOwners, ownerSessionRequired } from "@/lib/server/access";
import { readSessionWallet, sessionConfigured } from "@/lib/server/session";

// GET /api/v1/auth/session (T-M4-16): the signed-in wallet (or null) and whether spending /
// agent routes require an owner session on this server (always in public mode).
export async function GET(request: Request) {
  await requestTime();
  return ok({
    wallet: readSessionWallet(request.headers.get("cookie")),
    ownerSessionRequired: ownerSessionRequired(getAllowedOwners(), process.env.REQUIRE_OWNER_SESSION),
    sessionConfigured: sessionConfigured(),
  });
}
