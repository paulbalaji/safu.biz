import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  createProposal,
  encodeExecuteTransaction,
  safeAbi,
  safeTypedData,
  type BrowserSimulationRequest,
  type BrowserSimulationResponse,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
} from "@safu/core";
import { decodeFunctionData, zeroAddress, type EIP1193Provider, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { AppError } from "../src/api.js";
import {
  createNativeBatchProposal,
  NATIVE_BATCH_HELPER,
  type NativeBatchRuntimeProof,
} from "@safu/core/native-batch";
import {
  prepareBrowserExecution,
  submitBrowserExecution,
  WalletSubmissionError,
  type BrowserExecutionContext,
} from "../src/execution.js";

// Public synthetic local accounts only; these keys never leave this test file.
const ownerA = privateKeyToAccount(`0x${"11".repeat(32)}`);
const ownerB = privateKeyToAccount(`0x${"22".repeat(32)}`);
const ownerC = privateKeyToAccount(`0x${"33".repeat(32)}`);
const payer = privateKeyToAccount(`0x${"44".repeat(32)}`);
const hash: Hex = `0x${"ab".repeat(32)}`;
const proposal = createProposal({
  chainId: 31337,
  safe: "0x5555555555555555555555555555555555555555",
  transaction: {
    to: ownerC.address,
    value: "123",
    data: "0x1234",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
const state: ProposalInspectionSnapshot = {
  chainId: proposal.chainId,
  safe: proposal.safe,
  contractHash: proposal.safeTxHash,
  nonce: "7",
  nonceMatches: true,
  blockNumber: "123",
  version: "1.5.0",
  owners: [ownerA.address, ownerB.address, ownerC.address],
  threshold: 2,
};
let signatures: OwnerSignature[] = [];
beforeAll(async () => {
  signatures = await Promise.all(
    [ownerA, ownerB, ownerC].map(async (owner) => ({
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(proposal)),
    })),
  );
});
function deferred<T>() {
  let release: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    release = done;
  });
  return {
    promise,
    resolve(value: T) {
      if (!release) throw new Error("Missing resolver");
      release(value);
    },
  };
}
function fixture() {
  let current = true;
  let account = payer.address;
  let chainId = proposal.chainId;
  let inspection = structuredClone(state);
  let changeChainAt: number | undefined;
  let changeAccountAt: { read: number; account: typeof account } | undefined;
  const calls: { method: string; params?: unknown }[] = [];
  const order: string[] = [];
  const send = vi.fn(async (): Promise<unknown> => hash);
  const request = vi.fn();
  request.mockImplementation(async (input: unknown) => {
    const parsed = z.object({ method: z.string(), params: z.unknown().optional() }).parse(input);
    calls.push(parsed);
    order.push(parsed.method);
    if (parsed.method === "eth_accounts") {
      if (calls.filter((call) => call.method === "eth_accounts").length === changeAccountAt?.read)
        account = changeAccountAt.account;
      return [account];
    }
    if (parsed.method === "eth_chainId") {
      if (calls.filter((call) => call.method === "eth_chainId").length === changeChainAt)
        chainId = 1;
      return `0x${chainId.toString(16)}`;
    }
    if (parsed.method === "eth_sendTransaction") return send();
    throw new Error(`Unexpected wallet method ${parsed.method}`);
  });
  const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  const inspect = vi.fn(async () => structuredClone(inspection));
  const response = (body: BrowserSimulationRequest): BrowserSimulationResponse => ({
    state: structuredClone(inspection),
    sender: body.sender,
    data: encodeExecuteTransaction(body.proposal, body.packedSignatures),
    gas: "250000",
    gasPrice: "1000000000",
    blockHash: `0x${"12".repeat(32)}`,
    attestation: {
      safe: proposal.safe,
      version: inspection.version,
      variant: "Safe",
      proxyCodeHash: "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
      singleton: "0x6666666666666666666666666666666666666666",
      singletonCodeHash: "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2",
      blockNumber: inspection.blockNumber,
    },
  });
  const simulate = vi.fn(async (body: BrowserSimulationRequest) => response(body));
  const context: BrowserExecutionContext = {
    provider,
    proposal: structuredClone(proposal),
    wallet: { account, chainId },
    signatures: signatures.slice(0, 2).map((entry) => ({ ...entry })),
    inspect,
    simulate,
    isCurrent: () => current,
  };
  return {
    context,
    inspect,
    simulate,
    response,
    send,
    calls,
    order,
    changeChainOnRead(read: number) {
      changeChainAt = read;
    },
    changeAccountOnRead(read: number, selected: typeof account) {
      changeAccountAt = { read, account: selected };
    },
    setCurrent(value: boolean) {
      current = value;
    },
    setAccount(value: typeof account) {
      account = value;
    },
    setChain(value: number) {
      chainId = value;
    },
    setState(value: ProposalInspectionSnapshot) {
      inspection = structuredClone(value);
    },
  };
}
function sendCalls(calls: { method: string }[]) {
  return calls.filter((call) => call.method === "eth_sendTransaction");
}

describe("browser quorum execution preparation", () => {
  it.each([2, 4])("refuses a torn network observation at chain read %s", async (read) => {
    const f = fixture();
    f.changeChainOnRead(read);
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(
      /network changed while checking/,
    );
    expect(f.inspect).toHaveBeenCalledTimes(read === 2 ? 0 : 1);
    expect(f.simulate).toHaveBeenCalledTimes(read === 2 ? 0 : 1);
    expect(f.calls.map((call) => call.method)).toEqual(
      Array.from({ length: read / 2 }, () => ["eth_chainId", "eth_accounts", "eth_chainId"]).flat(),
    );
    expect(f.send).not.toHaveBeenCalled();
  });

  it("refuses a final torn network read before persistence or submission", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    // Two observations prepared the review; the final pre-send observation is fifth.
    f.changeChainOnRead(10);
    const before = vi.fn();
    await expect(submitBrowserExecution(f.context, reviewed, before)).rejects.toThrow(
      /network changed while checking/,
    );
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(f.simulate).toHaveBeenCalledTimes(2);
    expect(before).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.calls.map((call) => call.method)).toEqual(
      Array.from({ length: 5 }, () => ["eth_chainId", "eth_accounts", "eth_chainId"]).flat(),
    );
  });

  it("accepts a nonowner payer, preserves all signed fields and uses only current owner approvals", async () => {
    const f = fixture();
    const plan = await prepareBrowserExecution(f.context);
    expect(state.owners).not.toContain(payer.address);
    expect(plan.proposal).toEqual(proposal);
    expect(plan.proposal).not.toBe(f.context.proposal);
    expect(plan.signatures).not.toBe(f.context.signatures);
    expect(f.simulate).toHaveBeenCalledWith({
      proposal,
      sender: payer.address,
      packedSignatures: plan.packedSignatures,
    });
    expect(decodeFunctionData({ abi: safeAbi, data: plan.simulation.data })).toEqual({
      functionName: "execTransaction",
      args: [
        ownerC.address,
        123n,
        "0x1234",
        0,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        plan.packedSignatures,
      ],
    });
    expect(f.calls.map((call) => call.method)).toEqual([
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
    ]);
  });

  it("captures caller proposal/signatures before a held inspection can mutate them", async () => {
    const f = fixture();
    const hold = deferred<ProposalInspectionSnapshot>();
    f.inspect.mockImplementationOnce(() => hold.promise);
    const preparing = prepareBrowserExecution(f.context);
    await vi.waitFor(() => expect(f.inspect).toHaveBeenCalledOnce());
    f.context.proposal.transaction.value = "999";
    const entry = f.context.signatures[0];
    if (!entry) throw new Error("Missing signature");
    entry.signature = `0x${"00".repeat(65)}`;
    hold.resolve(state);
    const plan = await preparing;
    expect(plan.proposal).toEqual(proposal);
    expect(plan.signatures).toEqual(signatures.slice(0, 2));
  });

  it("bounds approvals before contacting wallet or API", async () => {
    const f = fixture();
    f.context.signatures = Array.from({ length: 257 }, () => signatures[0]).filter(
      (entry) => entry !== undefined,
    );
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(/256/);
    expect(f.calls).toHaveLength(0);
    expect(f.inspect).not.toHaveBeenCalled();
  });

  it("validates every extra signature even after a quorum exists", async () => {
    const f = fixture();
    const first = signatures[0];
    if (!first) throw new Error("Missing signature");
    f.context.signatures = [
      ...f.context.signatures,
      { owner: ownerC.address, signature: first.signature },
    ];
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(/every approval/);
    expect(f.simulate).not.toHaveBeenCalled();
  });

  it.each(["owner removed", "insufficient threshold", "duplicate signature"])(
    "refuses %s before simulation",
    async (change) => {
      const f = fixture();
      if (change === "owner removed")
        f.setState({ ...state, owners: [ownerB.address, ownerC.address] });
      if (change === "insufficient threshold") f.setState({ ...state, threshold: 3 });
      if (change === "duplicate signature")
        f.context.signatures = [...f.context.signatures, ...f.context.signatures.slice(0, 1)];
      await expect(prepareBrowserExecution(f.context)).rejects.toBeInstanceOf(AppError);
      expect(f.simulate).not.toHaveBeenCalled();
    },
  );

  it("observes queued lifecycle cancellation after recovery before starting simulation RPC", async () => {
    const f = fixture();
    f.inspect.mockImplementationOnce(async () => {
      setTimeout(() => f.setCurrent(false), 0);
      return structuredClone(state);
    });
    await expect(prepareBrowserExecution(f.context)).rejects.toBeInstanceOf(AppError);
    expect(f.simulate).not.toHaveBeenCalled();
  });

  it("checks wallet identity/chain before any account inspection", async () => {
    const f = fixture();
    f.setChain(1);
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(/network changed/);
    expect(f.inspect).not.toHaveBeenCalled();
  });

  it.each(["nonce", "chain", "safe", "hash"])(
    "refuses initial inspection %s mismatch",
    async (change) => {
      const f = fixture();
      const bad = structuredClone(state);
      if (change === "nonce") bad.nonce = "8";
      if (change === "chain") bad.chainId = 1;
      if (change === "safe") bad.safe = ownerA.address;
      if (change === "hash") bad.contractHash = hash;
      f.setState(bad);
      await expect(prepareBrowserExecution(f.context)).rejects.toBeInstanceOf(AppError);
      expect(f.simulate).not.toHaveBeenCalled();
    },
  );

  it.each([
    "sender",
    "data",
    "nonce",
    "chain",
    "safe",
    "hash",
    "runtime block",
    "runtime safe",
    "runtime version",
  ])("refuses returned %s mismatch", async (change) => {
    const f = fixture();
    f.simulate.mockImplementationOnce(async (body) => {
      const bad = f.response(body);
      if (change === "sender") bad.sender = ownerA.address;
      if (change === "data") bad.data = "0x1234";
      if (change === "nonce") bad.state.nonce = "8";
      if (change === "chain") bad.state.chainId = 1;
      if (change === "safe") bad.state.safe = ownerA.address;
      if (change === "hash") bad.state.contractHash = hash;
      if (change === "runtime block") bad.attestation.blockNumber = "124";
      if (change === "runtime safe") bad.attestation.safe = ownerA.address;
      if (change === "runtime version") bad.attestation.version = "1.4.1";
      return bad;
    });
    await expect(prepareBrowserExecution(f.context)).rejects.toBeInstanceOf(AppError);
    expect(sendCalls(f.calls)).toHaveLength(0);
  });

  it.each(["owner removed", "repacked quorum"])(
    "revalidates all records against returned state: %s",
    async (change) => {
      const f = fixture();
      f.simulate.mockImplementationOnce(async (body) => {
        const result = f.response(body);
        if (change === "owner removed") result.state.owners = [ownerB.address, ownerC.address];
        else result.state.threshold = 1;
        return result;
      });
      await expect(prepareBrowserExecution(f.context)).rejects.toBeInstanceOf(AppError);
      expect(sendCalls(f.calls)).toHaveLength(0);
    },
  );

  it("refuses changed final wallet identity without weakening owner signing rules", async () => {
    const f = fixture();
    f.simulate.mockImplementationOnce(async (body) => {
      f.setAccount(ownerA.address);
      return f.response(body);
    });
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(/account or network changed/);
  });

  it.each(["gasPrice", "gasToken", "refundReceiver"] as const)(
    "preserves but refuses browser refund field %s",
    async (field) => {
      const f = fixture();
      f.context.proposal = createProposal({
        chainId: proposal.chainId,
        safe: proposal.safe,
        transaction: {
          ...proposal.transaction,
          [field]: field === "gasPrice" ? "1" : ownerA.address,
        },
      });
      const captured = structuredClone(f.context.proposal);
      await expect(prepareBrowserExecution(f.context)).rejects.toThrow(/without Safe gas refunds/);
      expect(f.context.proposal).toEqual(captured);
      expect(f.calls).toHaveLength(0);
    },
  );
});

describe("single wallet submission and accepted hash lifecycle", () => {
  it("sends exact legacy fields once after persistence callback; block advancement/owner ordering alone does not change review", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    f.setState({ ...state, blockNumber: "124", owners: [...state.owners].reverse() });
    f.simulate.mockImplementation(async (body) => ({ ...f.response(body), blockHash: hash }));
    const before = vi.fn(() => {
      f.order.push("before-send");
    });
    const result = await submitBrowserExecution(f.context, reviewed, before);
    expect(result.status).toBe("submitted");
    expect(before).toHaveBeenCalledOnce();
    expect(f.order.slice(-2)).toEqual(["before-send", "eth_sendTransaction"]);
    expect(sendCalls(f.calls)).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: payer.address,
            to: proposal.safe,
            data: reviewed.simulation.data,
            value: "0x0",
            gas: "0x3d090",
            gasPrice: "0x3b9aca00",
            chainId: "0x7a69",
            type: "0x0",
          },
        ],
      },
    ]);
  });

  it.each([
    "owners",
    "threshold",
    "version",
    "proxy hash",
    "singleton",
    "singleton hash",
    "variant",
    "sender",
  ])("requires review again for material %s change without sending", async (change) => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    if (change === "owners") f.setState({ ...state, owners: [...state.owners, payer.address] });
    if (change === "threshold") f.setState({ ...state, threshold: 1 });
    if (change === "version") f.setState({ ...state, version: "1.4.1" });
    if (change === "sender") {
      f.setAccount(ownerA.address);
      f.context.wallet = { account: ownerA.address, chainId: proposal.chainId };
    }
    f.simulate.mockImplementation(async (body) => {
      const result = f.response(body);
      if (change === "gas") result.gas = "250001";
      if (change === "fee") result.gasPrice = "1000000001";
      if (change === "proxy hash") result.attestation.proxyCodeHash = hash;
      if (change === "singleton") result.attestation.singleton = ownerA.address;
      if (change === "singleton hash") result.attestation.singletonCodeHash = hash;
      if (change === "variant") result.attestation.variant = "SafeL2";
      return result;
    });
    const before = vi.fn();
    await expect(submitBrowserExecution(f.context, reviewed, before)).resolves.toMatchObject({
      status: "changed",
    });
    expect(before).not.toHaveBeenCalled();
    expect(sendCalls(f.calls)).toHaveLength(0);
  });

  it.each(["gas", "gasPrice"] as const)(
    "refuses a service response that changes the reviewed %s",
    async (field) => {
      const f = fixture();
      const reviewed = await prepareBrowserExecution(f.context);
      f.simulate.mockImplementation(async (body) => ({ ...f.response(body), [field]: "999999" }));
      await expect(submitBrowserExecution(f.context, reviewed, vi.fn())).rejects.toThrow(
        /reviewed outer gas/,
      );
      expect(sendCalls(f.calls)).toHaveLength(0);
    },
  );

  it("rechecks the exact reviewed gas and price instead of chasing a moving quote", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    f.simulate.mockImplementation(async (body) => {
      const frame = z
        .object({ outerGasLimit: z.string().optional(), outerGasPrice: z.string().optional() })
        .parse(body);
      return {
        ...f.response(body),
        gas: frame.outerGasLimit ?? "250001",
        gasPrice: frame.outerGasPrice ?? "1000000001",
      };
    });
    const before = vi.fn();
    await expect(submitBrowserExecution(f.context, reviewed, before)).resolves.toMatchObject({
      status: "submitted",
    });
    expect(f.simulate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        outerGasLimit: reviewed.simulation.gas,
        outerGasPrice: reviewed.simulation.gasPrice,
      }),
    );
    expect(sendCalls(f.calls)).toHaveLength(1);
    expect(before).toHaveBeenCalledTimes(1);
  });

  it("stops cancelled held preflight before any send or pending-attempt callback", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    const hold = deferred<ProposalInspectionSnapshot>();
    f.inspect.mockImplementationOnce(() => hold.promise);
    const before = vi.fn();
    const submitting = submitBrowserExecution(f.context, reviewed, before);
    await vi.waitFor(() => expect(f.inspect).toHaveBeenCalledTimes(2));
    f.setCurrent(false);
    hold.resolve(state);
    await expect(submitting).rejects.toBeInstanceOf(AppError);
    expect(before).not.toHaveBeenCalled();
    expect(sendCalls(f.calls)).toHaveLength(0);
  });

  it("rechecks wallet identity immediately before submission after fresh preparation", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    f.changeAccountOnRead(5, ownerA.address);
    const before = vi.fn();
    await expect(submitBrowserExecution(f.context, reviewed, before)).rejects.toThrow(
      /account or network changed/,
    );
    expect(before).not.toHaveBeenCalled();
    expect(sendCalls(f.calls)).toHaveLength(0);
  });

  it("requires renewed review for a newly signed canonical proposal rather than sending it under an old plan", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    const changed = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "124" },
    });
    f.context.proposal = changed;
    f.context.signatures = await Promise.all(
      [ownerA, ownerB].map(async (owner) => ({
        owner: owner.address,
        signature: await owner.signTypedData(safeTypedData(changed)),
      })),
    );
    f.setState({ ...state, contractHash: changed.safeTxHash });
    const before = vi.fn();
    await expect(submitBrowserExecution(f.context, reviewed, before)).resolves.toMatchObject({
      status: "changed",
      plan: { proposal: changed },
    });
    expect(before).not.toHaveBeenCalled();
    expect(sendCalls(f.calls)).toHaveLength(0);
  });

  it("does not request submission if pending-attempt persistence refuses before sending", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    const failure = new AppError("Pending attempt could not be saved");
    const before = vi.fn(() => {
      throw failure;
    });
    await expect(submitBrowserExecution(f.context, reviewed, before)).rejects.toBe(failure);
    expect(before).toHaveBeenCalledOnce();
    expect(sendCalls(f.calls)).toHaveLength(0);
  });
  it("returns a late accepted hash with original plan even after view/account invalidation", async () => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    const hold = deferred<unknown>();
    f.send.mockImplementationOnce(() => hold.promise);
    const before = vi.fn();
    const submitting = submitBrowserExecution(f.context, reviewed, before);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    f.setCurrent(false);
    f.setAccount(ownerA.address);
    f.context.proposal.transaction.value = "999";
    hold.resolve(hash);
    await expect(submitting).resolves.toMatchObject({
      status: "submitted",
      transactionHash: hash,
      plan: { proposal, simulation: { sender: payer.address } },
    });
    expect(before).toHaveBeenCalledOnce();
    expect(sendCalls(f.calls)).toHaveLength(1);
  });

  it.each([
    { name: "4001", error: { code: 4001 }, kind: "rejected" },
    { name: "nested4001", error: { code: -32603, cause: { code: 4001 } }, kind: "rejected" },
    { name: "invalid params", error: { code: -32602 }, kind: "unknown" },
    { name: "method missing", error: { code: -32601 }, kind: "unknown" },
    { name: "transport", error: new Error("private provider detail"), kind: "unknown" },
    {
      name: "timeout",
      error: { name: "TimeoutError", message: "private timeout" },
      kind: "unknown",
    },
    { name: "string code", error: { code: "4001" }, kind: "unknown" },
  ])("classifies $name safely with no fallback or retry", async ({ error, kind }) => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    f.send.mockRejectedValueOnce(error);
    const before = vi.fn();
    const submitted = submitBrowserExecution(f.context, reviewed, before);
    await expect(submitted).rejects.toMatchObject({ name: "WalletSubmissionError", kind });
    await expect(submitted).rejects.not.toThrow(/private/);
    expect(before).toHaveBeenCalledOnce();
    expect(sendCalls(f.calls)).toHaveLength(1);
    expect(
      f.calls.some((call) =>
        ["wallet_sendTransaction", "personal_sign", "eth_signTypedData_v4"].includes(call.method),
      ),
    ).toBe(false);
  });

  it.each([
    undefined,
    null,
    4,
    {},
    "0x",
    `0x${"ab".repeat(31)}`,
    `0x${"ab".repeat(33)}`,
    `0xgg${"ab".repeat(31)}`,
  ])("treats malformed hash %# as an unknown submission", async (returned) => {
    const f = fixture();
    const reviewed = await prepareBrowserExecution(f.context);
    f.send.mockResolvedValueOnce(returned);
    await expect(submitBrowserExecution(f.context, reviewed, vi.fn())).rejects.toMatchObject({
      kind: "unknown",
    });
    expect(sendCalls(f.calls)).toHaveLength(1);
  });

  it.each([hash, `0x${"AB".repeat(32)}`, `0x${"00".repeat(32)}`])(
    "retains exact32-byte hash syntax %# without claiming inclusion",
    async (returned) => {
      const f = fixture();
      const reviewed = await prepareBrowserExecution(f.context);
      f.send.mockResolvedValueOnce(returned);
      await expect(submitBrowserExecution(f.context, reviewed, vi.fn())).resolves.toMatchObject({
        status: "submitted",
        transactionHash: returned.toLowerCase(),
      });
    },
  );

  it("does not expose raw provider messages in either submission error class", () => {
    expect(new WalletSubmissionError("unknown").message).not.toMatch(/private/);
    expect(new WalletSubmissionError("rejected")).toBeInstanceOf(AppError);
  });
});

async function nativeBatchFixture() {
  const f = fixture();
  const batch = createNativeBatchProposal({
    chainId: proposal.chainId,
    safe: proposal.safe,
    nonce: "7",
    payments: [
      { to: ownerB.address, value: "1" },
      { to: ownerC.address, value: "2" },
    ],
  });
  const proof: NativeBatchRuntimeProof = {
    chainId: proposal.chainId,
    address: NATIVE_BATCH_HELPER.address,
    codeHash: NATIVE_BATCH_HELPER.codeHash,
    blockNumber: "123",
    blockHash: `0x${"12".repeat(32)}`,
  };
  f.context.proposal = batch.proposal;
  f.context.signatures = await Promise.all(
    [ownerA, ownerB].map(async (owner) => ({
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(batch.proposal)),
    })),
  );
  f.setState({ ...state, contractHash: batch.proposal.safeTxHash, nativeBatchRuntime: proof });
  f.simulate.mockImplementation(async (body) => ({
    ...f.response(body),
    nativeBatchRuntime: proof,
  }));
  return { ...f, proof, batch };
}

describe("native batch browser execution evidence", () => {
  it("requires inspection helper evidence before simulation and does not request a send", async () => {
    const f = await nativeBatchFixture();
    f.setState({ ...state, contractHash: f.batch.proposal.safeTxHash });
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow("batch helper code");
    expect(f.simulate).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("requires simulation helper evidence even with a valid inspection proof", async () => {
    const f = await nativeBatchFixture();
    f.simulate.mockImplementation(async (body) => ({
      ...f.response(body),
      state: { ...state, contractHash: f.batch.proposal.safeTxHash },
    }));
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow("batch helper code");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("refuses a mismatched helper block instead of admitting another context", async () => {
    const f = await nativeBatchFixture();
    f.simulate.mockImplementation(async (body) => ({
      ...f.response(body),
      nativeBatchRuntime: { ...f.proof, blockHash: `0x${"34".repeat(32)}` },
    }));
    await expect(prepareBrowserExecution(f.context)).rejects.toThrow(
      "invalid execution simulation",
    );
    expect(f.send).not.toHaveBeenCalled();
  });
  it("allows fresh proof blocks with identical helper identity and sends exactly once with outer value zero", async () => {
    const f = await nativeBatchFixture();
    const plan = await prepareBrowserExecution(f.context);
    const nextProof: NativeBatchRuntimeProof = {
      ...f.proof,
      blockNumber: "124",
      blockHash: `0x${"34".repeat(32)}`,
    };
    f.setState({
      ...state,
      contractHash: f.batch.proposal.safeTxHash,
      blockNumber: "124",
      nativeBatchRuntime: nextProof,
    });
    f.simulate.mockImplementation(async (body) => ({
      ...f.response(body),
      blockHash: nextProof.blockHash,
      nativeBatchRuntime: nextProof,
    }));
    const result = await submitBrowserExecution(f.context, plan, vi.fn());
    expect(result.status).toBe("submitted");
    expect(f.send).toHaveBeenCalledOnce();
    const sent = sendCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ params: [{ to: proposal.safe, value: "0x0" }] });
  });
});
