import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AccessConfigError, accessMode, checkOwnerSession, checkPolicyServed, ownerSessionRequired, parseAllowedOwners } from "./access";

// API-07 (logic): the server agent acts only for policies whose ON-CHAIN agent is this
// server's agent, for the policy's ON-CHAIN owner (owner session), and — in allowlist mode —
// only for allowlisted owners.
const key = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte));
const OWNER = key(1);
const OTHER_OWNER = key(2);
const AGENT = key(3);

describe("policy access (API-07)", () => {
  const allowed = parseAllowedOwners(`${OWNER.toBase58()}`);

  it("allows a policy of an allowlisted owner that uses the server agent", () => {
    expect(checkPolicyServed({ owner: OWNER, agent: AGENT }, AGENT, allowed)).toEqual({ allowed: true });
  });

  it("denies an owner that is not in ALLOWED_POLICY_OWNERS", () => {
    expect(checkPolicyServed({ owner: OTHER_OWNER, agent: AGENT }, AGENT, allowed)).toEqual({
      allowed: false,
      reason: "OWNER_NOT_ALLOWED",
    });
  });

  it("denies a policy whose agent is a different key (cannot sign for it anyway)", () => {
    expect(checkPolicyServed({ owner: OWNER, agent: key(9) }, AGENT, allowed)).toEqual({
      allowed: false,
      reason: "AGENT_MISMATCH",
    });
  });

  it("public mode (empty allowlist): any owner's policy that names the server agent is served", () => {
    const none = parseAllowedOwners("");
    expect(accessMode(none)).toBe("public");
    expect(checkPolicyServed({ owner: OWNER, agent: AGENT }, AGENT, none)).toEqual({ allowed: true });
    expect(checkPolicyServed({ owner: OTHER_OWNER, agent: AGENT }, AGENT, none)).toEqual({ allowed: true });
    // …but never a policy that names another agent.
    expect(checkPolicyServed({ owner: OWNER, agent: key(9) }, AGENT, none)).toEqual({ allowed: false, reason: "AGENT_MISMATCH" });
  });

  it("public mode always requires the owner session; allowlist mode only with REQUIRE_OWNER_SESSION=true", () => {
    expect(ownerSessionRequired(parseAllowedOwners(""), undefined)).toBe(true);
    expect(ownerSessionRequired(parseAllowedOwners(""), "false")).toBe(true); // cannot be switched off in public mode
    expect(ownerSessionRequired(allowed, undefined)).toBe(false);
    expect(ownerSessionRequired(allowed, "true")).toBe(true);
    expect(accessMode(allowed)).toBe("allowlist");
  });

  it("owner session: no session → 401, another wallet → 403, the on-chain owner → ok", () => {
    expect(checkOwnerSession(OWNER, { required: true, wallet: null })).toMatchObject({ ok: false, status: 401, code: "OWNER_SESSION_REQUIRED" });
    expect(checkOwnerSession(OWNER, { required: true, wallet: OTHER_OWNER.toBase58() })).toMatchObject({
      ok: false,
      status: 403,
      code: "NOT_POLICY_OWNER",
    });
    expect(checkOwnerSession(OWNER, { required: true, wallet: OWNER.toBase58() })).toEqual({ ok: true });
    expect(checkOwnerSession(OWNER, { required: false, wallet: null })).toEqual({ ok: true });
    expect(checkOwnerSession(OWNER, undefined)).toEqual({ ok: true });
  });

  it("denies everything when the server agent key is not configured", () => {
    expect(checkPolicyServed({ owner: OWNER, agent: AGENT }, null, allowed)).toEqual({
      allowed: false,
      reason: "AGENT_NOT_CONFIGURED",
    });
  });

  it("parses comma-separated owners, ignoring blanks, and rejects invalid keys", () => {
    const set = parseAllowedOwners(` ${OWNER.toBase58()} , , ${OTHER_OWNER.toBase58()},`);
    expect([...set].sort()).toEqual([OWNER.toBase58(), OTHER_OWNER.toBase58()].sort());
    expect(() => parseAllowedOwners(`${OWNER.toBase58()},nope`)).toThrow(AccessConfigError);
  });
});
