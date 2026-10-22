import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

const jobId = "1".repeat(64);
const safe = "0x1111111111111111111111111111111111111111";
const scope = { chainId: 31337, safe };
const capability = "11111111-1111-4111-8111-111111111111";
const localBindings = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
function fixture() {
  const fetcher = vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === "/start") {
      const input: unknown = await request.clone().json();
      if (!input || typeof input !== "object" || !("capability" in input))
        throw new Error("Missing capability");
      return Response.json({
        jobId,
        capability: input.capability,
        scope,
        expiresAt: "2026-10-16T12:10:00Z",
      });
    }
    return Response.json({
      schemaVersion: "safu.import-job.v1",
      scope,
      state: "running",
      expiresAt: "2026-10-16T12:10:00Z",
    });
  });
  const namespace = {
    newUniqueId: vi.fn(() => ({ toString: () => jobId })),
    idFromString: vi.fn((input: string) => ({ toString: () => input })),
    get: vi.fn(() => ({ fetch: fetcher })),
  };
  return {
    app: createApp({ discoveryChainPrefixes: { 31337: "fixture" } }),
    env: { ...localBindings, SAFE_IMPORT_JOBS: namespace },
    namespace,
    fetcher,
  };
}
const start = (body: unknown = scope) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("durable import HTTP boundary", () => {
  it("advertises background importing only when its binding exists", async () => {
    const { app, env: configured } = fixture();
    const without = await app.request("/api/chains", {}, localBindings);
    const withJobs = await app.request("/api/chains", {}, configured);
    expect(without.headers.get("X-Safu-Background-Imports")).toBeNull();
    expect(withJobs.headers.get("X-Safu-Background-Imports")).toBe("1");
    expect(await withJobs.json()).toEqual(await without.json());
    const legacy = await app.request(
      `/api/safe-import?chainId=31337&safe=${safe}&kind=pending`,
      {},
      configured,
    );
    expect(legacy.status).toBe(404);
    expect(await legacy.json()).toMatchObject({ error: { code: "background_import_required" } });
  });
  it("starts only a fixed supported source and returns a scoped opaque capability", async () => {
    const { app, env, fetcher } = fixture();
    const response = await app.request("/api/import-jobs", start(), env);
    expect(response.status).toBe(201);
    const result: unknown = await response.json();
    expect(result).toMatchObject({ jobId, scope });
    const request = fetcher.mock.calls[0]?.[0];
    expect(request?.url).toBe("https://import-job.internal/start");
    expect(await request?.clone().json()).toMatchObject({ scope, prefix: "fixture" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(result)).not.toMatch(/fixture|127\.0\.0\.1|apiKey/);
  });
  it.each([
    { ...scope, purpose: "history" },
    { ...scope, purpose: "visible-pending-refresh", offset: 2 },
    { ...scope, prefix: "attacker" },
    { ...scope, apiKey: "caller-key" },
    { ...scope, url: "https://attacker.invalid" },
    { ...scope, safe: "0x0" },
    { ...scope, chainId: 0 },
  ])("refuses caller source/configuration before provisioning: %j", async (body) => {
    const { app, env, namespace } = fixture();
    expect((await app.request("/api/import-jobs", start(body), env)).status).toBe(400);
    expect(namespace.newUniqueId).not.toHaveBeenCalled();
  });
  it("refuses foreign-origin creation and leaves no background work", async () => {
    const { app, env, namespace } = fixture();
    const request = start();
    expect(
      (
        await app.request(
          "/api/import-jobs",
          { ...request, headers: { ...request.headers, Origin: "https://attacker.invalid" } },
          env,
        )
      ).status,
    ).toBe(400);
    expect(namespace.newUniqueId).not.toHaveBeenCalled();
  });
  it("does not provision a job without a namespace or configured chain", async () => {
    const { app, env: configured, namespace } = fixture();
    expect((await app.request("/api/import-jobs", start(), localBindings)).status).toBe(503);
    expect(
      (await app.request("/api/import-jobs", start({ ...scope, chainId: 2 }), configured)).status,
    ).toBe(404);
    expect(namespace.newUniqueId).not.toHaveBeenCalled();
  });
  it.each([
    "/pages?kind=pending&offset=20",
    "/pages?kind=pending&offset=02",
    "/pages?kind=pending&kind=history",
    "/pages?kind=pending&url=https://attacker.invalid",
    "/explanations?hash=0x1234",
    "/transfers?url=https://attacker.invalid",
  ])("refuses malformed reads before namespace access: %s", async (suffix) => {
    const { app, env, namespace } = fixture();
    const response = await app.request(
      `/api/import-jobs/${jobId}${suffix}`,
      { headers: { Authorization: `Bearer ${capability}` } },
      env,
    );
    expect(response.status).toBe(400);
    expect(namespace.get).not.toHaveBeenCalled();
  });
  it("forwards only validated page coordinates and a header capability", async () => {
    const { app, env, fetcher } = fixture();
    const response = await app.request(
      `/api/import-jobs/${jobId}/pages?kind=history&offset=18`,
      { headers: { Authorization: `Bearer ${capability}` } },
      env,
    );
    expect(response.status).toBe(200);
    const request = fetcher.mock.calls[0]?.[0];
    expect(request?.url).toBe("https://import-job.internal/pages?kind=history&offset=18");
    expect(request?.headers.get("Authorization")).toBe(`Bearer ${capability}`);
    expect(request?.url).not.toContain(capability);
  });
  it("forwards the transfer observation with no caller-controlled query", async () => {
    const { app, env, fetcher } = fixture();
    const response = await app.request(
      `/api/import-jobs/${jobId}/transfers`,
      {
        headers: { Authorization: `Bearer ${capability}` },
      },
      env,
    );
    expect(response.status).toBe(200);
    const request = fetcher.mock.calls[0]?.[0];
    expect(request?.url).toBe("https://import-job.internal/transfers?");
    expect(request?.headers.get("Authorization")).toBe(`Bearer ${capability}`);
  });
  it("refuses missing capabilities and never forwards the admission path", async () => {
    const { app, env, namespace } = fixture();
    expect(
      (await app.request(`/api/import-jobs/${jobId}/pages?kind=pending`, {}, env)).status,
    ).toBe(400);
    expect(
      (await app.request(`/api/import-jobs/${jobId}/admission`, { method: "POST" }, env)).status,
    ).toBe(404);
    expect(namespace.get).not.toHaveBeenCalled();
  });
  it("bounds metadata polling separately from the RPC budget", async () => {
    const { app, env, fetcher } = fixture();
    await Array.from({ length: 120 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      const response = await app.request(
        `/api/import-jobs/${jobId}/pages?kind=pending`,
        { headers: { Authorization: `Bearer ${capability}` } },
        env,
      );
      expect(response.status).toBe(200);
    }, Promise.resolve());
    expect(
      (
        await app.request(
          `/api/import-jobs/${jobId}/pages?kind=pending`,
          { headers: { Authorization: `Bearer ${capability}` } },
          env,
        )
      ).status,
    ).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(120);
  });
});

it.each(["visible-pending-refresh", "visible-incoming-transfers"])(
  "forwards the exact %s purpose through the same bound capability creation route",
  async (purpose) => {
    const { app, env, fetcher } = fixture();
    const response = await app.request("/api/import-jobs", start({ ...scope, purpose }), env);
    expect(response.status).toBe(201);
    expect(await fetcher.mock.calls[0]?.[0].clone().json()).toMatchObject({
      scope,
      purpose,
      prefix: "fixture",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

it("forwards the exact pending floor outside the Safe scope and refuses history floors before creating a job", async () => {
  const f = fixture();
  const response = await f.app.request(
    "/api/import-jobs",
    start({ ...scope, purpose: "visible-pending-refresh", nonceFloor: "9007199254740993" }),
    f.env,
  );
  expect(response.status).toBe(201);
  expect(await f.fetcher.mock.calls[0]?.[0].clone().json()).toMatchObject({
    scope,
    purpose: "visible-pending-refresh",
    nonceFloor: "9007199254740993",
  });
  const prior = f.namespace.newUniqueId.mock.calls.length;
  const rejected = await f.app.request(
    "/api/import-jobs",
    start({ ...scope, purpose: "visible-history-discovery", historyAnchors: [], nonceFloor: "3" }),
    f.env,
  );
  expect(rejected.status).toBe(400);
  expect(f.namespace.newUniqueId.mock.calls).toHaveLength(prior);
});

it("forwards a bounded pending window outside the Safe scope and refuses an unfiltered window before provisioning", async () => {
  const f = fixture();
  const response = await f.app.request(
    "/api/import-jobs",
    start({ ...scope, purpose: "visible-pending-refresh", nonceFloor: "0", pendingPageLimit: 2 }),
    f.env,
  );
  expect(response.status).toBe(201);
  const request = f.fetcher.mock.calls[0]?.[0];
  if (!request) throw new Error("Missing forwarded pending-window start");
  expect(request.url).toBe("https://import-job.internal/start");
  expect(await request.clone().json()).toEqual({
    scope,
    prefix: "fixture",
    capability: expect.any(String),
    purpose: "visible-pending-refresh",
    nonceFloor: "0",
    pendingPageLimit: 2,
  });
  expect(
    (
      await f.app.request(
        "/api/import-jobs",
        start({ ...scope, purpose: "visible-pending-refresh", pendingPageLimit: 2 }),
        f.env,
      )
    ).status,
  ).toBe(400);
  expect(f.namespace.newUniqueId).toHaveBeenCalledOnce();
  expect(f.namespace.get).toHaveBeenCalledOnce();
  expect(f.fetcher).toHaveBeenCalledOnce();
});

it("forwards bounded History checkpoint hints outside scope and refuses repeated hints before creating a job", async () => {
  const f = fixture();
  const historyAnchors = [`0x${"aa".repeat(32)}`];
  const response = await f.app.request(
    "/api/import-jobs",
    start({ ...scope, purpose: "visible-history-discovery", historyAnchors }),
    f.env,
  );
  expect(response.status).toBe(201);
  expect(await f.fetcher.mock.calls[0]?.[0].clone().json()).toMatchObject({
    scope,
    purpose: "visible-history-discovery",
    historyAnchors,
  });
  const prior = f.namespace.newUniqueId.mock.calls.length;
  const refused = await f.app.request(
    "/api/import-jobs",
    start({
      ...scope,
      purpose: "visible-history-discovery",
      historyAnchors: [...historyAnchors, ...historyAnchors],
    }),
    f.env,
  );
  expect(refused.status).toBe(400);
  expect(f.namespace.newUniqueId.mock.calls).toHaveLength(prior);
});
