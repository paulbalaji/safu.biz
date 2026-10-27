import { formatUnits, zeroAddress } from "viem";
import type { NativeCurrency } from "../proposals.js";
import { useMemo, type ReactNode } from "react";
import {
  isAdministrativeIntentKind,
  decodeContractAbiCandidates,
  type ContractAbiEvidence,
  type TransactionAnalysis,
} from "@safu/core";
import {
  activityFunctionCandidates,
  nestedFunctionCandidates,
  type ActivityCallEvidence,
} from "../activity-interpretation.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { DecodedArgumentValue } from "./DecodedArgumentValue.js";
import "./TransactionIntentActions.css";
import { useContacts } from "../contacts-context.js";

type IntentAction = TransactionAnalysis["intents"]["actions"][number];

function payloadText(action: IntentAction, name: string) {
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

function intentText(action: IntentAction, currency?: NativeCurrency) {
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

function primaryIntentNote(action: IntentAction) {
  switch (action.kind) {
    case "safe_module_enable":
      return "Modules can execute through the Safe independently of owner signatures.";
    case "ownable_transfer":
      return "The target may transfer ownership immediately or start a pending two-step transfer.";
    case "access_role_renounce":
      return "The caller confirmation parameter identifies the effective caller in OpenZeppelin AccessControl.";
    default:
      return undefined;
  }
}

function primaryArgumentNames(action: IntentAction): readonly string[] {
  switch (action.kind) {
    case "safe_owner_add":
    case "safe_owner_remove":
      return ["owner", "threshold"];
    case "safe_owner_replace":
      return ["oldOwner", "newOwner"];
    case "safe_threshold":
      return ["threshold"];
    case "safe_module_enable":
    case "safe_module_disable":
      return ["module"];
    case "safe_guard":
      return ["guard"];
    case "safe_fallback":
      return ["handler"];
    case "ownable_transfer":
      return ["newOwner"];
    case "access_role_grant":
    case "access_role_revoke":
      return ["role", "account"];
    case "access_role_renounce":
      return ["role", "callerConfirmation"];
    default:
      return [];
  }
}

function primaryArgumentLabel(name: string) {
  const labels: Record<string, string> = {
    owner: "Owner",
    threshold: "Approval threshold",
    oldOwner: "Owner to replace",
    newOwner: "New owner",
    module: "Module",
    guard: "Guard",
    handler: "Fallback handler",
    role: "Role",
    account: "Account",
    callerConfirmation: "Caller confirmation",
  };
  return labels[name] ?? name;
}

/** Advisory action overlay derived locally from canonical bytes, separate from approval authority. */
export function TransactionIntentActions({
  analysis: transaction,
  functionEvidence,
  currency,
  frozenContractEvidence,
  nestedEvidence,
  variant = "review",
  embeddedBatch = false,
  renderBatch,
}: {
  analysis: TransactionAnalysis;
  variant?: "review" | "activity";
  embeddedBatch?: boolean;
  renderBatch?: ((overview: ReactNode, details: ReactNode) => ReactNode) | undefined;
  nestedEvidence?: ReadonlyMap<string, ActivityCallEvidence> | undefined;
  functionEvidence?: ActivityCallEvidence | undefined;
  currency?: NativeCurrency | undefined;
  frozenContractEvidence?: ContractAbiEvidence | undefined;
}) {
  const contacts = useContacts();
  const { proposal, intents: analysis } = transaction;
  const activity = useMemo(
    () => activityFunctionCandidates(proposal, functionEvidence),
    [proposal, functionEvidence],
  );
  const candidate =
    activity?.decoded.complete && activity.decoded.candidates.length === 1
      ? activity.decoded.candidates[0]
      : undefined;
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
  const embedded =
    embeddedBatch &&
    variant === "review" &&
    root?.kind === "batch" &&
    transaction.explanation.root.children !== undefined;
  const administrative = isAdministrativeIntentKind(root?.kind);
  const safeAdministrative = root?.kind.startsWith("safe_");
  const upgradeOrTimelock = root?.kind.startsWith("upgrade_") || root?.kind.startsWith("timelock_");
  const visibleQualifications =
    upgradeOrTimelock && root
      ? root.qualifiers.filter((qualifier) => !qualifier.startsWith("Possible "))
      : [];
  const leaves = analysis.actions.filter((action) => action.kind !== "batch");
  const relatedContacts = root
    ? [
        ...new Set([
          root.target,
          ...root.arguments.flatMap((argument) =>
            argument.type === "address" && typeof argument.value === "string"
              ? [argument.value]
              : argument.type === "address[]" && Array.isArray(argument.value)
                ? argument.value.filter((value): value is string => typeof value === "string")
                : [],
          ),
        ]),
      ].flatMap((address) => {
        const contact = contacts.resolve(proposal.chainId, address);
        return contact ? [{ address, contact }] : [];
      })
    : [];
  const multiple = (activity?.decoded.candidates.length ?? 0) > 1;
  const primaryArguments = root
    ? primaryArgumentNames(root).flatMap((name) => {
        const argumentIndex = root.arguments.findIndex((entry) => entry.name === name);
        const argument = root.arguments[argumentIndex];
        return argument ? [{ argument, argumentIndex }] : [];
      })
    : [];
  const primaryNote = root
    ? (primaryIntentNote(root) ??
      (primaryArguments.length === 0 ? intentText(root, currency) : undefined))
    : undefined;
  const activitySource = activity
    ? activity.kind === "directory"
      ? `${activity.decoded.source} · ${activity.decoded.retrievedAt}`
      : `${activity.decoded.source.provider} · Block ${activity.decoded.blockNumber}`
    : undefined;
  if (!root || (!administrative && !candidate && root.kind !== "batch" && !multiple)) return null;
  const compactActivityBatch =
    variant === "activity" && root.kind === "batch" && !candidate && !administrative;
  const grouped = embedded && renderBatch !== undefined;
  const interpretationEvidence = (
    <>
      <p>{analysis.advisory}</p>
      <dl className="facts intent-evidence-fields">
        <div>
          <dt>Target</dt>
          <dd>
            <code>{root.target}</code>
          </dd>
        </div>
        {upgradeOrTimelock && (
          <div>
            <dt>Calldata hash</dt>
            <dd>
              <code>{root.calldataHash}</code>
            </dd>
          </div>
        )}
        {candidate && !administrative && activity && (
          <>
            <div>
              <dt>Source</dt>
              <dd>
                {activity.kind === "directory"
                  ? activity.decoded.source
                  : activity.decoded.source.provider}
              </dd>
            </div>
            <div>
              <dt>{activity.kind === "directory" ? "Retrieved at" : "Observed block"}</dt>
              <dd>
                <code>
                  {activity.kind === "directory"
                    ? activity.decoded.retrievedAt
                    : activity.decoded.blockNumber}
                </code>
              </dd>
            </div>
            <div>
              <dt>Interpretation</dt>
              <dd>
                <code>{candidate.signature}</code>
              </dd>
            </div>
          </>
        )}
      </dl>
      {upgradeOrTimelock && (
        <dl className="intent-arguments decoded-arguments" data-testid="intent-exact-arguments">
          {root.arguments.map((argument, index) => (
            <div key={argument.name}>
              <dt>
                {argument.name} · {argument.type}
              </dt>
              <dd>
                <DecodedArgumentValue
                  label={`${argument.name}, argument ${index + 1}`}
                  argument={argument}
                  chainId={proposal.chainId}
                />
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
      {activity &&
        functionEvidence &&
        "kind" in functionEvidence &&
        functionEvidence.kind !== "directory" && (
          <ActivitySourceProvenance evidence={functionEvidence} />
        )}
      {(administrative || multiple) && activity && (
        <div
          data-testid={
            activity.kind === "directory" ? "intent-directory-evidence" : "intent-source-evidence"
          }
        >
          <p>
            {activity.decoded.complete ? "Available" : "Partial"}{" "}
            {activity.kind === "contract"
              ? "target ABI"
              : activity.kind === "implementation"
                ? "implementation ABI"
                : "directory"}{" "}
            interpretations · {activitySource}. Other interpretations may exist.
          </p>
          {activity.decoded.candidates.map((alternative, candidateIndex) => (
            <div key={`${alternative.signature}:${candidateIndex}`}>
              <code>{alternative.signature}</code>
              <dl className="intent-arguments decoded-arguments">
                {alternative.arguments.map((argument, index) => (
                  <div key={index}>
                    <dt>
                      {"name" in argument && argument.name
                        ? argument.name
                        : `Argument ${index + 1}`}{" "}
                      · {argument.type}
                    </dt>
                    <dd>
                      <DecodedArgumentValue
                        label={
                          "name" in argument && argument.name
                            ? `${argument.name}, argument ${index + 1}`
                            : `Argument ${index + 1}`
                        }
                        argument={argument}
                        chainId={proposal.chainId}
                      />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      )}
      {administrative && functionEvidence && !activity && (
        <p>Supplied function evidence could not be rebound to this calldata.</p>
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
              <dl className="intent-arguments decoded-arguments">
                {alternative.arguments.map((argument, index) => (
                  <div key={index}>
                    <dt>
                      {argument.name || `Argument ${index + 1}`} · {argument.type}
                    </dt>
                    <dd>
                      <DecodedArgumentValue
                        label={
                          argument.name
                            ? `${argument.name}, argument ${index + 1}`
                            : `Argument ${index + 1}`
                        }
                        argument={argument}
                        chainId={proposal.chainId}
                      />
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
    </>
  );
  const overview = (
    <section
      className={`transaction-intent-actions${variant === "activity" ? " activity-intent-actions" : ""}${embedded ? " embedded-batch-overview" : ""}`}
      data-testid="transaction-intents"
      aria-label="Possible transaction intent"
    >
      {!embedded && !compactActivityBatch && (
        <div className="intent-title">
          {variant === "activity" && candidate && !administrative ? (
            <div className="intent-call-heading" data-testid="activity-call-lead">
              <span>{root.operation === 1 ? "Delegatecall" : "Call"}</span>
              <strong>{candidate.signature.split("(")[0]}</strong>
              <span>{root.operation === 1 ? "to" : "on"}</span>
              <AddressIdentity chainId={proposal.chainId} address={root.target} compact />
            </div>
          ) : (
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
          )}
          <span className="badge intent-basis">
            {candidate && !administrative
              ? activity?.kind === "contract"
                ? "Target ABI candidate"
                : activity?.kind === "implementation"
                  ? "Implementation ABI candidate"
                  : "Directory candidate"
              : "Calldata interpretation"}
          </span>
        </div>
      )}
      {administrative && primaryNote && <p className="intent-description">{primaryNote}</p>}
      {relatedContacts.length > 0 && (
        <ul className="intent-contact-labels" data-testid="intent-contact-labels">
          {relatedContacts.map(({ address, contact }) => (
            <li key={address}>
              <small className="contact-provenance" aria-label="Saved contact">
                Saved
              </small>{" "}
              <strong>{contact.name}</strong> <code>{address}</code>
            </li>
          ))}
        </ul>
      )}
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
      {!embedded && root.value !== "0" && (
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
      {administrative && primaryArguments.length > 0 && (
        <dl
          className="intent-arguments decoded-arguments intent-primary-arguments"
          data-testid="intent-primary-arguments"
        >
          {primaryArguments.map(({ argument, argumentIndex }) => (
            <div key={argument.name}>
              <dt>
                {primaryArgumentLabel(argument.name)} <small>{argument.type}</small>
              </dt>
              <dd>
                <DecodedArgumentValue
                  label={`${primaryArgumentLabel(argument.name)}, argument ${argumentIndex + 1}`}
                  argument={argument}
                  chainId={proposal.chainId}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {safeAdministrative && root.target !== proposal.safe && (
        <p className="intent-target-note">
          Targets <code>{root.target}</code>, rather than this Safe. This encoding does not
          establish the target's behavior.
        </p>
      )}
      {candidate && !administrative && (
        <dl className="intent-arguments decoded-arguments">
          {candidate.arguments.map((argument, index) => {
            const name = "name" in argument && argument.name.trim() ? argument.name : undefined;
            const position = `Argument ${index + 1}`;
            return (
              <div key={index}>
                <dt>
                  {name ?? position}{" "}
                  <small>{name ? `${position} · ${argument.type}` : argument.type}</small>
                </dt>
                <dd>
                  <DecodedArgumentValue
                    label={name ? `${name}, argument ${index + 1}` : position}
                    argument={argument}
                    chainId={proposal.chainId}
                  />
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {root.kind === "batch" && (
        <>
          <p>
            {embedded && transaction.explanation.root.children?.length !== leaves.length
              ? `${transaction.explanation.root.children?.length} ${transaction.explanation.root.children?.length === 1 ? "call" : "calls"} in encoded order · `
              : ""}
            {leaves.length} encoded {leaves.length === 1 ? "action" : "actions"}
            {embedded && transaction.explanation.root.children?.length === leaves.length
              ? " in order"
              : ""}
            {analysis.unknownCalls
              ? ` · ${analysis.unknownCalls} ${nestedEvidence?.size ? "without a built-in interpretation" : "undecoded"}`
              : ""}
            {!analysis.structuralComplete ? " · incomplete expansion" : ""}
            {(embedded || compactActivityBatch) && (
              <>
                {" "}
                <span className="badge intent-basis">Calldata interpretation</span>
              </>
            )}
          </p>
          <details className="disclosure intent-action-list">
            <summary>Action overview</summary>
            <ol>
              {leaves.map((action) => {
                const call = transaction.explanation.root.children?.find(
                  (entry) => entry.path.join(".") === action.path.join("."),
                );
                const observed = call
                  ? nestedFunctionCandidates(proposal, call, nestedEvidence)
                  : undefined;
                const match =
                  observed?.decoded.complete && observed.decoded.candidates.length === 1
                    ? observed.decoded.candidates[0]
                    : undefined;
                return (
                  <li key={action.path.join(".")}>
                    <strong>{match ? match.signature.split("(")[0] : action.title}</strong>
                    {match && (
                      <small>
                        {observed?.kind === "contract"
                          ? "Target ABI candidate"
                          : "Directory candidate"}
                      </small>
                    )}
                    <p>
                      {intentText(action, currency) ??
                        `${action.target} · ${action.value} native base units`}
                    </p>
                    {action.qualifiers.map((qualifier) => (
                      <small key={qualifier}>{qualifier}</small>
                    ))}
                  </li>
                );
              })}
            </ol>
          </details>
        </>
      )}
      {!grouped && (
        <details className="disclosure intent-evidence">
          <summary>Interpretation evidence</summary>
          {interpretationEvidence}
        </details>
      )}
    </section>
  );
  return embedded && renderBatch
    ? renderBatch(
        overview,
        <section className="intent-evidence">
          <h3>Interpretation evidence</h3>
          {interpretationEvidence}
        </section>,
      )
    : overview;
}

function ActivitySourceProvenance({
  evidence,
}: {
  evidence: Extract<ActivityCallEvidence, { kind: "contract" | "implementation" }>;
}) {
  if (evidence.kind === "contract")
    return (
      <dl className="facts intent-evidence-fields" data-testid="intent-source-provenance">
        <div>
          <dt>Source-associated target</dt>
          <dd>
            <code>{evidence.evidence.address}</code>
          </dd>
        </div>
        <div>
          <dt>Observed block</dt>
          <dd>
            <code>{evidence.evidence.blockNumber}</code> ·{" "}
            <code>{evidence.evidence.blockHash}</code>
          </dd>
        </div>
        <div>
          <dt>Target runtime hash</dt>
          <dd>
            <code>{evidence.evidence.runtimeCodeHash}</code>
          </dd>
        </div>
        <div>
          <dt>ABI digest</dt>
          <dd>
            <code>{evidence.evidence.abiDigest}</code>
          </dd>
        </div>
      </dl>
    );
  const packet = evidence.evidence;
  return (
    <div data-testid="intent-implementation-provenance">
      <p>
        {packet.dispatch === "erc1167-canonical"
          ? "Canonical ERC-1167 runtime observed at this block. It embeds the recorded implementation and delegates in the signed target’s storage context."
          : "The fixed ERC-1967 slot contained the recorded implementation at this block; target dispatch remains unverified."}{" "}
        Later code, behavior, effects and authority remain unverified.
      </p>
      <dl className="facts intent-evidence-fields">
        <div>
          <dt>Signed target</dt>
          <dd>
            <code>{packet.target}</code>
          </dd>
        </div>
        <div>
          <dt>Recorded implementation</dt>
          <dd>
            <code>{packet.implementation}</code>
          </dd>
        </div>
        <div>
          <dt>Observed block</dt>
          <dd>
            <code>{packet.blockNumber}</code> · <code>{packet.blockHash}</code>
          </dd>
        </div>
        <div>
          <dt>Target runtime hash</dt>
          <dd>
            <code>{packet.targetRuntimeCodeHash}</code>
          </dd>
        </div>
        <div>
          <dt>Implementation runtime hash</dt>
          <dd>
            <code>{packet.implementationAbi.runtimeCodeHash}</code>
          </dd>
        </div>
        <div>
          <dt>ABI digest</dt>
          <dd>
            <code>{packet.implementationAbi.abiDigest}</code>
          </dd>
        </div>
        <div>
          <dt>Sourcify match</dt>
          <dd>
            <code>{packet.implementationAbi.source.matchId}</code>
          </dd>
        </div>
      </dl>
      {packet.schemaVersion === "safu.erc1167-implementation-abi.v1" && (
        <details className="disclosure">
          <summary>Observed canonical runtime</summary>
          <code>{packet.targetRuntimeCode}</code>
        </details>
      )}
    </div>
  );
}
