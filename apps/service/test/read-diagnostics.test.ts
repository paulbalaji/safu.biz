import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import {
  createReadDiagnostics,
  readOperation,
  READ_DIAGNOSTIC_LIMITS,
  type ReadDiagnosticEvent,
} from "../src/read-diagnostics.js";

describe("bounded read diagnostics", () => {
  it("maps every registered admitted route template without a dynamic operation label", () => {
    const unobserved = new Set([
      "GET /api/health",
      "GET /api/function-signatures",
      "GET /api/chains",
      "GET /api/discovery/chains",
      "GET /api/publications/config",
    ]);
    const admitted = createApp().routes.filter(
      (route) => route.method !== "ALL" && !unobserved.has(`${route.method} ${route.path}`),
    );
    expect(admitted).toHaveLength(31);
    const native = createApp().routes.filter(
      (route) => route.method === "ALL" && route.path === "/api/native/*",
    );
    expect(native).toHaveLength(1);
    for (const route of [...admitted, ...native])
      expect(readOperation(route.method, route.path), `${route.method} ${route.path}`).not.toBe(
        "other",
      );
  });
  it("maps registered operations without retaining unregistered path or query contents", () => {
    expect(readOperation("POST", "/api/native/*")).toBe("native-coordination");
    expect(readOperation("GET", "/api/native/*")).toBe("native-coordination");
    expect(readOperation("GET", "/api/native/v1/chains/1/safes/PRIVATE_SCOPE/proposals")).toBe(
      "other",
    );
    expect(readOperation("GET", "/api/retained-imports/transactions/:hash")).toBe(
      "retained-transaction",
    );
    expect(readOperation("GET", "/api/import-jobs/:id/pages")).toBe("import-job-pages");
    expect(readOperation("GET", "/api/safe-import/transactions/:hash")).toBe("safe-import");
    expect(readOperation("GET", "/api/safe-import/transactions/PRIVATE_HASH")).toBe("other");
    expect(readOperation("POST", "/api/proposal/inspect")).toBe("proposal-inspect");
    expect(readOperation("GET", "/api/safe?address=PRIVATE_QUERY")).toBe("other");
    expect(readOperation("GET", "/api/retained-imports/transactions/PRIVATE_HASH")).toBe("other");
    expect(readOperation("PRIVATE_METHOD", "PRIVATE_PATH")).toBe("other");
  });

  it("bounds active metadata, spam emissions and ages without losing existing occupants", () => {
    const events: ReadDiagnosticEvent[] = [];
    let time = 0;
    const diagnostics = createReadDiagnostics(
      (event) => events.push(event),
      () => time,
    );
    const reads = Array.from({ length: 8 }, (_, index) =>
      diagnostics.start(index < 6 ? "safe" : "simulate", index < 6 ? "rpc" : "simulation"),
    );
    expect(diagnostics.start("balance", "rpc")).toBeUndefined();
    time = 100;
    for (let index = 0; index < 10_000; index += 1)
      diagnostics.refuse(
        "balance",
        "rpc",
        "busy",
        { shared: 8, indexed: 0, simulation: 2 },
        "shared",
      );
    expect(events).toHaveLength(16);
    expect(events[0]?.occupants).toEqual([
      { operation: "safe", category: "rpc", count: 6, oldestMs: 100 },
      { operation: "simulate", category: "simulation", count: 2, oldestMs: 100 },
    ]);
    time = 100_000;
    diagnostics.refuse(
      "balance",
      "rpc",
      "busy",
      { shared: 8, indexed: 0, simulation: 2 },
      "shared",
    );
    expect(events.at(-1)).toMatchObject({
      suppressed: 9984,
      occupants: [
        { operation: "safe", count: 6, oldestMs: 60_000 },
        { operation: "simulate", count: 2, oldestMs: 60_000 },
      ],
    });
    for (const [index, read] of reads.entries()) {
      if (!read) throw new Error("Expected one of eight admission records");
      diagnostics.finish(read, "complete", { shared: 7 - index, indexed: 0, simulation: 0 });
    }
    expect(events.at(-1)).toMatchObject({ occupants: [], elapsedMs: 60_000 });
    const last = reads.at(-1);
    if (!last) throw new Error("Missing final admission record");
    const count = events.length;
    diagnostics.finish(last, "complete", { shared: 0, indexed: 0, simulation: 0 });
    expect(events).toHaveLength(count);
    for (const event of events) expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(4096);
  });

  it("keeps a separate refusal budget after ordinary completion spam", () => {
    const events: ReadDiagnosticEvent[] = [];
    const diagnostics = createReadDiagnostics(
      (event) => events.push(event),
      () => 0,
    );
    for (let index = 0; index < 1000; index += 1) {
      const read = diagnostics.start("safe", "rpc");
      if (!read) throw new Error("A completed request must release metadata");
      diagnostics.finish(read, "complete", { shared: 0, indexed: 0, simulation: 0 });
    }
    expect(events).toHaveLength(16);
    diagnostics.refuse("safe", "rpc", "rate_limited", { shared: 0, indexed: 0, simulation: 0 });
    expect(events.at(-1)).toMatchObject({
      outcome: "rate_limited",
      suppressed: 984,
      occupants: [],
    });
    for (let index = 0; index < 1000; index += 1)
      diagnostics.refuse("safe", "rpc", "busy", { shared: 8, indexed: 0, simulation: 0 }, "shared");
    expect(events).toHaveLength(
      READ_DIAGNOSTIC_LIMITS.completionsPerWindow + READ_DIAGNOSTIC_LIMITS.refusalsPerWindow,
    );
  });

  it("keeps the maximum eight distinct occupant groups within the small event bound", () => {
    const events: ReadDiagnosticEvent[] = [];
    let time = 0;
    const diagnostics = createReadDiagnostics(
      (event) => events.push(event),
      () => time,
    );
    for (const operation of [
      "import-job-explanations",
      "retained-transaction",
      "publication-job-cancel",
      "publication-job-create",
      "publication-prepare",
      "publication-recover",
      "proposal-inspect",
      "token-discovery",
    ] as const)
      diagnostics.start(operation, "rpc");
    time = 1_000_000;
    diagnostics.refuse(
      "balance",
      "rpc",
      "busy",
      { shared: 8, indexed: 0, simulation: 0 },
      "shared",
    );
    expect(events[0]?.occupants).toHaveLength(8);
    expect(
      events[0]?.occupants.every((entry) => entry.count === 1 && entry.oldestMs === 60_000),
    ).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(events[0]))).toBeLessThan(4096);
  });

  it("counts failed sinks without retries or copying their errors into later records", () => {
    const events: ReadDiagnosticEvent[] = [];
    let calls = 0;
    const diagnostics = createReadDiagnostics(
      (event) => {
        calls += 1;
        if (calls === 1) throw new Error("PRIVATE_SINK_FAILURE https://provider.test/key");
        events.push(event);
      },
      () => 0,
    );
    for (let index = 0; index < 100; index += 1)
      diagnostics.refuse("safe", "rpc", "busy", { shared: 8, indexed: 0, simulation: 0 }, "shared");
    expect(calls).toBe(16);
    expect(events).toHaveLength(15);
    expect(events[0]?.sinkFailures).toBe(1);
    expect(events[1]?.sinkFailures).toBe(0);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE|https?:|provider/);
  });
});
