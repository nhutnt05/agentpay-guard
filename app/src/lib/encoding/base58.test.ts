import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { base58Decode, base58Encode } from "./base58";

describe("base58", () => {
  it("round-trips 64-byte signatures and keys, including leading zero bytes", () => {
    for (const bytes of [new Uint8Array(64).fill(7), Uint8Array.from([0, 0, 1, 2, 255]), Keypair.generate().secretKey]) {
      expect(base58Decode(base58Encode(bytes))).toEqual(bytes);
    }
  });

  it("matches the PublicKey base58 encoding", () => {
    const kp = Keypair.generate();
    expect(base58Encode(kp.publicKey.toBytes())).toBe(kp.publicKey.toBase58());
  });
});
