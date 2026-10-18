import { describe, expect, it } from "vitest";
import { getAddress, type Hex } from "viem";
import {
  buildRoute,
  historyRoute,
  parseRoute,
  routesEqual,
  safeRoute,
  type AppRoute,
  type ComposeView,
} from "../src/account-routes.js";

const address = getAddress("0x52908400098527886e0f7030069857d2e4169ee7");
const owner = getAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
const scope = { chainId: 1, safe: address };
const base = `/safes/1/${address}`;
const hash: Hex = `0x${"ab".repeat(32)}`;

const examples: [string, AppRoute, string][] = [
  ["/", { kind: "home" }, "/"],
  ["/safes", { kind: "home" }, "/"],
  ["/import", { kind: "import" }, "/import"],
  ["/open", { kind: "open" }, "/open"],
  ["/#main", { kind: "home" }, "/"],
  ["/manage", { kind: "manage" }, "/manage"],
  [base, safeRoute(scope, "overview"), base],
  [`${base}/assets#main`, safeRoute(scope, "assets"), `${base}/assets`],
  [`${base}/assets`, safeRoute(scope, "assets"), `${base}/assets`],
  [`${base}/settings`, safeRoute(scope, "settings"), `${base}/settings`],
  [`${base}/contacts`, safeRoute(scope, "contacts"), `${base}/contacts`],
  [`${base}/transactions`, safeRoute(scope, "transactions"), `${base}/transactions/queue`],
  [`${base}/transactions/queue`, safeRoute(scope, "transactions"), `${base}/transactions/queue`],
  [
    `${base}/transactions/history`,
    safeRoute(scope, "transactions", "history"),
    `${base}/transactions/history`,
  ],
  [
    `${base}/transactions/${hash}`,
    safeRoute(scope, "transactions", "pending", hash),
    `${base}/transactions/${hash}`,
  ],
  [
    `${base}/transactions/${hash}#approval-${owner}`,
    safeRoute(scope, "transactions", "pending", hash, owner),
    `${base}/transactions/${hash}#approval-${owner}`,
  ],
  ...(["send", "batch", "contract", "import"] satisfies ComposeView[]).map(
    (view): [string, AppRoute, string] => [
      `${base}/${view}`,
      { kind: "compose", ...scope, view },
      `${base}/${view}`,
    ],
  ),
];

describe("public account routes", () => {
  it.each(examples)(
    "parses %s and produces its canonical local path",
    (path, expected, canonical) => {
      const parsed = parseRoute(path);
      expect(parsed).toEqual(expected);
      if (parsed.kind === "invalid") throw new Error("Expected a valid route");
      expect(buildRoute(parsed)).toBe(canonical);
    },
  );

  it("normalizes valid addresses and hashes without changing account identity", () => {
    const parsed = parseRoute(
      `/safes/1/${address.toLowerCase()}/transactions/${hash.toUpperCase().replace("0X", "0x")}#approval-${owner.toLowerCase()}`,
    );
    expect(parsed).toEqual(safeRoute(scope, "transactions", "pending", hash, owner));
    expect(
      routesEqual(
        safeRoute(scope, "transactions", "pending", hash),
        safeRoute(scope, "transactions", "history", hash),
      ),
    ).toBe(true);
    expect(
      routesEqual(safeRoute(scope, "assets"), safeRoute({ ...scope, chainId: 137 }, "assets")),
    ).toBe(false);
  });

  it.each([
    "",
    "safes",
    "//safes",
    "https://app.safu.biz/",
    "/unknown",
    "/safes/",
    "/?safe=1",
    `${base}?signature=secret`,
    `${base}#approval-${owner}`,
    `${base}/assets/`,
    `${base}/assets#x`,
    `${base}/../manage`,
    `${base}/%61ssets`,
    `${base}\\assets`,
    `${base}/unknown`,
    `${base}/transactions/queue#approval-${owner}`,
    `${base}/transactions/${hash}#`,
    `${base}/transactions/${hash}#owner-${owner}`,
    `${base}/transactions/${hash}#approval-${owner}#x`,
    `${base}/transactions/${hash}#approval-${owner}#main`,
    `${base}/transactions/${hash}#approval-0x123`,
    `${base}/transactions/0x123`,
    `${base}/transactions/${hash}00`,
    `${base}/transactions/${hash}/extra`,
    `/safes/0/${address}`,
    `/safes/-1/${address}`,
    `/safes/01/${address}`,
    `/safes/1e2/${address}`,
    `/safes/1.0/${address}`,
    `/safes/9007199254740992/${address}`,
    `/safes/Infinity/${address}`,
    "/safes/1/0x52908400098527886E0F7030069857D2e4169EE7",
    "/safes/1/0x123",
    `${base}/transactions/${hash}#approval-0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed`,
    `/${"a".repeat(513)}`,
  ])("refuses ambiguous, malformed or payload-bearing route %s", (path) => {
    expect(parseRoute(path)).toEqual({ kind: "invalid" });
  });

  it("roundtrips independently generated account, transaction and approval identities", () => {
    for (const chainId of [1, 10, 137, 42161, Number.MAX_SAFE_INTEGER]) {
      for (let byte = 1; byte <= 64; byte++) {
        const hex = byte.toString(16).padStart(2, "0");
        const safe = getAddress(`0x${hex.repeat(20)}`);
        const nextOwner = getAddress(`0x${(255 - byte).toString(16).repeat(20)}`);
        const nextHash: Hex = `0x${hex.repeat(32)}`;
        const next = { chainId, safe };
        const routes: AppRoute[] = [
          safeRoute(next, "overview"),
          safeRoute(next, "assets"),
          safeRoute(next, "settings"),
          safeRoute(next, "contacts"),
          safeRoute(next, "transactions"),
          safeRoute(next, "transactions", "history"),
          safeRoute(next, "transactions", "pending", nextHash),
          safeRoute(next, "transactions", "pending", nextHash, nextOwner),
          { kind: "compose", ...next, view: "send" },
        ];
        for (const route of routes) {
          const path = buildRoute(route);
          expect(parseRoute(path)).toEqual(route);
          expect(path).not.toContain("?");
          expect(parseRoute(`${path}?payload=0x1234`)).toEqual({ kind: "invalid" });
        }
      }
    }
  });

  it("refuses impossible reference combinations instead of silently discarding identity", () => {
    expect(() => buildRoute(safeRoute(scope, "overview", "pending", hash))).toThrow();
    expect(() =>
      buildRoute(safeRoute(scope, "transactions", "pending", undefined, owner)),
    ).toThrow();
  });

  it("roundtrips only canonical bounded filters on the History list", () => {
    const filtered = historyRoute(scope, { kind: "incoming", query: "Alice Smith" });
    expect(buildRoute(filtered)).toBe(`${base}/transactions/history?type=received&q=Alice%20Smith`);
    expect(parseRoute(buildRoute(filtered))).toEqual(filtered);
    expect(routesEqual(filtered, historyRoute(scope, { query: "Alice Smith" }))).toBe(false);
    expect(parseRoute(`${base}/transactions/history?q=%23${"7".repeat(78)}`)).toEqual(
      historyRoute(scope, { query: `#${"7".repeat(78)}` }),
    );
  });

  it.each([
    `${base}/transactions/history?`,
    `${base}/transactions/history?q=`,
    `${base}/transactions/history?q=Alice+Smith`,
    `${base}/transactions/history?q=Alice%20Smith&type=received`,
    `${base}/transactions/history?type=all`,
    `${base}/transactions/history?type=received&type=received`,
    `${base}/transactions/history?unknown=x`,
    `${base}/transactions/history?q=%ZZ`,
    `${base}/transactions/history?q=%20Alice`,
    `${base}/transactions/history?q=${encodeURIComponent("x".repeat(81))}`,
    `${base}/transactions/queue?q=Alice`,
    `${base}/transactions/${hash}?q=Alice`,
  ])("refuses noncanonical or out-of-scope History filter route %s", (path) => {
    expect(parseRoute(path)).toEqual({ kind: "invalid" });
  });

  it("refuses attaching filters to Queue and exact incoming identities", async () => {
    expect(() =>
      buildRoute({ ...safeRoute(scope, "transactions"), historyFilter: { query: "Alice" } }),
    ).toThrow();
    expect(() =>
      buildRoute({ ...safeRoute(scope, "overview"), historyFilter: { query: "Alice" } }),
    ).toThrow();
    const { incomingRoute } = await import("../src/account-routes.js");
    expect(() =>
      buildRoute({
        ...incomingRoute({
          ...scope,
          transactionHash: hash,
          identity: { kind: "log", logIndex: 0 },
        }),
        historyFilter: { query: "Alice" },
      }),
    ).toThrow();
  });
});

describe("incoming History route identities", () => {
  it("uses literal incoming paths without aliasing a proposal or another transfer", async () => {
    const { incomingRoute } = await import("../src/account-routes.js");
    const log = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "log", logIndex: 0 },
    });
    const root = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "trace", traceAddress: [] },
    });
    expect(buildRoute(log)).toBe(`${base}/transactions/history/incoming/${hash}/log/0`);
    expect(buildRoute(root)).toBe(`${base}/transactions/history/incoming/${hash}/trace/root`);
    expect(parseRoute(buildRoute(log))).toEqual(log);
    expect(parseRoute(`${base}/transactions/${hash}`)).not.toEqual(log);
    expect(() => buildRoute({ ...log, hash })).toThrow();
    expect(() => buildRoute({ ...log, owner })).toThrow();
    expect(() => buildRoute({ ...log, safe: owner })).toThrow();
    expect(() => buildRoute({ ...log, transactionKind: "pending" })).toThrow();
  });

  it("roundtrips bounded identities across every supported depth and integer boundaries", async () => {
    const { incomingRoute, INCOMING_ROUTE_MAX_LENGTH } = await import("../src/account-routes.js");
    for (let depth = 0; depth <= 32; depth++) {
      for (const value of [0, 1, 9, 10, 999, 999999]) {
        const expected = incomingRoute({
          ...scope,
          transactionHash: hash,
          identity: { kind: "trace", traceAddress: Array(depth).fill(value) },
        });
        const path = buildRoute(expected);
        expect(parseRoute(path)).toEqual(expected);
        expect(path.length).toBeLessThanOrEqual(INCOMING_ROUTE_MAX_LENGTH);
      }
    }
    const max = incomingRoute({
      chainId: Number.MAX_SAFE_INTEGER,
      safe: address,
      transactionHash: hash,
      identity: {
        kind: "trace",
        traceAddress: [...Array(26).fill(Number.MAX_SAFE_INTEGER), 99999],
      },
    });
    expect(buildRoute(max).length).toBe(INCOMING_ROUTE_MAX_LENGTH);
    expect(parseRoute(buildRoute(max))).toEqual(max);
    expect(parseRoute(buildRoute(max).replace(/99999$/, "100000"))).toEqual({ kind: "invalid" });
    const maxLog = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "log", logIndex: Number.MAX_SAFE_INTEGER },
    });
    expect(parseRoute(buildRoute(maxLog))).toEqual(maxLog);
  });

  it.each([
    "log/01",
    "log/-1",
    "log/1.0",
    "log/9007199254740992",
    "trace/",
    "trace/00",
    "trace/0,",
    "trace/,0",
    "trace/-1",
    "trace/0%2c1",
    "trace/ROOT",
    `trace/${Array(33).fill(0).join(",")}`,
    "log/0/extra",
    `log/0#approval-${owner}`,
    "log/0?x=1",
  ])("rejects noncanonical or out-of-domain identity %s", (suffix) => {
    expect(parseRoute(`${base}/transactions/history/incoming/${hash}/${suffix}`)).toEqual({
      kind: "invalid",
    });
  });
});

describe("incoming History route identities", () => {
  it("uses literal incoming paths without aliasing a proposal or another transfer", async () => {
    const { incomingRoute } = await import("../src/account-routes.js");
    const log = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "log", logIndex: 0 },
    });
    const root = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "trace", traceAddress: [] },
    });
    expect(buildRoute(log)).toBe(`${base}/transactions/history/incoming/${hash}/log/0`);
    expect(buildRoute(root)).toBe(`${base}/transactions/history/incoming/${hash}/trace/root`);
    expect(parseRoute(buildRoute(log))).toEqual(log);
    expect(parseRoute(`${base}/transactions/${hash}`)).not.toEqual(log);
    expect(() => buildRoute({ ...log, hash })).toThrow();
    expect(() => buildRoute({ ...log, owner })).toThrow();
    expect(() => buildRoute({ ...log, safe: owner })).toThrow();
    expect(() => buildRoute({ ...log, transactionKind: "pending" })).toThrow();
  });

  it("roundtrips bounded identities across every supported depth and integer boundaries", async () => {
    const { incomingRoute, INCOMING_ROUTE_MAX_LENGTH } = await import("../src/account-routes.js");
    for (let depth = 0; depth <= 32; depth++) {
      for (const value of [0, 1, 9, 10, 999, 999999]) {
        const expected = incomingRoute({
          ...scope,
          transactionHash: hash,
          identity: { kind: "trace", traceAddress: Array(depth).fill(value) },
        });
        const path = buildRoute(expected);
        expect(parseRoute(path)).toEqual(expected);
        expect(path.length).toBeLessThanOrEqual(INCOMING_ROUTE_MAX_LENGTH);
      }
    }
    const max = incomingRoute({
      chainId: Number.MAX_SAFE_INTEGER,
      safe: address,
      transactionHash: hash,
      identity: {
        kind: "trace",
        traceAddress: [...Array(26).fill(Number.MAX_SAFE_INTEGER), 99999],
      },
    });
    expect(buildRoute(max).length).toBe(INCOMING_ROUTE_MAX_LENGTH);
    expect(parseRoute(buildRoute(max))).toEqual(max);
    expect(parseRoute(buildRoute(max).replace(/99999$/, "100000"))).toEqual({ kind: "invalid" });
    const maxLog = incomingRoute({
      ...scope,
      transactionHash: hash,
      identity: { kind: "log", logIndex: Number.MAX_SAFE_INTEGER },
    });
    expect(parseRoute(buildRoute(maxLog))).toEqual(maxLog);
  });

  it.each([
    "log/01",
    "log/-1",
    "log/1.0",
    "log/9007199254740992",
    "trace/",
    "trace/00",
    "trace/0,",
    "trace/,0",
    "trace/-1",
    "trace/0%2c1",
    "trace/ROOT",
    `trace/${Array(33).fill(0).join(",")}`,
    "log/0/extra",
    `log/0#approval-${owner}`,
    "log/0?x=1",
  ])("rejects noncanonical or out-of-domain identity %s", (suffix) => {
    expect(parseRoute(`${base}/transactions/history/incoming/${hash}/${suffix}`)).toEqual({
      kind: "invalid",
    });
  });
});
