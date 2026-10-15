import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeErrorResult,
  getAddress,
  parseAbi,
  zeroAddress,
  TimeoutError,
  type Hex,
} from "viem";
import { parseProposal, type SafeStateSnapshot } from "../src/index.js";
import {
  createTokenTransferProposal,
  readSafeToken,
  safeTokenReferenceSchema,
  safeTokenSnapshotSchema,
  type SafeTokenReference,
  type SafeTokenSnapshot,
} from "../src/tokens.js";

const safe = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const blockHash: Hex = `0x${"ab".repeat(32)}`;
const reference: SafeTokenReference = { chainId: 31337, safe, token };
const badAddress = "0x52908400098527886E0F7030069857D2e4169EE7";
const max = (1n << 256n) - 1n;
const uintWord = (value: bigint): Hex => `0x${value.toString(16).padStart(64, "0")}`;
const stringResult = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const state: SafeStateSnapshot = {
  chainId: 31337,
  safe,
  blockNumber: "100",
  version: "1.5.0",
  nonce: "7",
  owners: [recipient],
  threshold: 1,
};
const snapshot: SafeTokenSnapshot = {
  ...reference,
  blockNumber: "123",
  blockHash,
  balance: "123456789",
  decimals: 6,
  symbol: "UNIT",
};

function responses(): unknown[] {
  return [
    "0x7a69",
    { number: "0x7b", hash: blockHash },
    uintWord(123456789n),
    uintWord(6n),
    stringResult("UNIT"),
    { number: "0x7b", hash: blockHash },
  ];
}
interface RequestRecord {
  method: string;
  params: unknown;
}
function fixture(
  reply: (index: number, request: RequestRecord) => unknown = (i) => responses()[i],
) {
  const requests: RequestRecord[] = [];
  const client = createPublicClient({
    // Deliberately enabled: raw request must never enter viem.call's CCIP resolver.
    ccipRead: {},
    transport: custom({
      request: async ({ method, params }) => {
        const request = { method, params };
        requests.push(request);
        return await reply(requests.length - 1, request);
      },
    }),
  });
  return { client, requests };
}

describe("bounded standard-shaped token reads", () => {
  it("uses exactly six sequential raw RPCs, explicit Safe caller and one canonical block", async () => {
    const { client, requests } = fixture();
    const result = await readSafeToken(reference, client);
    expect(result).toEqual(snapshot);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(requests).toEqual([
      { method: "eth_chainId", params: undefined },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      ...[`0x70a08231${safe.slice(2).padStart(64, "0")}`, "0x313ce567", "0x95d89b41"].map(
        (data) => ({
          method: "eth_call",
          params: [
            { from: safe, to: token, data, value: "0x0", gas: "0x186a0" },
            { blockHash, requireCanonical: true },
          ],
        }),
      ),
      { method: "eth_getBlockByNumber", params: ["0x7b", false] },
    ]);
  });

  it.each([
    {},
    { ...reference, chainId: "31337" },
    { ...reference, chainId: Number.MAX_SAFE_INTEGER + 1 },
    { ...reference, safe: zeroAddress },
    { ...reference, token: zeroAddress },
    { ...reference, token: badAddress },
    { ...reference, rpcUrl: "https://not-used.invalid" },
  ])("rejects an invalid reference before RPC (%j)", async (input) => {
    const { client, requests } = fixture();
    await expect(readSafeToken(input, client)).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it.each(["0x1", "0x07a69", null, false, "0x" + "f".repeat(65)])(
    "rejects wrong or malformed chain identity before any other read (%j)",
    async (chain) => {
      const { client, requests } = fixture((i) => (i === 0 ? chain : responses()[i]));
      await expect(readSafeToken(reference, client)).rejects.toThrow();
      expect(requests.map((request) => request.method)).toEqual(["eth_chainId"]);
    },
  );

  it.each([
    null,
    { number: null, hash: blockHash },
    { number: "0x07b", hash: blockHash },
    { number: "123", hash: blockHash },
    { number: "0x" + "f".repeat(65), hash: blockHash },
    { number: "0x7b", hash: "0xab" },
    { number: "0x7b" },
  ])("refuses malformed initial headers before any token call (%j)", async (header) => {
    const { client, requests } = fixture((i) => (i === 1 ? header : responses()[i]));
    await expect(readSafeToken(reference, client)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });

  it("normalizes header hashes, ignores unrelated header fields and supports block zero", async () => {
    const block = {
      number: "0x0",
      hash: blockHash.toUpperCase().replace("0X", "0x"),
      get transactions() {
        throw new Error("must not inspect a block transaction list");
      },
    };
    const { client, requests } = fixture((i) => (i === 1 || i === 5 ? block : responses()[i]));
    expect(await readSafeToken(reference, client)).toMatchObject({ blockNumber: "0", blockHash });
    expect(requests[5]?.params).toEqual(["0x0", false]);
  });

  it.each([
    null,
    { number: "0x3e7", hash: blockHash },
    { number: "0x7b", hash: `0x${"cd".repeat(32)}` },
    { number: "0x7b", hash: null },
  ])("refuses changed, mismatched or unavailable final inclusion context (%j)", async (header) => {
    const { client, requests } = fixture((i) => (i === 5 ? header : responses()[i]));
    await expect(readSafeToken(reference, client)).rejects.toThrow();
    expect(requests).toHaveLength(6);
  });

  it("captures mutable references and accessors before awaiting the chain", async () => {
    const input = { ...reference };
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client, requests } = fixture(async (i) => {
      if (i === 0) await held;
      return responses()[i];
    });
    const promise = readSafeToken(input, client);
    input.chainId = 1;
    input.safe = recipient;
    input.token = recipient;
    release?.();
    expect(await promise).toEqual(snapshot);
    expect(requests[2]?.params).toEqual([
      {
        from: safe,
        to: token,
        data: `0x70a08231${safe.slice(2).padStart(64, "0")}`,
        value: "0x0",
        gas: "0x186a0",
      },
      { blockHash, requireCanonical: true },
    ]);
    let reads = 0;
    const accessor = {
      chainId: 31337,
      safe,
      get token() {
        reads++;
        return reads === 1 ? token : zeroAddress;
      },
    };
    expect(await readSafeToken(accessor, fixture().client)).toEqual(snapshot);
    expect(reads).toBe(1);
  });

  it("keeps a parsed header snapshot when the RPC object changes during a later read", async () => {
    const initial = { number: "0x7b", hash: blockHash };
    const { client } = fixture((i) => {
      if (i === 1) return initial;
      if (i === 2) initial.hash = `0x${"cd".repeat(32)}`;
      return responses()[i];
    });
    expect(await readSafeToken(reference, client)).toMatchObject({ blockHash });
  });

  it.each([
    new TimeoutError({ body: {}, url: "https://secret.invalid" }),
    { code: 429, message: "too many requests" },
    { code: -32005, message: "rate limited" },
    { code: -32603, message: "internal error" },
    { code: -32000, message: "block is not canonical" },
    { code: -32001, message: "block not found" },
    { code: -32602, message: "block hash unsupported" },
    new Error("connection failed"),
  ])("stops all subsequent work on transport/context failure (%j)", async (failure) => {
    await Promise.all(
      [2, 3, 4].map(async (phase) => {
        const { client, requests } = fixture((i) => {
          if (i === phase) throw failure;
          return responses()[i];
        });
        await expect(readSafeToken(reference, client)).rejects.toThrow();
        expect(requests).toHaveLength(phase + 1);
      }),
    );
  });

  it.each([2, 3, 4])(
    "marks only a failed field unavailable, with no automatic retry (%i)",
    async (phase) => {
      const { client, requests } = fixture((i) => {
        if (i === phase) throw { code: 3, message: "execution reverted: private upstream details" };
        return responses()[i];
      });
      const result = await readSafeToken(reference, client);
      expect(result).toEqual({
        ...snapshot,
        ...(phase === 2 ? { balance: null } : phase === 3 ? { decimals: null } : { symbol: null }),
      });
      expect(requests).toHaveLength(6);
      expect(JSON.stringify(result)).not.toContain("private");
    },
  );

  it.each([0, 1, 5])(
    "rejects a failed context read without retry or subsequent phases (%i)",
    async (phase) => {
      const { client, requests } = fixture((i) => {
        if (i === phase) throw Object.assign(new Error("unavailable context"), { code: -32603 });
        return responses()[i];
      });
      await expect(readSafeToken(reference, client)).rejects.toThrow();
      expect(requests).toHaveLength(phase + 1);
    },
  );

  it("does not resolve OffchainLookup even when the injected viem client enables CCIP", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const data = encodeErrorResult({
      abi: parseAbi([
        "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
      ]),
      errorName: "OffchainLookup",
      args: [token, ["https://not-fetched.invalid/{data}"], "0xab", "0x12345678", "0x"],
    });
    try {
      const { client, requests } = fixture((i) => {
        if (i === 2) throw { code: 3, message: "execution reverted", data };
        return responses()[i];
      });
      expect(await readSafeToken(reference, client)).toMatchObject({ balance: null });
      expect(requests).toHaveLength(6);
      expect(requests.filter((request) => request.method === "eth_call")).toHaveLength(3);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it.each(
    [0, 1, 2, 3, 4, 5].flatMap((phase) => [false, true].map((reject) => ({ phase, reject }))),
  )(
    "observes cancellation after each held phase before starting later work ($phase/$reject)",
    async ({ phase, reject }) => {
      const controller = new AbortController();
      const reason = new Error("cancelled token context");
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started: (() => void) | undefined;
      const reached = new Promise<void>((resolve) => {
        started = resolve;
      });
      const { client, requests } = fixture(async (i) => {
        if (i === phase) {
          started?.();
          await held;
          if (reject) throw new Error("RPC failed after abort");
        }
        return responses()[i];
      });
      const promise = readSafeToken(reference, client, { signal: controller.signal });
      await reached;
      controller.abort(reason);
      release?.();
      await expect(promise).rejects.toBe(reason);
      expect(requests).toHaveLength(phase + 1);
    },
  );

  it("does no work for a pre-aborted context and checks after parsing the final header", async () => {
    const controller = new AbortController();
    controller.abort(new Error("already cancelled"));
    const first = fixture();
    await expect(
      readSafeToken(reference, first.client, { signal: controller.signal }),
    ).rejects.toThrow("already cancelled");
    expect(first.requests).toHaveLength(0);
    const secondController = new AbortController();
    const last = {
      number: "0x7b",
      get hash() {
        secondController.abort(new Error("header parser cancelled"));
        return blockHash;
      },
    };
    const second = fixture((i) => (i === 5 ? last : responses()[i]));
    await expect(
      readSafeToken(reference, second.client, { signal: secondController.signal }),
    ).rejects.toThrow("header parser cancelled");
  });
});

describe("bounded canonical token fields", () => {
  it.each([0n, 1n, max])("preserves exact32byte uint256 balances (%s)", async (balance) => {
    const { client } = fixture((i) => (i === 2 ? uintWord(balance) : responses()[i]));
    expect(await readSafeToken(reference, client)).toMatchObject({ balance: balance.toString() });
  });

  it("refuses every truncation and suffix of a balance word rather than interpreting partial units", async () => {
    const value = uintWord(123n);
    await Promise.all(
      Array.from({ length: value.length }, async (_, length) => {
        const { client } = fixture((i) => (i === 2 ? value.slice(0, length) : responses()[i]));
        expect((await readSafeToken(reference, client)).balance).toBeNull();
      }),
    );
    await Promise.all(
      [undefined, false, 0, null, "0xgg", `${value}00`, `0x${"ab".repeat(1024 * 1024)}`].map(
        async (bad) => {
          const { client } = fixture((i) => (i === 2 ? bad : responses()[i]));
          expect((await readSafeToken(reference, client)).balance).toBeNull();
        },
      ),
    );
  });

  it("accepts exactly the supported decimal range without a default precision", async () => {
    await Promise.all(
      Array.from({ length: 37 }, async (_, decimals) => {
        const { client } = fixture((i) => (i === 3 ? uintWord(BigInt(decimals)) : responses()[i]));
        expect((await readSafeToken(reference, client)).decimals).toBe(decimals);
      }),
    );
    await Promise.all(
      [
        uintWord(37n),
        uintWord(255n),
        uintWord(256n),
        uintWord(max),
        "0x",
        "0x00",
        false,
        undefined,
        `${uintWord(6n)}00`,
      ].map(async (bad) => {
        const { client } = fixture((i) => (i === 3 ? bad : responses()[i]));
        expect((await readSafeToken(reference, client)).decimals).toBeNull();
      }),
    );
  });

  it.each(["UNIT", "a".repeat(64), "😀".repeat(16), "ΔΕΙ"])(
    "preserves canonical safe UTF8 metadata (%s)",
    async (symbol) => {
      const { client } = fixture((i) => (i === 4 ? stringResult(symbol) : responses()[i]));
      expect((await readSafeToken(reference, client)).symbol).toBe(symbol);
    },
  );

  it.each([
    "",
    " ",
    " UNIT",
    "UNIT ",
    "\u0000USD",
    "USD\n",
    "\u202eUSD",
    "\u2066USD",
    "\u200fUSD",
    "\u2028USD",
    "a".repeat(65),
    "😀".repeat(17),
  ])("leaves unsafe or oversized symbol unavailable (%j)", async (symbol) => {
    const { client } = fixture((i) => (i === 4 ? stringResult(symbol) : responses()[i]));
    expect((await readSafeToken(reference, client)).symbol).toBeNull();
  });

  it("refuses noncanonical dynamic offsets, lengths, padding, UTF8 and bytes32 metadata", async () => {
    const good = stringResult("UNIT");
    const bad = [
      uintWord(0x4d4b52n),
      `0x${uintWord(0n).slice(2)}${good.slice(66)}`,
      `0x${uintWord(64n).slice(2)}${good.slice(66)}`,
      `0x${good.slice(2, 66)}${uintWord(max).slice(2)}${good.slice(130)}`,
      `${good}00`,
      `${good.slice(0, -2)}01`,
      `0x${uintWord(32n).slice(2)}${uintWord(1n).slice(2)}ff${"00".repeat(31)}`,
      false,
      undefined,
      `0x${"ff".repeat(1024 * 1024)}`,
    ];
    await Promise.all(
      bad.map(async (value) => {
        const { client } = fixture((i) => (i === 4 ? value : responses()[i]));
        expect((await readSafeToken(reference, client)).symbol).toBeNull();
      }),
    );
    await Promise.all(
      Array.from({ length: good.length }, async (_, length) => {
        const { client } = fixture((i) => (i === 4 ? good.slice(0, length) : responses()[i]));
        expect((await readSafeToken(reference, client)).symbol).toBeNull();
      }),
    );
  });

  it("distinguishes syntactic zero words from missing RPC fields without claiming token type", async () => {
    const { client } = fixture((i) => (i === 2 || i === 3 ? uintWord(0n) : responses()[i]));
    // A returned bool false has the same bytes as integer zero; no ABI selector attests identity.
    expect(await readSafeToken(reference, client)).toMatchObject({ balance: "0", decimals: 0 });
    expect(safeTokenSnapshotSchema.safeParse({ ...snapshot, symbol: "\ud800" }).success).toBe(
      false,
    );
    expect(safeTokenReferenceSchema.safeParse({ ...reference, authority: true }).success).toBe(
      false,
    );
    expect(safeTokenSnapshotSchema.safeParse({ ...snapshot, balance: "00" }).success).toBe(false);
  });
});

describe("ordinary Safe token-transfer proposal constructor", () => {
  it.each([
    { decimals: 0, amount: "7", units: 7n },
    { decimals: 6, amount: "1.234567", units: 1234567n },
    { decimals: 18, amount: "0.000000000000000001", units: 1n },
    { decimals: 36, amount: "1.000000000000000000000000000000000001", units: 10n ** 36n + 1n },
  ])(
    "constructs exact signed fields using observed decimals ($decimals)",
    ({ decimals, amount, units }) => {
      const proposal = createTokenTransferProposal({
        safe: state,
        token: { ...snapshot, decimals },
        recipient,
        amount,
      });
      expect(proposal.transaction).toEqual({
        to: token,
        value: "0",
        data: `0xa9059cbb${recipient.slice(2).padStart(64, "0")}${units.toString(16).padStart(64, "0")}`,
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: "7",
      });
      expect(proposal.chainId).toBe(state.chainId);
      expect(proposal.safe).toBe(safe);
      expect(parseProposal(proposal)).toEqual(proposal);
    },
  );

  it("matches an independent manual ABI oracle for generated uint256 units across every supported decimal", () => {
    let seed = 0x71234n;
    function next() {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) & max;
      return seed || 1n;
    }
    for (let decimals = 0; decimals <= 36; decimals++) {
      for (const units of [1n, 9n, 10n, 10n ** BigInt(decimals), max - 1n, max, next(), next()]) {
        const digits = units.toString().padStart(decimals + 1, "0");
        const amount =
          decimals === 0 ? digits : `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
        const destination = getAddress(`0x${next().toString(16).slice(-40).padStart(40, "0")}`);
        const proposal = createTokenTransferProposal({
          safe: state,
          token: { ...snapshot, decimals },
          recipient: destination,
          amount,
        });
        // Independent ERC20 selector and two ABI words, not viem's encoder/decoder.
        expect(proposal.transaction.data).toBe(
          `0xa9059cbb${destination.slice(2).toLowerCase().padStart(64, "0")}${units.toString(16).padStart(64, "0")}`,
        );
        expect(proposal.transaction.value).toBe("0");
      }
    }
  });

  it("does not mistake a stale zero balance for protocol authorization or cap a valid request", () => {
    const observed = { ...snapshot, balance: "0", symbol: null };
    expect(
      createTokenTransferProposal({ safe: state, token: observed, recipient, amount: "1" })
        .transaction.data,
    ).toContain(uintWord(1000000n).slice(2));
    expect(observed).toEqual({ ...snapshot, balance: "0", symbol: null });
  });

  it.each([
    "",
    " 1",
    "1 ",
    "+1",
    "-1",
    "1e6",
    ".1",
    "1.",
    "01",
    "0x1",
    "1_000",
    "0",
    "0.000000",
    "0.0000001",
    "1.2345670",
    "9".repeat(116),
  ])("refuses noncanonical, zero or excessive-precision amounts (%j)", (amount) => {
    expect(() =>
      createTokenTransferProposal({ safe: state, token: snapshot, recipient, amount }),
    ).toThrow();
  });

  it("accepts uint256 maximum exactly and refuses overflow without rounding", () => {
    expect(
      createTokenTransferProposal({
        safe: state,
        token: { ...snapshot, decimals: 0 },
        recipient,
        amount: max.toString(),
      }).transaction.data,
    ).toBe(`0xa9059cbb${recipient.slice(2).padStart(64, "0")}${"f".repeat(64)}`);
    expect(() =>
      createTokenTransferProposal({
        safe: state,
        token: { ...snapshot, decimals: 0 },
        recipient,
        amount: (max + 1n).toString(),
      }),
    ).toThrow(/uint256/);
    expect(() =>
      createTokenTransferProposal({
        safe: state,
        token: snapshot,
        recipient,
        amount: max.toString(),
      }),
    ).toThrow(/uint256/);
  });

  it.each([
    { ...snapshot, safe: recipient },
    { ...snapshot, chainId: 1 },
    { ...snapshot, decimals: null },
    { ...snapshot, decimals: 37 },
    { ...snapshot, decimals: -1 },
    { ...snapshot, balance: null },
    { ...snapshot, balance: "00" },
    { ...snapshot, token: zeroAddress },
  ])("requires the matching observed domain and usable precision/balance (%j)", (observed) => {
    expect(() =>
      createTokenTransferProposal({ safe: state, token: observed, recipient, amount: "1" }),
    ).toThrow();
  });

  it.each([zeroAddress, badAddress, "invalid"])(
    "refuses unsafe guided recipients (%s)",
    (badRecipient) => {
      expect(() =>
        createTokenTransferProposal({
          safe: state,
          token: snapshot,
          recipient: badRecipient,
          amount: "1",
        }),
      ).toThrow();
    },
  );

  it("never rewrites an existing proposal when metadata or source snapshots later change", () => {
    const safeInput = { ...state, owners: [...state.owners] };
    const tokenInput = { ...snapshot };
    const before = structuredClone({ safeInput, tokenInput });
    const proposal = createTokenTransferProposal({
      safe: safeInput,
      token: tokenInput,
      recipient,
      amount: "1",
    });
    const canonical = structuredClone(proposal);
    expect({ safeInput, tokenInput }).toEqual(before);
    tokenInput.decimals = 18;
    tokenInput.symbol = "OTHER";
    tokenInput.balance = "1";
    safeInput.nonce = "8";
    expect(proposal).toEqual(canonical);
    expect(proposal.transaction.nonce).toBe("7");
    expect(proposal.transaction.data).toBe(
      `0xa9059cbb${recipient.slice(2).padStart(64, "0")}${uintWord(1000000n).slice(2)}`,
    );
  });
});
