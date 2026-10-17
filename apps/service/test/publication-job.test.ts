import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, encodeProposalEnvelope, proposalPublisherAbi, safeAbi } from "@safu/core";
import { eoaSignaturePublisherAbi } from "@safu/core/approval-publication";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import {
  PUBLICATION_JOB_LIMITS,
  publicationJobHandleSchema,
  publicationJobResponseSchema,
  type PublicationJobScope,
} from "@safu/core/publication-jobs";
import type { PublicationBucket } from "../src/publication-mirror.js";
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    fetch() {
      throw new Error("Use workerd for the Durable Object adapter");
    }
  },
}));
import {
  PublicationJobController,
  type PublicationJobState,
  type PublicationJobStorage,
} from "../src/publication-job.js";

const hash = (value: bigint) => toHex(value, { size: 32 });
const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const runtime: Hex = "0x6000";
const owner = privateKeyToAccount(hash(1n));
const otherOwner = privateKeyToAccount(hash(2n));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: owner.address,
    value: "7",
    data: "0x010203",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const deployment = publisherDeploymentSchema.parse({
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: proposalPublisher,
    runtimeHash: keccak256(runtime),
    deploymentBlock: "1",
    deploymentBlockHash: hash(1n),
  },
  approvalPublisher: {
    address: approvalPublisher,
    runtimeHash: keccak256(runtime),
    deploymentBlock: "2",
    deploymentBlockHash: hash(2n),
  },
  policy: { confirmations: 2, maxBlocksPerJob: 100 },
});
const scope: PublicationJobScope = { chainId: 31337, safe };
const rpcUrl = "http://127.0.0.1:8545/";
const proposalSelection = { transactionHash: hash(100n), logIndex: 0 };
const request = (path: string, method = "GET", input?: unknown) =>
  new Request(`https://publication${path}`, {
    method,
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
function rpcFixture() {
  const knownProposals = new Map([[proposal.transaction.nonce, proposal]]);
  const envelope = encodeProposalEnvelope(proposal);
  function makeLog(height: bigint, transactionHash: Hex, address: Hex, topics: Hex[], data: Hex) {
    return {
      address,
      topics,
      data,
      removed: false,
      transactionHash,
      blockHash: hash(height),
      blockNumber: toHex(height),
      logIndex: "0x0",
      transactionIndex: "0x0",
    };
  }
  const logs = [
    makeLog(
      4n,
      proposalSelection.transactionHash,
      proposalPublisher,
      z.array(z.string().transform((value): Hex => `0x${value.slice(2)}`)).parse(
        encodeEventTopics({
          abi: proposalPublisherAbi,
          eventName: "ProposalPublished",
          args: {
            safe,
            claimedSafeTxHash: proposal.safeTxHash,
            envelopeHash: keccak256(envelope),
          },
        }),
      ),
      encodeAbiParameters([{ type: "bytes" }], [envelope]),
    ),
  ];
  let head = 25n;
  const changed = new Set<bigint>();
  const calls: { method: string; params: unknown }[] = [];
  let hook: ((method: string) => Promise<void> | void) | undefined;
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push({ method, params });
          await hook?.(method);
          const args = z.array(z.unknown()).parse(params ?? []);
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return toHex(head);
          if (method === "eth_getCode") return runtime;
          if (method === "eth_getBlockByNumber") {
            const height = BigInt(z.string().parse(args[0]));
            return {
              number: toHex(height),
              hash: changed.has(height) ? hash(9999n) : hash(height),
              gasLimit: "0x1000000",
              transactions: [],
            };
          }
          if (method === "eth_getTransactionReceipt") {
            const log = logs.find((entry) => entry.transactionHash === args[0]);
            return log
              ? {
                  transactionHash: log.transactionHash,
                  blockNumber: log.blockNumber,
                  blockHash: log.blockHash,
                  transactionIndex: "0x0",
                  status: "0x1",
                  logs: [log],
                }
              : null;
          }
          if (method === "eth_getLogs") {
            const filter = z
              .object({
                address: z.string(),
                fromBlock: z.string(),
                toBlock: z.string(),
                topics: z.array(z.string()),
              })
              .parse(args[0]);
            return logs.filter(
              (log) =>
                log.address === filter.address &&
                BigInt(log.blockNumber) >= BigInt(filter.fromBlock) &&
                BigInt(log.blockNumber) <= BigInt(filter.toBlock) &&
                filter.topics.every((topic, index) => topic === log.topics[index]),
            );
          }
          if (method === "eth_call") {
            const call = z
              .object({
                data: z
                  .string()
                  .regex(/^0x[0-9a-f]+$/)
                  .transform((value): Hex => `0x${value.slice(2)}`),
              })
              .parse(args[0]);
            const decoded = decodeFunctionData({ abi: safeAbi, data: call.data });
            const { functionName } = decoded;
            if (functionName === "VERSION")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: "1.5.0" });
            if (functionName === "nonce")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: 0n });
            if (functionName === "getOwners")
              return encodeFunctionResult({
                abi: safeAbi,
                functionName,
                result: [owner.address, otherOwner.address],
              });
            if (functionName === "getThreshold")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: 2n });
            if (functionName === "getTransactionHash")
              return encodeFunctionResult({
                abi: safeAbi,
                functionName,
                result:
                  decoded.functionName === "getTransactionHash"
                    ? (knownProposals.get(decoded.args[9].toString())?.safeTxHash ?? hash(999n))
                    : hash(999n),
              });
          }
          throw new Error(`Unexpected fixture RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return {
    client,
    calls,
    logs,
    changed,
    proposal: (nonce: bigint, height: bigint) => {
      const next = createProposal({
        chainId: 31337,
        safe,
        transaction: { ...proposal.transaction, nonce: nonce.toString() },
      });
      knownProposals.set(next.transaction.nonce, next);
      const alternateEnvelope = encodeProposalEnvelope(next);
      logs.push(
        makeLog(
          height,
          hash(100n + nonce),
          proposalPublisher,
          z.array(z.string().transform((value): Hex => `0x${value.slice(2)}`)).parse(
            encodeEventTopics({
              abi: proposalPublisherAbi,
              eventName: "ProposalPublished",
              args: {
                safe,
                claimedSafeTxHash: next.safeTxHash,
                envelopeHash: keccak256(alternateEnvelope),
              },
            }),
          ),
          encodeAbiParameters([{ type: "bytes" }], [alternateEnvelope]),
        ),
      );
    },
    head: (value: bigint) => {
      head = value;
    },
    hook: (value: typeof hook) => {
      hook = value;
    },
    approval: async (signer = owner, height = 5n, transactionHash = hash(101n)) => {
      const signature = await signer.sign({ hash: proposal.safeTxHash });
      logs.push(
        makeLog(
          height,
          transactionHash,
          approvalPublisher,
          z.array(z.string().transform((value): Hex => `0x${value.slice(2)}`)).parse(
            encodeEventTopics({
              abi: eoaSignaturePublisherAbi,
              eventName: "EoaSignaturePublishedV1",
              args: {
                safe,
                claimedSafeTxHash: proposal.safeTxHash,
                claimedOwner: signer.address,
              },
            }),
          ),
          encodeAbiParameters([{ type: "bytes" }], [signature]),
        ),
      );
    },
  };
}
function fixture(options: { bucketMissing?: boolean } = {}) {
  const rpc = rpcFixture();
  let stored: PublicationJobState | undefined;
  let now = Date.now();
  let alarm = now;
  let counter = 0;
  let gate = Promise.resolve();
  const storage: PublicationJobStorage = {
    read: async () => structuredClone(stored),
    write: async (value) => {
      stored = structuredClone(value);
    },
    atomic: async (action) => {
      const previous = gate;
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      let transaction = structuredClone(stored);
      try {
        const result = await action({
          read: async () => structuredClone(transaction),
          write: async (value) => {
            transaction = structuredClone(value);
          },
        });
        stored = transaction;
        return result;
      } finally {
        release();
      }
    },
    alarm: async (at) => {
      alarm = at;
    },
  };
  const objects = new Map<string, Uint8Array>();
  let failPut = 0;
  let failRead = false;
  let puts = 0;
  let putHook: (() => Promise<void>) | undefined;
  const bucket: PublicationBucket = {
    get: async (key) => {
      if (failRead) throw new Error("Fixture bucket unavailable");
      const value = objects.get(key);
      return value
        ? {
            size: value.byteLength,
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(value.slice());
                controller.close();
              },
            }),
          }
        : null;
    },
    put: async (key, value) => {
      puts += 1;
      expect(
        stored?.objects.some((entry) => entry.key === key && entry.bytes === value.byteLength),
      ).toBe(true);
      await putHook?.();
      if (puts === failPut) throw new Error("Fixture put failed after reservation");
      if (!objects.has(key)) objects.set(key, value.slice());
    },
  };
  const factory = (_url: string, _signal: AbortSignal) => rpc.client;
  const uuid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
  const makeController = () =>
    new PublicationJobController(
      storage,
      options.bucketMissing ? undefined : bucket,
      factory,
      () => now,
      uuid,
    );
  let controller = makeController();
  return {
    rpc,
    storage,
    objects,
    controller: () => controller,
    state: () => structuredClone(stored),
    time: () => now,
    advance: (milliseconds: number = PUBLICATION_JOB_LIMITS.intervalMs) => {
      now += milliseconds;
    },
    due: () => {
      now = Math.max(now, alarm);
    },
    restart: () => {
      controller = makeController();
    },
    failPut: (number: number) => {
      failPut = number;
    },
    failRead: (value: boolean) => {
      failRead = value;
    },
    puts: () => puts,
    putHook: (hook: typeof putHook) => {
      putHook = hook;
    },
    alarmAt: () => alarm,
    start: (selectedScope: PublicationJobScope = scope, configured = deployment) =>
      controller.fetch(
        request("/start", "POST", { scope: selectedScope, deployment: configured, rpcUrl }),
      ),
    read: (id: string, offset = 0) => controller.fetch(request(`/read?id=${id}&offset=${offset}`)),
    retain: (approvals: { transactionHash: Hex; logIndex: number }[] = []) =>
      controller.fetch(
        request("/retain", "POST", {
          deployment,
          rpcUrl,
          request: { chainId: 31337, proposal: proposalSelection, approvals },
        }),
      ),
    alarm: async () => {
      now = Math.max(now, alarm);
      await controller.alarm();
    },
  };
}
async function start(
  f: ReturnType<typeof fixture>,
  selectedScope: Parameters<typeof f.start>[0] = scope,
  configured = deployment,
) {
  const response = await f.start(selectedScope, configured);
  expect(response.status).toBe(200);
  return publicationJobHandleSchema.parse(await response.json());
}
async function page(f: ReturnType<typeof fixture>, id: string) {
  f.advance();
  const response = await f.read(id);
  expect(response.status).toBe(200);
  return publicationJobResponseSchema.parse(await response.json());
}

describe("persisted publication jobs", () => {
  it("paces alarms by at least one second while a source operation remains active", async () => {
    const f = fixture();
    await start(f);
    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.rpc.hook((method) => {
      if (method === "eth_getLogs") {
        entered();
        return held;
      }
    });
    const running = f.alarm();
    await ready;
    try {
      f.advance(1001);
      await f.controller().alarm();
      expect(f.alarmAt()).toBeGreaterThanOrEqual(f.time() + 1000);
      f.due();
      await f.controller().alarm();
      expect(f.alarmAt()).toBeGreaterThanOrEqual(f.time() + 1000);
    } finally {
      release();
      await running;
    }
  });

  it.each([4n, 5n, 25n])(
    "rechecks source/head %s after held archive writes before acknowledging retention",
    async (height) => {
      const f = fixture();
      if (height === 5n) await f.rpc.approval();
      let release = () => {};
      let entered = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      f.putHook(async () => {
        entered();
        await held;
      });
      const pending = f.retain(height === 5n ? [{ transactionHash: hash(101n), logIndex: 0 }] : []);
      await ready;
      f.rpc.changed.add(height);
      release();
      const response = await pending;
      expect(response.status).not.toBe(200);
      expect(f.objects.size).toBe(2);
      expect(f.state()?.objects).toHaveLength(2);
      expect(f.state()?.reservedBytes).toBeGreaterThan(0);
    },
  );
  it("hydrates only two records per read and exposes the next offset", async () => {
    const f = fixture();
    f.rpc.proposal(1n, 5n);
    f.rpc.proposal(2n, 6n);
    const handle = await start(f);
    await f.alarm();
    const first = await page(f, handle.jobId);
    expect(first.records).toHaveLength(2);
    expect(first.nextOffset).toBe(2);
    f.advance();
    const response = await f.read(handle.jobId, 2);
    expect(response.status).toBe(200);
    const second = publicationJobResponseSchema.parse(await response.json());
    expect(second.records).toHaveLength(1);
    expect(second.records[0]?.proposal.transaction.nonce).toBe("2");
    expect(second.nextOffset).toBeNull();
  });
  it("captures a finite confirmed range, mirrors one page per alarm, and hydrates after controller restart", async () => {
    const f = fixture();
    const handle = await start(f);
    expect(f.state()?.jobs[0]).toMatchObject({
      from: "1",
      to: "24",
      cursor: "1",
      state: "running",
    });
    await f.alarm();
    expect(f.state()?.jobs[0]).toMatchObject({ cursor: "11", state: "running" });
    expect(f.objects.size).toBe(2);
    const persisted = JSON.stringify(f.state());
    expect(persisted).not.toContain("safu.proposal.v1");
    expect(persisted).not.toContain('transaction":');
    f.restart();
    const result = await page(f, handle.jobId);
    expect(result.records[0]?.proposal).toEqual(proposal);
    expect(result.records[0]?.status).toBe("retained-candidate");
    expect(result.records[0]?.proposalReference).toEqual({
      ...proposalSelection,
      chainId: 31337,
      publisher: proposalPublisher,
    });
    f.advance();
    await f.alarm();
    await f.alarm();
    const complete = await page(f, handle.jobId);
    expect(complete.state).toBe("complete");
    expect(complete.coverage).toMatchObject({ complete: true, toBlock: "24", nextFromBlock: "25" });
  });

  it("preserves completed pagination handles across same-head starts after fresh attestation without extending expiry", async () => {
    const f = fixture();
    f.rpc.proposal(1n, 5n);
    f.rpc.proposal(2n, 6n);
    const original = await start(f);
    await f.alarm();
    await f.alarm();
    await f.alarm();
    const firstPage = await page(f, original.jobId);
    expect(firstPage.state).toBe("complete");
    expect(firstPage.nextOffset).toBe(2);
    const objects = f.state()?.objects;
    const reservedBytes = f.state()?.reservedBytes;
    const calls = f.rpc.calls.length;
    f.advance();
    const repeated = await start(f);
    f.advance();
    const again = await start(f);
    expect(repeated).toEqual(original);
    expect(again).toEqual(original);
    expect(f.state()?.jobs).toHaveLength(1);
    expect(f.state()?.objects).toEqual(objects);
    expect(f.state()?.reservedBytes).toBe(reservedBytes);
    expect(
      f.rpc.calls.slice(calls).filter((call) => call.method === "eth_blockNumber"),
    ).toHaveLength(2);
    f.advance();
    const response = await f.read(original.jobId, 2);
    expect(response.status).toBe(200);
    const lastPage = publicationJobResponseSchema.parse(await response.json());
    expect(lastPage.records[0]?.proposal.transaction.nonce).toBe("2");
    expect(lastPage.expiresAt).toBe(original.expiresAt);
  });

  it("fresh start after completion captures a new confirmed head", async () => {
    const f = fixture();
    const old = await start(f);
    await f.alarm();
    await f.alarm();
    await f.alarm();
    f.rpc.head(35n);
    f.advance();
    const fresh = await start(f);
    expect(fresh.jobId).not.toBe(old.jobId);
    expect(f.state()?.jobs.find((job) => job.id === fresh.jobId)?.to).toBe("34");
    expect(f.state()?.jobs.find((job) => job.id === old.jobId)).toBeUndefined();
    expect((await f.read(old.jobId)).status).toBe(404);
  });

  it("reclaims completed same-scope slots across more than sixteen fresh heads without resetting archive quotas", async () => {
    const f = fixture();
    const ids = new Set<string>();
    let initialObjects: PublicationJobState["objects"] | undefined;
    let initialBytes: number | undefined;
    async function complete(id: string, remaining = 3): Promise<void> {
      if (f.state()?.jobs.find((entry) => entry.id === id)?.state === "complete") return;
      expect(remaining).toBeGreaterThan(0);
      await f.alarm();
      return complete(id, remaining - 1);
    }
    async function cycle(index: number): Promise<void> {
      if (index === 20) return;
      f.rpc.head(BigInt(6 + index));
      f.advance();
      const fresh = await start(f);
      expect(ids.has(fresh.jobId)).toBe(false);
      ids.add(fresh.jobId);
      expect(f.state()?.jobs).toHaveLength(1);
      expect(f.state()?.jobs[0]?.to).toBe(String(5 + index));
      await complete(fresh.jobId);
      initialObjects ??= f.state()?.objects;
      initialBytes ??= f.state()?.reservedBytes;
      expect(f.state()?.objects).toEqual(initialObjects);
      expect(f.state()?.reservedBytes).toBe(initialBytes);
      return cycle(index + 1);
    }
    const started = f.time();
    await cycle(0);
    expect(ids.size).toBe(20);
    expect(initialObjects).toHaveLength(2);
    expect(f.time() - started).toBeLessThan(PUBLICATION_JOB_LIMITS.ttlMs);
  });

  it("evicts only the oldest terminal slot at capacity while preserving active handles and archive reservations", async () => {
    const f = fixture();
    await start(f);
    await f.alarm();
    const state = f.state();
    if (!state?.jobs[0]) throw new Error("Missing job");
    const template = state.jobs[0];
    state.jobs = Array.from({ length: 16 }, (_, index) => ({
      ...template,
      id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      scope: { ...scope, fromBlock: String(index + 2) },
      expires: f.time() + 100_000 + (16 - index) * 1000,
      state: index < 14 ? (index % 2 === 0 ? "running" : "reorg") : "stopped",
    }));
    await f.storage.write(state);
    f.advance();
    const handle = await start(f);
    const current = f.state();
    expect(current?.jobs).toHaveLength(16);
    expect(current?.jobs.find((job) => job.id === handle.jobId)?.to).toBe("24");
    expect(current?.jobs.map((job) => job.id)).toEqual([
      ...state.jobs.slice(0, 15).map((job) => job.id),
      handle.jobId,
    ]);
    expect(current?.objects).toEqual(state.objects);
    expect(current?.reservedBytes).toBe(state.reservedBytes);
    expect((await f.read(state.jobs[15]?.id ?? "")).status).toBe(404);
  });

  it("retains terminal handles when refreshing cannot attest the new head", async () => {
    const f = fixture();
    const handle = await start(f);
    await f.alarm();
    await f.alarm();
    await f.alarm();
    f.rpc.changed.add(1n);
    f.advance();
    expect((await f.start()).status).not.toBe(200);
    expect(f.state()?.jobs.map((job) => job.id)).toEqual([handle.jobId]);
  });

  it.each([false, true])(
    "uses a recent bounded window at a head beyond 2000 blocks, selected proposal: %s",
    async (selected) => {
      const f = fixture();
      f.rpc.head(2025n);
      f.rpc.proposal(1n, 2018n);
      await f.rpc.approval(owner, 2022n, hash(900n));
      const configured = { ...deployment, policy: { ...deployment.policy, maxBlocksPerJob: 10 } };
      const handle = await start(
        f,
        { ...scope, ...(selected ? { proposal: proposalSelection } : {}) },
        configured,
      );
      expect(f.state()?.jobs[0]).toMatchObject({ from: "2015", to: "2024", limited: false });
      await f.alarm();
      const result = await page(f, handle.jobId);
      expect(result.state).toBe("complete");
      expect(result.coverage).toMatchObject({ fromBlock: "2015", toBlock: "2024", complete: true });
      expect(result.records).toHaveLength(1);
      if (selected) {
        expect(result.records[0]?.proposal).toEqual(proposal);
        expect(result.records[0]?.inclusion.blockNumber).toBe("4");
        expect(result.records[0]?.approvals).toHaveLength(1);
      } else {
        expect(result.records[0]?.proposal.transaction.nonce).toBe("1");
        expect(result.records[0]?.inclusion.blockNumber).toBe("2018");
      }
      const scans = f.rpc.calls.filter((call) => call.method === "eth_getLogs");
      expect(scans).toHaveLength(1);
      expect(scans[0]?.params).toMatchObject([{ fromBlock: toHex(2015n), toBlock: toHex(2024n) }]);
    },
  );

  it("reuses an identical running scope without additional source requests", async () => {
    const f = fixture();
    const first = await start(f);
    const count = f.rpc.calls.length;
    const second = await start(f);
    expect(second.jobId).toBe(first.jobId);
    expect(f.rpc.calls).toHaveLength(count);
  });

  it("preserves and reuses an identical reorg scope without source requests", async () => {
    const f = fixture();
    const first = await start(f);
    const state = f.state();
    if (!state?.jobs[0]) throw new Error("Missing job");
    state.jobs[0].state = "reorg";
    await f.storage.write(state);
    const count = f.rpc.calls.length;
    const second = await start(f);
    expect(second.jobId).toBe(first.jobId);
    expect(f.rpc.calls).toHaveLength(count);
    expect(f.state()?.jobs).toHaveLength(1);
  });

  it.each(["stopped", "cancelled"] as const)(
    "replaces an unexpired %s job of the same scope",
    async (stateName) => {
      const f = fixture();
      const previous = await start(f);
      const state = f.state();
      if (!state?.jobs[0]) throw new Error("Missing job");
      state.jobs[0].state = stateName;
      await f.storage.write(state);
      f.rpc.head(35n);
      f.advance();
      const fresh = await start(f);
      expect(fresh.jobId).not.toBe(previous.jobId);
      expect(f.state()?.jobs).toHaveLength(1);
      expect(f.state()?.jobs[0]?.to).toBe("34");
    },
  );

  it("marks a bounded window incomplete and accepts explicit continuation", async () => {
    const f = fixture();
    const configured = { ...deployment, policy: { ...deployment.policy, maxBlocksPerJob: 10 } };
    const handle = await start(f, { ...scope, fromBlock: "1" }, configured);
    await f.alarm();
    const result = await page(f, handle.jobId);
    expect(result).toMatchObject({
      state: "stopped",
      reason: "window_limit",
      coverage: { fromBlock: "1", toBlock: "10", nextFromBlock: "11", complete: false },
    });
    f.advance();
    await start(f, { ...scope, fromBlock: "11" }, configured);
    expect(f.state()?.jobs[1]).toMatchObject({ from: "11", to: "20" });
  });

  it("combines distinct owners across approval pages, preserving full references", async () => {
    const f = fixture();
    await f.rpc.approval(owner, 5n, hash(101n));
    await f.rpc.approval(owner, 15n, hash(102n));
    await f.rpc.approval(otherOwner, 16n, hash(103n));
    const handle = await start(f, { ...scope, proposal: proposalSelection });
    await f.alarm();
    await f.alarm();
    const result = await page(f, handle.jobId);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.approvals).toEqual([
      { chainId: 31337, publisher: approvalPublisher, transactionHash: hash(101n), logIndex: 0 },
      { chainId: 31337, publisher: approvalPublisher, transactionHash: hash(103n), logIndex: 0 },
    ]);
  });

  it("retains idempotently and reserves exact unique keys before puts", async () => {
    const f = fixture();
    expect((await f.retain()).status).toBe(200);
    const reserved = f.state()?.reservedBytes;
    expect(f.state()?.objects).toHaveLength(2);
    f.advance();
    expect((await f.retain()).status).toBe(200);
    expect(f.state()?.reservedBytes).toBe(reserved);
    expect(f.puts()).toBe(2);
    expect(f.state()).not.toHaveProperty("request");
  });

  it("conservatively charges partial failed writes and never advances the page", async () => {
    const f = fixture();
    const handle = await start(f);
    f.failPut(2);
    await f.alarm();
    expect(f.objects.size).toBe(1);
    expect(f.state()?.objects).toHaveLength(2);
    expect(f.state()?.jobs[0]).toMatchObject({
      cursor: "1",
      records: [],
      state: "stopped",
      reason: "archive_unavailable",
    });
    const charged = f.state()?.reservedBytes;
    f.advance();
    expect((await f.retain()).status).toBe(200);
    expect(f.state()?.reservedBytes).toBe(charged);
    expect((await page(f, handle.jobId)).coverage.complete).toBe(false);
  });

  it("refuses new unique objects at both count and byte limits without a quota partial commit", async () => {
    const f = fixture();
    await start(f);
    const initial = f.state();
    if (!initial) throw new Error("Missing state");
    const object = (index: number, size: number) => ({
      key: `publication/v1/evidence/${hash(BigInt(index)).slice(2)}`,
      bytes: size,
    });
    await f.controller().reserve(Array.from({ length: 64 }, (_, index) => object(index, 1)));
    await expect(f.controller().reserve([object(100, 1)])).rejects.toThrow(/storage_limit/);
    expect(f.state()?.objects).toHaveLength(64);
    await f.storage.write(initial);
    await f
      .controller()
      .reserve(Array.from({ length: 16 }, (_, index) => object(index, 1024 * 1024)));
    await expect(f.controller().reserve([object(100, 1)])).rejects.toThrow(/storage_limit/);
    expect(f.state()?.reservedBytes).toBe(16 * 1024 * 1024);
    await expect(f.controller().reserve([object(0, 2)])).rejects.toThrow();
  });

  it("bucket absence refuses jobs before RPC; missing or corrupted objects refuse hydration", async () => {
    const missing = fixture({ bucketMissing: true });
    expect((await missing.start()).status).toBe(503);
    expect(missing.rpc.calls).toHaveLength(0);
    const f = fixture();
    const handle = await start(f);
    await f.alarm();
    const entries = [...f.objects];
    f.objects.clear();
    f.advance();
    expect((await f.read(handle.jobId)).status).toBe(503);
    for (const [key, value] of entries) f.objects.set(key, value);
    const key = entries[0]?.[0];
    if (!key) throw new Error("Missing object");
    f.objects.set(key, new Uint8Array([1, 2]));
    f.advance();
    expect((await f.read(handle.jobId)).status).not.toBe(200);
  });

  it("reorg between alarms clears references and visibly restarts original coverage", async () => {
    const f = fixture();
    const handle = await start(f);
    await f.alarm();
    expect(f.state()?.jobs[0]?.records).toHaveLength(1);
    f.rpc.changed.add(10n);
    await f.alarm();
    expect(f.state()?.jobs[0]).toMatchObject({
      state: "reorg",
      reason: "reorg",
      records: [],
      cursor: "1",
      generation: 1,
    });
    expect(f.objects.size).toBe(2);
    const observed = await page(f, handle.jobId);
    expect(observed.records).toHaveLength(0);
    expect(observed.coverage.complete).toBe(false);
    f.rpc.changed.delete(10n);
    await f.alarm();
    expect(f.state()?.jobs[0]).toMatchObject({ state: "running", cursor: "11" });
  });

  it("reorg discovered while reading never serves retained inclusion", async () => {
    const f = fixture();
    const handle = await start(f);
    await f.alarm();
    f.rpc.changed.add(10n);
    const result = await page(f, handle.jobId);
    expect(result.state).toBe("reorg");
    expect(result.records).toHaveLength(0);
    expect(result.coverage.nextFromBlock).toBe("1");
  });

  it("rechecks a selected proposal newer than the current approval-page anchor", async () => {
    const f = fixture();
    const source = f.rpc.logs[0];
    if (!source) throw new Error("Missing proposal source");
    source.blockNumber = toHex(22n);
    source.blockHash = hash(22n);
    const handle = await start(f, { ...scope, proposal: proposalSelection });
    await f.alarm();
    expect(f.state()?.jobs[0]?.anchor?.blockNumber).toBe("11");
    expect(f.state()?.jobs[0]?.records[0]?.inclusion.blockNumber).toBe("22");
    f.rpc.changed.add(22n);
    const result = await page(f, handle.jobId);
    expect(result.state).toBe("reorg");
    expect(result.records).toHaveLength(0);
    expect(result.coverage.complete).toBe(false);
  });

  it("cancellation aborts an active page and generation prevents stale checkpoint writes", async () => {
    const f = fixture();
    const handle = await start(f);
    let unblock = () => {};
    let entered = () => {};
    const waiting = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.rpc.hook((method) => {
      if (method === "eth_getLogs") {
        entered();
        return waiting;
      }
    });
    const running = f.alarm();
    await ready;
    expect((await f.start({ ...scope, fromBlock: "2" })).status).toBe(409);
    expect(
      (await f.controller().fetch(request(`/cancel?id=${handle.jobId}`, "DELETE"))).status,
    ).toBe(204);
    unblock();
    await running;
    expect(f.state()?.jobs[0]).toMatchObject({
      state: "cancelled",
      cursor: "1",
      records: [],
      generation: 1,
    });
    expect(f.objects.size).toBe(0);
    const reads = f.rpc.calls.length;
    await f.alarm();
    expect(f.rpc.calls).toHaveLength(reads);
  });

  it("cancellation during persisted selection prevents all subsequent provider and archive work", async () => {
    const f = fixture();
    const handle = await start(f);
    const read = f.storage.read;
    let reads = 0;
    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.storage.read = async () => {
      const value = await read();
      reads += 1;
      if (reads === 2) {
        entered();
        await held;
      }
      return value;
    };
    const running = f.alarm();
    await ready;
    const calls = f.rpc.calls.length;
    expect(
      (await f.controller().fetch(request(`/cancel?id=${handle.jobId}`, "DELETE"))).status,
    ).toBe(204);
    release();
    await running;
    expect(f.rpc.calls).toHaveLength(calls);
    expect(f.objects.size).toBe(0);
    expect(f.state()?.jobs[0]).toMatchObject({
      state: "cancelled",
      records: [],
      cursor: "1",
      generation: 1,
    });
  });

  it("expired jobs disappear while durable quota remains after restart", async () => {
    const f = fixture();
    const handle = await start(f);
    await f.alarm();
    const quota = f.state()?.reservedBytes;
    f.advance(PUBLICATION_JOB_LIMITS.ttlMs);
    expect((await f.read(handle.jobId)).status).toBe(410);
    f.restart();
    await f.alarm();
    expect(f.state()?.jobs).toHaveLength(0);
    expect(f.state()?.reservedBytes).toBe(quota);
  });

  it("rejects foreign configuration, caller URLs, unknown fields and malformed paging", async () => {
    const f = fixture();
    await Promise.all(
      [
        { scope, deployment, rpcUrl: "https://example.com/" },
        { scope, deployment, rpcUrl: "http://localhost:8545/?key=value" },
        { scope, deployment, rpcUrl, objects: [] },
        { scope, deployment: { ...deployment, chainId: 1 }, rpcUrl },
      ].map(async (input) => {
        expect((await f.controller().fetch(request("/start", "POST", input))).status).toBe(400);
      }),
    );
    expect(f.rpc.calls).toHaveLength(0);
    const handle = await start(f);
    await Promise.all(
      ["offset=-1", "offset=01", "offset=65", "offset=0&offset=1", "rpcUrl=http://evil"].map(
        async (suffix) => {
          expect(
            (await f.controller().fetch(request(`/read?id=${handle.jobId}&${suffix}`))).status,
          ).toBe(400);
        },
      ),
    );
    f.advance();
    expect(
      (
        await f.controller().fetch(
          request("/start", "POST", {
            scope,
            deployment: {
              ...deployment,
              proposalPublisher: { ...deployment.proposalPublisher, runtimeHash: hash(777n) },
            },
            rpcUrl,
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("limits live jobs before RPC and schedules scopes fairly", async () => {
    const f = fixture();
    const first = await start(f);
    f.advance();
    const second = await start(f, { ...scope, fromBlock: "2" });
    await f.alarm();
    await f.alarm();
    expect(f.state()?.jobs.find((job) => job.id === first.jobId)?.cursor).toBe("11");
    expect(f.state()?.jobs.find((job) => job.id === second.jobId)?.cursor).toBe("12");
    const state = f.state();
    if (!state?.jobs[0]) throw new Error("Missing job");
    const template = state.jobs[0];
    state.jobs = Array.from({ length: 16 }, (_, index) => ({
      ...template,
      id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      scope: { ...scope, fromBlock: String(index + 2) },
      state: index % 2 === 0 ? "running" : "reorg",
    }));
    await f.storage.write(state);
    f.advance();
    const calls = f.rpc.calls.length;
    expect((await f.start()).status).toBe(429);
    expect(f.rpc.calls).toHaveLength(calls);
  });

  it("a page exceeding the scanner budget cannot advance or become an empty successful page", async () => {
    const f = fixture();
    const handle = await start(f);
    const original = f.rpc.logs[0];
    if (!original) throw new Error("Missing fixture log");
    f.rpc.logs.push(
      ...Array.from({ length: 32 }, (_, index) => ({
        ...original,
        transactionHash: hash(BigInt(index + 200)),
      })),
    );
    await f.alarm();
    expect(f.state()?.jobs[0]).toMatchObject({ state: "stopped", cursor: "1", records: [] });
    expect((await page(f, handle.jobId)).coverage.complete).toBe(false);
    expect(f.objects.size).toBe(0);
  });

  it("the whole-operation deadline stops a held source and all later receipt or archive work", async () => {
    const f = fixture();
    await start(f);
    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.rpc.hook((method) => {
      if (method === "eth_getLogs") {
        entered();
        return held;
      }
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const running = f.alarm();
      await ready;
      const calls = f.rpc.calls.length;
      await vi.advanceTimersByTimeAsync(PUBLICATION_JOB_LIMITS.operationMs);
      await running;
      expect(f.state()?.jobs[0]).toMatchObject({ state: "stopped", cursor: "1", records: [] });
      release();
      await Promise.resolve();
      await Promise.resolve();
      expect(f.rpc.calls).toHaveLength(calls);
      expect(f.objects.size).toBe(0);
    } finally {
      release();
      vi.useRealTimers();
    }
  });
});
