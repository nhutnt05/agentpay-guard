// API envelope (docs/06 §2): { ok: true, data } | { ok: false, error: { code, message, details? } }.

export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "NOT_A_POLICY"
  | "RATE_LIMITED"
  | "SIGN_IN_FAILED"
  | "X402_DISABLED"
  | "RPC_ERROR"
  | "CONFIG_ERROR"
  | "INTERNAL_ERROR"
  // Devnet test-token faucet (lib/server/faucet.ts)
  | "FAUCET_DISABLED"
  | "OWNER_SESSION_REQUIRED"
  | "NOT_YOUR_WALLET"
  | "FAUCET_RATE_LIMITED"
  | "FAUCET_EMPTY"
  | "FAUCET_TX_FAILED";

export function ok<T>(data: T, init?: ResponseInit): Response {
  return Response.json({ ok: true, data }, init);
}

export function fail(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
  headers?: HeadersInit,
): Response {
  return Response.json(
    { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status, headers },
  );
}
