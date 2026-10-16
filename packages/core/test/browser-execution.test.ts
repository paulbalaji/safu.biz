import { describe, expect, it } from "vitest";
import { zeroAddress, type Hex } from "viem";
import { createProposal } from "../src/index.js";
import {
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  type BrowserSimulationRequest,
  type BrowserSimulationResponse,
} from "../src/browser-execution.js";
const safe = "0x1111111111111111111111111111111111111111",
  sender = "0x2222222222222222222222222222222222222222";
const blockHash: Hex = `0x${"ab".repeat(32)}`;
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
  blockHash,
  attestation: {
    safe,
    version: "1.5.0",
    variant: "Safe",
    proxyCodeHash: blockHash,
    singleton: sender,
    singletonCodeHash: blockHash,
    blockNumber: "123",
  },
};
const cases = [
  {
    field: "request.outerGasLimit",
    schema: browserSimulationRequestSchema,
    packet: (gas: unknown) => ({ ...request, outerGasLimit: gas, outerGasPrice: "0" }),
  },
  {
    field: "response.gas",
    schema: browserSimulationResponseSchema,
    packet: (gas: unknown) => ({ ...response, gas }),
  },
];
describe.each(cases)("browser gas validation $field", ({ schema, packet }) => {
  it.each(["not-a-number", "1.5", "--1"])("returns a normal safeParse refusal for %s", (gas) => {
    expect(schema.safeParse(packet(gas))).toMatchObject({ success: false });
  });
  it.each(["", "+1", "01", "-1", "0x10", " 1", "1 "])(
    "retains canonical decimal refusal for %j",
    (gas) => {
      expect(schema.safeParse(packet(gas))).toMatchObject({ success: false });
    },
  );
  it.each(["1", "21000", "16777215", "16777216"])(
    "roundtrips accepted independent gas vector %s without changing fields",
    (gas) => {
      const input = packet(gas);
      expect(schema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    },
  );
  it.each([
    "0",
    "16777217",
    "115792089237316195423570985008687907853269984665640564039457584007913129639935",
  ])("retains nonzero 24-bit policy refusal for %s", (gas) => {
    expect(schema.safeParse(packet(gas))).toMatchObject({ success: false });
  });
  it.each([null, 1, [], {}])("refuses a nonstring gas value normally", (gas) => {
    expect(schema.safeParse(packet(gas))).toMatchObject({ success: false });
  });
});
describe("unchanged simulation request and evidence rules", () => {
  it("accepts omitted outer fees but requires reviewed limit/price together", () => {
    expect(browserSimulationRequestSchema.parse(request)).toEqual(request);
    expect(
      browserSimulationRequestSchema.safeParse({ ...request, outerGasLimit: "21000" }).success,
    ).toBe(false);
    expect(
      browserSimulationRequestSchema.safeParse({ ...request, outerGasPrice: "1" }).success,
    ).toBe(false);
  });
  it("retains current nonce and matching runtime snapshot requirements", () => {
    expect(browserSimulationResponseSchema.parse(response)).toEqual(response);
    expect(
      browserSimulationResponseSchema.safeParse({
        ...response,
        state: { ...response.state, nonceMatches: false },
      }).success,
    ).toBe(false);
    expect(
      browserSimulationResponseSchema.safeParse({
        ...response,
        attestation: { ...response.attestation, blockNumber: "124" },
      }).success,
    ).toBe(false);
  });
});
