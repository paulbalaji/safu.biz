import { useCallback, useEffect, useRef, useState } from "react";
import {
  decodeContractAbiCandidates,
  decodeFunctionCandidates,
  decodeProposal,
  explainTransactionIntents,
  isAdministrativeIntentKind,
  parseProposal,
  type ContractAbiEvidence,
  type FunctionSignatures,
  type SafeProposal as CanonicalProposal,
} from "@safu/core";
import {
  decodeImplementationAbiCandidates,
  type ImplementationAbiEvidence,
} from "@safu/core/implementation-abi";
import { getAddress, keccak256, zeroAddress, type Address } from "viem";
import { api } from "./api.js";
import { reviewNestedCalls, type ActivityCallEvidence } from "./activity-interpretation.js";
import {
  readContractEvidence,
  readImplementationEvidence,
  readSelectorEvidence,
} from "./evidence-lookup.js";

const MAX_PROPOSALS = 40;
const MAX_SCOPES = 32;
const MAX_TARGETS = 2;
const MAX_ABI_STARTS = 4;
const MAX_DIRECTORY_STARTS = 2;
const SESSION_DEADLINE_MS = 25_000;
// The source proxies admit two starts per second; leave room for dispatch jitter.
const START_INTERVAL_MS = 600;
export interface ActivityEvidenceInput {
  active: boolean;
  scope: { chainId: number; safe: Address };
  /** Change only when the account's import generation changes, not on tab or row selection. */
  generation: string;
  proposals: readonly CanonicalProposal[];
  /** Internal selected Review consumer: immediate canonical children, directory-only. */
  nestedReview?: boolean;
}
export type ActivityEvidenceMap = ReadonlyMap<string, ActivityCallEvidence>;
const EMPTY_EVIDENCE: ActivityEvidenceMap = new Map();
export interface ActivityEvidenceLookups {
  contract(chainId: number, address: Address, signal: AbortSignal): Promise<ContractAbiEvidence>;
  implementation(
    chainId: number,
    address: Address,
    signal: AbortSignal,
  ): Promise<ImplementationAbiEvidence>;
  directory(selector: string, signal: AbortSignal): Promise<FunctionSignatures>;
}
interface TargetState {
  direct?: ContractAbiEvidence | "miss";
  implementation?: ImplementationAbiEvidence | "miss";
}
interface Context {
  generation: string;
  targets: Map<string, TargetState>;
  directories: Map<string, FunctionSignatures | "miss">;
  abiStarts: number;
  directoryStarts: number;
}
interface Candidate {
  proposal: CanonicalProposal;
  call: Pick<CanonicalProposal["transaction"], "to" | "data" | "operation" | "value">;
  directoryOnly: boolean;
  key: string;
  targetKey: string;
  selector: string;
}
interface Session {
  scope: string;
  context: Context;
  candidates: Candidate[];
  controller: AbortController;
  publish: (result: ActivityEvidenceMap) => void;
  running: boolean;
  deadline: number;
  deadlineTimer: ReturnType<typeof setTimeout>;
}
type Work =
  | { kind: "contract"; candidate: Candidate; target: TargetState }
  | { kind: "implementation"; candidate: Candidate; target: TargetState }
  | { kind: "directory"; candidate: Candidate };

const browserLookups: ActivityEvidenceLookups = {
  contract: (chainId, address, signal) => readContractEvidence(chainId, address, signal),
  implementation: (chainId, address, signal) =>
    readImplementationEvidence(chainId, address, signal),
  directory: readSelectorEvidence,
};

export function activityEvidenceKey(proposal: CanonicalProposal): string {
  return `${proposal.chainId}:${proposal.safe}:${proposal.safeTxHash}:${keccak256(proposal.transaction.data)}`;
}

function waitForStart(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** Finite display enrichment. No wallet, approval, persistence or execution consumer. */
export class ActivityEvidence {
  private session: Session | undefined;
  constructor(
    private readonly lookups: ActivityEvidenceLookups = browserLookups,
    private readonly contexts = new Map<string, Context>(),
    private readonly admission = { starts: [] as number[] },
  ) {}

  update(input: ActivityEvidenceInput, publish: (result: ActivityEvidenceMap) => void): void {
    if (
      !input.active ||
      !Number.isSafeInteger(input.scope.chainId) ||
      input.scope.chainId <= 0 ||
      input.generation.length > 256 ||
      input.proposals.length > MAX_PROPOSALS ||
      (input.nestedReview === true && input.proposals.length > 1)
    ) {
      this.stop();
      publish(EMPTY_EVIDENCE);
      return;
    }
    let safe: Address;
    try {
      safe = getAddress(input.scope.safe);
    } catch {
      this.stop();
      publish(EMPTY_EVIDENCE);
      return;
    }
    const scope = `${input.scope.chainId}:${safe}`;
    let context = this.contexts.get(scope);
    if (!context || context.generation !== input.generation) {
      if (!context && this.contexts.size >= MAX_SCOPES) {
        this.stop();
        publish(EMPTY_EVIDENCE);
        return;
      }
      context = {
        generation: input.generation,
        targets: new Map(),
        directories: new Map(),
        abiStarts: 0,
        directoryStarts: 0,
      };
      this.contexts.set(scope, context);
    }
    const candidates: Candidate[] = [];
    for (const inputProposal of input.proposals) {
      try {
        const proposal = parseProposal(inputProposal);
        if (proposal.chainId !== input.scope.chainId || proposal.safe !== safe) continue;
        if (input.nestedReview) {
          for (const { call, key } of reviewNestedCalls(proposal)) {
            if (call.selector === null) continue;
            candidates.push({
              proposal,
              call,
              directoryOnly: true,
              key,
              targetKey: `${proposal.chainId}:${call.to}`,
              selector: call.selector,
            });
          }
          continue;
        }
        const root = decodeProposal(proposal).root;
        if (
          root.path.length !== 0 ||
          root.operation !== 0 ||
          root.to === zeroAddress ||
          root.status !== "raw" ||
          root.selector === null ||
          root.candidates.length > 0
        )
          continue;
        if (isAdministrativeIntentKind(explainTransactionIntents(proposal).actions[0]?.kind))
          continue;
        candidates.push({
          proposal,
          call: proposal.transaction,
          directoryOnly: false,
          key: activityEvidenceKey(proposal),
          targetKey: `${proposal.chainId}:${root.to}`,
          selector: root.selector,
        });
      } catch {
        // Invalid stored proposals have their own refusal surface; enrichment cannot repair them.
        continue;
      }
    }
    const sameContext = this.session?.scope === scope && this.session.context === context;
    const selectionChanged =
      sameContext &&
      this.session?.candidates.map(({ key }) => key).join(";") !==
        candidates.map(({ key }) => key).join(";");
    if (!this.session || !sameContext || selectionChanged) {
      // A tab/filter/detail change cancels work for rows no longer selected. It
      // keeps both the generation's attempt budget and the existing deadline.
      const deadline =
        sameContext && this.session ? this.session.deadline : Date.now() + SESSION_DEADLINE_MS;
      this.stop();
      const controller = new AbortController();
      this.session = {
        scope,
        context,
        candidates,
        controller,
        publish,
        running: false,
        deadline,
        deadlineTimer: setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now())),
      };
    } else {
      this.session.candidates = candidates;
      this.session.publish = publish;
    }
    const session = this.session;
    this.publish(session);
    if (!session.running) void this.run(session);
  }

  stop(): void {
    if (this.session) clearTimeout(this.session.deadlineTimer);
    this.session?.controller.abort();
    this.session = undefined;
  }

  private current(session: Session): boolean {
    return (
      this.session === session &&
      !session.controller.signal.aborted &&
      Date.now() < session.deadline
    );
  }

  private publish(session: Session): void {
    if (!this.current(session)) return;
    const result = new Map<string, ActivityCallEvidence>();
    for (const candidate of session.candidates) {
      const { key, targetKey, selector } = candidate;
      const target = candidate.directoryOnly ? undefined : session.context.targets.get(targetKey);
      if (
        target?.direct &&
        target.direct !== "miss" &&
        this.directSupports(candidate, target.direct)
      )
        result.set(key, { kind: "contract", evidence: structuredClone(target.direct) });
      else if (
        target?.implementation &&
        target.implementation !== "miss" &&
        this.implementationSupports(candidate, target.implementation)
      )
        result.set(key, {
          kind: "implementation",
          evidence: structuredClone(target.implementation),
        });
      else {
        const directory = session.context.directories.get(selector);
        if (directory && directory !== "miss")
          result.set(key, { kind: "directory", evidence: structuredClone(directory) });
      }
    }
    session.publish(result);
  }

  private directSupports(candidate: Candidate, evidence: ContractAbiEvidence): boolean {
    try {
      return (
        decodeContractAbiCandidates(
          {
            chainId: candidate.proposal.chainId,
            address: candidate.call.to,
            data: candidate.call.data,
          },
          evidence,
        ).candidates.length > 0
      );
    } catch {
      return false;
    }
  }

  private implementationSupports(
    candidate: Candidate,
    evidence: ImplementationAbiEvidence,
  ): boolean {
    try {
      return (
        decodeImplementationAbiCandidates(
          {
            chainId: candidate.proposal.chainId,
            address: candidate.call.to,
            data: candidate.call.data,
          },
          evidence,
        ).decoded.candidates.length > 0
      );
    } catch {
      return false;
    }
  }

  private next(session: Session): Work | undefined {
    for (const candidate of session.candidates) {
      if (candidate.directoryOnly) {
        if (
          !session.context.directories.has(candidate.selector) &&
          session.context.directoryStarts < MAX_DIRECTORY_STARTS
        )
          return { kind: "directory", candidate };
        continue;
      }
      let target = session.context.targets.get(candidate.targetKey);
      if (
        !target &&
        session.context.targets.size < MAX_TARGETS &&
        session.context.abiStarts < MAX_ABI_STARTS
      ) {
        target = {};
        session.context.targets.set(candidate.targetKey, target);
      }
      if (target && target.direct === undefined && session.context.abiStarts < MAX_ABI_STARTS)
        return { kind: "contract", candidate, target };
      if (
        target &&
        target.direct !== undefined &&
        (target.direct === "miss" || !this.directSupports(candidate, target.direct)) &&
        target.implementation === undefined &&
        session.context.abiStarts < MAX_ABI_STARTS
      )
        return { kind: "implementation", candidate, target };
      if (
        (!target?.direct ||
          target.direct === "miss" ||
          !this.directSupports(candidate, target.direct)) &&
        (!target?.implementation ||
          target.implementation === "miss" ||
          !this.implementationSupports(candidate, target.implementation)) &&
        !session.context.directories.has(candidate.selector) &&
        session.context.directoryStarts < MAX_DIRECTORY_STARTS
      )
        return { kind: "directory", candidate };
    }
    return undefined;
  }

  private async run(session: Session): Promise<void> {
    session.running = true;
    // Effect cleanup and synchronous account changes can cancel before an attempt starts.
    await Promise.resolve();
    const next = this.current(session) ? this.next(session) : undefined;
    if (!next) {
      session.running = false;
      return;
    }
    const now = Date.now();
    // Share admission across mounted accounts. Ignore future timestamps on clock rollback.
    this.admission.starts = this.admission.starts.filter(
      (start) => start <= now && now - start < 60_000,
    );
    const last = this.admission.starts.at(-1);
    const first = this.admission.starts[0];
    const nextStart = Math.max(
      last === undefined ? now : last + START_INTERVAL_MS,
      this.admission.starts.length >= 6 && first !== undefined ? first + 60_000 : now,
    );
    if (nextStart > now) {
      await waitForStart(Math.min(nextStart, session.deadline) - now, session.controller.signal);
      await this.run(session);
      return;
    }
    this.admission.starts.push(now);
    const { candidate } = next;
    try {
      if (next.kind === "contract") {
        session.context.abiStarts += 1;
        next.target.direct = "miss";
        const evidence = await this.lookups.contract(
          candidate.proposal.chainId,
          candidate.call.to,
          session.controller.signal,
        );
        if (!this.current(session)) return;
        decodeContractAbiCandidates(
          {
            chainId: candidate.proposal.chainId,
            address: candidate.call.to,
            data: candidate.call.data,
          },
          evidence,
        );
        next.target.direct = structuredClone(evidence);
      } else if (next.kind === "implementation") {
        session.context.abiStarts += 1;
        next.target.implementation = "miss";
        const evidence = await this.lookups.implementation(
          candidate.proposal.chainId,
          candidate.call.to,
          session.controller.signal,
        );
        if (!this.current(session)) return;
        decodeImplementationAbiCandidates(
          {
            chainId: candidate.proposal.chainId,
            address: candidate.call.to,
            data: candidate.call.data,
          },
          evidence,
        );
        next.target.implementation = structuredClone(evidence);
      } else {
        session.context.directoryStarts += 1;
        session.context.directories.set(candidate.selector, "miss");
        const evidence = await this.lookups.directory(
          candidate.selector,
          session.controller.signal,
        );
        if (!this.current(session)) return;
        decodeFunctionCandidates(candidate.call.data, evidence);
        session.context.directories.set(candidate.selector, structuredClone(evidence));
      }
      this.publish(session);
    } catch {
      // Optional evidence failures consume their attempt; never retry on render or expansion.
      if (!this.current(session)) return;
    }
    await this.run(session);
  }
}

const browserContexts = new Map<string, Context>();
const browserAdmission = { starts: [] as number[] };

/** Available only with background imports; inactive/offline views never start a lookup. */
export function useActivityEvidence(input: ActivityEvidenceInput): ActivityEvidenceMap {
  const [controller] = useState(
    () => new ActivityEvidence(browserLookups, browserContexts, browserAdmission),
  );
  const [result, setResult] = useState<{
    context: string;
    proposals: string;
    evidence: ActivityEvidenceMap;
  }>();
  const enabled = input.active && api.backgroundImportsAvailable();
  const context = `${input.scope.chainId}:${input.scope.safe}:${input.generation}:${input.nestedReview === true ? "nested" : "root"}`;
  const proposals =
    input.proposals.length > MAX_PROPOSALS
      ? "oversized"
      : input.proposals
          .map((proposal) => {
            try {
              return activityEvidenceKey(proposal);
            } catch {
              return "invalid";
            }
          })
          .join(";");
  useEffect(() => {
    controller.update({ ...input, active: enabled }, (evidence) =>
      setResult({ context, proposals, evidence }),
    );
  }, [controller, enabled, context, proposals]);
  useEffect(() => () => controller.stop(), [controller]);
  return enabled && result?.context === context && result.proposals === proposals
    ? result.evidence
    : EMPTY_EVIDENCE;
}

/** One parent-owned nested Review consumer; manual ABI results override directory display. */
export function useReviewNestedEvidence(input: {
  active: boolean;
  proposal: CanonicalProposal | undefined;
  generation: string;
}) {
  const proposal = input.proposal;
  const evidence = useActivityEvidence({
    active: input.active && proposal !== undefined,
    scope: proposal ?? { chainId: 1, safe: zeroAddress },
    generation: input.generation,
    proposals: proposal ? [proposal] : [],
    nestedReview: true,
  });
  const context = proposal ? `${activityEvidenceKey(proposal)}:${input.generation}` : "";
  const currentContext = useRef(context);
  currentContext.current = context;
  const [manual, setManual] = useState<{ context: string; values: ActivityEvidenceMap }>();
  const recordContract = useCallback(
    (key: string, value: ContractAbiEvidence | undefined) => {
      if (!proposal || currentContext.current !== context) return;
      const selected = reviewNestedCalls(proposal).find((entry) => entry.key === key);
      if (!selected) return;
      let accepted: ActivityCallEvidence | undefined;
      if (value) {
        try {
          const decoded = decodeContractAbiCandidates(
            { chainId: proposal.chainId, address: selected.call.to, data: selected.call.data },
            value,
          );
          if (decoded.candidates.length > 0) accepted = { kind: "contract", evidence: value };
        } catch {
          return;
        }
      }
      setManual((previous) => {
        const values = new Map(previous?.context === context ? previous.values : []);
        if (accepted) values.set(key, accepted);
        else values.delete(key);
        return { context, values };
      });
    },
    [context, proposal],
  );
  const combined = new Map(evidence);
  if (input.active && manual?.context === context)
    for (const [key, value] of manual.values) {
      const directory = evidence.get(key);
      combined.set(
        key,
        "kind" in value &&
          value.kind === "contract" &&
          directory &&
          "kind" in directory &&
          directory.kind === "directory"
          ? { ...value, directoryEvidence: directory.evidence }
          : value,
      );
    }
  return { evidence: combined, recordContract };
}
