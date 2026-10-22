/** Closed, opt-in admission observations. Never accept request or provider objects. */
export type ReadCategory =
  | "rpc"
  | "discovery"
  | "token-discovery"
  | "asset-prices"
  | "simulation"
  | "job"
  | "publication";

const operations = {
  "ALL /api/native/*": "native-coordination",
  "GET /api/contract-abi": "contract-abi",
  "GET /api/asset-prices": "asset-prices",
  "GET /api/token-discovery": "token-discovery",
  "GET /api/discovery": "discovery",
  "POST /api/import-jobs": "import-job-create",
  "GET /api/import-jobs/:id/pages": "import-job-pages",
  "GET /api/import-jobs/:id/explanations": "import-job-explanations",
  "GET /api/import-jobs/:id/transfers": "import-job-transfers",
  "DELETE /api/import-jobs/:id": "import-job-cancel",
  "GET /api/safe-import": "safe-import",
  "GET /api/safe-import/transactions/:hash": "safe-import",
  "POST /api/import/verify": "import-verify",
  "GET /api/safe": "safe",
  "GET /api/safe-extensions": "safe-extensions",
  "GET /api/token": "token",
  "GET /api/balance": "balance",
  "POST /api/proposal/inspect": "proposal-inspect",
  "POST /api/proposal/simulate-draft": "simulate-draft",
  "POST /api/proposal/simulate": "simulate",
  "GET /api/execution": "execution",
  "GET /api/retained-imports/captures": "retained-captures",
  "GET /api/retained-imports/captures/:id": "retained-capture",
  "GET /api/retained-imports/transactions/:hash": "retained-transaction",
  "POST /api/publications/prepare": "publication-prepare",
  "POST /api/publications/recover": "publication-recover",
  "POST /api/publications/receipt": "publication-receipt",
  "POST /api/publications/retain": "publication-retain",
  "GET /api/publications/mirror": "publication-mirror",
  "POST /api/publications/jobs": "publication-job-create",
  "GET /api/publications/jobs/:id": "publication-job-read",
  "DELETE /api/publications/jobs/:id": "publication-job-cancel",
} as const;
export type ReadOperation = (typeof operations)[keyof typeof operations] | "other";
const operationNames: Readonly<Record<string, ReadOperation>> = operations;

export function readOperation(method: string, route: string): ReadOperation {
  return operationNames[`${method} ${route}`] ?? operationNames[`ALL ${route}`] ?? "other";
}

export const READ_DIAGNOSTIC_LIMITS = Object.freeze({
  active: 8,
  windowMs: 60_000,
  refusalsPerWindow: 16,
  completionsPerWindow: 16,
  durationMs: 60_000,
  counter: 1_000_000,
});
export interface ReadCounts {
  shared: number;
  indexed: number;
  simulation: number;
}
export type ReadOutcome = "complete" | "http_error" | "error" | "aborted" | "timeout";
interface ActiveRead {
  operation: ReadOperation;
  category: ReadCategory;
  started: number;
}
export interface ReadDiagnosticEvent {
  event: "safu.read-admission.v1";
  operation: ReadOperation;
  category: ReadCategory;
  outcome: ReadOutcome | "busy" | "rate_limited";
  blockedBy?: "shared" | "indexed" | "simulation";
  elapsedMs: number;
  active: ReadCounts;
  occupants: {
    operation: ReadOperation;
    category: ReadCategory;
    count: number;
    oldestMs: number;
  }[];
  suppressed: number;
  sinkFailures: number;
}
export type ReadDiagnosticSink = (event: ReadDiagnosticEvent) => void;

function duration(start: number, now: number) {
  return Math.min(READ_DIAGNOSTIC_LIMITS.durationMs, Math.max(0, Math.floor(now - start)));
}
function increment(value: number) {
  return Math.min(value + 1, READ_DIAGNOSTIC_LIMITS.counter);
}

/** Metadata is bounded by the existing admission slots; no history, queue or timer. */
export function createReadDiagnostics(sink: ReadDiagnosticSink, now: () => number) {
  const active = new Set<ActiveRead>();
  let windowStart = now();
  let refusals = 0;
  let completions = 0;
  let suppressed = 0;
  let sinkFailures = 0;
  function emit(
    read: ActiveRead,
    outcome: ReadDiagnosticEvent["outcome"],
    counts: ReadCounts,
    blockedBy?: ReadDiagnosticEvent["blockedBy"],
  ) {
    const time = now();
    if (time - windowStart >= READ_DIAGNOSTIC_LIMITS.windowMs) {
      windowStart = time;
      refusals = 0;
      completions = 0;
    }
    const refusal = outcome === "busy" || outcome === "rate_limited";
    if (
      (refusal && refusals >= READ_DIAGNOSTIC_LIMITS.refusalsPerWindow) ||
      (!refusal && completions >= READ_DIAGNOSTIC_LIMITS.completionsPerWindow)
    ) {
      suppressed = increment(suppressed);
      return;
    }
    if (refusal) refusals += 1;
    else completions += 1;
    const occupants: ReadDiagnosticEvent["occupants"] = [];
    for (const current of active) {
      const group = occupants.find(
        (entry) => entry.operation === current.operation && entry.category === current.category,
      );
      const age = duration(current.started, time);
      if (group) {
        group.count += 1;
        group.oldestMs = Math.max(group.oldestMs, age);
      } else {
        occupants.push({
          operation: current.operation,
          category: current.category,
          count: 1,
          oldestMs: age,
        });
      }
    }
    const event: ReadDiagnosticEvent = {
      event: "safu.read-admission.v1",
      operation: read.operation,
      category: read.category,
      outcome,
      ...(blockedBy ? { blockedBy } : {}),
      elapsedMs: duration(read.started, time),
      active: { shared: counts.shared, indexed: counts.indexed, simulation: counts.simulation },
      occupants,
      suppressed,
      sinkFailures,
    };
    try {
      sink(event);
      suppressed = 0;
      sinkFailures = 0;
    } catch {
      // Telemetry cannot change HTTP/admission behavior. Report closed failure counts later;
      // never log the thrown value or retry the failed sink outside the same budget.
      sinkFailures = increment(sinkFailures);
    }
  }
  return {
    start(operation: ReadOperation, category: ReadCategory): ActiveRead | undefined {
      if (active.size >= READ_DIAGNOSTIC_LIMITS.active) return undefined;
      const read = { operation, category, started: now() };
      active.add(read);
      return read;
    },
    refuse(
      operation: ReadOperation,
      category: ReadCategory,
      outcome: "busy" | "rate_limited",
      counts: ReadCounts,
      blockedBy?: ReadDiagnosticEvent["blockedBy"],
    ) {
      emit({ operation, category, started: now() }, outcome, counts, blockedBy);
    },
    finish(read: ActiveRead, outcome: ReadOutcome, counts: ReadCounts) {
      if (!active.delete(read)) return;
      emit(read, outcome, counts);
    },
  };
}
