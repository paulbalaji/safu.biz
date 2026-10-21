import { afterEach, describe, expect, it, vi } from "vitest";
import { timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/index.js";
import { createPublicClient, custom, decodeFunctionData } from "viem";
import { safeAbi, type SafeProposal, type ProposalInspectionSnapshot } from "@safu/core";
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
  NATIVE_COORDINATION_LIMITS,
} from "@safu/core/native-coordination";
import {
  CoordinationSqlite,
  coordinationSafe,
  coordinationSubmission,
  coordinationInspection,
  coordinationProposal,
} from "./native-coordination-sqlite.js";

const key = Buffer.alloc(32, 7).toString("base64url");
const scope = { chainId: 31337, safe: coordinationSafe };
const base = `https://native.test/api/native/v1/chains/${scope.chainId}/safes/${scope.safe}/proposals`;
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
    NATIVE_COORDINATION_API_KEY: key,
    SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([scope]),
    NATIVE_COORDINATION: { getByName },
  };
  const restart = () => {
    const controller = new NativeCoordinationController(database, env, {
      now: () => time.now,
      inspect,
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
