import { useEffect, useState } from "react";
import {
  decodeFunctionCandidates,
  decodeProposal,
  explainTransactionIntents,
  isAdministrativeIntentKind,
  parseProposal,
  type SafeProposal as CanonicalProposal,
  type FunctionCandidates,
  type FunctionSignatures,
} from "@safu/core";
import { getAddress, keccak256, type Address } from "viem";
import { api } from "./api.js";
import { readSelectorEvidence } from "./evidence-lookup.js";

const MAX_PROPOSALS = 40;
const MAX_SCOPES = 32;
const MAX_ATTEMPTS = 4;
// The signature proxy admits two starts per second; leave room for dispatch jitter.
const START_INTERVAL_MS = 600;
export interface ActivityEvidenceInput {
  active: boolean;
  scope: { chainId: number; safe: Address };
  /** Change only when the account's import generation changes, not on tab or row selection. */
  generation: string;
  proposals: readonly CanonicalProposal[];
}
type Evidence = ReadonlyMap<string, FunctionCandidates>;
const EMPTY_EVIDENCE: Evidence = new Map();
type Lookup = (selector: string, signal: AbortSignal) => Promise<FunctionSignatures>;
interface Context {
  generation: string;
  attempted: Set<string>;
  evidence: Map<string, FunctionSignatures>;
}
interface Candidate {
  proposal: CanonicalProposal;
  key: string;
  selector: string;
}
interface Session {
  scope: string;
  context: Context;
  candidates: Candidate[];
  controller: AbortController;
  publish: (result: Evidence) => void;
  running: boolean;
}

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
    private readonly lookup: Lookup = readSelectorEvidence,
    private readonly contexts = new Map<string, Context>(),
    private readonly admission = { starts: [] as number[] },
  ) {}

  update(input: ActivityEvidenceInput, publish: (result: Evidence) => void): void {
    if (
      !input.active ||
      !Number.isSafeInteger(input.scope.chainId) ||
      input.scope.chainId <= 0 ||
      input.generation.length > 256 ||
      input.proposals.length > MAX_PROPOSALS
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
      context = { generation: input.generation, attempted: new Set(), evidence: new Map() };
      this.contexts.set(scope, context);
    }
    const candidates: Candidate[] = [];
    for (const inputProposal of input.proposals) {
      try {
        const proposal = parseProposal(inputProposal);
        if (proposal.chainId !== input.scope.chainId || proposal.safe !== safe) continue;
        const root = decodeProposal(proposal).root;
        if (root.status !== "raw" || root.selector === null || root.candidates.length > 0) continue;
        if (isAdministrativeIntentKind(explainTransactionIntents(proposal).actions[0]?.kind))
          continue;
        candidates.push({ proposal, key: activityEvidenceKey(proposal), selector: root.selector });
      } catch {
        // Invalid stored proposals have their own refusal surface; enrichment cannot repair them.
        continue;
      }
    }
    if (this.session?.scope !== scope || this.session.context !== context) {
      this.stop();
      this.session = {
        scope,
        context,
        candidates,
        controller: new AbortController(),
        publish,
        running: false,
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
    this.session?.controller.abort();
    this.session = undefined;
  }

  private current(session: Session): boolean {
    return this.session === session && !session.controller.signal.aborted;
  }

  private publish(session: Session): void {
    if (!this.current(session)) return;
    const result = new Map<string, FunctionCandidates>();
    for (const { proposal, key, selector } of session.candidates) {
      const evidence = session.context.evidence.get(selector);
      if (!evidence) continue;
      try {
        result.set(key, decodeFunctionCandidates(proposal.transaction.data, evidence));
      } catch {
        // A mismatched or malformed evidence packet supplies no interpretation.
        continue;
      }
    }
    session.publish(result);
  }

  private async run(session: Session): Promise<void> {
    session.running = true;
    // Effect cleanup and synchronous account changes can cancel before an attempt starts.
    await Promise.resolve();
    const next =
      this.current(session) && session.context.attempted.size < MAX_ATTEMPTS
        ? session.candidates.find(({ selector }) => !session.context.attempted.has(selector))
        : undefined;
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
      await waitForStart(nextStart - now, session.controller.signal);
      await this.run(session);
      return;
    }
    this.admission.starts.push(now);
    session.context.attempted.add(next.selector);
    try {
      const evidence = await this.lookup(next.selector, session.controller.signal);
      if (!this.current(session)) return;
      // Check the packet against actual bytes before retaining it for other matching rows.
      decodeFunctionCandidates(next.proposal.transaction.data, evidence);
      session.context.evidence.set(next.selector, structuredClone(evidence));
      this.publish(session);
    } catch {
      // Optional evidence failures consume their attempt; never retry on render or expansion.
      if (!this.current(session)) return;
    }
    // At most four sequential attempts. No additional queued operation survives cancellation.
    await this.run(session);
  }
}

const browserContexts = new Map<string, Context>();
const browserAdmission = { starts: [] as number[] };

/** Available only with background imports; historical/offline review never starts a lookup. */
export function useActivityEvidence(input: ActivityEvidenceInput): Evidence {
  const [controller] = useState(
    () => new ActivityEvidence(readSelectorEvidence, browserContexts, browserAdmission),
  );
  const [result, setResult] = useState<{
    context: string;
    proposals: string;
    evidence: Evidence;
  }>();
  const enabled = input.active && api.backgroundImportsAvailable();
  const context = `${input.scope.chainId}:${input.scope.safe}:${input.generation}`;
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
