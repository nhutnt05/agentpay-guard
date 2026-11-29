import { describe, expect, it } from "vitest";
import { clusterUnixTime } from "./read";

function rpc(times: Record<number, number | null>, tip = 100) {
  const asked: number[] = [];
  return {
    asked,
    conn: {
      getSlot: async () => tip,
      getBlockTime: async (slot: number) => {
        asked.push(slot);
        const t = times[slot];
        if (t === undefined) throw new Error("block not available");
        return t;
      },
    },
  };
}

describe("clusterUnixTime", () => {
  it("uses the newest block when it has a time", async () => {
    const { conn, asked } = rpc({ 100: 1_700_000_000 });
    expect(await clusterUnixTime(conn)).toEqual({ slot: 100, unixTime: 1_700_000_000 });
    expect(asked).toEqual([100]);
  });

  it("falls back to slightly older slots when the newest has no time (public devnet RPC)", async () => {
    const { conn, asked } = rpc({ 100: null, 99: null, 98: 1_700_000_005 });
    expect(await clusterUnixTime(conn)).toEqual({ slot: 100, unixTime: 1_700_000_005 });
    expect(asked).toEqual([100, 99, 98]);
  });

  it("returns null only when no recent block has a time", async () => {
    const { conn } = rpc({});
    expect((await clusterUnixTime(conn)).unixTime).toBeNull();
  });
});
