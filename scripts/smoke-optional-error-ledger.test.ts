import assert from "node:assert/strict";
import test from "node:test";
import { SmokeOptionalErrorLedger } from "./smoke-optional-error-ledger.js";

const token = "page1:http://127.0.0.1/api/token-discovery?chainId=31337&safe=0x01:502";
const busy = "Failed to load resource: the server responded with a status of 502 (Bad Gateway)";
const unavailable =
  "Failed to load resource: the server responded with a status of 503 (Service Unavailable)";

for (const order of ["response-first", "console-first"] as const) {
  test(`exact response and console qualify once: ${order}`, () => {
    const ledger = new SmokeOptionalErrorLedger();
    if (order === "response-first") ledger.response(1, token);
    ledger.console(token, busy);
    if (order === "console-first") ledger.response(1, token);
    assert.deepEqual(ledger.expected([]), [busy]);
  });
}

test("a late response retains console order around independently asserted manual errors", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.console(token, busy);
  ledger.console(null, unavailable);
  const manual = [unavailable];
  ledger.response(1, token);
  assert.deepEqual(ledger.expected(manual), [busy, unavailable]);
  assert.deepEqual(manual, [unavailable], "The caller's original manual assertions are unchanged");
});

test("response evidence survives another document's events on the same page", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.console(token, busy);
  const next = `${token}&next-document`;
  ledger.response(2, next);
  ledger.console(next, busy);
  ledger.response(1, token);
  assert.deepEqual(ledger.expected([]), [busy, busy]);
});

test("page, URL and status mismatches cannot qualify a console error", () => {
  for (const wrong of [
    token.replace("page1", "page2"),
    token.replace("token-discovery", "unknown"),
    token.replace(":502", ":422"),
  ]) {
    const ledger = new SmokeOptionalErrorLedger();
    ledger.response(1, token);
    ledger.console(wrong, busy);
    assert.deepEqual(ledger.expected([]), []);
    assert.notDeepEqual([busy], ledger.expected([]));
  }
});

test("surplus same-key console cannot spend a response twice", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.response(1, token);
  ledger.console(token, busy);
  ledger.console(token, busy);
  assert.deepEqual(ledger.expected([]), [busy]);
  assert.notDeepEqual([busy, busy], ledger.expected([]));
});

test("duplicated response identity is rejected even under a different key", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.response(1, token);
  assert.throws(() => ledger.response(1, "other"), /only once/);
});

test("multiple pending response candidates are ambiguous, not a blanket allowance", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.response(1, token);
  ledger.response(2, token);
  ledger.console(token, busy);
  assert.throws(() => ledger.expected([]), /Ambiguous/);
});

test("multiple unmatched consoles are ambiguous even if responses eventually arrive", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.console(token, busy);
  ledger.console(token, busy);
  ledger.response(1, token);
  ledger.response(2, token);
  assert.throws(() => ledger.expected([]), /Ambiguous/);
});

test("sequential repeated URL requests keep separate one-use response evidence", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.response(1, token);
  ledger.console(token, busy);
  ledger.console(token, busy);
  ledger.response(2, token);
  assert.deepEqual(ledger.expected([]), [busy, busy]);
});

test("unrelated console errors and extra manual-looking errors remain unexpected", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.console(null, "unexpected script failure");
  ledger.console(null, unavailable);
  ledger.console(null, unavailable);
  assert.deepEqual(ledger.expected([unavailable]), [unavailable]);
  assert.notDeepEqual(
    ["unexpected script failure", unavailable, unavailable],
    ledger.expected([unavailable]),
  );
});

test("missing manual console event refuses the caller credit", () => {
  const ledger = new SmokeOptionalErrorLedger();
  assert.throws(() => ledger.expected([unavailable]), /manual error credit/);
});

test("unused validated responses do not fabricate console errors", () => {
  const ledger = new SmokeOptionalErrorLedger();
  ledger.response(1, token);
  assert.deepEqual(ledger.expected([]), []);
});

test("event and key bounds refuse before unbounded accumulation", () => {
  const ledger = new SmokeOptionalErrorLedger();
  for (let index = 0; index < 256; index++) ledger.console(null, "error");
  assert.throws(() => ledger.console(null, "error"), /Bounded/);
  assert.throws(() => new SmokeOptionalErrorLedger().response(1, "x".repeat(2049)), /Bounded/);
  assert.throws(() => new SmokeOptionalErrorLedger().console(null, "x".repeat(4097)), /Bounded/);
});

// Exercise the actual adapter without importing app-smoke.ts's native main(). Its exact
// function block is stripped using Node's TypeScript parser; only browser events are synthetic.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { getAddress } from "viem";
import { importJobScopeSchema } from "@safu/core/import-job";

type Observer = {
  observe: (page: object, origin: string, errors: string[]) => void;
  finish: (errors: string[]) => void;
  pacing: (page: object) => boolean;
  refused: (page: object, safe: string) => boolean;
  runtime: (request: object) => void;
};
function observer(): Observer {
  const source = readFileSync(new URL("./app-smoke.ts", import.meta.url), "utf8");
  const start = source.indexOf("const verifiedRuntimeRefusals");
  const end = source.indexOf("async function settleAutomaticAccountReads", start);
  assert(start >= 0 && end > start);
  const block = stripTypeScriptTypes(source.slice(start, end));
  const value: unknown = runInNewContext(
    `${block}\n({ observe: observeOptionalReadFailures, finish: finishOptionalReadFailures,
      pacing: page => lastTokenDiscoveryResponse.has(page),
      refused: (page, safe) => refusedImportScopes.get(page)?.has(safe) ?? false,
      runtime: request => verifiedRuntimeRefusals.add(request) })`,
    { assert, getAddress, importJobScopeSchema, SmokeOptionalErrorLedger, console, URL },
    { timeout: 1000 },
  );
  function valid(input: unknown): input is Observer {
    return (
      input !== null &&
      typeof input === "object" &&
      "observe" in input &&
      typeof input.observe === "function" &&
      "finish" in input &&
      typeof input.finish === "function" &&
      "pacing" in input &&
      typeof input.pacing === "function" &&
      "refused" in input &&
      typeof input.refused === "function" &&
      "runtime" in input &&
      typeof input.runtime === "function"
    );
  }
  assert(valid(value));
  return value;
}
function adapterFixture() {
  const adapter = observer();
  const page = new EventEmitter();
  const frame = {};
  const browserPage = Object.assign(page, { mainFrame: () => frame });
  const expected: string[] = [];
  const origin = "http://127.0.0.1:1234";
  const safe = "0x1111111111111111111111111111111111111111";
  adapter.observe(browserPage, origin, expected);
  const navigate = () =>
    page.emit("request", {
      isNavigationRequest: () => true,
      frame: () => frame,
      resourceType: () => "document",
    });
  navigate();
  function request(url: string, method = "GET", body: unknown = null) {
    const value = {
      url: () => url,
      method: () => method,
      postDataJSON: () => body,
      isNavigationRequest: () => false,
      frame: () => frame,
      resourceType: () => "fetch",
    };
    page.emit("request", value);
    return value;
  }
  function response(value: ReturnType<typeof request>, status: number) {
    page.emit("response", { request: () => value, status: () => status, url: value.url });
  }
  function error(url: string, status = 502) {
    const text = `Failed to load resource: the server responded with a status of ${status}`;
    page.emit("console", { type: () => "error", location: () => ({ url }), text: () => text });
    return text;
  }
  const finish = () => {
    adapter.finish(expected);
    return expected;
  };
  return { adapter, page: browserPage, origin, safe, request, response, error, navigate, finish };
}

test("actual adapter accepts either event order and keeps old-document evidence without UI credit", () => {
  for (const mode of ["response-first", "console-first", "old-document"]) {
    const f = adapterFixture();
    const url = `${f.origin}/api/token-discovery?chainId=31337&safe=${f.safe}`;
    const request = f.request(url);
    if (mode === "old-document") f.navigate();
    if (mode === "response-first") f.response(request, 502);
    const message = f.error(url);
    if (mode !== "response-first") f.response(request, 502);
    assert.deepEqual(f.finish(), [message]);
    assert.equal(f.adapter.pacing(f.page), mode !== "old-document");
  }
});

test("actual token response boundary refuses wrong method/query/chain/checksum", () => {
  for (const [query, method] of [
    ["chainId=31337&safe=0x1111111111111111111111111111111111111111", "POST"],
    ["chainId=31337&safe=0x1111111111111111111111111111111111111111&extra=1", "GET"],
    ["chainId=1&safe=0x1111111111111111111111111111111111111111", "GET"],
    ["chainId=31337&safe=0x52908400098527886e0F7030069857D2E4169EE7", "GET"],
  ]) {
    const f = adapterFixture();
    const request = f.request(`${f.origin}/api/token-discovery?${query}`, method);
    assert.throws(() => f.response(request, 502), {
      name: "AssertionError",
    });
  }
});

test("actual adapter never credits a foreign origin or unsupported endpoint/status", () => {
  for (const [path, status] of [
    ["https://unrelated.invalid/api/token-discovery", 502],
    ["/api/unknown", 502],
    ["/api/token-discovery", 503],
  ] as const) {
    const f = adapterFixture();
    const url = path.startsWith("https:") ? path : f.origin + path;
    const request = f.request(url);
    f.response(request, status);
    f.error(url, status);
    assert.deepEqual(f.finish(), []);
  }
});

test("actual import boundary validates method/body/query and fences old-document scope", () => {
  for (const mode of ["method", "body", "query", "chain", "old-document", "current"]) {
    const f = adapterFixture();
    const url = `${f.origin}/api/import-jobs${mode === "query" ? "?extra=1" : ""}`;
    const request = f.request(
      url,
      mode === "method" ? "GET" : "POST",
      mode === "body" ? { invalid: true } : { chainId: mode === "chain" ? 1 : 31337, safe: f.safe },
    );
    if (mode === "old-document") f.navigate();
    if (!["old-document", "current"].includes(mode))
      assert.throws(() => f.response(request, 422), {
        name: mode === "body" ? "ZodError" : "AssertionError",
      });
    else {
      f.response(request, 422);
      const message = f.error(url, 422);
      assert.deepEqual(f.finish(), [message]);
      assert.equal(f.adapter.refused(f.page, f.safe), mode === "current");
    }
  }
});

test("actual simulation credit requires the existing verified request identity", () => {
  for (const verified of [false, true]) {
    const f = adapterFixture();
    const url = `${f.origin}/api/proposal/simulate`;
    const request = f.request(url, "POST");
    if (verified) f.adapter.runtime(request);
    f.response(request, 422);
    const message = f.error(url, 422);
    assert.deepEqual(f.finish(), verified ? [message] : []);
  }
});
