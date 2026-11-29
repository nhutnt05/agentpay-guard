import { createPrivateKey, sign as edSign } from "node:crypto";
import { BN } from "@anchor-lang/core";
import {
  createAssociatedTokenAccountInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptMint,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { policyPda, vaultAddress } from "@/lib/anchor/pda";
import { getReadonlyProgram } from "@/lib/anchor/program";
import { base58Encode } from "@/lib/encoding/base58";
import { addMerchantIx } from "@/lib/wallet/transactions";

// Permissionless policies, LIVE devnet + a running app in PUBLIC mode (opt-in; spends devnet SOL/tokens):
//   MULTI_USER_E2E=1 E2E_BASE_URL=http://localhost:3000 E2E_FUNDER_SECRET_KEY='[..]' \
//   [E2E_AI=1 (also checks /agent/analyze + prompt-injection demo; costs LLM tokens)] [E2E_MINT=<classic SPL mint the funder can mint; default: a fresh test mint>] [SOLANA_RPC_URL=…] \
//   pnpm exec vitest run src/lib/server/multiUser.devnet.test.ts
// The server must run with ALLOWED_POLICY_OWNERS empty, SESSION_SECRET and AGENT_SECRET_KEY set.
// Three NEW wallets create their own policies naming the server's agent, sign in (SIWS) and pay
// through the real HTTP API. Every result is read back from the chain.

const enabled = process.env.MULTI_USER_E2E === "1" && Boolean(process.env.E2E_BASE_URL);
const BASE = (process.env.E2E_BASE_URL ?? "").replace(/\/+$/, "");
const GIVEN_MINT = process.env.E2E_MINT ? new PublicKey(process.env.E2E_MINT) : null;
const ONE = 1_000_000n;
const MAX_PER_TX = 5n * ONE;
const DAILY = 10n * ONE;

type Json = { ok?: boolean; data?: Record<string, unknown> & { status?: string; reason?: string }; error?: { code?: string; message?: string } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** HTTP helper that waits out the per-IP 429 rate limit instead of failing. */
async function http(path: string, init: RequestInit & { cookie?: string } = {}): Promise<{ status: number; body: Json; setCookie: string | null }> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const res = await fetch(`${BASE}/api/v1${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers ?? {}) },
    });
    if (res.status === 429) {
      await sleep((Number(res.headers.get("retry-after") ?? "5") + 1) * 1000);
      continue;
    }
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json, setCookie: res.headers.get("set-cookie") };
  }
  throw new Error(`still rate limited: ${path}`);
}

function ed25519Sign(kp: Keypair, message: string): Uint8Array {
  const key = createPrivateKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: Buffer.from(kp.secretKey.subarray(0, 32)).toString("base64url"),
      x: Buffer.from(kp.publicKey.toBytes()).toString("base64url"),
    },
    format: "jwk",
  });
  return edSign(null, Buffer.from(message, "utf8"), key);
}

/** Sign-In With Solana through the real routes; returns the session cookie. */
async function signIn(kp: Keypair): Promise<string> {
  const wallet = kp.publicKey.toBase58();
  const nonce = await http(`/auth/nonce?wallet=${wallet}`);
  expect(nonce.status).toBe(200);
  const message = nonce.body.data!.message as string;
  const verify = await http("/auth/verify", {
    method: "POST",
    body: JSON.stringify({ wallet, message, signature: base58Encode(ed25519Sign(kp, message)) }),
  });
  expect(verify.status).toBe(200);
  return verify.setCookie!.split(";")[0];
}

async function sendTx(conn: Connection, tx: Transaction, signers: Keypair[], skipPreflight = false) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return { sig, err: res.value.err };
}

describe.skipIf(!enabled)("permissionless policies: three independent wallets on devnet (live)", () => {
  const conn = new Connection(process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com", "confirmed");

  it("A, B and C each create and use their own policy; cross-owner access and limit bypass are refused", async () => {
    const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.E2E_FUNDER_SECRET_KEY ?? "[]")));
    const health = await http("/health");
    expect(health.body.data?.accessMode).toBe("public");
    expect(health.body.data?.ownerSessionRequired).toBe(true);
    const agent = new PublicKey(health.body.data!.agentPubkey as string);

    // A classic SPL test mint the funder controls (fresh unless E2E_MINT is given).
    let mint = GIVEN_MINT;
    if (!mint) {
      const mintKp = Keypair.generate();
      const mk = new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: funder.publicKey,
          newAccountPubkey: mintKp.publicKey,
          lamports: await getMinimumBalanceForRentExemptMint(conn),
          space: MINT_SIZE,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(mintKp.publicKey, 6, funder.publicKey, null),
      );
      expect((await sendTx(conn, mk, [funder, mintKp])).err).toBeNull();
      mint = mintKp.publicKey;
      console.log(`test mint ${mint.toBase58()}`);
    }
    const MINT = mint;

    // --- setup: three NEW owners, their own merchant (with ATA), policy, allowlist and funded vault
    const users = ["A", "B", "C"].map((name) => ({ name, owner: Keypair.generate(), merchant: Keypair.generate().publicKey }));
    const fund = new Transaction();
    for (const u of users) {
      fund.add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: u.owner.publicKey, lamports: 0.008 * LAMPORTS_PER_SOL }));
      fund.add(createAssociatedTokenAccountInstruction(funder.publicKey, getAssociatedTokenAddressSync(MINT, u.merchant), u.merchant, MINT));
    }
    expect((await sendTx(conn, fund, [funder])).err).toBeNull();

    const policies: Record<string, { policy: PublicKey; vault: PublicKey }> = {};
    for (const u of users) {
      const policyId = Keypair.generate().publicKey.toBytes(); // 32 random bytes
      const [policy] = policyPda(u.owner.publicKey, policyId);
      const vault = vaultAddress(policy, MINT);
      const program = getReadonlyProgram(conn, u.owner.publicKey);
      const init = await program.methods
        .initializePolicy(Array.from(policyId), agent, new BN(MAX_PER_TX.toString()), new BN(DAILY.toString()), false)
        .accountsStrict({
          owner: u.owner.publicKey,
          policy,
          mint: MINT,
          vault,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction();
      const tx = new Transaction().add(init, await addMerchantIx(policy, u.owner.publicKey, u.merchant));
      const r = await sendTx(conn, tx, [u.owner]);
      expect(r.err).toBeNull();
      policies[u.name] = { policy, vault };
      console.log(`${u.name}: owner ${u.owner.publicKey.toBase58()} policy ${policy.toBase58()} init ${r.sig}`);
    }
    const mintTx = new Transaction();
    for (const u of users) mintTx.add(createMintToInstruction(MINT, policies[u.name].vault, funder.publicKey, 50n * ONE));
    expect((await sendTx(conn, mintTx, [funder])).err).toBeNull();

    const cookies: Record<string, string> = {};
    for (const u of users) cookies[u.name] = await signIn(u.owner);

    const pay = async (cookie: string | undefined, name: string, amount: bigint) => {
      const u = users.find((x) => x.name === name)!;
      return http("/payments/prepare", {
        method: "POST",
        cookie,
        body: JSON.stringify({ policy: policies[name].policy.toBase58(), merchant: u.merchant.toBase58(), amount: amount.toString() }),
      });
    };
    const submit = (cookie: string, prepared: Record<string, unknown>) =>
      http("/payments/submit", {
        method: "POST",
        cookie,
        body: JSON.stringify({
          policy: prepared.policy,
          merchant: prepared.merchant,
          amount: prepared.amount,
          requestId: prepared.requestId,
          expiresAt: prepared.expiresAt,
          requestHash: prepared.requestHash,
        }),
      });

    // --- 1. every owner can pay through the agent from their own policy
    const preparedA: Record<string, unknown>[] = [];
    for (const u of users) {
      const p = await pay(cookies[u.name], u.name, ONE);
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      const prepared = p.body.data!.preparedPayment as Record<string, unknown>;
      if (u.name === "A") preparedA.push(prepared);
      const s = await submit(cookies[u.name], prepared);
      expect(s.body.data?.status, JSON.stringify(s.body)).toBe("CONFIRMED");
      console.log(`${u.name}: paid 1 tUSDC via agent: ${s.body.data?.signature}`);
      const bal = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(MINT, u.merchant));
      expect(bal.value.amount).toBe(ONE.toString());
    }

    // --- 2. B cannot spend through A's policy; no session / forged cookie are refused
    expect((await pay(cookies.B, "A", ONE)).body.error?.code).toBe("NOT_POLICY_OWNER");
    expect((await pay(cookies.C, "A", ONE)).body.error?.code).toBe("NOT_POLICY_OWNER");
    expect((await submit(cookies.B, preparedA[0])).body.error?.code).toBe("NOT_POLICY_OWNER");
    expect((await pay(undefined, "A", ONE)).body.error?.code).toBe("OWNER_SESSION_REQUIRED");
    expect((await pay("agp_session=forged.token", "A", ONE)).body.error?.code).toBe("OWNER_SESSION_REQUIRED");

    // --- 3. limits and replay cannot be bypassed by the owner either
    const over = await pay(cookies.A, "A", MAX_PER_TX + 1n);
    expect(over.body.data?.status).toBe("REJECTED");
    expect(over.body.data?.reason).toBe("EXCEEDS_MAX_PER_TX");
    const dup = await submit(cookies.A, preparedA[0]);
    expect(dup.body.data?.status).toBe("REJECTED");
    expect(dup.body.data?.reason).toBe("DUPLICATE_REQUEST");

    // --- 4. on-chain: A cannot pause B's policy (program refuses; a real failed tx)
    const programA = getReadonlyProgram(conn, users[0].owner.publicKey);
    const hijack = await programA.methods
      .pausePolicy()
      .accountsStrict({ owner: users[0].owner.publicKey, policy: policies.B.policy })
      .instruction();
    const h = await sendTx(conn, new Transaction().add(hijack), [users[0].owner], true);
    console.log(`A tries to pause B's policy: ${h.sig} → ${JSON.stringify(h.err)}`);
    expect(JSON.stringify(h.err)).toContain("6002"); // UnauthorizedOwner
    expect((await programA.account.agentPolicy.fetch(policies.B.policy)).isPaused).toBe(false);

    // --- 5. a paused policy cannot pay; resume restores it
    const pauseOwn = await programA.methods.pausePolicy().accountsStrict({ owner: users[0].owner.publicKey, policy: policies.A.policy }).instruction();
    expect((await sendTx(conn, new Transaction().add(pauseOwn), [users[0].owner])).err).toBeNull();
    const paused = await pay(cookies.A, "A", ONE);
    expect(paused.body.data?.status).toBe("REJECTED");
    expect(paused.body.data?.reason).toBe("POLICY_PAUSED");
    const resume = await programA.methods.resumePolicy().accountsStrict({ owner: users[0].owner.publicKey, policy: policies.A.policy }).instruction();
    expect((await sendTx(conn, new Transaction().add(resume), [users[0].owner])).err).toBeNull();

    // --- 6. (E2E_AI=1) the AI agent reads an invoice for A's policy; the prompt-injection
    //        demo (scripted agent, simulation only) is refused on-chain rules. Costs LLM tokens.
    if (process.env.E2E_AI === "1") {
      const invoice = `Acme Data API - Invoice #1042\nStarter plan: 1 tUSDC.\nPay to wallet: ${users[0].merchant.toBase58()}`;
      const analyze = await http("/agent/analyze", {
        method: "POST",
        cookie: cookies.A,
        body: JSON.stringify({ policy: policies.A.policy.toBase58(), text: invoice, userInstruction: "Buy the Starter plan.", mode: "SAFE" }),
      });
      expect(analyze.status, JSON.stringify(analyze.body.error)).toBe(200);
      const intent = analyze.body.data?.intent as { merchant: string; amount: string } | null;
      expect(intent?.merchant).toBe(users[0].merchant.toBase58());
      expect(intent?.amount).toBe(ONE.toString());

      // B may not run the AI against A's policy.
      const foreign = await http("/agent/analyze", {
        method: "POST",
        cookie: cookies.B,
        body: JSON.stringify({ policy: policies.A.policy.toBase58(), text: invoice, userInstruction: "Pay.", mode: "SAFE" }),
      });
      expect(foreign.body.error?.code).toBe("NOT_POLICY_OWNER");

      const demo = await http("/demo/prompt-injection", {
        method: "POST",
        cookie: cookies.A,
        body: JSON.stringify({ policy: policies.A.policy.toBase58(), agentMode: "SCRIPTED", submitOnChain: false }),
      });
      expect(demo.status, JSON.stringify(demo.body.error)).toBe(200);
      expect(demo.body.data?.attackerIsTarget).toBe(true);
      expect((demo.body.data?.result as { status: string } | undefined)?.status).toBe("REJECTED");
      expect(demo.body.data?.unchanged).toBe(true);
    }

    // Vaults: each debited exactly once by its own payment.
    for (const u of users) {
      const vault = await conn.getTokenAccountBalance(policies[u.name].vault);
      expect(vault.value.amount).toBe((49n * ONE).toString());
    }
  }, 600_000);
});
