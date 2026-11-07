import {
  verifyNativeExecutedTransaction,
  nativeExecutedTransactionDetail,
} from "../src/native-execution-detail.js";
import { nativeExecutionAttachmentSchema } from "@safu/core/native-coordination";
import { nativeExecutedTransactionDetailSchema } from "@safu/core";
import type { nativeCoordinationStore } from "../src/native-coordination-store.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { timingSafeEqual } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { URL as NodeURL } from "node:url";
import { join } from "node:path";
import { createApp } from "../src/index.js";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  numberToHex,
  toEventSelector,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  safeAbi,
  createProposal,
  encodeExecuteTransaction,
  validateOwnerSignatures,
  type SafeProposal,
  type ProposalInspectionSnapshot,
} from "@safu/core";
import { z } from "zod";
import { inspectNativeProposal } from "../src/native-coordination-inspection.js";
import {
  NativeCoordinationController,
  NATIVE_COORDINATION_NAME,
} from "../src/native-coordination-http.js";
import {
  nativeCoordinationRecordSchema,
  nativeCoordinationListSchema,
  nativeCoordinationWriteSchema,
  nativeCoordinationScopeSchema,
  NATIVE_COORDINATION_LIMITS,
  type NativeCoordinationScope,
} from "@safu/core/native-coordination";
import {
  CoordinationSqlite,
  coordinationSafe,
  coordinationSubmission,
  coordinationInspection,
  coordinationProposal,
  coordinationOwners,
} from "./native-coordination-sqlite.js";

import { NATIVE_SAFE_INFO_ENVELOPE_BYTES } from "../src/native-safe-info.js";

const key = Buffer.alloc(32, 7).toString("base64url");
const scope = nativeCoordinationScopeSchema.parse({ chainId: 31337, safe: coordinationSafe });
const base = `https://native.test/api/native/v1/chains/${scope.chainId}/safes/${scope.safe}/proposals`;
function safeInfoEnvelope(selected: NativeCoordinationScope = scope) {
  return {
    scope: selected,
    info: {
      address: selected.safe,
      nonce: "7",
      threshold: 2,
      owners: coordinationOwners.map(({ address }) => address),
      singleton: "0x2222222222222222222222222222222222222222",
      modules: [],
      fallbackHandler: zeroAddress,
      guard: zeroAddress,
      version: "1.5.0",
    },
  };
}
const close: (() => void)[] = [];
afterEach(() => {
  for (const action of close.splice(0).reverse()) action();
});
function fixture(file?: string) {
  const database = new CoordinationSqlite(file);
  close.push(() => database.close());
  const time = { now: 1_000_000 };
  const alarms = {
    at: null as number | null,
    get: vi.fn(async (): Promise<number | null> => alarms.at),
    set: vi.fn(async (at: number) => {
      alarms.at = at;
    }),
    delete: vi.fn(async () => {
      alarms.at = null;
    }),
  };
  const inspect = vi.fn<
    (proposal: SafeProposal, signal: AbortSignal) => Promise<ProposalInspectionSnapshot>
  >(async (proposal) => coordinationInspection(proposal));
  const readSafeInfo = vi.fn<
    (selected: NativeCoordinationScope, signal: AbortSignal) => Promise<unknown>
  >(async (selected, signal) => {
    signal.throwIfAborted();
    return safeInfoEnvelope(selected);
  });
  const verifyExecution = vi.fn<Parameters<typeof nativeCoordinationStore>[1]["verifyExecution"]>(
    async () => {
      throw new Error("Execution detail profile unavailable in this fixture.");
    },
  );
  const controllers: NativeCoordinationController[] = [];
  const getByName = vi.fn((name: string) => {
    expect(name).toBe(NATIVE_COORDINATION_NAME);
    return {
      fetch: (request: Request) => {
        const controller = controllers.at(-1);
        if (!controller) throw new Error("Missing controller");
        return controller.fetch(request);
      },
    };
  });
  const env = {
    SAFU_NATIVE_COORDINATION_ENABLED: "1",
    SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "0",
    NATIVE_COORDINATION_API_KEY: key,
    SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([scope]),
    NATIVE_COORDINATION: { getByName },
  };
  const restart = () => {
    const controller = new NativeCoordinationController(database, env, {
      verifyExecution,
      now: () => time.now,
      inspect,
      readSafeInfo,
      equal: timingSafeEqual,
      alarms,
    });
    controllers.push(controller);
    return controller;
  };
  restart();
  const app = createApp({ now: () => time.now, nativeCredentialEqual: timingSafeEqual });
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
  const request = (url = base, init: RequestInit = {}) =>
    app.request(new Request(url, { ...init, headers: init.headers ?? headers }), undefined, env);
  const direct = (url = base, init: RequestInit = {}, lifetime = 10_000) => {
    const controller = controllers.at(-1);
    if (!controller) throw new Error("Missing controller");
    return controller.fetch(
      new Request(url, {
        ...init,
        headers: { ...headers, "x-safu-native-deadline": String(time.now + lifetime) },
      }),
    );
  };
  return {
    database,
    time,
    alarms,
    inspect,
    readSafeInfo,
    verifyExecution,
    env,
    getByName,
    restart,
    request,
    direct,
    headers,
    app,
  };
}

describe("configured native HTTP consumer", () => {
  it("roundtrips actual fetch requests through routing/controller/SQLite, independent owners and restart", async () => {
    const f = fixture(),
      submission = await coordinationSubmission();
    const response = await f.request(base, { method: "POST", body: JSON.stringify(submission) });
    expect(response.status).toBe(201);
    const original = nativeCoordinationWriteSchema.parse(await response.json());
    const second = await coordinationSubmission(submission.proposal, 1);
    const confirmation = {
      schemaVersion: "safu.native-confirm.v1",
      scope,
      safeTxHash: submission.proposal.safeTxHash,
      confirmation: second.confirmation,
    };
    expect(
      (
        await f.request(`${base}/${submission.proposal.safeTxHash}/confirmations`, {
          method: "POST",
          body: JSON.stringify(confirmation),
        })
      ).status,
    ).toBe(200);
    f.restart();
    const detail = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(detail.proposal).toEqual(submission.proposal);
    expect(detail.confirmations.map(({ owner, signature }) => ({ owner, signature }))).toEqual(
      [submission.confirmation, second.confirmation].sort((a, b) => a.owner.localeCompare(b.owner)),
    );
    expect(detail.expiresAt).toBe(original.record.expiresAt);
    const page = nativeCoordinationListSchema.parse(await (await f.request()).json());
    expect(page.coverage).toBe("retained-native-records");
    expect(page.results).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain(submission.proposal.transaction.data);
    expect(f.inspect).toHaveBeenCalledTimes(2); // detail/list never start RPC
    expect(f.alarms.set).toHaveBeenCalledTimes(1);
    expect(f.getByName.mock.calls.every(([name]) => name === NATIVE_COORDINATION_NAME)).toBe(true);
    const retry = nativeCoordinationWriteSchema.parse(
      await (await f.request(base, { method: "POST", body: JSON.stringify(submission) })).json(),
    );
    expect(retry.created).toBe(false);
    expect(retry.record).toEqual(detail);
  });
  it("gates default-off/config/key/scope before body, binding, SQL and inspection", async () => {
    const f = fixture();
    expect((await f.app.request(base, {}, {})).status).toBe(404);
    expect(
      (await f.app.request(base, {}, { ...f.env, SAFU_NATIVE_COORDINATION_ENABLED: "true" }))
        .status,
    ).toBe(404);
    await Promise.all(
      [
        { ...f.env, NATIVE_COORDINATION_API_KEY: "bad" },
        { ...f.env, SAFU_NATIVE_COORDINATION_SCOPES_JSON: "[]" },
        { ...f.env, SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([scope, scope]) },
        {
          ...f.env,
          SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify(
            Array.from({ length: 17 }, (_, index) => ({
              chainId: 31337,
              safe: `0x${BigInt(index + 100)
                .toString(16)
                .padStart(40, "0")}`,
            })),
          ),
        },
        { ...f.env, SAFU_NATIVE_COORDINATION_SCOPES_JSON: " ".repeat(4097) },
      ].map(async (env) => {
        expect((await f.app.request(base, { headers: f.headers }, env)).status).toBe(503);
      }),
    );
    await Promise.all(
      [
        "",
        `Bearer ${Buffer.alloc(32, 8).toString("base64url")}`,
        `Bearer ${key}, Bearer ${key}`,
      ].map(async (authorization) => {
        expect((await f.request(base, { headers: { Authorization: authorization } })).status).toBe(
          401,
        );
      }),
    );
    expect(
      (
        await f.request(
          base.replace(coordinationSafe, "0x2222222222222222222222222222222222222222"),
        )
      ).status,
    ).toBe(403);
    expect(f.getByName).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });
  it("rechecks auth internally, refuses unknown/repeated queries and path/body disagreement", async () => {
    const f = fixture(),
      submission = await coordinationSubmission();
    const controller = f.restart();
    expect((await controller.fetch(new Request(base))).status).toBe(401);
    await Promise.all(
      ["?limit=1&limit=2", "?executed=false", "?limit=101", "?cursor=%7B", "?nonceGte=-1"].map(
        async (query) => {
          expect((await f.request(base + query)).status).toBe(400);
        },
      ),
    );
    expect((await f.request(base + "/anything")).status).toBe(404);
    expect((await f.request(base, { method: "DELETE" })).status).toBe(405);
    const mismatch = {
      ...submission,
      proposal: coordinationProposal({}, "0x2222222222222222222222222222222222222222"),
    };
    expect((await f.request(base, { method: "POST", body: JSON.stringify(mismatch) })).status).toBe(
      400,
    );
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });
  it("persists the one attempt budget across controller restart and refuses without changing capacities", async () => {
    const f = fixture();
    const secondScope = "0x2222222222222222222222222222222222222222";
    f.env.SAFU_NATIVE_COORDINATION_SCOPES_JSON = JSON.stringify([
      scope,
      { ...scope, safe: secondScope },
    ]);
    await Array.from({ length: 30 }).reduce<Promise<void>>(async (previous, _, i) => {
      await previous;
      if (i === 15) f.restart();
      expect(
        (await f.direct(i % 2 === 0 ? base : base.replace(coordinationSafe, secondScope))).status,
      ).toBe(200);
    }, Promise.resolve());
    const refused = await f.direct();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: "native_rate_limited" } });
    f.time.now += 60_000;
    expect((await f.direct()).status).toBe(200);
    f.time.now--;
    expect((await f.direct()).status).toBe(503);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });
  it("refuses malformed/oversized bodies, unsigned/wrong-owner input and preserves empty alarms", async () => {
    const f = fixture(),
      submission = await coordinationSubmission();
    expect((await f.request(base, { method: "POST", body: "{" })).status).toBe(400);
    expect(
      (
        await f.request(base, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "text/plain" },
          body: "{}",
        })
      ).status,
    ).toBe(415);
    expect(
      (await f.request(base, { method: "POST", body: " ".repeat(1024 * 1024 + 1) })).status,
    ).toBe(413);
    expect(
      (
        await f.request(base, {
          method: "POST",
          body: JSON.stringify({
            ...submission,
            confirmation: { ...submission.confirmation, signature: `0x${"00".repeat(65)}` },
          }),
        })
      ).status,
    ).toBe(422);
    expect(f.alarms.set).not.toHaveBeenCalled();
    expect(nativeCoordinationListSchema.parse(await (await f.request()).json()).count).toBe(0);
  });
  it("retains raw inspection occupancy after timeout and never commits late results", async () => {
    const f = fixture(),
      submission = await coordinationSubmission();
    const releases: (() => void)[] = [];
    f.inspect.mockImplementation(async (subject) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return coordinationInspection(subject);
    });
    const init = { method: "POST", body: JSON.stringify(submission) };
    const responses = await Promise.all([f.direct(base, init, 30), f.direct(base, init, 30)]);
    expect(responses.map((r) => r.status)).toEqual([504, 504]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const busy = await f.direct(base, init);
    expect(busy.status).toBe(429);
    expect(await busy.json()).toMatchObject({ error: { code: "native_admission_busy" } });
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(f.alarms.set).not.toHaveBeenCalled();
    for (const release of releases) release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nativeCoordinationListSchema.parse(await (await f.request()).json()).count).toBe(0);
  });
  it("drains divergent parallel Safe reads before admitting another physical inspection wave", async () => {
    const f = fixture();
    let rpcCalls = 0,
      fields = 0;
    const failVersions: (() => void)[] = [],
      releaseSiblings: (() => void)[] = [];
    const client = createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            rpcCalls++;
            if (method === "eth_chainId") return "0x7a69";
            if (method === "eth_blockNumber") return "0x7b";
            if (method !== "eth_call") throw new Error("Unexpected fixture method");
            const call = z
              .object({ data: z.templateLiteral(["0x", z.string()]) })
              .parse(params?.[0]);
            const decoded = decodeFunctionData({ abi: safeAbi, data: call.data });
            fields++;
            if (decoded.functionName === "VERSION")
              return new Promise<string>((_complete, reject) => {
                failVersions.push(() => reject(new Error("Synthetic first-field rejection")));
              });
            return new Promise<string>((complete) => releaseSiblings.push(() => complete("0x")));
          },
        },
        { retryCount: 0 },
      ),
    });
    f.inspect.mockImplementation((proposal, signal) =>
      inspectNativeProposal(proposal, client, signal),
    );
    const left = await coordinationSubmission(coordinationProposal({ value: "31" }));
    const right = await coordinationSubmission(coordinationProposal({ value: "32" }));
    const third = await coordinationSubmission(coordinationProposal({ value: "33" }));
    try {
      const pending = [left, right].map((input) =>
        f.direct(base, { method: "POST", body: JSON.stringify(input) }, 80),
      );
      await vi.waitUntil(() => fields === 8, { timeout: 1000, interval: 1 });
      for (const fail of failVersions) fail();
      const responses = await Promise.all(pending);
      const beforeThird = rpcCalls;
      const busy = await f.direct(base, { method: "POST", body: JSON.stringify(third) }, 80);
      expect(busy.status).toBe(429);
      expect(await busy.json()).toMatchObject({ error: { code: "native_admission_busy" } });
      expect(rpcCalls).toBe(beforeThird);
      expect(responses.map((response) => response.status)).toEqual([504, 504]);
      expect(releaseSiblings).toHaveLength(6);
      expect(f.alarms.set).not.toHaveBeenCalled();
    } finally {
      for (const fail of failVersions) fail();
      for (const release of releaseSiblings) release();
      await new Promise((complete) => setTimeout(complete, 0));
    }
    expect(nativeCoordinationListSchema.parse(await (await f.request()).json()).count).toBe(0);
    f.inspect.mockImplementation(async (proposal) => coordinationInspection(proposal));
    expect((await f.direct(base, { method: "POST", body: JSON.stringify(third) })).status).toBe(
      201,
    );
  });
  it.each(["eth_chainId", "eth_blockNumber"])(
    "drains an aborted %s method and starts no later RPC",
    async (heldMethod) => {
      const input = await coordinationSubmission();
      const signal = new AbortController();
      const methods: string[] = [];
      let release: (() => void) | undefined,
        settled = false;
      const client = createPublicClient({
        transport: custom(
          {
            request: async ({ method }) => {
              methods.push(method);
              if (method === heldMethod)
                await new Promise<void>((complete) => {
                  release = complete;
                });
              if (method === "eth_chainId") return "0x7a69";
              if (method === "eth_blockNumber") return "0x7b";
              throw new Error("No later RPC may begin after abort");
            },
          },
          { retryCount: 0 },
        ),
      });
      const outcome = inspectNativeProposal(input.proposal, client, signal.signal).then(
        () => {
          settled = true;
          return "resolved";
        },
        () => {
          settled = true;
          return "rejected";
        },
      );
      await vi.waitUntil(() => release !== undefined, { timeout: 1000, interval: 1 });
      signal.abort();
      await new Promise((complete) => setTimeout(complete, 0));
      expect(settled).toBe(false);
      release?.();
      expect(await outcome).toBe("rejected");
      expect(methods).toEqual(
        heldMethod === "eth_chainId" ? ["eth_chainId"] : ["eth_chainId", "eth_blockNumber"],
      );
    },
  );
  it("repairs missing postcommit alarms on retry/restart without renewing identity", async () => {
    const f = fixture(),
      submission = await coordinationSubmission();
    f.alarms.set.mockRejectedValueOnce(new Error("Synthetic alarm write failure"));
    const uncertain = await f.request(base, { method: "POST", body: JSON.stringify(submission) });
    expect(uncertain.status).toBe(503);
    expect(await uncertain.json()).toMatchObject({ error: { code: "native_commit_uncertain" } });
    expect(
      f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()?.records,
    ).toBe(1);
    f.restart();
    const record = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(f.alarms.at).not.toBeNull();
    const retried = nativeCoordinationWriteSchema.parse(
      await (await f.request(base, { method: "POST", body: JSON.stringify(submission) })).json(),
    );
    expect(retried.created).toBe(false);
    expect(retried.record).toEqual(record);
    f.time.now = record.expiresAt;
    expect((await f.request(`${base}/${submission.proposal.safeTxHash}`)).status).toBe(410);
    f.time.now += NATIVE_COORDINATION_LIMITS.expiredIdentityMs;
    await f.restart().alarm();
    expect(f.alarms.at).toBeNull();
    expect(
      f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()?.records,
    ).toBe(0);
  });
  it("reads canonical bytes from a fresh disk connection and serializes concurrent first-alarm repair", async () => {
    const directory = mkdtempSync(join(tmpdir(), "safu-native-http-"));
    close.push(() => rmSync(directory, { recursive: true, force: true }));
    const file = join(directory, "native.sqlite"),
      f = fixture(file);
    const first = await coordinationSubmission(),
      second = await coordinationSubmission(first.proposal, 1);
    const responses = await Promise.all(
      [first, second].map((input) =>
        f.request(base, { method: "POST", body: JSON.stringify(input) }),
      ),
    );
    expect(responses.map((response) => response.status).toSorted()).toEqual([200, 201]);
    expect(f.alarms.set).toHaveBeenCalledTimes(1);
    const resumed = fixture(file);
    const result = nativeCoordinationRecordSchema.parse(
      await (await resumed.request(`${base}/${first.proposal.safeTxHash}`)).json(),
    );
    expect(result.proposal).toEqual(first.proposal);
    expect(result.confirmations).toHaveLength(2);
    expect(resumed.inspect).not.toHaveBeenCalled();
    expect(resumed.alarms.set).toHaveBeenCalledTimes(1);
  });
  it("keeps SQL failures and synchronous wall-age rollback distinct from admission refusals", async () => {
    const f = fixture(),
      input = await coordinationSubmission();
    f.database.afterStatement = (query) => {
      if (query.startsWith("INSERT INTO native_coordination_proposals"))
        throw new Error("Synthetic private provider/storage detail");
    };
    const failed = await f.request(base, { method: "POST", body: JSON.stringify(input) });
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private provider");
    expect(f.alarms.set).not.toHaveBeenCalled();
    expect(
      f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()?.records,
    ).toBe(0);
    f.database.afterStatement = (query) => {
      if (query.startsWith("INSERT INTO native_coordination_proposals")) f.time.now += 10001;
    };
    expect((await f.request(base, { method: "POST", body: JSON.stringify(input) })).status).toBe(
      409,
    );
    expect(
      f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()?.records,
    ).toBe(0);
    expect(f.alarms.set).not.toHaveBeenCalled();
    f.database.afterStatement = undefined;
  });
  it("recovers a failed rate-table initialization on the same controller without resetting storage", async () => {
    const f = fixture();
    const execute = f.database.sql.exec;
    let failures = 0;
    f.database.sql.exec = (query, ...bindings) => {
      if (failures === 0 && query.startsWith("CREATE TABLE IF NOT EXISTS native_http_rate")) {
        failures++;
        throw new Error("Synthetic rate-table initialization failure");
      }
      return execute(query, ...bindings);
    };

    const failed = await f.direct();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error: { code: "native_unavailable", message: "Native coordination request failed." },
    });
    expect(
      f.database.connection
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='native_http_rate'")
        .get(),
    ).toBeUndefined();
    const originalMeta = f.database.connection
      .prepare("SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1")
      .get();
    expect(originalMeta).toEqual({ revision: 0, records: 0, bytes: 0, scopes: 0 });

    const recovered = await f.direct();
    expect(recovered.status).toBe(200);
    expect(nativeCoordinationListSchema.parse(await recovered.json())).toMatchObject({
      count: 0,
      results: [],
      scope,
    });
    expect(
      f.database.connection
        .prepare("SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1")
        .get(),
    ).toEqual(originalMeta);
    expect(
      f.database.connection.prepare("SELECT start,count FROM native_http_rate WHERE id=1").get(),
    ).toEqual({ start: f.time.now, count: 1 });
    expect(failures).toBe(1);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.get).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
    expect(f.alarms.delete).not.toHaveBeenCalled();
  });
  it.each([
    { headers: { "Content-Type": "text/plain" }, status: 415, code: "content_type" },
    { headers: { "Content-Length": "1048577" }, status: 413, code: "body_too_large" },
  ])("returns $code while retaining untouched-body cleanup slots", async (refusal) => {
    const f = fixture(),
      controller = f.restart(),
      responses: Response[] = [],
      settlements: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
    const bodies = [0, 1].map(() => {
      const pull = vi.fn();
      const cancel = vi.fn(
        () => new Promise<void>((resolve, reject) => settlements.push({ resolve, reject })),
      );
      return {
        pull,
        cancel,
        body: new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 }),
      };
    });
    vi.useFakeTimers();
    const pending = bodies.map(({ body }) => {
      const headers = new Headers(f.headers);
      for (const [name, value] of Object.entries(refusal.headers))
        if (value !== undefined) headers.set(name, value);
      headers.set("x-safu-native-deadline", String(f.time.now + 10000));
      const init = {
        method: "POST",
        body,
        duplex: "half",
        headers,
      };
      return controller.fetch(new Request(base, init)).then((response) => {
        responses.push(response);
        return response;
      });
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(responses.map((response) => response.status)).toEqual([
        refusal.status,
        refusal.status,
      ]);
      const refusalBodies = await Promise.all(responses.map((response) => response.json()));
      for (const body of refusalBodies)
        expect(body).toEqual({
          error: { code: refusal.code, message: "Native coordination request failed." },
        });
      for (const body of bodies) {
        expect(body.pull).not.toHaveBeenCalled();
        expect(body.cancel).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ code: refusal.code, status: refusal.status }),
        );
      }
      const busy = await f.direct();
      expect(busy.status).toBe(429);
      expect(await busy.json()).toMatchObject({ error: { code: "native_busy" } });
      expect(settlements).toHaveLength(2);
      settlements[0]?.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect((await f.direct()).status).toBe(200);
      settlements[1]?.reject(new Error("Synthetic cancellation refusal"));
      await vi.advanceTimersByTimeAsync(0);
      const recovered = await Promise.all([f.direct(), f.direct()]);
      expect(recovered.map((response) => response.status)).toEqual([200, 200]);
      const recoveredBodies = await Promise.all(recovered.map((response) => response.json()));
      for (const body of recoveredBodies)
        expect(nativeCoordinationListSchema.parse(body)).toMatchObject({
          count: 0,
          revision: 0,
          results: [],
        });
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.readSafeInfo).not.toHaveBeenCalled();
      expect(f.verifyExecution).not.toHaveBeenCalled();
      expect(f.alarms.set).not.toHaveBeenCalled();
    } finally {
      for (const settlement of settlements) settlement.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await Promise.all(pending);
      vi.useRealTimers();
    }
  });
  it("holds two abandoned body work slots until cancellation actually settles", async () => {
    const f = fixture(),
      releases: (() => void)[] = [];
    const createBody = () =>
      new ReadableStream<Uint8Array>(
        { cancel: () => new Promise<void>((resolve) => releases.push(resolve)) },
        { highWaterMark: 0 },
      );
    const pending = [createBody(), createBody()].map((body) => {
      const init = { method: "POST", body, duplex: "half" };
      return f.direct(base, init, 30);
    });
    expect((await Promise.all(pending)).map((response) => response.status)).toEqual([504, 504]);
    expect((await f.direct()).status).toBe(429);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
    expect(releases).toHaveLength(2);
    for (const release of releases) release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await f.direct()).status).toBe(200);
  });
  it("returns the five-second body error while deferred cancellation retains both raw permits", async () => {
    const f = fixture(),
      releases: (() => void)[] = [],
      responses: Response[] = [];
    const bodies = [0, 1].map(
      () =>
        new ReadableStream<Uint8Array>(
          {
            cancel: () => new Promise<void>((complete) => releases.push(complete)),
          },
          { highWaterMark: 0 },
        ),
    );
    vi.useFakeTimers();
    const pending = bodies.map((body) => {
      const init = { method: "POST", body, duplex: "half" };
      return f.direct(base, init).then((response) => {
        responses.push(response);
        return response;
      });
    });
    try {
      await vi.advanceTimersByTimeAsync(4999);
      expect(responses).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(responses).toHaveLength(2);
      expect(responses.map((response) => response.status)).toEqual([400, 400]);
      expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
        { error: { code: "body_timeout", message: "Native coordination request failed." } },
        { error: { code: "body_timeout", message: "Native coordination request failed." } },
      ]);
      expect(releases).toHaveLength(2);
      const busy = await f.direct();
      expect(busy.status).toBe(429);
      expect(await busy.json()).toMatchObject({ error: { code: "native_busy" } });
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.alarms.set).not.toHaveBeenCalled();
      releases[0]?.();
      await vi.advanceTimersByTimeAsync(0);
      expect((await f.direct()).status).toBe(200);
      releases[1]?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(nativeCoordinationListSchema.parse(await (await f.direct()).json()).count).toBe(0);
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.alarms.set).not.toHaveBeenCalled();
    } finally {
      await vi.advanceTimersByTimeAsync(5000);
      for (const release of releases) release();
      await Promise.all(pending);
      vi.useRealTimers();
    }
  });
  it("never admits a valid body delivered after the body response deadline by an uncooperative pipe", async () => {
    const f = fixture(),
      input = await coordinationSubmission();
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const body = new ReadableStream<Uint8Array>();
    let release: () => void = () => {};
    const held = new Promise<void>((complete) => {
      release = complete;
    });
    const pipe = vi.spyOn(body, "pipeTo").mockImplementation(async (destination) => {
      await held; // Synthetic transport intentionally ignores the supplied abort signal.
      const writer = destination.getWriter();
      await writer.write(bytes);
      await writer.close();
    });
    vi.useFakeTimers();
    const init = { method: "POST", body, duplex: "half" };
    const pending = f.direct(base, init);
    try {
      await vi.advanceTimersByTimeAsync(5000);
      const response = await pending;
      expect(pipe).toHaveBeenCalledOnce();
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "body_timeout" } });
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.alarms.set).not.toHaveBeenCalled();
      expect(nativeCoordinationListSchema.parse(await (await f.direct()).json()).count).toBe(0);
    } finally {
      release();
      await vi.advanceTimersByTimeAsync(0);
      await pending;
      vi.useRealTimers();
    }
  });
  it("ends the body phase before a slower inspection so its timer cannot reject a valid body", async () => {
    const f = fixture(),
      input = await coordinationSubmission();
    let release: () => void = () => {},
      returned = false;
    const held = new Promise<void>((complete) => {
      release = complete;
    });
    f.inspect.mockImplementation(async (proposal) => {
      await held;
      return coordinationInspection(proposal);
    });
    vi.useFakeTimers();
    const pending = f
      .direct(base, { method: "POST", body: JSON.stringify(input) })
      .then((response) => {
        returned = true;
        return response;
      });
    try {
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.inspect).toHaveBeenCalledOnce();
      expect(returned).toBe(false);
      release();
      expect((await pending).status).toBe(201);
    } finally {
      release();
      await pending;
      vi.useRealTimers();
    }
  });
  it("enforces the existing five-second body deadline before starting inspection", async () => {
    const f = fixture(),
      canceled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: canceled }, { highWaterMark: 0 });
    const init = { method: "POST", body, duplex: "half" };
    const response = await f.direct(base, init);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "body_timeout" } });
    expect(canceled).toHaveBeenCalledOnce();
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  }, 7000);
  it("refuses malformed peer output and overwrites caller deadline/control headers", async () => {
    const f = fixture();
    f.getByName.mockImplementation(() => ({
      fetch: async (request) => {
        expect(request.headers.get("x-safu-native-deadline")).toBe(String(f.time.now + 10000));
        expect(request.headers.get("x-authenticated")).toBeNull();
        return Response.json({ secret: "Synthetic private provider URL" });
      },
    }));
    const response = await f.request(base, {
      headers: {
        ...f.headers,
        "x-safu-native-deadline": "9999999999999999",
        "x-authenticated": "1",
      },
    });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private provider");
  });
  it("keeps cleanup running with API disabled/key rotated without any inspection", async () => {
    const f = fixture(),
      input = await coordinationSubmission();
    const result = nativeCoordinationWriteSchema.parse(
      await (await f.request(base, { method: "POST", body: JSON.stringify(input) })).json(),
    );
    const oldAlarm = f.alarms.at;
    f.env.SAFU_NATIVE_COORDINATION_ENABLED = "0";
    f.env.NATIVE_COORDINATION_API_KEY = "";
    expect((await f.request()).status).toBe(404);
    expect(f.alarms.at).toBe(oldAlarm);
    f.time.now = result.record.expiresAt + NATIVE_COORDINATION_LIMITS.expiredIdentityMs;
    await f.restart().alarm();
    expect(f.alarms.at).toBeNull();
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(
      f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()?.records,
    ).toBe(0);
  });
  it("preserves full uint256 metadata paging and invalidates continuation after a write", async () => {
    const f = fixture(),
      nonces = ["7", "10", ((1n << 256n) - 1n).toString()];
    await nonces.reduce<Promise<void>>(async (previous, nonce) => {
      await previous;
      const input = await coordinationSubmission(coordinationProposal({ nonce }));
      expect((await f.request(base, { method: "POST", body: JSON.stringify(input) })).status).toBe(
        201,
      );
    }, Promise.resolve());
    const first = nativeCoordinationListSchema.parse(
      await (await f.request(`${base}?limit=1`)).json(),
    );
    expect(first.results.map((row) => row.nonce)).toEqual([nonces[2]]);
    expect(first.next).not.toBeNull();
    const cursor = encodeURIComponent(JSON.stringify(first.next));
    const second = nativeCoordinationListSchema.parse(
      await (await f.request(`${base}?limit=1&cursor=${cursor}`)).json(),
    );
    expect(second.results.map((row) => row.nonce)).toEqual(["10"]);
    expect(f.inspect).toHaveBeenCalledTimes(3);
    const input = await coordinationSubmission(coordinationProposal({ nonce: "11" }));
    expect((await f.request(base, { method: "POST", body: JSON.stringify(input) })).status).toBe(
      201,
    );
    expect((await f.request(`${base}?limit=1&cursor=${cursor}`)).status).toBe(409);
  });
  it("never loses a new canonical commit behind an older empty-store alarm deletion", async () => {
    const f = fixture(),
      old = await coordinationSubmission();
    const original = nativeCoordinationWriteSchema.parse(
      await (await f.request(base, { method: "POST", body: JSON.stringify(old) })).json(),
    );
    f.time.now = original.record.expiresAt + NATIVE_COORDINATION_LIMITS.expiredIdentityMs;
    const controller = f.restart();
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>(
      {
        start(value) {
          stream = value;
        },
      },
      { highWaterMark: 0 },
    );
    const init = { method: "POST", body, duplex: "half" };
    const pending = f.direct(base, init);
    await new Promise((resolve) => setTimeout(resolve, 0));
    let releaseDelete: (() => void) | undefined;
    f.alarms.delete.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      f.alarms.at = null;
    });
    const cleaning = controller.alarm();
    await vi.waitFor(() => expect(f.alarms.delete).toHaveBeenCalledOnce());
    const input = await coordinationSubmission(coordinationProposal({ nonce: "8" }));
    if (!stream) throw new Error("Missing controlled body");
    stream.enqueue(new TextEncoder().encode(JSON.stringify(input)));
    stream.close();
    await vi.waitFor(() =>
      expect(
        f.database.connection.prepare("SELECT records FROM native_coordination_meta").get()
          ?.records,
      ).toBe(1),
    );
    if (!releaseDelete) throw new Error("Missing controlled alarm deletion");
    releaseDelete();
    await cleaning;
    expect((await pending).status).toBe(201);
    expect(f.alarms.at).not.toBeNull();
    expect(f.alarms.set).toHaveBeenCalledTimes(2);
    expect(f.inspect).toHaveBeenCalledTimes(2);
  });
  it("classifies a corrupt persisted rate ledger as storage failure without resetting it", async () => {
    const f = fixture();
    expect((await f.direct()).status).toBe(200);
    f.database.sql.exec("UPDATE native_http_rate SET count=31");
    const response = await f.direct();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "native_storage" } });
    expect(f.database.connection.prepare("SELECT count FROM native_http_rate").get()?.count).toBe(
      31,
    );
  });
});

const ownerBase = `https://native.test/api/native/compat/v1/chains/${scope.chainId}/safes/${scope.safe}/api`;
const infoPath = `${ownerBase}/v1/safes/${scope.safe}/`;
const proposePath = `${ownerBase}/v2/safes/${scope.safe}/multisig-transactions/`;
const confirmationPath = (hash: string) =>
  `${ownerBase}/v1/multisig-transactions/${hash}/confirmations/`;
function flatOwnerSubmission(input: Awaited<ReturnType<typeof coordinationSubmission>>) {
  return {
    ...input.proposal.transaction,
    nonce: Number(input.proposal.transaction.nonce),
    contractTransactionHash: input.proposal.safeTxHash,
    sender: input.confirmation.owner,
    signature: input.confirmation.signature,
  };
}
function ownerFixture() {
  const f = fixture();
  f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
  return f;
}
const postOwner = (value: unknown) => ({ method: "POST", body: JSON.stringify(value) });

const operations: (0 | 1)[] = [0, 1];
describe("explicit API Kit owner-write/native-read profile", () => {
  it("refuses legacy REST proposal, estimation, metadata, delegates, mixed history and deletion without touching the store", async () => {
    const f = ownerFixture();
    const hash = coordinationProposal().safeTxHash;
    const cases = [
      { method: "POST", path: `/v1/safes/${scope.safe}/multisig-transactions/`, status: 404 },
      {
        method: "POST",
        path: `/v1/safes/${scope.safe}/multisig-transactions/estimations/`,
        status: 404,
      },
      { method: "GET", path: "/v1/about", status: 404 },
      { method: "GET", path: `/v2/delegates?safe=${scope.safe}&limit=100&offset=0`, status: 404 },
      { method: "GET", path: `/v2/safes/${scope.safe}/all-transactions/`, status: 404 },
      { method: "DELETE", path: `/v2/multisig-transactions/${hash}/`, status: 405 },
      {
        method: "GET",
        path: `/v2/safes/${scope.safe}/multisig-transactions/?executed=true&ordering=-executionDate&limit=50&offset=0`,
        status: 400,
      },
    ];
    await cases.reduce<Promise<void>>(async (previous, { method, path, status }) => {
      await previous;
      const response = await f.request(`${ownerBase}${path}`, {
        method,
        ...(method === "POST" || method === "DELETE" ? { body: "{}" } : {}),
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        detail: "Native owner API request failed.",
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("location")).toBe(false);
    }, Promise.resolve());
    expect(f.getByName).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
  });
  it("keeps empty calldata and every decimal field exact across SDK-compatible and REST nonce forms", async () => {
    const f = ownerFixture();
    const submission = await coordinationSubmission(
      coordinationProposal({
        value: ((1n << 256n) - 1n).toString(),
        data: "0x",
        safeTxGas: "9007199254740993",
        baseGas: "9007199254740995",
        gasPrice: "9007199254740997",
        nonce: String(Number.MAX_SAFE_INTEGER),
      }),
    );
    const flat = flatOwnerSubmission(submission);
    await [Number.MAX_SAFE_INTEGER, String(Number.MAX_SAFE_INTEGER)].reduce<Promise<void>>(
      async (previous, nonce) => {
        await previous;
        const response = await f.request(proposePath, postOwner({ ...flat, nonce }));
        expect(response.status).toBe(201);
        expect(await response.text()).toBe("");
      },
      Promise.resolve(),
    );
    const record = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(record.proposal).toEqual(submission.proposal);
    expect(record.confirmations).toHaveLength(1);
    await ["value", "safeTxGas", "baseGas", "gasPrice"].reduce<Promise<void>>(
      async (previous, field) => {
        await previous;
        expect(
          (await f.request(proposePath, postOwner({ ...flat, [field]: 9007199254740992 }))).status,
        ).toBe(400);
      },
      Promise.resolve(),
    );
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(f.alarms.set).toHaveBeenCalledTimes(1);
  });
  it("requires explicit custom-host authentication and refuses nested SDK argument bodies", async () => {
    const f = ownerFixture();
    const submission = await coordinationSubmission();
    const nested = {
      safeAddress: scope.safe,
      safeTransactionData: submission.proposal.transaction,
      safeTxHash: submission.proposal.safeTxHash,
      senderAddress: submission.confirmation.owner,
      senderSignature: submission.confirmation.signature,
    };
    const noKey = await f.request(proposePath, {
      ...postOwner(nested),
      headers: { "Content-Type": "application/json" },
    });
    expect(noKey.status).toBe(401);
    expect(noKey.headers.get("www-authenticate")).toBe('Bearer realm="native-coordination"');
    expect(await noKey.json()).toEqual({
      code: "native_unauthorized",
      detail: "Native owner API request failed.",
    });
    expect(f.getByName).not.toHaveBeenCalled();
    expect((await f.request(proposePath, postOwner(nested))).status).toBe(400);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });
  it.each(operations)(
    "preserves all ten CALL/DELEGATECALL fields, typed/personal-sign bytes and retry expiry (%s)",
    async (operation) => {
      const f = ownerFixture();
      const submitted = await coordinationSubmission(coordinationProposal({ operation }));
      const first = await f.request(proposePath, postOwner(flatOwnerSubmission(submitted)));
      expect(first.status).toBe(201);
      expect(await first.text()).toBe("");
      expect(first.headers.get("cache-control")).toBe("no-store");
      expect(first.headers.has("x-safu-native-owner-signature")).toBe(false);
      const initial = nativeCoordinationRecordSchema.parse(
        await (await f.request(`${base}/${submitted.proposal.safeTxHash}`)).json(),
      );
      const second = await coordinationSubmission(submitted.proposal, 1);
      const typed = await f.request(
        confirmationPath(submitted.proposal.safeTxHash),
        postOwner({ signature: second.confirmation.signature.toUpperCase().replace("0X", "0x") }),
      );
      expect(typed.status).toBe(201);
      expect(await typed.json()).toEqual({ signature: second.confirmation.signature });
      expect(typed.headers.has("x-safu-native-owner-signature")).toBe(false);
      const owner = coordinationOwners[2];
      if (!owner) throw new Error("Missing synthetic owner");
      const personal = await owner.signMessage({ message: { raw: submitted.proposal.safeTxHash } });
      const signature = `0x${personal.slice(2, 130)}${personal.endsWith("1b") ? "1f" : "20"}`;
      const confirmed = await f.request(
        confirmationPath(submitted.proposal.safeTxHash),
        postOwner({ signature }),
      );
      expect(confirmed.status).toBe(201);
      expect(await confirmed.json()).toEqual({ signature });
      f.time.now += 1000;
      expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submitted)))).status).toBe(
        201,
      );
      const retry = await f.request(
        confirmationPath(submitted.proposal.safeTxHash),
        postOwner({ signature }),
      );
      expect(retry.status).toBe(201);
      expect(await retry.json()).toEqual({ signature });
      f.restart();
      const retained = nativeCoordinationRecordSchema.parse(
        await (await f.request(`${base}/${submitted.proposal.safeTxHash}`)).json(),
      );
      expect(retained.proposal).toEqual(submitted.proposal);
      expect(retained.createdAt).toBe(initial.createdAt);
      expect(retained.expiresAt).toBe(initial.expiresAt);
      expect(retained.confirmations.map((value) => value.signature).sort()).toEqual(
        [submitted.confirmation.signature, second.confirmation.signature, signature].sort(),
      );
      expect(f.getByName.mock.calls.every(([name]) => name === NATIVE_COORDINATION_NAME)).toBe(
        true,
      );
      expect(f.inspect).toHaveBeenCalledTimes(5);
      expect(f.alarms.set).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps owner API default off and rechecks gates before body/SQL/inspection", async () => {
    const f = fixture();
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("Body must not be consumed");
      },
    });
    const denied = { method: "POST", body, duplex: "half" };
    expect((await f.request(proposePath, denied)).status).toBe(404);
    expect(f.getByName).not.toHaveBeenCalled();
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
    expect(
      (
        await f.request(proposePath, {
          ...postOwner({}),
          headers: { "Content-Type": "application/json" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await f.direct(
          proposePath.replace(scope.safe, "0x2222222222222222222222222222222222222222"),
          postOwner({}),
        )
      ).status,
    ).toBe(403);
    const inner = f.restart();
    expect((await inner.fetch(new Request(proposePath, postOwner({})))).status).toBe(401);
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.get).not.toHaveBeenCalled();
  });
  it("returns retained EOA/ETH_SIGN history across owner removal and restart without renewing proposal bytes", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submission)))).status).toBe(
      201,
    );
    f.time.now += 1000;
    const second = coordinationOwners[1];
    if (!second) throw new Error("Missing synthetic owner");
    const personal = await second.signMessage({ message: { raw: submission.proposal.safeTxHash } });
    const signature = `0x${personal.slice(2, 130)}${personal.endsWith("1b") ? "1f" : "20"}`;
    expect(
      (await f.request(confirmationPath(submission.proposal.safeTxHash), postOwner({ signature })))
        .status,
    ).toBe(201);
    const path = `${base}/${submission.proposal.safeTxHash}`;
    const original = await (await f.request(path)).text();
    const rows = () =>
      f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all();
    const saved = rows();
    const response = await f.request(confirmationPath(submission.proposal.safeTxHash));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const history = z
      .strictObject({ count: z.number(), results: z.array(z.unknown()).length(2) })
      .parse(await response.json());
    expect(history).toEqual({
      count: 2,
      results: expect.arrayContaining([
        {
          owner: submission.confirmation.owner,
          signature: submission.confirmation.signature,
          submissionDate: "1970-01-01T00:16:40.000Z",
          signatureType: "EOA",
        },
        {
          owner: second.address,
          signature,
          submissionDate: "1970-01-01T00:16:41.000Z",
          signatureType: "ETH_SIGN",
        },
      ]),
    });
    f.inspect.mockImplementation(async (proposal) => ({
      ...coordinationInspection(proposal),
      owners: coordinationOwners.slice(1).map(({ address }) => address),
    }));
    expect(
      (
        await f.request(
          confirmationPath(submission.proposal.safeTxHash),
          postOwner({ signature: submission.confirmation.signature }),
        )
      ).status,
    ).toBe(422);
    f.restart();
    expect(
      await (await f.request(confirmationPath(submission.proposal.safeTxHash))).json(),
    ).toEqual(history);
    expect(await (await f.request(path)).text()).toBe(original);
    expect(rows()).toEqual(saved); // Rate/alarm housekeeping is separate from proposal/revision/expiry.
    expect(f.inspect).toHaveBeenCalledTimes(3); // Two admissions and refused write; GET performs no inspection.
  });
  it("keeps confirmation history auth, scope, exact-path, query, missing and expiry refusals explicit", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    const path = confirmationPath(submission.proposal.safeTxHash);
    expect((await f.request(path, { headers: {} })).status).toBe(401);
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "0";
    expect((await f.request(path)).status).toBe(404);
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
    f.env.SAFU_NATIVE_COORDINATION_ENABLED = "0";
    expect((await f.request(path)).status).toBe(404);
    f.env.SAFU_NATIVE_COORDINATION_ENABLED = "1";
    expect((await f.request(path.replace("/chains/31337/", "/chains/1/"))).status).toBe(403);
    expect(
      (
        await f.request(
          path.replace(
            `/safes/${scope.safe}/`,
            "/safes/0x2222222222222222222222222222222222222222/",
          ),
        )
      ).status,
    ).toBe(403);
    await ["?limit=1", "?offset=0", "?unknown=1", "?limit=1&limit=2"].reduce<Promise<void>>(
      async (previous, suffix) => {
        await previous;
        expect((await f.request(path + suffix)).status).toBe(400);
      },
      Promise.resolve(),
    );
    expect((await f.request(confirmationPath("not-a-hash"))).status).toBe(404);
    expect(f.getByName).not.toHaveBeenCalled();
    expect((await f.request(path)).status).toBe(404);
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submission)))).status).toBe(
      201,
    );
    const record = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    f.time.now = record.expiresAt;
    expect((await f.request(path)).status).toBe(410);
    expect(f.inspect).toHaveBeenCalledTimes(1);
  });
  it("rejects malformed, cross-scope, non-200 and oversized confirmation peers before projecting history", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    const admitted = nativeCoordinationWriteSchema.parse(
      await (await f.direct(proposePath, postOwner(flatOwnerSubmission(submission)))).json(),
    );
    const record = admitted.record;
    const createdAt = Number.MAX_SAFE_INTEGER - NATIVE_COORDINATION_LIMITS.retentionMs;
    const farFuture = {
      ...record,
      createdAt,
      expiresAt: Number.MAX_SAFE_INTEGER,
      confirmations: record.confirmations.map((entry) => ({
        ...entry,
        confirmedAt: createdAt,
        observation: { ...entry.observation, observedAt: createdAt },
      })),
    };
    nativeCoordinationRecordSchema.parse(farFuture); // Core accepts time integers beyond the Date range.
    const otherScope = {
      ...record,
      proposal: coordinationProposal({}, "0x2222222222222222222222222222222222222222"),
    };
    const otherHash = { ...record, proposal: coordinationProposal({ value: "1" }) };
    // Both peers are valid retained envelopes; only the requested identity differs.
    nativeCoordinationRecordSchema.parse(otherScope);
    nativeCoordinationRecordSchema.parse(otherHash);
    expect(otherHash.proposal.safeTxHash).not.toBe(submission.proposal.safeTxHash);
    await [
      Response.json({ count: 0, results: [] }),
      Response.json(otherScope),
      Response.json(otherHash),
      Response.json(record, { status: 201 }),
      Response.json(record, {
        headers: { "x-safu-native-owner-signature": submission.confirmation.signature },
      }),
      Response.json(farFuture),
      Response.json({
        ...record,
        confirmations: Array.from(
          { length: NATIVE_COORDINATION_LIMITS.confirmations + 1 },
          () => record.confirmations[0],
        ),
      }),
      Response.json({
        ...record,
        confirmations: record.confirmations.map((entry) => ({
          ...entry,
          signature: `0x${"00".repeat(65)}`,
        })),
      }),
      new Response(" ".repeat(NATIVE_COORDINATION_LIMITS.recordBytes + 4097)),
    ].reduce<Promise<void>>(async (previous, peer) => {
      await previous;
      f.getByName.mockReturnValue({ fetch: async () => peer });
      const response = await f.request(confirmationPath(submission.proposal.safeTxHash));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: "native_response",
        detail: "Native owner API request failed.",
      });
    }, Promise.resolve());
  });
  it("cancels a blocked confirmation peer body without returning history or starting inspection", async () => {
    const f = ownerFixture(),
      abort = new AbortController(),
      canceled = vi.fn();
    let entered: () => void = () => {};
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          entered();
        },
        cancel: canceled,
      },
      { highWaterMark: 0 },
    );
    f.getByName.mockImplementation(() => ({
      fetch: async (request) => {
        expect(request.signal.aborted).toBe(false);
        return new Response(body, { headers: { "content-type": "application/json" } });
      },
    }));
    const pending = f.request(confirmationPath(coordinationProposal().safeTxHash), {
      signal: abort.signal,
    });
    await reading; // The real gateway reader has started, but the peer supplies no JSON.
    abort.abort();
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      code: "native_unavailable",
      detail: "Native owner API request failed.",
    });
    expect(canceled).toHaveBeenCalledOnce();
    expect(f.getByName).toHaveBeenCalledOnce();
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.alarms.get).not.toHaveBeenCalled();
  });
  it("returns all 256 genuinely signed unique retained confirmations within the existing DTO byte bound", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    const admitted = nativeCoordinationWriteSchema.parse(
      await (await f.direct(proposePath, postOwner(flatOwnerSubmission(submission)))).json(),
    );
    const first = admitted.record.confirmations[0];
    if (!first) throw new Error("Missing retained fixture confirmation");
    const owners = Array.from({ length: 256 }, (_, index) =>
      privateKeyToAccount(numberToHex(index + 1, { size: 32 })),
    );
    const signatures = await Promise.all(
      owners.map(async (owner) => ({
        owner: owner.address,
        signature: await owner.sign({ hash: submission.proposal.safeTxHash }),
      })),
    );
    // Check genuine canonical EOA recovery against 256 known synthetic owners, not repeated dummy bytes.
    await expect(
      validateOwnerSignatures(
        submission.proposal,
        signatures,
        owners.map(({ address }) => address),
      ),
    ).resolves.toHaveLength(256);
    const record = nativeCoordinationRecordSchema.parse({
      ...admitted.record,
      confirmations: signatures.map((entry) => ({
        ...first,
        ...entry,
        observation: { ...first.observation, ownerCount: 256 },
      })),
    });
    expect(Buffer.byteLength(JSON.stringify(record))).toBeLessThanOrEqual(
      NATIVE_COORDINATION_LIMITS.recordBytes,
    );
    const rows = f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all();
    f.inspect.mockClear();
    f.getByName.mockReturnValue({ fetch: async () => Response.json(record) });
    const response = await f.request(confirmationPath(submission.proposal.safeTxHash));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(
      NATIVE_COORDINATION_LIMITS.recordBytes + 4096,
    );
    const result = z
      .strictObject({
        count: z.literal(256),
        results: z
          .array(
            z.strictObject({
              owner: z.string(),
              signature: z.string(),
              submissionDate: z.literal("1970-01-01T00:16:40.000Z"),
              signatureType: z.literal("EOA"),
            }),
          )
          .length(256),
      })
      .parse(JSON.parse(text));
    expect(new Set(result.results.map(({ owner }) => owner)).size).toBe(256);
    expect(result.results.map(({ owner, signature }) => ({ owner, signature }))).toEqual(
      signatures,
    );
    expect(f.inspect).not.toHaveBeenCalled();
    expect(
      f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all(),
    ).toEqual(rows);
  });
  it("returns meaningful501 for detail/pending without inventing coverage or nonce", async () => {
    const f = ownerFixture();
    const hash = coordinationProposal().safeTxHash;
    await [
      `${ownerBase}/v2/multisig-transactions/${hash}/`,
      proposePath,
      `${proposePath}?executed=false&nonce__gte=0&limit=100&offset=0&ordering=-nonce`,
      `${proposePath}?executed=false&nonce__gte=7&has_confirmations=true`,
    ].reduce<Promise<void>>(async (previous, path) => {
      await previous;
      const response = await f.request(path);
      expect(response.status).toBe(501);
      expect(await response.json()).toEqual({
        code: "native_compat_unsupported",
        detail:
          "Transaction detail, pending lists and next nonce are unavailable; use native retained-record reads.",
      });
    }, Promise.resolve());
    expect(f.getByName).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
  });
  it("refuses cross-scope paths, unsupported filters and duplicate parameters before admission", async () => {
    const f = ownerFixture();
    await [
      "?unknown=1",
      "?executed=true",
      "?limit=101",
      "?limit=1&limit=2",
      "?nonce__gte=-1",
      "?offset=01",
      "?ordering=invalid",
      "?has_confirmations=other",
    ].reduce<Promise<void>>(async (previous, query) => {
      await previous;
      expect((await f.request(proposePath + query)).status).toBe(400);
    }, Promise.resolve());
    const nested = proposePath.replace(
      `/v2/safes/${scope.safe}/`,
      `/v2/safes/0x2222222222222222222222222222222222222222/`,
    );
    expect((await f.request(nested, postOwner({}))).status).toBe(400);
    expect(
      (await f.request(proposePath.replace("/chains/31337/", "/chains/1/"), postOwner({}))).status,
    ).toBe(403);
    expect((await f.request(`${ownerBase}/v3/safes/${scope.safe}/`, postOwner({}))).status).toBe(
      404,
    );
    expect((await f.request(proposePath + "?limit=1", postOwner({}))).status).toBe(400);
    expect((await f.request(proposePath, { method: "DELETE" })).status).toBe(405);
    expect(f.getByName).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
  });
  it("strictly refuses unknown/origin/nested/rounded wire fields and hash mismatch without inspecting", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission(),
      flat = flatOwnerSubmission(submission);
    await [
      { ...flat, origin: "untrusted" },
      { ...flat, unknown: true },
      { ...submission },
      { ...flat, nonce: Number.MAX_SAFE_INTEGER + 1 },
      { ...flat, nonce: 1.5 },
      { ...flat, nonce: "01" },
      { ...flat, nonce: "1e3" },
      { ...flat, data: null },
      { ...flat, contractTransactionHash: `0x${"00".repeat(32)}` },
    ].reduce<Promise<void>>(async (previous, body) => {
      await previous;
      const response = await f.request(proposePath, postOwner(body));
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("untrusted");
    }, Promise.resolve());
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });
  it("shares native attempt ledger across aliases and restart without a new store", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    await Array.from({ length: 30 }).reduce<Promise<void>>(async (previous, _, i) => {
      await previous;
      if (i === 15) f.restart();
      const response =
        i % 2 === 0
          ? await f.direct(proposePath, postOwner(flatOwnerSubmission(submission)))
          : await f.direct();
      expect(response.status).toBe(i === 0 ? 201 : 200);
    }, Promise.resolve());
    const limited = await f.request(
      confirmationPath(submission.proposal.safeTxHash),
      postOwner({ signature: submission.confirmation.signature }),
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: "native_rate_limited" });
    expect(
      f.database.connection
        .prepare("SELECT COUNT(*) AS count FROM native_coordination_proposals")
        .get()?.count,
    ).toBe(1);
    expect(f.inspect).toHaveBeenCalledTimes(15);
  });
  it("preserves uncertain committed replies and repairs exact alias retry without renewal", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    f.alarms.set.mockRejectedValueOnce(
      new Error("Synthetic provider credential must never escape"),
    );
    const uncertain = await f.request(proposePath, postOwner(flatOwnerSubmission(submission)));
    expect(uncertain.status).toBe(503);
    expect(await uncertain.json()).toEqual({
      code: "native_commit_uncertain",
      detail: "Native owner API request failed.",
    });
    const first = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    f.time.now += 1000;
    f.restart();
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submission)))).status).toBe(
      201,
    );
    expect(
      nativeCoordinationRecordSchema.parse(
        await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
      ),
    ).toEqual(first);
  });
  it("validates canonical peer envelopes/signature headers before formatting201", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    const admitted = nativeCoordinationWriteSchema.parse(
      await (await f.direct(proposePath, postOwner(flatOwnerSubmission(submission)))).json(),
    );
    const sig = submission.confirmation.signature;
    await [
      Response.json({ signature: sig }, { status: 201 }),
      Response.json(admitted, { status: 202 }),
      Response.json(admitted, { headers: { "x-safu-native-owner-signature": `${sig}, ${sig}` } }),
      Response.json(admitted),
      Response.json(admitted, {
        headers: { "x-safu-native-owner-signature": `0x${"00".repeat(65)}` },
      }),
      Response.json(
        { error: { code: "native_busy", message: "private provider" } },
        { status: 429, headers: { "x-safu-native-owner-signature": sig } },
      ),
    ].reduce<Promise<void>>(async (previous, peer) => {
      await previous;
      f.getByName.mockReturnValue({ fetch: async () => peer });
      const response = await f.request(
        confirmationPath(submission.proposal.safeTxHash),
        postOwner({ signature: sig }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "native_response" });
    }, Promise.resolve());
    f.getByName.mockImplementation(() => ({
      fetch: async (request) => {
        expect(request.headers.has("x-safu-native-owner-signature")).toBe(false);
        return Response.json(admitted, { headers: { "x-safu-native-owner-signature": sig } });
      },
    }));
    const response = await f.request(confirmationPath(submission.proposal.safeTxHash), {
      ...postOwner({ signature: sig }),
      headers: { ...f.headers, "x-safu-native-owner-signature": sig },
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ signature: sig });
    expect(response.headers.has("x-safu-native-owner-signature")).toBe(false);
  });
  it("uses the bound scope for hash-only confirmation without scanning another Safe", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submission)))).status).toBe(
      201,
    );
    const other = "0x2222222222222222222222222222222222222222";
    f.env.SAFU_NATIVE_COORDINATION_SCOPES_JSON = JSON.stringify([scope, { ...scope, safe: other }]);
    const response = await f.request(
      confirmationPath(submission.proposal.safeTxHash).replace(
        `/safes/${scope.safe}/api/`,
        `/safes/${other}/api/`,
      ),
      postOwner({ signature: submission.confirmation.signature }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "native_proposal_missing" });
    expect(f.inspect).toHaveBeenCalledTimes(1);
    const record = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(record.confirmations).toHaveLength(1);
  });
  it("retains full uint256 string nonces while refusing unsupported signatures and consumed state", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission(
        coordinationProposal({ nonce: ((1n << 256n) - 1n).toString() }),
      );
    const flat = {
      ...flatOwnerSubmission(submission),
      nonce: submission.proposal.transaction.nonce,
    };
    expect((await f.request(proposePath, postOwner(flat))).status).toBe(201);
    const detail = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(detail.proposal).toEqual(submission.proposal);
    const current = await coordinationSubmission();
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(current)))).status).toBe(
      201,
    );
    await ["0x", `0x${"ab".repeat(130)}`, `0x${"00".repeat(64)}00`].reduce<Promise<void>>(
      async (previous, signature) => {
        await previous;
        expect(
          (await f.request(confirmationPath(current.proposal.safeTxHash), postOwner({ signature })))
            .status,
        ).toBe(signature.length === 132 ? 422 : 400);
      },
      Promise.resolve(),
    );
    f.inspect.mockImplementationOnce(async (proposal) => ({
      ...coordinationInspection(proposal),
      nonce: "8",
      nonceMatches: false,
    }));
    const consumed = await f.request(
      confirmationPath(current.proposal.safeTxHash),
      postOwner({ signature: current.confirmation.signature }),
    );
    expect(consumed.status).toBe(422);
    expect(await consumed.json()).toEqual({
      code: "native_confirmation_invalid",
      detail: "Native owner API request failed.",
    });
  });
  it("releases canceled logical actions while retaining raw inspection slots and never commits late alias work", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission(),
      second = await coordinationSubmission(submission.proposal, 1);
    await f.request(proposePath, postOwner(flatOwnerSubmission(submission)));
    const releases: (() => void)[] = [];
    f.inspect.mockImplementation(async (proposal) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return coordinationInspection(proposal);
    });
    const pending = [1, 2].map(() =>
      f.direct(
        confirmationPath(submission.proposal.safeTxHash),
        postOwner({ signature: second.confirmation.signature }),
        30,
      ),
    );
    expect((await Promise.all(pending)).map((response) => response.status)).toEqual([504, 504]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await f.direct()).status).toBe(200); // Zero-RPC reads remain available.
    const third = await f.direct(
      confirmationPath(submission.proposal.safeTxHash),
      postOwner({ signature: second.confirmation.signature }),
    );
    expect(third.status).toBe(429);
    expect(await third.json()).toMatchObject({ error: { code: "native_admission_busy" } });
    for (const release of releases) release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const detail = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(detail.confirmations).toHaveLength(1);
    expect(f.inspect).toHaveBeenCalledTimes(3);
  });
});

describe("explicit API Kit SafeInfo routed native read profile", () => {
  it("returns nine scoped SDK fields without any proposal and rereads instead of caching", async () => {
    const f = ownerFixture();
    const first = safeInfoEnvelope();
    const second = { ...first, info: { ...first.info, nonce: "8" } };
    f.readSafeInfo.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await [first.info, second.info].reduce(async (previous, expected) => {
      await previous;
      const response = await f.request(infoPath);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.has("x-safu-native-owner-signature")).toBe(false);
      const body: unknown = await response.json();
      expect(body).toEqual(expected);
      expect(Object.keys(z.record(z.string(), z.unknown()).parse(body)).sort()).toEqual(
        [
          "address",
          "nonce",
          "threshold",
          "owners",
          "singleton",
          "modules",
          "fallbackHandler",
          "guard",
          "version",
        ].sort(),
      );
    }, Promise.resolve());
    expect(f.readSafeInfo).toHaveBeenCalledTimes(2);
    for (const [selected, signal] of f.readSafeInfo.mock.calls) {
      expect(selected).toEqual(scope);
      expect(signal.aborted).toBe(false);
    }
    expect(f.inspect).not.toHaveBeenCalled();
    expect(
      f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all(),
    ).toEqual([]);
    expect(f.database.connection.prepare("SELECT * FROM native_coordination_scopes").all()).toEqual(
      [],
    );
    expect(
      f.database.connection
        .prepare("SELECT revision,records,bytes,scopes FROM native_coordination_meta")
        .get(),
    ).toEqual({ revision: 0, records: 0, bytes: 0, scopes: 0 });
    expect(f.alarms.get).not.toHaveBeenCalled();
    expect(f.alarms.set).not.toHaveBeenCalled();
  });

  it("refuses gates, auth, outer/nested scope, methods and every query before callback or SQL", async () => {
    const f = ownerFixture();
    await [
      { ...f.env, SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "0" },
      { ...f.env, SAFU_NATIVE_COORDINATION_ENABLED: "0" },
    ].reduce(async (previous, env) => {
      await previous;
      expect((await f.app.request(infoPath, { headers: f.headers }, env)).status).toBe(404);
    }, Promise.resolve());
    await ["", `Bearer ${Buffer.alloc(32, 8).toString("base64url")}`].reduce(
      async (previous, authorization) => {
        await previous;
        expect(
          (await f.request(infoPath, { headers: { Authorization: authorization } })).status,
        ).toBe(401);
      },
      Promise.resolve(),
    );
    expect((await f.request(infoPath.replace("/chains/31337/", "/chains/1/"))).status).toBe(403);
    expect(
      (
        await f.request(
          infoPath.replace(
            `/safes/${scope.safe}/api/`,
            "/safes/0x2222222222222222222222222222222222222222/api/",
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(
          infoPath.replace(
            `/v1/safes/${scope.safe}/`,
            "/v1/safes/0x2222222222222222222222222222222222222222/",
          ),
        )
      ).status,
    ).toBe(400);
    await ["?limit=1", "?limit=1&limit=2", "?executed=false", "?unknown=1"].reduce(
      async (previous, suffix) => {
        await previous;
        expect((await f.request(infoPath + suffix)).status).toBe(400);
      },
      Promise.resolve(),
    );
    expect((await f.request(infoPath, postOwner({}))).status).toBe(405);
    expect((await f.request(`${ownerBase}/v2/safes/${scope.safe}/`)).status).toBe(404);
    const controller = f.restart();
    expect((await controller.fetch(new Request(infoPath))).status).toBe(401);
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "0";
    expect((await f.direct(infoPath)).status).toBe(404);
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
    f.env.SAFU_NATIVE_COORDINATION_ENABLED = "0";
    expect((await f.direct(infoPath)).status).toBe(404);
    f.env.SAFU_NATIVE_COORDINATION_ENABLED = "1";
    expect((await f.direct(infoPath + "?limit=1")).status).toBe(400);
    expect(f.readSafeInfo).not.toHaveBeenCalled();
    expect(f.getByName).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.alarms.get).not.toHaveBeenCalled();
  });

  it("independently refuses invalid callback envelopes inside the DO before SDK projection", async () => {
    const f = ownerFixture(),
      good = safeInfoEnvelope();
    const invalid: unknown[] = [
      { info: good.info },
      { ...good, scope: { ...scope, chainId: 1 } },
      { ...good, info: { ...good.info, address: "0x2222222222222222222222222222222222222222" } },
      { ...good, info: { ...good.info, version: "1.4.0" } },
      { ...good, info: { ...good.info, threshold: 4 } },
      { ...good, info: { ...good.info, nonce: 7 } },
      { ...good, info: { ...good.info, owners: Array.from({ length: 257 }, () => scope.safe) } },
    ];
    await invalid.reduce(async (previous, value) => {
      await previous;
      f.readSafeInfo.mockResolvedValueOnce(value);
      const response = await f.request(infoPath);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: "native_safe_info_response",
        detail: "Native owner API request failed.",
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }, Promise.resolve());
    expect(f.readSafeInfo).toHaveBeenCalledTimes(invalid.length);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(
      f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all(),
    ).toEqual([]);
  });

  it("rejects same-scope unsupported/oversized and wrong-scope/status/header front peers", async () => {
    const f = ownerFixture(),
      good = safeInfoEnvelope();
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    const peers = [
      Response.json({ ...good, info: { ...good.info, version: "1.4.0" } }, { headers }),
      Response.json({ ...good, info: { ...good.info, version: "1.6.0" } }, { headers }),
      Response.json({ ...good, scope: { ...scope, chainId: 1 } }, { headers }),
      Response.json(
        { ...good, scope: { ...scope, safe: "0x2222222222222222222222222222222222222222" } },
        { headers },
      ),
      Response.json(
        { ...good, info: { ...good.info, address: "0x2222222222222222222222222222222222222222" } },
        { headers },
      ),
      Response.json({ ...good, info: { ...good.info, guard: undefined } }, { headers }),
      Response.json(
        { ...good, info: { ...good.info, extra: "Synthetic private provider" } },
        { headers },
      ),
      Response.json({ ...good, info: { ...good.info, nonce: 7 } }, { headers }),
      Response.json(good, { status: 201, headers }),
      Response.json(good, {
        headers: { ...headers, "x-safu-native-owner-signature": `0x${"00".repeat(65)}` },
      }),
      Response.json(good, { headers: { ...headers, "cache-control": "public,max-age=60" } }),
      Response.json(good, { headers: { "x-content-type-options": "nosniff" } }),
      Response.json(good, { headers: { "cache-control": "no-store" } }),
      new Response(JSON.stringify(good), { headers: { ...headers, "content-type": "text/plain" } }),
      new Response(" ".repeat(NATIVE_SAFE_INFO_ENVELOPE_BYTES + 1), {
        headers: { ...headers, "content-type": "application/json" },
      }),
      new Response("{}", {
        headers: {
          ...headers,
          "content-type": "application/json",
          "content-length": String(NATIVE_SAFE_INFO_ENVELOPE_BYTES + 1),
        },
      }),
    ];
    await peers.reduce(async (previous, peer) => {
      await previous;
      f.getByName.mockReturnValue({ fetch: async () => peer });
      const response = await f.request(infoPath);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: "native_response",
        detail: "Native owner API request failed.",
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.has("x-safu-native-owner-signature")).toBe(false);
    }, Promise.resolve());
    expect(f.readSafeInfo).not.toHaveBeenCalled();
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.database.statements).toBe(0);
  });

  it("cancels an unfinished SafeInfo front peer instead of exposing a partial DTO", async () => {
    const f = ownerFixture(),
      abort = new AbortController(),
      canceled = vi.fn();
    let reading = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          reading = true;
        },
        cancel: canceled,
      },
      { highWaterMark: 0 },
    );
    f.getByName.mockReturnValue({
      fetch: async () =>
        new Response(body, {
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        }),
    });
    const pending = f.request(infoPath, { signal: abort.signal });
    try {
      await vi.waitUntil(() => reading, { timeout: 1000, interval: 1 });
      abort.abort();
      const response = await pending;
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: "native_unavailable",
        detail: "Native owner API request failed.",
      });
      expect(canceled).toHaveBeenCalledOnce();
      expect(f.readSafeInfo).not.toHaveBeenCalled();
      expect(f.database.statements).toBe(0);
    } finally {
      abort.abort();
      await pending;
    }
  });

  it("does not treat fresh SafeInfo as a supported pending page or next nonce", async () => {
    const f = ownerFixture();
    const info = await f.request(infoPath);
    expect(info.status).toBe(200);
    expect(await info.json()).toEqual(safeInfoEnvelope().info);
    await [
      proposePath,
      `${proposePath}?executed=false&nonce__gte=7&has_confirmations=true`,
      `${ownerBase}/v2/multisig-transactions/${coordinationProposal().safeTxHash}/`,
    ].reduce(async (previous, path) => {
      await previous;
      const response = await f.request(path);
      expect(response.status).toBe(501);
      expect(await response.json()).toEqual({
        code: "native_compat_unsupported",
        detail:
          "Transaction detail, pending lists and next nonce are unavailable; use native retained-record reads.",
      });
    }, Promise.resolve());
    expect(f.readSafeInfo).toHaveBeenCalledOnce();
    expect(f.getByName).toHaveBeenCalledOnce();
    expect(f.inspect).not.toHaveBeenCalled();
  });

  it("keeps proposal/index/revision/expiry bytes exact across fresh SafeInfo and restart", async () => {
    const f = ownerFixture(),
      submission = await coordinationSubmission();
    expect((await f.request(proposePath, postOwner(flatOwnerSubmission(submission)))).status).toBe(
      201,
    );
    const records = () => ({
      proposals: f.database.connection
        .prepare("SELECT * FROM native_coordination_proposals ORDER BY id")
        .all(),
      scopes: f.database.connection
        .prepare("SELECT * FROM native_coordination_scopes ORDER BY scope")
        .all(),
      meta: f.database.connection
        .prepare("SELECT * FROM native_coordination_meta ORDER BY id")
        .all(),
      indexes: f.database.connection
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='native_coordination_proposals' ORDER BY name",
        )
        .all(),
    });
    const saved = records(),
      alarm = f.alarms.at;
    const rate = z
      .object({ count: z.number() })
      .parse(f.database.connection.prepare("SELECT count FROM native_http_rate").get());
    const first = safeInfoEnvelope();
    const current = {
      ...first,
      info: { ...first.info, nonce: "8", owners: first.info.owners.slice(1) },
    };
    f.readSafeInfo
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ ...current, info: { ...current.info, nonce: "9" } });
    f.time.now += 1000;
    expect(await (await f.request(infoPath)).json()).toEqual(current.info);
    f.restart();
    expect(await (await f.request(infoPath)).json()).toEqual({ ...current.info, nonce: "9" });
    expect(records()).toEqual(saved);
    expect(f.alarms.at).toBe(alarm);
    expect(f.alarms.set).toHaveBeenCalledTimes(1);
    expect(f.readSafeInfo).toHaveBeenCalledTimes(2);
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.database.connection.prepare("SELECT count FROM native_http_rate").get()?.count).toBe(
      rate.count + 2,
    );
  });

  it.each(["abort", "deadline"])(
    "holds both physical SafeInfo slots after %s until every sibling settles",
    async (mode) => {
      const f = ownerFixture();
      const cancellations = [new AbortController(), new AbortController()];
      const held: { first: () => void; second: () => void; signal: AbortSignal }[] = [];
      f.readSafeInfo.mockImplementation(async (selected, signal) => {
        expect(selected).toEqual(scope);
        let first: () => void = () => {
          throw new Error("First gate was not initialized");
        };
        let second: () => void = () => {
          throw new Error("Second gate was not initialized");
        };
        const siblings = [
          new Promise<void>((resolve) => {
            first = resolve;
          }),
          new Promise<void>((resolve) => {
            second = resolve;
          }),
        ];
        held.push({ first, second, signal });
        await Promise.allSettled(siblings);
        signal.throwIfAborted();
        return safeInfoEnvelope(selected);
      });
      const pending = cancellations.map((controller) =>
        f.direct(infoPath, { signal: controller.signal }, mode === "deadline" ? 80 : 10_000),
      );
      try {
        await vi.waitUntil(() => held.length === 2, { timeout: 1000, interval: 1 });
        if (mode === "abort") for (const controller of cancellations) controller.abort();
        const responses = await Promise.all(pending);
        expect(responses.map((response) => response.status)).toEqual([504, 504]);
        await responses.reduce(async (previous, response) => {
          await previous;
          expect(await response.json()).toMatchObject({ error: { code: "native_timeout" } });
        }, Promise.resolve());
        await setImmediate();
        for (const action of held) expect(action.signal.aborted).toBe(true);
        const blocked = await f.direct(infoPath);
        expect(blocked.status).toBe(429);
        expect(await blocked.json()).toMatchObject({ error: { code: "native_busy" } });
        expect(f.readSafeInfo).toHaveBeenCalledTimes(2);
        for (const action of held) action.first();
        await setImmediate();
        const stillBlocked = await f.direct(infoPath);
        expect(stillBlocked.status).toBe(429);
        expect(await stillBlocked.json()).toMatchObject({ error: { code: "native_busy" } });
        expect(f.readSafeInfo).toHaveBeenCalledTimes(2);
        f.readSafeInfo.mockResolvedValue(safeInfoEnvelope());
        for (const action of held) action.second();
        await setImmediate();
        const recovered = await f.direct(infoPath);
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toEqual(safeInfoEnvelope());
        expect(f.readSafeInfo).toHaveBeenCalledTimes(3);
        expect(f.inspect).not.toHaveBeenCalled();
        expect(
          f.database.connection.prepare("SELECT * FROM native_coordination_proposals").all(),
        ).toEqual([]);
      } finally {
        for (const controller of cancellations) controller.abort();
        for (const action of held) {
          action.first();
          action.second();
        }
        await Promise.all(pending);
        await setImmediate();
      }
    },
  );
});

describe("authenticated executed-detail boundary", () => {
  it("retains the profile-off501 refusal before SQL/rate/verification work", async () => {
    const f = fixture();
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
    const statements = f.database.statements;
    const path = `https://native.test/api/native/compat/v1/chains/${scope.chainId}/safes/${scope.safe}/api/v2/multisig-transactions/0x${"44".repeat(32)}/`;
    expect((await f.request(path)).status).toBe(501);
    expect(f.database.statements).toBe(statements);
    expect(f.verifyExecution).not.toHaveBeenCalled();
  });
  it("requires the same authenticated path scope and proposal hash before attachment verification", async () => {
    const f = fixture();
    Object.assign(f.env, { SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7" });
    const submission = await coordinationSubmission();
    expect(
      (await f.request(base, { method: "POST", body: JSON.stringify(submission) })).status,
    ).toBe(201);
    const request = {
      schemaVersion: "safu.native-execution-reference.v1",
      scope,
      safeTxHash: "0x" + "66".repeat(32),
      transactionHash: "0x" + "44".repeat(32),
    };
    expect(
      (
        await f.request(`${base}/${submission.proposal.safeTxHash}/execution-reference`, {
          method: "POST",
          body: JSON.stringify(request),
        })
      ).status,
    ).toBe(400);
    expect(f.verifyExecution).not.toHaveBeenCalled();
  });
});

it.each([true, false])(
  "roundtrips explicit attachment and fresh executed detail (success=%s) through actual routing/SQLite/controller restart with an injected verifier",
  async (isSuccessful) => {
    const f = fixture();
    f.env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED = "1";
    Object.assign(f.env, { SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7" });
    const executionHash = nativeExecutionAttachmentSchema.shape.transactionHash.parse(
      "0x" + "44".repeat(32),
    );
    f.verifyExecution.mockImplementation(async (proposal, transactionHash) => ({
      proposal,
      transactionHash,
      executor: coordinationSafe,
      blockHash: nativeExecutionAttachmentSchema.shape.transactionHash.parse(
        "0x" + "55".repeat(32),
      ),
      blockNumber: 4,
      blockTimestamp: "1000",
      historicalThreshold: 2,
      isSuccessful,
      ethGasPrice: null,
    }));
    const submission = await coordinationSubmission();
    expect(
      (await f.request(base, { method: "POST", body: JSON.stringify(submission) })).status,
    ).toBe(201);
    const original = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    const attachment = {
      schemaVersion: "safu.native-execution-reference.v1",
      scope,
      safeTxHash: submission.proposal.safeTxHash,
      transactionHash: executionHash,
    };
    expect(
      (
        await f.request(`${base}/${submission.proposal.safeTxHash}/execution-reference`, {
          method: "POST",
          body: JSON.stringify(attachment),
        })
      ).status,
    ).toBe(201);
    const path = `https://native.test/api/native/compat/v1/chains/${scope.chainId}/safes/${scope.safe}/api/v2/multisig-transactions/${submission.proposal.safeTxHash}/`;
    const response = await f.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const detail = nativeExecutedTransactionDetailSchema.parse(await response.json());
    expect(detail).toMatchObject({
      safeTxHash: submission.proposal.safeTxHash,
      transactionHash: executionHash,
      isExecuted: true,
      isSuccessful,
      confirmationsRequired: 2,
      trusted: false,
      signatures: null,
    });
    expect("confirmations" in detail).toBe(false);
    f.restart();
    expect((await f.request(path)).status).toBe(200);
    const after = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${base}/${submission.proposal.safeTxHash}`)).json(),
    );
    expect(after.expiresAt).toBe(original.expiresAt);
    expect(after.confirmations).toEqual(original.confirmations);
    expect(f.verifyExecution).toHaveBeenCalledTimes(3);
  },
);

// Real Core -> service adapter -> controller refusal tests. RPC packets are a
// synthetic boundary fixture; unlike the owned Geth consumer, these are not
// chain execution proof. No success DTO is supplied to the verifier.
function executionEvidenceClient(
  subject: SafeProposal,
  variant:
    | "null-context"
    | "extra-context"
    | "decode"
    | "outcome"
    | "wrong-chain"
    | "transport"
    | "inner-failure",
) {
  const executionHash = nativeExecutionAttachmentSchema.shape.transactionHash.parse(
      "0x" + "44".repeat(32),
    ),
    blockHash = nativeExecutionAttachmentSchema.shape.transactionHash.parse("0x" + "55".repeat(32));
  const hash0 = "0x" + "00".repeat(32),
    singleton = "0x2222222222222222222222222222222222222222";
  // Wire-shaped bytes for provider refusals; no owner-quorum proof is inferred.
  const packed = encodeExecuteTransaction(subject, numberToHex(27, { size: 65 }));
  const transaction = {
    hash: executionHash,
    blockHash,
    blockNumber: "0x4",
    transactionIndex: "0x0",
    from: coordinationSafe,
    to: subject.safe,
    value: "0x0",
    input: variant === "decode" ? "0x00" : packed,
    gas: "0x7a120",
    gasPrice: "0x1",
    nonce: "0x0",
    type: "0x0",
    v: "0x1b",
    r: hash0,
    s: hash0,
    chainId: "0x539",
  };
  const receipt = {
    transactionHash: executionHash,
    blockHash,
    blockNumber: "0x4",
    transactionIndex: "0x0",
    from: coordinationSafe,
    to: subject.safe,
    status: "0x1",
    gasUsed: "0x5208",
    cumulativeGasUsed: "0x5208",
    effectiveGasPrice: "0x1",
    contractAddress: null,
    type: "0x0",
    logsBloom: "0x" + "00".repeat(256),
    logs:
      variant === "inner-failure"
        ? [
            {
              address: subject.safe,
              blockHash,
              blockNumber: "0x4",
              transactionHash: executionHash,
              transactionIndex: "0x0",
              logIndex: "0x0",
              removed: false,
              topics: [toEventSelector("ExecutionFailure(bytes32,uint256)"), subject.safeTxHash],
              data: numberToHex(0, { size: 32 }),
            },
          ]
        : [],
  };
  const block = {
    hash: blockHash,
    number: "0x4",
    parentHash: hash0,
    timestamp: "0x3e8",
    gasLimit: "0xb71b00",
    gasUsed: "0x5208",
    miner: zeroAddress,
    nonce: "0x0000000000000000",
    transactionsRoot: hash0,
    receiptsRoot: hash0,
    stateRoot: hash0,
    sha3Uncles: hash0,
    logsBloom: receipt.logsBloom,
    uncles: [],
    size: "0x1",
    difficulty: "0x0",
    totalDifficulty: "0x0",
    extraData: "0x",
  };
  const request = vi.fn(
    async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      if (variant === "transport") throw new Error("synthetic transport failure");
      if (method === "eth_chainId") return variant === "wrong-chain" ? "0x1" : "0x539";
      if (method === "eth_getTransactionByHash") return transaction;
      if (method === "eth_getTransactionReceipt") return receipt;
      if (method === "eth_blockNumber") return "0x4";
      if (method === "eth_getBlockByNumber" || method === "eth_getBlockByHash")
        return { ...block, transactions: params?.[1] ? [transaction] : [executionHash] };
      throw new Error("Unexpected evidence RPC");
    },
  );
  const code = (name: string) =>
    z
      .object({ deployedBytecode: z.string() })
      .parse(
        JSON.parse(
          readFileSync(
            new NodeURL(`../../../contracts/artifacts/safe-1.5.0/${name}.json`, import.meta.url),
            "utf8",
          ),
        ),
      ).deployedBytecode;
  const trace = {
    kind: "safu.mined-entry-context.v1",
    faulted: false,
    collectorFault: false,
    error: null,
    blockHash: variant === "null-context" ? null : blockHash,
    txHash: executionHash,
    txIndex: 0,
    blockNumber: 4,
    from: coordinationSafe,
    to: subject.safe,
    input: packed,
    value: "0",
    entry: {
      safe: subject.safe,
      safeCode: code("SafeProxy"),
      slot0: "0x" + "00".repeat(12) + singleton.slice(2),
      singleton,
      singletonCode: code("Safe"),
      threshold: "0x" + "00".repeat(31) + "02",
      nonce: numberToHex(BigInt(subject.transaction.nonce), { size: 32 }),
    },
    thresholdRead: { value: "0x" + "00".repeat(31) + "02", depth: 2 },
    ...(variant === "extra-context" ? { unknownContext: true } : {}),
  };
  const publicClient = createPublicClient({
    cacheTime: 0,
    transport: custom({ request }, { retryCount: 0 }),
  });
  return {
    executionHash,
    requests: request,
    ...publicClient,
    traceTransaction: vi.fn(async () => trace),
  };
}

it("projects real Core-classified inner failure through service, HTTP and SQLite without renewing evidence", async () => {
  const f = fixture();
  const proposal = createProposal({
    chainId: 1337,
    safe: coordinationSafe,
    transaction: { ...coordinationProposal().transaction, safeTxGas: "100000" },
  });
  const localScope = { chainId: 1337, safe: proposal.safe };
  const localBase = `https://native.test/api/native/v1/chains/1337/safes/${proposal.safe}/proposals`;
  Object.assign(f.env, {
    SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7",
    SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
    SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([localScope]),
  });
  const submission = await coordinationSubmission(proposal);
  expect(
    (await f.request(localBase, { method: "POST", body: JSON.stringify(submission) })).status,
  ).toBe(201);
  const original = nativeCoordinationRecordSchema.parse(
    await (await f.request(`${localBase}/${proposal.safeTxHash}`)).json(),
  );
  const client = executionEvidenceClient(proposal, "inner-failure");
  f.verifyExecution.mockImplementation((subject, transactionHash, signal) =>
    verifyNativeExecutedTransaction(subject, transactionHash, client, signal),
  );
  expect(
    (
      await f.request(`${localBase}/${proposal.safeTxHash}/execution-reference`, {
        method: "POST",
        body: JSON.stringify({
          schemaVersion: "safu.native-execution-reference.v1",
          scope: localScope,
          safeTxHash: proposal.safeTxHash,
          transactionHash: client.executionHash,
        }),
      })
    ).status,
  ).toBe(201);
  const path = `https://native.test/api/native/compat/v1/chains/1337/safes/${proposal.safe}/api/v2/multisig-transactions/${proposal.safeTxHash}/`;
  const read = await f.request(path);
  expect(read.status).toBe(200);
  const detail = nativeExecutedTransactionDetailSchema.parse(await read.json());
  expect(detail).toMatchObject({
    isExecuted: true,
    isSuccessful: false,
    safeTxHash: proposal.safeTxHash,
    transactionHash: client.executionHash,
    confirmationsRequired: 2,
    trusted: false,
    signatures: null,
  });
  expect("confirmations" in detail).toBe(false);
  f.restart();
  expect((await f.request(path)).status).toBe(200);
  const after = nativeCoordinationRecordSchema.parse(
    await (await f.request(`${localBase}/${proposal.safeTxHash}`)).json(),
  );
  expect(after.createdAt).toBe(original.createdAt);
  expect(after.expiresAt).toBe(original.expiresAt);
  expect(after.confirmations).toEqual(original.confirmations);
  expect(client.traceTransaction).toHaveBeenCalledTimes(3);
});
it.each([
  "null-context",
  "extra-context",
  "decode",
  "outcome",
  "wrong-chain",
  "transport",
] as const)(
  "preserves actual Core refusal family through service and controller (%s)",
  async (variant) => {
    const f = fixture(),
      proposal = createProposal({
        chainId: 1337,
        safe: coordinationSafe,
        transaction: coordinationProposal().transaction,
      });
    const localScope = { chainId: 1337, safe: proposal.safe },
      localBase = `https://native.test/api/native/v1/chains/1337/safes/${proposal.safe}/proposals`;
    Object.assign(f.env, {
      SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7",
      SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
      SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([localScope]),
    });
    const submission = await coordinationSubmission(proposal);
    expect(
      (await f.request(localBase, { method: "POST", body: JSON.stringify(submission) })).status,
    ).toBe(201);
    const client = executionEvidenceClient(proposal, variant);
    f.verifyExecution.mockImplementation((subject, transactionHash, signal) =>
      verifyNativeExecutedTransaction(subject, transactionHash, client, signal),
    );
    const response = await f.request(`${localBase}/${proposal.safeTxHash}/execution-reference`, {
      method: "POST",
      body: JSON.stringify({
        schemaVersion: "safu.native-execution-reference.v1",
        scope: localScope,
        safeTxHash: proposal.safeTxHash,
        transactionHash: client.executionHash,
      }),
    });
    expect(response.status).toBe(variant === "transport" ? 503 : 501);
    if (variant !== "transport")
      expect(await response.json()).toMatchObject({ error: { code: "native_compat_unsupported" } });
    expect(client.requests).toHaveBeenCalled();
    if (variant === "null-context" || variant === "extra-context" || variant === "outcome")
      expect(client.traceTransaction).toHaveBeenCalledTimes(1);
    const record = nativeCoordinationRecordSchema.parse(
      await (await f.request(`${localBase}/${proposal.safeTxHash}`)).json(),
    );
    expect(record.executionReference).toBeUndefined();
    expect(record.confirmations).toHaveLength(1);
  },
);

it("recomputes the full canonical Safe hash at the HTTP detail projection boundary", async () => {
  const f = fixture(),
    proposal = coordinationProposal(),
    executionHash = nativeExecutionAttachmentSchema.shape.transactionHash.parse(
      "0x" + "44".repeat(32),
    );
  Object.assign(f.env, {
    SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7",
    SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
  });
  const record = nativeCoordinationRecordSchema.parse({
    schemaVersion: "safu.native-proposal.v1",
    proposal,
    createdAt: f.time.now,
    expiresAt: f.time.now + NATIVE_COORDINATION_LIMITS.retentionMs,
    confirmations: [
      {
        ...(await coordinationSubmission(proposal)).confirmation,
        confirmedAt: f.time.now,
        observation: {
          observedAt: f.time.now,
          blockNumber: "4",
          version: "1.5.0",
          nonce: proposal.transaction.nonce,
          threshold: 2,
          ownerCount: 3,
          nonceRelation: "current",
        },
      },
    ],
    executionReference: { transactionHash: executionHash, attachedAt: f.time.now },
  });
  const valid = nativeExecutedTransactionDetail(
    record,
    {
      proposal,
      transactionHash: executionHash,
      executor: coordinationSafe,
      blockHash: nativeExecutionAttachmentSchema.shape.transactionHash.parse(
        "0x" + "55".repeat(32),
      ),
      blockNumber: 4,
      blockTimestamp: "1000",
      historicalThreshold: 2,
      isSuccessful: true,
      ethGasPrice: null,
    },
    new AbortController().signal,
  );
  let peerValue: unknown = valid;
  const peer = vi.fn(async () =>
    Response.json(peerValue, {
      headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
    }),
  );
  f.getByName.mockImplementation(() => ({ fetch: peer }));
  const path = `https://native.test/api/native/compat/v1/chains/${scope.chainId}/safes/${scope.safe}/api/v2/multisig-transactions/${proposal.safeTxHash}/`;
  expect((await f.request(path)).status).toBe(200);
  await [{ value: "1" }, { to: zeroAddress }, { nonce: "8" }].reduce(async (previous, mutation) => {
    await previous;
    peerValue = { ...valid, ...mutation };
    const response = await f.request(path);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "native_response" });
  }, Promise.resolve());
  expect(peer).toHaveBeenCalledTimes(4);
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.verifyExecution).not.toHaveBeenCalled();
  expect(f.database.statements).toBe(0);
});

it.each(["owned-geth-path-safe130l2-v1", "unqualified-profile"])(
  "preserves501 instead of falling back to1.5 for %s",
  async (profile) => {
    const subject = createProposal({
      chainId: 1337,
      safe: coordinationSafe,
      transaction: { ...coordinationProposal().transaction, safeTxGas: "100000" },
    });
    const client = executionEvidenceClient(subject, "inner-failure");
    await expect(
      verifyNativeExecutedTransaction(
        subject,
        client.executionHash,
        client,
        new AbortController().signal,
        profile,
      ),
    ).rejects.toMatchObject({
      status: 501,
      code: "native_compat_unsupported",
    });
    expect(client.traceTransaction).toHaveBeenCalledTimes(
      profile === "unqualified-profile" ? 0 : 1,
    );
  },
);
