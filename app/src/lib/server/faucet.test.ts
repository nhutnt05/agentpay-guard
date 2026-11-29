import { getAssociatedTokenAddressSync, MINT_SIZE, MintLayout, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { faucetConfigFromEnv, faucetStatus, requestTestTokens, type FaucetDeps } from "./faucet";
import { createRateLimiter } from "./rateLimit";

// Devnet test-token faucet: only the configured test mint, only to the signed-in wallet,
// only when the faucet key is the mint authority, rate limited.

const faucetKey = Keypair.generate();
const mint = Keypair.generate().publicKey;
const user = Keypair.generate().publicKey;
const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(5)).toBase58();
const SIG = "5uCXVGHUYpCgPBW4qJfyKsaUGov3E12avRn6YzBFQa7CTGPnV1fEAAUgfisvBjHvDQzC31Gdrn6sChPFGSz3Jih8";

function mintAccount(authority: PublicKey | null, decimals = 6) {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: authority ? 1 : 0,
      mintAuthority: authority ?? PublicKey.default,
      supply: 0n,
      decimals,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data,
  );
  return { owner: TOKEN_PROGRAM_ID, data, lamports: 1, executable: false };
}

function deps(o: { authority?: PublicKey | null; session?: string | null; sendError?: Error; mintAddr?: PublicKey } = {}) {
  const sent: Transaction[] = [];
  const d: FaucetDeps = {
    rpc: {
      getAccountInfo: async (a: PublicKey) => (a.equals(o.mintAddr ?? mint) ? mintAccount(o.authority === undefined ? faucetKey.publicKey : o.authority) : null),
      getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 10 }),
      sendRawTransaction: async (raw: Buffer | Uint8Array) => {
        if (o.sendError) throw o.sendError;
        sent.push(Transaction.from(raw));
        return SIG;
      },
      confirmTransaction: async () => ({ context: { slot: 1 }, value: { err: null } }),
    } as unknown as FaucetDeps["rpc"],
    config: { key: faucetKey, mint: o.mintAddr ?? mint, amount: 100 },
    sessionWallet: o.session === undefined ? user.toBase58() : o.session,
  };
  return { d, sent };
}

describe("faucet status", () => {
  it("is disabled without key/mint, for wrapped SOL, and when the key is not the mint authority", async () => {
    expect(await faucetStatus({ rpc: deps().d.rpc, config: { key: null, mint, amount: 1 } })).toMatchObject({ enabled: false, reason: "NOT_CONFIGURED" });
    expect(await faucetStatus({ rpc: deps().d.rpc, config: { key: faucetKey, mint: NATIVE_MINT, amount: 1 } })).toMatchObject({
      enabled: false,
      reason: "NATIVE_MINT",
    });
    expect(await faucetStatus(deps({ authority: Keypair.generate().publicKey }).d)).toMatchObject({ enabled: false, reason: "NOT_MINT_AUTHORITY" });
    expect(await faucetStatus(deps({ authority: null }).d)).toMatchObject({ enabled: false, reason: "NOT_MINT_AUTHORITY" });
    expect(await faucetStatus(deps().d)).toEqual({ enabled: true, mint: mint.toBase58(), amount: 100, decimals: 6 });
  });

  it("reads config from env and clamps the amount", () => {
    const c = faucetConfigFromEnv({ NEXT_PUBLIC_DEMO_MINT: mint.toBase58(), FAUCET_AMOUNT: "999999" });
    expect(c.key).toBeNull();
    expect(c.amount).toBe(10_000);
    expect(faucetConfigFromEnv({ FAUCET_SECRET_KEY: "not-a-key" }).key).toBeNull();
  });
});

describe("faucet request", () => {
  it("mints exactly the configured amount to the signed-in wallet's ATA, signed by the faucet key", async () => {
    const { d, sent } = deps();
    const r = await requestTestTokens(d, user.toBase58());
    expect(r).toMatchObject({ signature: SIG, amount: 100, decimals: 6, wallet: user.toBase58() });
    const tx = sent[0];
    expect(tx.feePayer?.equals(faucetKey.publicKey)).toBe(true);
    expect(tx.verifySignatures()).toBe(true);
    expect(tx.instructions).toHaveLength(2); // create ATA (idempotent) + mintToChecked
    const ata = getAssociatedTokenAddressSync(mint, user);
    const mintIx = tx.instructions[1];
    expect(mintIx.keys[1].pubkey.equals(ata)).toBe(true);
    expect(mintIx.data.readBigUInt64LE(1)).toBe(100_000_000n); // 100 tokens × 10^6
  });

  it("refuses: disabled faucet, no session, someone else's wallet; nothing is sent", async () => {
    const off = deps({ authority: Keypair.generate().publicKey });
    await expect(requestTestTokens(off.d, user.toBase58())).rejects.toMatchObject({ httpStatus: 403, code: "FAUCET_DISABLED" });
    const anon = deps({ session: null });
    await expect(requestTestTokens(anon.d, user.toBase58())).rejects.toMatchObject({ httpStatus: 401, code: "OWNER_SESSION_REQUIRED" });
    const other = deps();
    await expect(requestTestTokens(other.d, Keypair.generate().publicKey.toBase58())).rejects.toMatchObject({ httpStatus: 403, code: "NOT_YOUR_WALLET" });
    expect([...off.sent, ...anon.sent, ...other.sent]).toHaveLength(0);
  });

  it("rate limits per wallet (429) and reports an empty faucet wallet (503)", async () => {
    const { d } = deps();
    d.walletLimiter = createRateLimiter({ capacity: 1, refillPerSecond: 0.0001 });
    await requestTestTokens(d, user.toBase58());
    await expect(requestTestTokens(d, user.toBase58())).rejects.toMatchObject({ httpStatus: 429, code: "FAUCET_RATE_LIMITED" });
    const broke = deps({ sendError: new Error("Attempt to debit an account but found no record of a prior credit.") });
    await expect(requestTestTokens(broke.d, user.toBase58())).rejects.toMatchObject({ httpStatus: 503, code: "FAUCET_EMPTY" });
  });
});
