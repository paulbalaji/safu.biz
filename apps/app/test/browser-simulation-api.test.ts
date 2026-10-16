import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProposal,
  type BrowserSimulationRequest,
  type BrowserSimulationResponse,
} from "@safu/core";
import { zeroAddress, type Hex } from "viem";
import { api, AppError } from "../src/api.js";
const safe = "0x1111111111111111111111111111111111111111",
  sender = "0x2222222222222222222222222222222222222222";
const hash: Hex = `0x${"ab".repeat(32)}`;
const proposal = createProposal({
  chainId: 1,
  safe,
  transaction: {
    to: sender,
    value: "1",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const request: BrowserSimulationRequest = {
  proposal,
  sender,
  packedSignatures: `0x${"01".repeat(64)}1b`,
};
const response: BrowserSimulationResponse = {
  state: {
    chainId: 1,
    safe,
    version: "1.5.0",
    blockNumber: "123",
    nonce: "0",
    owners: [sender],
    threshold: 1,
    contractHash: proposal.safeTxHash,
    nonceMatches: true,
  },
  sender,
  data: "0x",
  gas: "21000",
  gasPrice: "1",
  blockHash: hash,
  attestation: {
    safe,
    version: "1.5.0",
    variant: "Safe",
    proxyCodeHash: hash,
    singleton: sender,
    singletonCodeHash: hash,
    blockNumber: "123",
  },
};
afterEach(() => vi.unstubAllGlobals());
function setup(gas: string) {
  const fetch = vi.fn(async () => Response.json({ ...response, gas }));
  const wallet = vi.fn(() => {
    throw new Error("Simulation response parsing must not request a wallet");
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("window", { ethereum: { request: wallet } });
  return { fetch, wallet };
}
describe("simulation HTTP numeric response refusal", () => {
  it.each(["not-a-number", "1.5", "--1"])(
    "uses fixed AppError for malformed gas %s after one JSON response",
    async (gas) => {
      const { fetch, wallet } = setup(gas),
        signal = new AbortController().signal;
      const failure: unknown = await api.simulate(request, signal).then(
        () => {
          throw new Error("Malformed gas must not admit a simulation");
        },
        (cause) => cause,
      );
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).not.toBeInstanceOf(SyntaxError);
      expect(failure instanceof Error ? failure.message : undefined).toBe(
        "Safu returned unexpected account data. Try again.",
      );
      expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/proposal/simulate", {
        signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      expect(wallet).not.toHaveBeenCalled();
    },
  );
  it.each(["1", "16777216"])(
    "retains complete valid simulation response at gas boundary %s",
    async (gas) => {
      const { fetch, wallet } = setup(gas);
      expect(await api.simulate(request, new AbortController().signal)).toEqual({
        ...response,
        gas,
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(wallet).not.toHaveBeenCalled();
    },
  );
});
