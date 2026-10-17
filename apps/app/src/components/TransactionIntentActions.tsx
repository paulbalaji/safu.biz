import { formatUnits } from "viem";
import type { NativeCurrency } from "../proposals.js";
import { useMemo } from "react";
import {
  explainTransactionIntents,
  type SafeProposal,
  type FunctionCandidates,
  type TransactionIntentAction,
} from "@safu/core";
import { activityFunctionCandidate } from "../activity-interpretation.js";
import { functionArgumentText } from "../function-argument.js";
import "./TransactionIntentActions.css";

function intentText(action: TransactionIntentAction) {
  const argument = (name: string) => action.arguments.find((entry) => entry.name === name)?.value;
  switch (action.kind) {
    case "safe_owner_add":
      return `Add ${argument("owner")} and require ${argument("threshold")} owner approvals.`;
    case "safe_owner_remove":
      return `Remove ${argument("owner")} and require ${argument("threshold")} owner approvals.`;
    case "safe_owner_replace":
      return `Replace ${argument("oldOwner")} with ${argument("newOwner")}.`;
    case "safe_threshold":
      return `Require ${argument("threshold")} owner approvals.`;
    case "safe_module_enable":
      return `Enable module ${argument("module")}. Modules can execute through the Safe independently of owner signatures.`;
    case "safe_module_disable":
      return `Disable module ${argument("module")}.`;
    case "safe_guard":
      return `Set the transaction guard to ${argument("guard")}.`;
    case "safe_fallback":
      return `Set the fallback handler to ${argument("handler")}.`;
    default:
      return undefined;
  }
}

/** Advisory action overlay derived locally from canonical bytes, separate from approval authority. */
export function TransactionIntentActions({
  proposal,
  functionEvidence,
  currency,
}: {
  proposal: SafeProposal;
  functionEvidence?: FunctionCandidates | undefined;
  currency?: NativeCurrency | undefined;
}) {
  const analysis = useMemo(() => explainTransactionIntents(proposal), [proposal]);
  const candidate = useMemo(
    () => activityFunctionCandidate(proposal, functionEvidence),
    [proposal, functionEvidence],
  );
  const root = analysis.actions[0];
  const administrative = root?.kind.startsWith("safe_");
  const leaves = analysis.actions.filter((action) => action.kind !== "batch");
  if (!root || (!administrative && !candidate && root.kind !== "batch")) return null;
  return (
    <section
      className="transaction-intent-actions"
      data-testid="transaction-intents"
      aria-label="Possible transaction intent"
    >
      <div className="intent-title">
        <strong>
          {administrative
            ? root.title
            : candidate
              ? `${root.operation === 1 ? "Delegatecall: " : ""}${candidate.signature.split("(")[0]}`
              : "Encoded actions"}
        </strong>
        <span className="intent-basis">
          {candidate && !administrative ? "Directory candidate" : "Calldata interpretation"}
        </span>
      </div>
      {administrative && <p className="intent-description">{intentText(root)}</p>}
      {root.value !== "0" && (
        <p data-testid="intent-native-value" className="intent-native-value">
          <span>
            {root.operation === 1 ? "Raw value (not forwarded)" : "Attached native value"}
          </span>{" "}
          <strong>
            {currency
              ? `${formatUnits(BigInt(root.value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
              : `${root.value} native base units`}
          </strong>
        </p>
      )}
      {administrative && root.target !== proposal.safe && (
        <p className="intent-target-note">
          Targets <code>{root.target}</code>, rather than this Safe. This encoding does not
          establish the target's behavior.
        </p>
      )}
      {candidate && !administrative && (
        <dl className="intent-arguments">
          {candidate.arguments.map((argument, index) => (
            <div key={index}>
              <dt>
                Argument {index + 1} <small>{argument.type}</small>
              </dt>
              <dd>
                <pre>{functionArgumentText(argument)}</pre>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {root.kind === "batch" && (
        <>
          <p>
            {leaves.length} encoded {leaves.length === 1 ? "action" : "actions"}
            {analysis.unknownCalls ? ` · ${analysis.unknownCalls} undecoded` : ""}
            {!analysis.structuralComplete ? " · incomplete expansion" : ""}
          </p>
          <details className="intent-action-list">
            <summary>Action overview</summary>
            <ol>
              {leaves.map((action) => (
                <li key={action.path.join(".")}>
                  <strong>{action.title}</strong>
                  <p>
                    {intentText(action) ?? `${action.target} · ${action.value} native base units`}
                  </p>
                  {action.qualifiers.map((qualifier) => (
                    <small key={qualifier}>{qualifier}</small>
                  ))}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
      <details className="intent-evidence">
        <summary>Interpretation evidence</summary>
        <p>{analysis.advisory}</p>
        <p>
          Target <code>{root.target}</code>
        </p>
        {root.qualifiers.map((qualifier) => (
          <p key={qualifier}>{qualifier}</p>
        ))}
        {candidate && (
          <p>
            {functionEvidence?.source} · {candidate.signature} · {functionEvidence?.retrievedAt}
          </p>
        )}
        {root.interpretations.map((item) => (
          <code key={item.signature}>{item.signature}</code>
        ))}
      </details>
    </section>
  );
}
