import { describe, expect, it } from "vitest";
import { createPublicClient, custom } from "viem";
import { readSafeBalance } from "./balance.js";

const safe = "0x4444444444444444444444444444444444444444";
function fixture(chainId = 31337) {
  const requests: { method: string; params: unknown }[] = [];
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          requests.push({ method, params });
          if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
          if (method === "eth_blockNumber") return "0x7b";
          if (method === "eth_getBalance") return "0x1bc16d674ec80000";
          throw new Error("Unexpected request");
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, requests };
}

describe("native balance reads", () => {
  it("reads the requested account at the fetched block and preserves integer units", async () => {
    const { client, requests } = fixture();
    expect(await readSafeBalance({ chainId: 31337, safe }, client)).toEqual({
      chainId: 31337,
      safe,
      blockNumber: "123",
      balance: "2000000000000000000",
    });
    expect(requests.at(-1)).toEqual({ method: "eth_getBalance", params: [safe, "0x7b"] });
  });

  it("refuses the wrong provider chain before reading a balance", async () => {
    const { client, requests } = fixture(1);
    await expect(readSafeBalance({ chainId: 31337, safe }, client)).rejects.toMatchObject({
      code: "chain_mismatch",
    });
    expect(requests.map(({ method }) => method)).toEqual(["eth_chainId"]);
  });

  it("refuses bad checksums before making any request", async () => {
    const { client, requests } = fixture();
    await expect(
      readSafeBalance(
        { chainId: 31337, safe: "0x52908400098527886E0F7030069857D2e4169EE7" },
        client,
      ),
    ).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});
