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
import { api, AppError } from "./api.js";
import {
  activityFunctionCandidates,
  reviewNestedCalls,
  type ActivityCallEvidence,
} from "./activity-interpretation.js";
import {
  readContractEvidence,
  readImplementationEvidence,
  readSelectorEvidence,
} from "./evidence-lookup.js";

const MAX_PROPOSALS = 40;
const MAX_SCOPES = 32;
const MAX_TARGETS = 2;
const MAX_RECOVERY_ENTRIES = 8;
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
export interface ActivityEvidenceStatus {
  message: string;
  pending: boolean;
  canRecover: boolean;
}
export type ActivityEvidenceStatuses = ReadonlyMap<string, ActivityEvidenceStatus>;
const EMPTY_STATUSES: ActivityEvidenceStatuses = new Map();
type LookupFailure = "not-found" | "busy" | "unavailable" | "cancelled";
function lookupFailure(cause: unknown): LookupFailure {
  if (cause instanceof AppError) {
    if (cause.code === "contract_abi_not_found") return "not-found";
    if (
      [
        "busy",
        "rate_limited",
        "contract_abi_rate_limited",
        "signature_lookup_rate_limited",
      ].includes(cause.code ?? "")
    )
      return "busy";
  }
  return "unavailable";
}
export interface ActivityEvidenceLookups {
  contract(
    chainId: number,
    address: Address,
    signal: AbortSignal,
    refresh?: boolean,
  ): Promise<ContractAbiEvidence>;
  implementation(
    chainId: number,
    address: Address,
    signal: AbortSignal,
    refresh?: boolean,
  ): Promise<ImplementationAbiEvidence>;
  directory(selector: string, signal: AbortSignal, refresh?: boolean): Promise<FunctionSignatures>;
}
interface TargetState {
  direct?: ContractAbiEvidence | "miss";
  implementation?: ImplementationAbiEvidence | "miss";
  directFailure?: LookupFailure;
  implementationFailure?: LookupFailure;
}
interface Context {
  generation: string;
  targets: Map<string, TargetState>;
  directories: Map<string, FunctionSignatures | "miss">;
  abiStarts: number;
  directoryStarts: number;
  automaticTargets: Set<string>;
  directoryFailures: Map<string, LookupFailure>;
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
  publishStatus: (result: ActivityEvidenceStatuses) => void;
  recovery?: { candidate: Candidate; attempted: Set<Work["kind"]> };
  limited: boolean;
  running: boolean;
  deadline: number;
  deadlineTimer: ReturnType<typeof setTimeout>;
}
type Work =
  | { kind: "contract"; candidate: Candidate; target: TargetState }
  | { kind: "implementation"; candidate: Candidate; target: TargetState }
  | { kind: "directory"; candidate: Candidate };

const browserLookups: ActivityEvidenceLookups = {
  contract: (chainId, address, signal, refresh) =>
    readContractEvidence(chainId, address, signal, refresh),
  implementation: (chainId, address, signal, refresh) =>
    readImplementationEvidence(chainId, address, signal, refresh),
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

  update(
    input: ActivityEvidenceInput,
    publish: (result: ActivityEvidenceMap) => void,
    publishStatus: (result: ActivityEvidenceStatuses) => void = () => {},
  ): void {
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
      publishStatus(EMPTY_STATUSES);
      return;
    }
    let safe: Address;
    try {
      safe = getAddress(input.scope.safe);
    } catch {
      this.stop();
      publish(EMPTY_EVIDENCE);
      publishStatus(EMPTY_STATUSES);
      return;
    }
    const scope = `${input.scope.chainId}:${safe}`;
    let context = this.contexts.get(scope);
    if (!context || context.generation !== input.generation) {
      if (!context && this.contexts.size >= MAX_SCOPES) {
        this.stop();
        publish(EMPTY_EVIDENCE);
        publishStatus(EMPTY_STATUSES);
        return;
      }
      context = {
        generation: input.generation,
        targets: new Map(),
        directories: new Map(),
        abiStarts: 0,
        directoryStarts: 0,
        automaticTargets: new Set(),
        directoryFailures: new Map(),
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
        publishStatus,
        limited: false,
        running: false,
        deadline,
        deadlineTimer: setTimeout(
          () => {
            controller.abort();
            const expired = this.session;
            if (expired?.controller === controller) {
              expired.running = false;
              expired.limited = true;
              this.publish(expired, true);
            }
          },
          Math.max(0, deadline - Date.now()),
        ),
      };
    } else {
      this.session.candidates = candidates;
      this.session.publish = publish;
      this.session.publishStatus = publishStatus;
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
      this.contexts.get(session.scope) === session.context &&
      !session.controller.signal.aborted &&
      Date.now() < session.deadline
    );
  }

  private publish(session: Session, terminal = false): void {
    if (
      this.session !== session ||
      this.contexts.get(session.scope) !== session.context ||
      (!terminal && !this.current(session))
    )
      return;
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
    const statuses = new Map<string, ActivityEvidenceStatus>();
    for (const candidate of session.candidates) {
      if (candidate.directoryOnly) continue;
      const evidence = result.get(candidate.key);
      const decoded = activityFunctionCandidates(candidate.proposal, evidence)?.decoded;
      const unique = decoded?.complete === true && decoded.candidates.length === 1;
      const target = session.context.targets.get(candidate.targetKey);
      const failures = [
        target?.directFailure,
        target?.implementationFailure,
        session.context.directoryFailures.get(candidate.selector),
      ];
      const pending =
        session.running && (!session.recovery || session.recovery.candidate.key === candidate.key);
      const directory = session.context.directories.get(candidate.selector);
      const remaining =
        target?.direct === undefined ||
        (target.direct === "miss" && target.directFailure !== "not-found") ||
        target.implementation === undefined ||
        (target.implementation === "miss" && target.implementationFailure !== "not-found") ||
        directory === undefined ||
        directory === "miss";
      const full =
        (!target && session.context.targets.size >= MAX_RECOVERY_ENTRIES) ||
        (!session.context.directories.has(candidate.selector) &&
          session.context.directories.size >= MAX_RECOVERY_ENTRIES);
      let message: string;
      if (pending) message = "Looking up decoding evidence…";
      else if (unique)
        message = "Decoding evidence available. It does not verify contract behavior.";
      else if (decoded && !decoded.complete)
        message = "Decoding evidence is incomplete. Review the original transaction.";
      else if (decoded && decoded.candidates.length > 1)
        message = "More than one interpretation fits. Review the original transaction.";
      else if (session.limited)
        message = "The decoding time or request budget was reached. Try decoding again later.";
      else if (full) message = "This account's decoding evidence limit was reached.";
      else if (failures.includes("busy"))
        message = "Decoding lookup capacity was busy. Try decoding again.";
      else if (failures.includes("unavailable") || failures.includes("cancelled"))
        message = "Decoding evidence could not be loaded. Try decoding again.";
      else if (decoded || failures.includes("not-found"))
        message = "No matching interpretation was found in the available evidence.";
      else message = "Automatic decoding coverage is limited. You can look up this transaction.";
      statuses.set(candidate.key, {
        message,
        pending,
        canRecover:
          !session.running &&
          remaining &&
          !full &&
          !candidate.directoryOnly &&
          !unique &&
          !(decoded && (decoded.candidates.length > 1 || !decoded.complete)),
      });
    }
    session.publishStatus(statuses);
  }

  /** One deliberate selected-row pipeline, at most three starts, never a refreshed automatic budget. */
  recover(key: string): void {
    const previous = this.session;
    if (!previous || previous.running || this.contexts.get(previous.scope) !== previous.context)
      return;
    const candidate = previous.candidates.find(
      (entry) => entry.key === key && !entry.directoryOnly,
    );
    if (
      !candidate ||
      (!previous.context.targets.has(candidate.targetKey) &&
        previous.context.targets.size >= MAX_RECOVERY_ENTRIES) ||
      (!previous.context.directories.has(candidate.selector) &&
        previous.context.directories.size >= MAX_RECOVERY_ENTRIES)
    )
      return;
    const controller = new AbortController();
    clearTimeout(previous.deadlineTimer);
    previous.controller.abort();
    const session: Session = {
      ...previous,
      controller,
      deadline: Date.now() + SESSION_DEADLINE_MS,
      recovery: { candidate, attempted: new Set() },
      running: false,
      limited: false,
      deadlineTimer: setTimeout(() => {
        controller.abort();
        if (this.session === session) {
          session.running = false;
          session.limited = true;
          this.publish(session, true);
        }
      }, SESSION_DEADLINE_MS),
    };
    this.session = session;
    void this.run(session);
  }

  private nextRecovery(session: Session): Work | undefined {
    const recovery = session.recovery;
    if (!recovery) return;
    const { candidate, attempted } = recovery;
    let target = session.context.targets.get(candidate.targetKey);
    if (!target && session.context.targets.size < MAX_RECOVERY_ENTRIES) {
      target = {};
      session.context.targets.set(candidate.targetKey, target);
    }
    if (
      target &&
      ((target.direct &&
        target.direct !== "miss" &&
        this.directSupports(candidate, target.direct)) ||
        (target.implementation &&
          target.implementation !== "miss" &&
          this.implementationSupports(candidate, target.implementation)))
    )
      return;
    if (
      target &&
      !attempted.has("contract") &&
      (target.direct === undefined ||
        (target.direct === "miss" && target.directFailure !== "not-found"))
    )
      return { kind: "contract", candidate, target };
    if (
      target &&
      !attempted.has("implementation") &&
      (target.implementation === undefined ||
        (target.implementation === "miss" && target.implementationFailure !== "not-found"))
    )
      return { kind: "implementation", candidate, target };
    if (
      !attempted.has("directory") &&
      (session.context.directories.get(candidate.selector) === "miss" ||
        !session.context.directories.has(candidate.selector)) &&
      (session.context.directories.has(candidate.selector) ||
        session.context.directories.size < MAX_RECOVERY_ENTRIES)
    )
      return { kind: "directory", candidate };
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
          session.context.directoryStarts < MAX_DIRECTORY_STARTS &&
          session.context.directories.size < MAX_RECOVERY_ENTRIES
        )
          return { kind: "directory", candidate };
        continue;
      }
      let target = session.context.targets.get(candidate.targetKey);
      if (
        !target &&
        session.context.targets.size < MAX_RECOVERY_ENTRIES &&
        session.context.automaticTargets.size < MAX_TARGETS &&
        session.context.abiStarts < MAX_ABI_STARTS
      ) {
        target = {};
        session.context.targets.set(candidate.targetKey, target);
      }
      if (
        target &&
        !session.context.automaticTargets.has(candidate.targetKey) &&
        session.context.automaticTargets.size < MAX_TARGETS
      )
        session.context.automaticTargets.add(candidate.targetKey);
      const automaticTarget = session.context.automaticTargets.has(candidate.targetKey);
      if (
        target &&
        automaticTarget &&
        target.direct === undefined &&
        session.context.abiStarts < MAX_ABI_STARTS
      )
        return { kind: "contract", candidate, target };
      if (
        target &&
        automaticTarget &&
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
        session.context.directoryStarts < MAX_DIRECTORY_STARTS &&
        session.context.directories.size < MAX_RECOVERY_ENTRIES
      )
        return { kind: "directory", candidate };
    }
    return undefined;
  }

  private async run(session: Session): Promise<void> {
    session.running = true;
    // Effect cleanup and synchronous account changes can cancel before an attempt starts.
    await Promise.resolve();
    const next = this.current(session)
      ? session.recovery
        ? this.nextRecovery(session)
        : this.next(session)
      : undefined;
    if (!next) {
      if (this.current(session)) clearTimeout(session.deadlineTimer);
      session.running = false;
      this.publish(session);
      return;
    }
    this.publish(session);
    const now = Date.now();
    // Share admission across mounted accounts. Ignore future timestamps on clock rollback.
    this.admission.starts = this.admission.starts.filter(
      (start) => start <= now && now - start < 60_000,
    );
    if (session.recovery && this.admission.starts.length >= 6) {
      session.running = false;
      clearTimeout(session.deadlineTimer);
      session.limited = true;
      this.publish(session);
      return;
    }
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
    session.recovery?.attempted.add(next.kind);
    const { candidate } = next;
    const refresh: [] | [boolean] = session.recovery ? [true] : [];
    try {
      if (next.kind === "contract") {
        if (!session.recovery) session.context.abiStarts += 1;
        next.target.direct = "miss";
        next.target.directFailure = "cancelled";
        const evidence = await this.lookups.contract(
          candidate.proposal.chainId,
          candidate.call.to,
          session.controller.signal,
          ...refresh,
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
        delete next.target.directFailure;
      } else if (next.kind === "implementation") {
        if (!session.recovery) session.context.abiStarts += 1;
        next.target.implementation = "miss";
        next.target.implementationFailure = "cancelled";
        const evidence = await this.lookups.implementation(
          candidate.proposal.chainId,
          candidate.call.to,
          session.controller.signal,
          ...refresh,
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
        delete next.target.implementationFailure;
      } else {
        if (!session.recovery) session.context.directoryStarts += 1;
        session.context.directories.set(candidate.selector, "miss");
        session.context.directoryFailures.set(candidate.selector, "cancelled");
        const evidence = await this.lookups.directory(
          candidate.selector,
          session.controller.signal,
          ...refresh,
        );
        if (!this.current(session)) return;
        decodeFunctionCandidates(candidate.call.data, evidence);
        session.context.directories.set(candidate.selector, structuredClone(evidence));
        session.context.directoryFailures.delete(candidate.selector);
      }
      this.publish(session);
    } catch (cause) {
      // Automatic failures stay spent; only a deliberate recovery can retry them.
      if (!this.current(session)) return;
      const failure = lookupFailure(cause);
      if (next.kind === "contract") next.target.directFailure = failure;
      else if (next.kind === "implementation") next.target.implementationFailure = failure;
      else session.context.directoryFailures.set(candidate.selector, failure);
      this.publish(session);
    }
    await this.run(session);
  }
}

const browserContexts = new Map<string, Context>();
const browserAdmission = { starts: [] as number[] };

/** Available only with background imports; inactive/offline views never start a lookup. */
export function useActivityEvidence(input: ActivityEvidenceInput) {
  const [controller] = useState(
    () => new ActivityEvidence(browserLookups, browserContexts, browserAdmission),
  );
  const [result, setResult] = useState<{
    context: string;
    proposals: string;
    evidence: ActivityEvidenceMap;
  }>();
  const [status, setStatus] = useState<{
    context: string;
    proposals: string;
    values: ActivityEvidenceStatuses;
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
    controller.update(
      { ...input, active: enabled },
      (evidence) => setResult({ context, proposals, evidence }),
      (values) => setStatus({ context, proposals, values }),
    );
  }, [controller, enabled, context, proposals]);
  useEffect(() => () => controller.stop(), [controller]);
  const currentContext = useRef({ context, proposals, enabled });
  currentContext.current = { context, proposals, enabled };
  const recover = useCallback(
    (key: string) => {
      if (
        enabled &&
        currentContext.current.enabled &&
        currentContext.current.context === context &&
        currentContext.current.proposals === proposals &&
        result?.context === context &&
        result.proposals === proposals
      )
        controller.recover(key);
    },
    [controller, enabled, result, context, proposals],
  );
  return {
    evidence:
      enabled && result?.context === context && result.proposals === proposals
        ? result.evidence
        : EMPTY_EVIDENCE,
    status:
      enabled && status?.context === context && status.proposals === proposals
        ? status.values
        : EMPTY_STATUSES,
    recover,
  };
}

/** One parent-owned nested Review consumer; manual ABI results override directory display. */
export function useReviewNestedEvidence(input: {
  active: boolean;
  proposal: CanonicalProposal | undefined;
  generation: string;
}) {
  const proposal = input.proposal;
  const { evidence } = useActivityEvidence({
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
