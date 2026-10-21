import type { ActivityEvidenceStatus } from "../use-activity-evidence.js";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  analyzeTransaction,
  isAdministrativeIntentKind,
  type SafeProposal,
  type ProposalExplanation,
  type SafeTokenSnapshot,
  type TransactionAnalysis,
} from "@safu/core";
import { api } from "../api.js";
import { SAFE_IMPORT_LIMITS } from "@safu/core/safe-import";
import type { NativeCurrency } from "../proposals.js";
import {
  activityFunctionCandidate,
  type ActivityCallEvidence,
} from "../activity-interpretation.js";
import { summarizeTransactionAnalysis } from "../transaction-summary.js";
import { TransactionIntentActions } from "./TransactionIntentActions.js";
import { TransactionExplanation } from "./TransactionExplanation.js";
import { selectExactValue, TransactionFields } from "./TransactionFields.js";
import "./SafeActivityDetails.css";

// One active stored-explanation read per Activity view, including after an abort
// until its transport settles. Opening more rows must not fan out requests.
export function createActivityExplanationReader(
  read: (
    proposal: SafeProposal,
    signal: AbortSignal,
  ) => Promise<ProposalExplanation | undefined> = (proposal, signal) =>
    api.importedExplanation(proposal, signal),
) {
  type Task = {
    proposal: SafeProposal;
    key: string;
    signal: AbortSignal;
    controller: AbortController;
    finish(value: ProposalExplanation | undefined): void;
  };
  const limit = 2 * SAFE_IMPORT_LIMITS.pages * SAFE_IMPORT_LIMITS.pageSize;
  const cache = new Map<string, ProposalExplanation | undefined>();
  const queue: Task[] = [];
  let active: Task | undefined;
  let generation = 0;
  let currentView: string | undefined;
  function clear(view?: string) {
    if (view !== undefined && view !== currentView) return;
    generation++;
    currentView = undefined;
    cache.clear();
    active?.controller.abort();
    active?.finish(undefined);
    for (const task of queue.splice(0)) task.finish(undefined);
  }
  function pump() {
    if (active) return;
    const task = queue.shift();
    if (!task) return;
    if (task.signal.aborted) {
      task.finish(undefined);
      pump();
      return;
    }
    active = task;
    const started = generation;
    void Promise.resolve()
      .then(() => {
        if (task.signal.aborted || task.controller.signal.aborted || started !== generation)
          return undefined;
        return read(task.proposal, AbortSignal.any([task.signal, task.controller.signal]));
      })
      .then(
        (result) => {
          if (!task.signal.aborted && !task.controller.signal.aborted && started === generation) {
            cache.set(task.key, result);
            task.finish(result);
          } else task.finish(undefined);
        },
        () => task.finish(undefined),
      )
      .finally(() => {
        active = undefined;
        pump();
      });
  }
  return {
    read(
      proposal: SafeProposal,
      callerSignal: AbortSignal,
      view = "",
    ): Promise<ProposalExplanation | undefined> {
      if (callerSignal.aborted) return Promise.resolve(undefined);
      if (view !== currentView) {
        clear();
        currentView = view;
      }
      // The five-second lifetime starts at expansion, including time in the queue.
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(5000)]);
      const key = JSON.stringify(proposal);
      if (signal.aborted) return Promise.resolve(undefined);
      if (cache.has(key)) return Promise.resolve(structuredClone(cache.get(key)));
      if (cache.size + queue.length + (active ? 1 : 0) >= limit) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        const controller = new AbortController();
        const abort = () => {
          controller.abort();
          const index = queue.indexOf(task);
          if (index >= 0) queue.splice(index, 1);
          task.finish(undefined);
        };
        const task: Task = {
          proposal: structuredClone(proposal),
          key,
          signal,
          controller,
          finish(value) {
            signal.removeEventListener("abort", abort);
            resolve(structuredClone(value));
          },
        };
        signal.addEventListener("abort", abort, { once: true });
        queue.push(task);
        pump();
      });
    },
    clear,
  };
}

export function SafeActivityDetails({
  id,
  proposal,
  currency,
  functionEvidence,
  decodingStatus,
  onRecoverDecoding,
  tokenSnapshots,
  explanationReader,
  audit,
}: {
  id: string;
  proposal: SafeProposal;
  currency?: NativeCurrency | undefined;
  functionEvidence?: ActivityCallEvidence | undefined;
  decodingStatus?: ActivityEvidenceStatus | undefined;
  onRecoverDecoding?: (() => void) | undefined;
  tokenSnapshots?: readonly SafeTokenSnapshot[] | undefined;
  explanationReader?: Pick<ReturnType<typeof createActivityExplanationReader>, "read"> | undefined;
  audit?: ReactNode;
}) {
  // Shape-only snapshots are rebound to canonical bytes before any interpretation.
  const analysis = useMemo(() => {
    try {
      return analyzeTransaction(proposal);
    } catch {
      return undefined;
    }
  }, [proposal]);
  const canonical = analysis?.proposal;
  const intent = analysis?.intents.actions[0];
  const semantic = Boolean(
    isAdministrativeIntentKind(intent?.kind) ||
    (canonical && activityFunctionCandidate(canonical, functionEvidence)),
  );
  const observedTokenAmount = useMemo(() => {
    if (!analysis || !tokenSnapshots) return undefined;
    const summary = summarizeTransactionAnalysis(analysis, { tokens: tokenSnapshots });
    return summary.title === "Token transfer" &&
      summary.amount !== undefined &&
      !summary.amount.endsWith(" token base units")
      ? summary.amount
      : undefined;
  }, [analysis, tokenSnapshots]);
  const key = canonical
    ? `${canonical.chainId}:${canonical.safe}:${canonical.safeTxHash}`
    : undefined;
  const background = api.backgroundImportsAvailable();
  const localExplanation = background ? undefined : analysis?.explanation;
  const [result, setResult] = useState<{
    key: string;
    explanation: ProposalExplanation | TransactionAnalysis["explanation"];
  }>();
  const [settled, setSettled] = useState<string>();
  useEffect(() => {
    if (!analysis || !canonical || !key || !background) return;
    const controller = new AbortController();
    const signal = explanationReader
      ? controller.signal
      : AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const local = () => analysis.explanation;
    void (
      explanationReader
        ? explanationReader.read(canonical, signal)
        : api.importedExplanation(canonical, signal)
    )
      .catch(() => (signal.aborted ? undefined : local()))
      .then((explanation) => {
        if (controller.signal.aborted) return;
        setResult({ key, explanation: explanation ?? local() });
        setSettled(key);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettled(key);
      });
    return () => controller.abort();
  }, [key, background, explanationReader]);
  const explanation =
    localExplanation ?? (result && result.key === key ? result.explanation : undefined);
  const loading = background && key !== undefined && settled !== key;
  return (
    <div
      className={`safe-activity-details${audit ? " has-audit" : ""}`}
      id={id}
      data-testid="activity-calldata-details"
    >
      <div className="safe-activity-meaning">
        {loading && <p role="status">Preparing transaction details…</p>}
        {decodingStatus && !semantic && (
          <div aria-busy={decodingStatus.pending}>
            <p className="field-note" role="status" data-testid="activity-decoding-status">
              {decodingStatus.message}
            </p>
            {onRecoverDecoding && (
              <button
                type="button"
                className="button button-light"
                data-testid="recover-activity-decoding"
                disabled={!decodingStatus.canRecover}
                onClick={onRecoverDecoding}
              >
                {decodingStatus.pending ? "Looking up decoding…" : "Look up decoding"}
              </button>
            )}
          </div>
        )}
        {analysis && (semantic || intent?.kind === "batch") && (
          <TransactionIntentActions
            analysis={analysis}
            functionEvidence={functionEvidence}
            currency={currency}
            variant="activity"
          />
        )}
        {explanation && !semantic ? (
          <TransactionExplanation
            explanation={explanation}
            nativeCurrency={currency}
            allowLookups={false}
            compact
            variant="activity"
            observedTokenAmount={observedTokenAmount}
          />
        ) : !loading && !semantic ? (
          <p
            className="safe-activity-details-refusal"
            role="alert"
            data-testid="activity-details-refusal"
          >
            Cannot decode these stored fields as a canonical proposal. Raw transaction data is
            available below.
          </p>
        ) : null}
        {proposal.transaction.operation === 1 && (
          <p className="delegate-note">
            Delegatecall runs target code using the Safe’s storage. Review its target and complete
            calldata before approving.
          </p>
        )}
      </div>
      <details className="safe-activity-transaction-data" data-testid="activity-transaction-data">
        <summary>Transaction data</summary>
        <dl className="facts safe-activity-details-context">
          <div>
            <dt>Chain ID</dt>
            <dd data-testid="activity-details-chain">
              <code
                tabIndex={0}
                aria-label="Chain ID. Select exact value to copy."
                onFocus={(event) => selectExactValue(event.currentTarget)}
                onClick={(event) => selectExactValue(event.currentTarget)}
              >
                {proposal.chainId}
              </code>
            </dd>
          </div>
          <div>
            <dt>Safe</dt>
            <dd data-testid="activity-details-safe">
              <code
                tabIndex={0}
                aria-label="Safe address. Select exact value to copy."
                onFocus={(event) => selectExactValue(event.currentTarget)}
                onClick={(event) => selectExactValue(event.currentTarget)}
              >
                {proposal.safe}
              </code>
            </dd>
          </div>
          <div>
            <dt>Safe tx hash</dt>
            <dd data-testid="activity-details-hash">
              <code
                tabIndex={0}
                aria-label="Stored Safe transaction hash. Select exact value to copy."
                onFocus={(event) => selectExactValue(event.currentTarget)}
                onClick={(event) => selectExactValue(event.currentTarget)}
              >
                {proposal.safeTxHash}
              </code>
            </dd>
          </div>
        </dl>
        <TransactionFields proposal={proposal} showDelegateWarning={false} />
      </details>
      {audit}
    </div>
  );
}
