import { formatUnits, zeroAddress } from "viem";
import type { NativeCurrency } from "../proposals.js";
import { useMemo } from "react";
import {
  explainTransactionIntents,
  isAdministrativeIntentKind,
  decodeContractAbiCandidates,
  type ContractAbiEvidence,
  type SafeProposal,
  type FunctionCandidates,
  type TransactionIntentAction,
} from "@safu/core";
import { activityFunctionCandidates } from "../activity-interpretation.js";
import { functionArgumentText } from "../function-argument.js";
import "./TransactionIntentActions.css";

function payloadText(action: TransactionIntentAction, name: string) {
  const value = action.arguments.find((entry) => entry.name === name)?.value;
  if (typeof value !== "string") return "";
  const bytes = (value.length - 2) / 2;
  return `${bytes} encoded bytes${bytes >= 4 ? ` · selector ${value.slice(0, 10)}` : ""}`;
}

function delayText(value: string) {
  const seconds = BigInt(value);
  for (const [unit, duration] of [
    ["day", 86400n],
    ["hour", 3600n],
    ["minute", 60n],
  ] as const) {
    if (seconds > 0n && seconds % duration === 0n) {
      const count = seconds / duration;
      return `${count} ${unit}${count === 1n ? "" : "s"}`;
    }
  }
  return `${seconds} second${seconds === 1n ? "" : "s"}`;
}

function intentText(action: TransactionIntentAction, currency?: NativeCurrency) {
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
    case "ownable_transfer":
      return `Request ownership transfer to ${argument("newOwner")}. The target may transfer immediately or start a pending two-step transfer.`;
    case "ownable_renounce":
      return "Request renunciation of contract ownership.";
    case "ownable_accept":
      return "Request acceptance of pending ownership by the execution caller.";
    case "access_role_grant":
      return `Request role ${argument("role")} for account ${argument("account")}.`;
    case "access_role_revoke":
      return `Request removal of role ${argument("role")} from account ${argument("account")}.`;
    case "access_role_renounce":
      return `Request renunciation of role ${argument("role")} by ${argument("callerConfirmation")}. This parameter confirms the effective caller in OpenZeppelin AccessControl.`;
    case "upgrade_implementation":
    case "upgrade_setup":
      return `Request implementation ${argument("implementation")}${action.kind === "upgrade_setup" ? ` · setup ${payloadText(action, "setup")}` : ""}.`;
    case "upgrade_proxy":
    case "upgrade_proxy_setup":
      return `Request implementation ${argument("implementation")} for encoded proxy ${argument("proxy")}${action.kind === "upgrade_proxy_setup" ? ` · setup ${payloadText(action, "setup")}` : ""}.`;
    case "timelock_schedule":
    case "timelock_execute": {
      const value = argument("value");
      const delay = argument("delay");
      if (typeof value !== "string") return undefined;
      const amount = currency
        ? `${formatUnits(BigInt(value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
        : `${value} native base units`;
      return `Encoded target ${argument("target")} · ${amount} · payload ${payloadText(action, "payload")}${action.kind === "timelock_schedule" && typeof delay === "string" ? ` · delay ${delayText(delay)}` : ""}.`;
    }
    case "timelock_cancel":
      return `Request cancellation of operation ${argument("operationId")}.`;
    default:
      return undefined;
  }
}

/** Advisory action overlay derived locally from canonical bytes, separate from approval authority. */
export function TransactionIntentActions({
  proposal,
  functionEvidence,
  currency,
  frozenContractEvidence,
}: {
  proposal: SafeProposal;
  functionEvidence?: FunctionCandidates | undefined;
  currency?: NativeCurrency | undefined;
  frozenContractEvidence?: ContractAbiEvidence | undefined;
}) {
  const analysis = useMemo(() => explainTransactionIntents(proposal), [proposal]);
  const directory = useMemo(
    () => activityFunctionCandidates(proposal, functionEvidence),
    [proposal, functionEvidence],
  );
  const candidate =
    directory?.complete && directory.candidates.length === 1 ? directory.candidates[0] : undefined;
  const contract = useMemo(() => {
    if (!frozenContractEvidence) return { decoded: undefined, refused: false };
    try {
      return {
        decoded: decodeContractAbiCandidates(
          {
            chainId: proposal.chainId,
            address: proposal.transaction.to,
            data: proposal.transaction.data,
          },
          frozenContractEvidence,
        ),
        refused: false,
      };
    } catch {
      return { decoded: undefined, refused: true };
    }
  }, [proposal, frozenContractEvidence]);
  const root = analysis.actions[0];
  const administrative = isAdministrativeIntentKind(root?.kind);
  const safeAdministrative = root?.kind.startsWith("safe_");
  const upgradeOrTimelock = root?.kind.startsWith("upgrade_") || root?.kind.startsWith("timelock_");
  const visibleQualifications =
    upgradeOrTimelock && root
      ? root.qualifiers.filter((qualifier) => !qualifier.startsWith("Possible "))
      : [];
  const leaves = analysis.actions.filter((action) => action.kind !== "batch");
  const multiple = (directory?.candidates.length ?? 0) > 1;
  if (!root || (!administrative && !candidate && root.kind !== "batch" && !multiple)) return null;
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
              : root.kind === "batch"
                ? "Encoded actions"
                : root.operation === 1
                  ? "Delegatecall interpretations"
                  : "Compatible interpretations"}
        </strong>
        <span className="intent-basis">
          {candidate && !administrative ? "Directory candidate" : "Calldata interpretation"}
        </span>
      </div>
      {administrative && <p className="intent-description">{intentText(root, currency)}</p>}
      {visibleQualifications.map((qualifier) => (
        <p className="intent-description" data-testid="intent-critical-warning" key={qualifier}>
          {qualifier}
        </p>
      ))}
      {root.kind === "ownable_renounce" && (
        <p className="intent-description" data-testid="ownership-renunciation-warning">
          If this target implements Ownable, owner-only functionality may become unavailable.
        </p>
      )}
      {root.kind === "ownable_transfer" &&
        root.arguments.some(
          (argument) => argument.name === "newOwner" && argument.value === zeroAddress,
        ) && (
          <p className="intent-description" data-testid="zero-owner-warning">
            A zero new owner may cancel a pending two-step transfer or be rejected by the target.
          </p>
        )}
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
      {safeAdministrative && root.target !== proposal.safe && (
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
                    {intentText(action, currency) ??
                      `${action.target} · ${action.value} native base units`}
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
        {upgradeOrTimelock && (
          <p>
            Calldata hash <code>{root.calldataHash}</code>
          </p>
        )}
        {upgradeOrTimelock && (
          <dl className="intent-arguments" data-testid="intent-exact-arguments">
            {root.arguments.map((argument) => (
              <div key={argument.name}>
                <dt>
                  {argument.name} · {argument.type}
                </dt>
                <dd>
                  <pre>{functionArgumentText(argument)}</pre>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {root.qualifiers
          .filter((qualifier) => !visibleQualifications.includes(qualifier))
          .map((qualifier) => (
            <p key={qualifier}>{qualifier}</p>
          ))}
        {candidate && !administrative && (
          <p>
            {functionEvidence?.source} · {candidate.signature} · {functionEvidence?.retrievedAt}
          </p>
        )}
        {(administrative || multiple) && directory && (
          <div data-testid="intent-directory-evidence">
            <p>
              {directory.complete ? "Available" : "Partial"} directory interpretations ·{" "}
              {directory.source} · {directory.retrievedAt}. Other interpretations may exist.
            </p>
            {directory.candidates.map((alternative) => (
              <div key={`${alternative.signature}:${alternative.sourceRecordId}`}>
                <code>{alternative.signature}</code>
                <dl className="intent-arguments">
                  {alternative.arguments.map((argument, index) => (
                    <div key={index}>
                      <dt>
                        Argument {index + 1} · {argument.type}
                      </dt>
                      <dd>
                        <pre>{functionArgumentText(argument)}</pre>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
        {administrative && functionEvidence && !directory && (
          <p>Supplied directory evidence could not be rebound to this calldata.</p>
        )}
        {administrative && contract.decoded && (
          <div data-testid="intent-contract-evidence">
            <p>
              Source-associated ABI interpretations · {contract.decoded.source.provider} · Block{" "}
              {contract.decoded.blockNumber}
              {contract.decoded.complete ? "" : " · Partial"}. ABI association does not establish
              proxy dispatch or effects.
            </p>
            {contract.decoded.candidates.map((alternative, candidateIndex) => (
              <div key={`${alternative.signature}:${candidateIndex}`}>
                <code>{alternative.signature}</code>
                <dl className="intent-arguments">
                  {alternative.arguments.map((argument, index) => (
                    <div key={index}>
                      <dt>
                        {argument.name || `Argument ${index + 1}`} · {argument.type}
                      </dt>
                      <dd>
                        <pre>{functionArgumentText(argument)}</pre>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
        {administrative && contract.refused && (
          <p data-testid="intent-contract-refusal">
            Supplied ABI evidence does not match this calldata or context.
          </p>
        )}
        {root.interpretations.map((item) => (
          <code key={item.signature}>{item.signature}</code>
        ))}
      </details>
    </section>
  );
}
