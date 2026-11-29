import "server-only";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToCheckedInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  unpackMint,
} from "@solana/spl-token";
import { type Connection, type Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { parseSecretKey } from "./agentKeypair";
import type { ApiErrorCode } from "@/lib/api/response";
import type { RateLimiter } from "./rateLimit";

// Devnet test-token faucet. Mints a fixed amount of the app's TEST mint (NEXT_PUBLIC_DEMO_MINT)
// to the signed-in wallet so users can fund their policy vaults. Safety:
//  - off unless FAUCET_SECRET_KEY is set AND is the mint authority of the configured mint;
//  - never for wrapped SOL (that is real SOL; the UI offers airdrop + wrap instead);
//  - only for the caller's own wallet (owner session wallet == destination);
//  - per-wallet and per-IP rate limits; fixed amount (FAUCET_AMOUNT, whole tokens).
// The faucet key pays the network fee and, the first time, the user's token-account rent.

export class FaucetError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "FaucetError";
  }
}

export interface FaucetConfig {
  key: Keypair | null;
  mint: PublicKey | null;
  /** Whole tokens per request. */
  amount: number;
}

export interface FaucetDeps {
  rpc: Pick<Connection, "getAccountInfo" | "getLatestBlockhash" | "sendRawTransaction" | "confirmTransaction">;
  config: FaucetConfig;
  /** Wallet of the caller's owner session (null = not signed in). */
  sessionWallet: string | null;
  walletLimiter?: RateLimiter;
  ipLimiter?: RateLimiter;
  ip?: string;
}

export const DEFAULT_FAUCET_AMOUNT = 100;
const MAX_FAUCET_AMOUNT = 10_000;

/** Reads FAUCET_SECRET_KEY / NEXT_PUBLIC_DEMO_MINT / FAUCET_AMOUNT. Invalid key → disabled. */
export function faucetConfigFromEnv(env: Record<string, string | undefined> = process.env): FaucetConfig {
  let key: Keypair | null = null;
  if (env.FAUCET_SECRET_KEY?.trim()) {
    try {
      key = parseSecretKey(env.FAUCET_SECRET_KEY, "FAUCET_SECRET_KEY");
    } catch {
      key = null;
    }
  }
  let mint: PublicKey | null = null;
  try {
    mint = env.NEXT_PUBLIC_DEMO_MINT?.trim() ? new PublicKey(env.NEXT_PUBLIC_DEMO_MINT.trim()) : null;
  } catch {
    mint = null;
  }
  const n = Number(env.FAUCET_AMOUNT ?? DEFAULT_FAUCET_AMOUNT);
  const amount = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_FAUCET_AMOUNT) : DEFAULT_FAUCET_AMOUNT;
  return { key, mint, amount };
}

interface MintInfo {
  tokenProgram: PublicKey;
  decimals: number;
  mintAuthority: PublicKey | null;
}

async function readMint(rpc: FaucetDeps["rpc"], mint: PublicKey): Promise<MintInfo | null> {
  const info = await rpc.getAccountInfo(mint, "confirmed");
  if (!info) return null;
  const tokenProgram = info.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  if (!info.owner.equals(tokenProgram)) return null;
  const m = unpackMint(mint, info, tokenProgram);
  return { tokenProgram, decimals: m.decimals, mintAuthority: m.mintAuthority };
}

export type FaucetStatus =
  | { enabled: true; mint: string; amount: number; decimals: number }
  | { enabled: false; mint: string | null; reason: "NOT_CONFIGURED" | "NATIVE_MINT" | "MINT_NOT_FOUND" | "NOT_MINT_AUTHORITY" };

/** Whether the faucet can mint the configured mint right now (read-only). */
export async function faucetStatus(deps: Pick<FaucetDeps, "rpc" | "config">): Promise<FaucetStatus> {
  const { key, mint, amount } = deps.config;
  if (!mint) return { enabled: false, mint: null, reason: "NOT_CONFIGURED" };
  if (mint.equals(NATIVE_MINT)) return { enabled: false, mint: mint.toBase58(), reason: "NATIVE_MINT" };
  if (!key) return { enabled: false, mint: mint.toBase58(), reason: "NOT_CONFIGURED" };
  const info = await readMint(deps.rpc, mint);
  if (!info) return { enabled: false, mint: mint.toBase58(), reason: "MINT_NOT_FOUND" };
  if (!info.mintAuthority?.equals(key.publicKey)) return { enabled: false, mint: mint.toBase58(), reason: "NOT_MINT_AUTHORITY" };
  return { enabled: true, mint: mint.toBase58(), amount, decimals: info.decimals };
}

/** Mints `config.amount` test tokens to `wallet` (must be the signed-in wallet). */
export async function requestTestTokens(deps: FaucetDeps, walletInput: string) {
  let wallet: PublicKey;
  try {
    wallet = new PublicKey(walletInput);
  } catch {
    throw new FaucetError(400, "VALIDATION_ERROR", "wallet must be a public key");
  }
  const status = await faucetStatus(deps);
  if (!status.enabled) {
    throw new FaucetError(403, "FAUCET_DISABLED", "the test-token faucet is not available for this mint", { reason: status.reason });
  }
  if (!deps.sessionWallet) throw new FaucetError(401, "OWNER_SESSION_REQUIRED", "sign in with your wallet first");
  if (deps.sessionWallet !== wallet.toBase58()) {
    throw new FaucetError(403, "NOT_YOUR_WALLET", "test tokens can only be sent to the signed-in wallet");
  }
  for (const [limiter, key] of [
    [deps.walletLimiter, `faucet:wallet:${wallet.toBase58()}`],
    [deps.ipLimiter, `faucet:ip:${deps.ip ?? "unknown"}`],
  ] as const) {
    if (!limiter) continue;
    const r = limiter.take(key);
    if (!r.allowed) {
      throw new FaucetError(429, "FAUCET_RATE_LIMITED", "faucet limit reached; try again later", { retryAfterMs: r.retryAfterMs });
    }
  }

  const key = deps.config.key!;
  const mint = new PublicKey(status.mint);
  const info = (await readMint(deps.rpc, mint))!;
  const ata = getAssociatedTokenAddressSync(mint, wallet, false, info.tokenProgram);
  const units = BigInt(deps.config.amount) * 10n ** BigInt(info.decimals);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(key.publicKey, ata, wallet, mint, info.tokenProgram),
    createMintToCheckedInstruction(mint, ata, key.publicKey, units, info.decimals, [], info.tokenProgram),
  );
  const { blockhash, lastValidBlockHeight } = await deps.rpc.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = key.publicKey;
  tx.sign(key);
  let signature: string;
  try {
    signature = await deps.rpc.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/insufficient|lamports|0x1\b|debit an account/i.test(msg)) {
      throw new FaucetError(503, "FAUCET_EMPTY", "the faucet wallet is out of devnet SOL; ask the operator to refill it");
    }
    throw new FaucetError(502, "RPC_ERROR", "faucet transaction failed");
  }
  const conf = await deps.rpc.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (conf.value.err) throw new FaucetError(502, "FAUCET_TX_FAILED", "faucet transaction failed on-chain", { signature });
  return { signature, wallet: wallet.toBase58(), tokenAccount: ata.toBase58(), mint: mint.toBase58(), amount: deps.config.amount, decimals: info.decimals };
}
