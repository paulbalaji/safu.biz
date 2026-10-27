import { useId, useState, type ReactNode } from "react";
import type { ContractAbiEvidence, TransactionAnalysis } from "@safu/core";
import { formatUnits } from "viem";
import { Icon } from "../Icon.js";
import type { NativeCurrency } from "../proposals.js";
import "./TransactionExplanation.css";
import { FunctionSignatureCandidates } from "./FunctionSignatureCandidates.js";
import { ContractAbiCandidates } from "./ContractAbiCandidates.js";
import {
  nestedCallEvidenceKey,
  nestedFunctionCandidates,
  type ActivityCallEvidence,
} from "../activity-interpretation.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { DecodedArgumentValue } from "./DecodedArgumentValue.js";

type Explanation = TransactionAnalysis["explanation"];
type Call = Explanation["root"];
type Candidate = Call["candidates"][number];
type Argument = Candidate["arguments"][number];
type BatchOverview = (render?: (overview: ReactNode, details: ReactNode) => ReactNode) => ReactNode;

interface NestedEvidenceProps {
  nestedEvidence?: ReadonlyMap<string, ActivityCallEvidence> | undefined;
  onNestedContract?: ((key: string, evidence: ContractAbiEvidence | undefined) => void) | undefined;
}
interface Props extends NestedEvidenceProps {
  explanation: Explanation;
  nativeCurrency?: NativeCurrency | undefined;
  frozenContractEvidence?: ContractAbiEvidence | undefined;
  allowLookups?: boolean;
  compact?: boolean;
  variant?: "review" | "activity";
  observedTokenAmount?: string | undefined;
  rootDelegateRiskVisible?: boolean;
  batchOverview?: BatchOverview | undefined;
}

function nativeQuantity(value: string, currency: NativeCurrency | undefined) {
  return {
    quantity: currency ? formatUnits(BigInt(value), currency.nativeCurrencyDecimals) : value,
    unit: currency ? currency.nativeCurrencySymbol : "native base units",
  };
}

function nativeValue(value: string, currency: NativeCurrency | undefined) {
  const amount = nativeQuantity(value, currency);
  return `${amount.quantity} ${amount.unit}`;
}

function heading(
  call: Call,
  currency: NativeCurrency | undefined,
): { action: string; amount?: ReturnType<typeof nativeQuantity> } {
  if (call.candidates.some((candidate) => candidate.kind === "batch_candidate"))
    return { action: "Possible batch" };
  if (call.operation === 1) return { action: "Delegatecall" };
  if (call.candidates.some((candidate) => candidate.signature.startsWith("setApprovalForAll(")))
    return { action: "Operator approval" };
  if (call.candidates.some((candidate) => candidate.signature.startsWith("approve(")))
    return { action: "Approval call" };
  if (
    call.candidates.some((candidate) =>
      /^(?:transfer|transferFrom|safeTransferFrom|safeBatchTransferFrom)\(/.test(
        candidate.signature,
      ),
    )
  )
    return { action: "Transfer call" };
  if (call.data === "0x")
    return call.value === "0"
      ? { action: "Call address" }
      : { action: "Send", amount: nativeQuantity(call.value, currency) };
  return { action: "Contract call" };
}

function recognizedRootTransfer(call: Call) {
  const candidate = call.candidates[0];
  return (
    call.path.length === 0 &&
    call.operation === 0 &&
    call.status === "candidate" &&
    call.selector !== null &&
    call.children === undefined &&
    call.candidates.length === 1 &&
    candidate?.kind === "standard_candidate" &&
    candidate.standard === "ERC-20" &&
    candidate.signature === "transfer(address,uint256)"
  );
}

function argumentLabel(argument: Argument, signature: string, index: number) {
  if (signature === "approve(address,uint256)")
    return index === 0 ? "Spender / approved address" : "Amount or token ID";
  if (signature === "transferFrom(address,address,uint256)")
    return ["From", "Recipient", "Amount or token ID"][index] ?? argument.name;
  const labels: Record<string, string> = {
    to: "Recipient",
    recipient: "Recipient",
    from: "From",
    spender: "Spender",
    operator: "Operator",
    approved: "Approval enabled",
    amount: "Quantity (base units)",
    value: "Quantity (base units)",
    tokenId: "Token ID",
    id: "Token ID",
    ids: "Token IDs",
    values: "Quantities (base units)",
    amounts: "Quantities (base units)",
    data: "Additional data",
  };
  return labels[argument.name] ?? argument.name;
}

function AddressValue({
  label,
  chainId,
  address,
  disclose,
}: {
  chainId: number;
  address: string;
  label: string;
  disclose: boolean;
}) {
  if (!disclose) return <AddressIdentity chainId={chainId} address={address} />;
  return (
    <details className="explanation-address">
      <summary aria-label={`Show full address for ${address}. ${label} (address)`}>
        <AddressIdentity chainId={chainId} address={address} compact />
        <Icon name="chevronDown" size={12} />
      </summary>
      <div>
        <AddressIdentity chainId={chainId} address={address} />
      </div>
    </details>
  );
}

function ArgumentValue({
  argument,
  label,
  chainId,
  observedTokenAmount,
  discloseAddresses,
}: {
  argument: Argument;
  label: string;
  chainId: number;
  observedTokenAmount?: string | undefined;
  discloseAddresses: boolean;
}) {
  const { type, value } = argument;
  if (typeof value === "boolean") return <span>{value ? "Yes" : "No"}</span>;
  if (typeof value !== "string")
    return (
      <details className="disclosure explanation-array">
        <summary aria-label={`${label} (${type}). ${value.length} values`}>
          {value.length} values
        </summary>
        <ol>
          {value.map((item, index) => (
            <li key={`${index}:${item}`}>
              {type === "address[]" && typeof item === "string" ? (
                <AddressValue
                  label={`${label}, item ${index + 1}`}
                  chainId={chainId}
                  address={item}
                  disclose={discloseAddresses}
                />
              ) : (
                <code>{item}</code>
              )}
            </li>
          ))}
        </ol>
      </details>
    );
  if (observedTokenAmount !== undefined)
    return (
      <span className="explanation-observed-token-amount">
        <strong data-testid="explanation-observed-token-amount">{observedTokenAmount}</strong>
        <details>
          <summary aria-label={`${label} (${type}). Exact base units`}>
            Exact base units <Icon name="chevronDown" size={12} />
          </summary>
          <code>{value}</code>
          <small>Observed token symbol and decimals</small>
        </details>
      </span>
    );
  return type === "address" ? (
    <AddressValue label={label} chainId={chainId} address={value} disclose={discloseAddresses} />
  ) : (
    <DecodedArgumentValue label={label} argument={argument} chainId={chainId} />
  );
}

function CandidateArguments({
  candidate,
  chainId,
  observedTokenAmount,
  discloseAddresses,
  prominentQuantity = false,
  quantityFirst = false,
}: {
  candidate: Candidate;
  prominentQuantity?: boolean;
  quantityFirst?: boolean;
  chainId: number;
  observedTokenAmount?: string | undefined;
  discloseAddresses: boolean;
}) {
  const argumentsWithPositions = candidate.arguments.map((argument, index) => ({
    argument,
    index,
  }));
  // Simple transfer Review leads with quantity while retaining encoded argument positions.
  if (quantityFirst) argumentsWithPositions.reverse();
  return (
    <dl
      className={`facts explanation-arguments${quantityFirst ? " review-transfer-arguments" : ""}`}
    >
      {argumentsWithPositions.map(({ argument, index }) => {
        const displayAmount =
          candidate.signature === "transfer(address,uint256)" && index === 1
            ? observedTokenAmount
            : undefined;
        return (
          <div
            key={`${index}:${argument.name}`}
            className={
              prominentQuantity && index === 1
                ? "activity-transfer-lead"
                : quantityFirst && index === 1
                  ? "review-transfer-quantity"
                  : undefined
            }
            data-testid={prominentQuantity && index === 1 ? "activity-transfer-lead" : undefined}
          >
            <dt>
              {displayAmount ? (
                "Amount"
              ) : prominentQuantity && index === 1 ? (
                <>
                  Send <small>{argumentLabel(argument, candidate.signature, index)}</small>
                </>
              ) : (
                argumentLabel(argument, candidate.signature, index)
              )}
            </dt>
            <dd>
              <ArgumentValue
                argument={argument}
                label={`${displayAmount ? "Amount" : argumentLabel(argument, candidate.signature, index)}, argument ${index + 1}`}
                chainId={chainId}
                observedTokenAmount={displayAmount}
                discloseAddresses={discloseAddresses}
              />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function BatchCall({
  child,
  index,
  currency,
  explanation,
  allowLookups,
  nestedEvidence,
  onNestedContract,
}: NestedEvidenceProps & {
  child: Call;
  index: number;
  currency: NativeCurrency | undefined;
  explanation: Explanation;
  allowLookups: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const observed = nestedFunctionCandidates(explanation, child, nestedEvidence);
  const match =
    observed?.decoded.complete && observed.decoded.candidates.length === 1
      ? observed.decoded.candidates[0]
      : undefined;
  return (
    <li>
      <details
        className="explanation-child"
        data-testid="explanation-call"
        data-call-path={child.path.join(".")}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary>
          <span className="explanation-call-number" aria-hidden="true">
            {index + 1}
          </span>
          <span className="explanation-child-title">
            <strong>
              {match ? match.signature.split("(")[0] : heading(child, currency).action}
            </strong>
            {match && (
              <small>
                {observed?.kind === "contract" ? "Target ABI candidate" : "Directory candidate"}
              </small>
            )}
            <AddressIdentity chainId={explanation.chainId} address={child.to} compact />
            {child.value !== "0" && (
              <span className="explanation-attached-value">
                {child.operation === 1
                  ? `Raw value: ${nativeValue(child.value, currency)} (not forwarded)`
                  : `${nativeValue(child.value, currency)} native value`}
              </span>
            )}
          </span>
          <span className="badge badge-mono explanation-operation">
            {child.operation === 1 ? "DELEGATECALL" : "CALL"}
          </span>
        </summary>
        {expanded && (
          <div className="explanation-child-body">
            <CallDetails
              call={child}
              currency={currency}
              explanation={explanation}
              allowLookups={allowLookups}
              nestedEvidence={nestedEvidence}
              onNestedContract={onNestedContract}
            />
            <details className="disclosure explanation-raw">
              <summary>Raw calldata · {(child.data.length - 2) / 2} bytes</summary>
              <textarea
                readOnly
                rows={3}
                value={child.data}
                aria-label={`Raw calldata for call ${child.path.join(".")}`}
                data-testid="explanation-raw"
                spellCheck={false}
              />
            </details>
          </div>
        )}
      </details>
    </li>
  );
}

function CallDetails({
  call,
  currency,
  explanation,
  frozenContractEvidence,
  allowLookups,
  compact = false,
  activity = false,
  rootDelegateRiskVisible = false,
  nestedEvidence,
  onNestedContract,
  observedTokenAmount,
  batchOverview,
  batchDecoding,
}: NestedEvidenceProps & {
  call: Call;
  currency: NativeCurrency | undefined;
  explanation: Explanation;
  frozenContractEvidence?: ContractAbiEvidence | undefined;
  allowLookups: boolean;
  compact?: boolean;
  activity?: boolean;
  rootDelegateRiskVisible?: boolean;
  observedTokenAmount?: string | undefined;
  batchOverview?: ReactNode;
  batchDecoding?: ReactNode;
}) {
  const nested = nestedEvidence?.get(nestedCallEvidenceKey(explanation, call));
  const standards = [...new Set(call.candidates.map((candidate) => candidate.standard))];
  const first = call.candidates[0];
  const externalDelegateRisk =
    rootDelegateRiskVisible &&
    compact &&
    !activity &&
    call.path.length === 0 &&
    call.operation === 1;
  const issues = call.issues.filter(
    (issue) =>
      issue.code !== "unverified_candidates" &&
      !(externalDelegateRisk && issue.code === "delegatecall_context"),
  );
  const commonArguments =
    first?.kind === "standard_candidate" &&
    call.candidates.every((candidate) => candidate.signature === first.signature);
  const automatic =
    call.path.length === 0 &&
    call.operation === 0 &&
    call.candidates.length === 0 &&
    !frozenContractEvidence;
  const transferLead =
    activity &&
    commonArguments &&
    first.signature === "transfer(address,uint256)" &&
    call.operation === 0;
  const knownTransfer = !activity && recognizedRootTransfer(call);
  const targetLabel =
    !activity &&
    call.path.length === 0 &&
    call.operation === 0 &&
    call.data === "0x" &&
    call.value !== "0"
      ? "Recipient"
      : "Target";
  const groupedBatch =
    !activity &&
    compact &&
    call.path.length === 0 &&
    call.children !== undefined &&
    batchOverview !== undefined &&
    batchDecoding !== undefined;
  const groupedDecoding = (knownTransfer || groupedBatch) && allowLookups;
  const argumentsBlock = commonArguments ? (
    <CandidateArguments
      candidate={first}
      chainId={explanation.chainId}
      observedTokenAmount={call.path.length === 0 ? observedTokenAmount : undefined}
      discloseAddresses={activity || knownTransfer}
      prominentQuantity={transferLead}
      quantityFirst={knownTransfer}
    />
  ) : null;
  const functionLookupProps = {
    data: call.data,
    chainId: explanation.chainId,
    evidence:
      nested && "kind" in nested
        ? nested.kind === "directory"
          ? nested.evidence
          : nested.kind === "contract"
            ? nested.directoryEvidence
            : undefined
        : undefined,
  };
  const abiLookupProps = {
    chainId: explanation.chainId,
    proposalHash: explanation.safeTxHash,
    call,
    allowImplementationLookup: call.path.length === 0 && call.operation === 0,
    frozenEvidence: call.path.length === 0 ? frozenContractEvidence : undefined,
    observedEvidence:
      nested && "kind" in nested && nested.kind === "contract" ? nested.evidence : undefined,
    automatic,
    contextWarningInOptions: externalDelegateRisk,
    onEvidence:
      call.path.length > 0 && onNestedContract
        ? (evidence: ContractAbiEvidence | undefined) =>
            onNestedContract(nestedCallEvidenceKey(explanation, call), evidence)
        : undefined,
  };
  const interpretations = (
    <ul>
      {call.candidates.map((candidate) => (
        <li
          key={`${candidate.standard}:${candidate.signature}`}
          data-testid="explanation-candidate"
        >
          <span>{candidate.standard} candidate</span>
          <code>{candidate.signature}</code>
          {!commonArguments && (
            <CandidateArguments
              candidate={candidate}
              chainId={explanation.chainId}
              discloseAddresses={activity}
            />
          )}
        </li>
      ))}
    </ul>
  );
  const children = call.children !== undefined && (
    <ol className="explanation-calls" aria-label="Possible batch calls in order">
      {call.children.map((child, index) => (
        <BatchCall
          key={child.path.join(".")}
          child={child}
          index={index}
          currency={currency}
          explanation={explanation}
          allowLookups={allowLookups}
          nestedEvidence={nestedEvidence}
          onNestedContract={onNestedContract}
        />
      ))}
    </ol>
  );
  return (
    <>
      {transferLead && <p className="activity-transfer-basis">Calldata interpretation</p>}
      <div className="explanation-meaning-grid">
        {(transferLead || knownTransfer) && argumentsBlock}
        <dl className="facts explanation-call-fields">
          <div>
            <dt>{targetLabel}</dt>
            <dd>
              <AddressValue
                label={targetLabel}
                chainId={explanation.chainId}
                address={call.to}
                disclose={activity || knownTransfer}
              />
            </dd>
          </div>
          {(!compact || call.operation === 1 || (call.data !== "0x" && call.value !== "0")) && (
            <div>
              <dt>{call.operation === 1 ? "Raw value field" : "Native value"}</dt>
              <dd className="mono-value">{nativeValue(call.value, currency)}</dd>
            </div>
          )}
        </dl>
        {!transferLead && !knownTransfer && argumentsBlock}
      </div>
      {batchOverview}
      {!activity && standards.length > 0 && (
        <p className="explanation-evidence">
          {call.candidates.some((candidate) => candidate.kind === "batch_candidate")
            ? groupedBatch && issues.some((issue) => issue.code === "batch_context")
              ? "Matches a Safe MultiSend encoding."
              : "Matches a Safe MultiSend encoding. The target implementation is unverified."
            : knownTransfer
              ? "Possible ERC-20 call. Token type, behavior and effects are unverified."
              : `Possible ${standards.join(" / ")} call. Token type and behavior are unverified.`}
        </p>
      )}
      {first?.signature === "setApprovalForAll(address,bool)" && (
        <p className="explanation-evidence">
          For ERC-721 or ERC-1155, this {first.arguments[1]?.value === true ? "enables" : "revokes"}{" "}
          the operator’s approval for all assets in this contract.
        </p>
      )}
      {first?.signature === "approve(address,uint256)" &&
        first.arguments[1]?.value === ((1n << 256n) - 1n).toString() && (
          <p className="explanation-evidence">
            For ERC-20, this is the maximum allowance. For ERC-721, it is a token ID.
          </p>
        )}
      {!groupedDecoding && (call.candidates.length > 0 || activity) && (
        <details
          className={`explanation-candidates${activity ? " explanation-decoding-information" : ""}`}
        >
          <summary>
            {activity
              ? "Decoding information"
              : call.candidates.length > 1
                ? `${call.candidates.length} compatible interpretations`
                : "Calldata interpretation"}
          </summary>
          {activity && (
            <p className="explanation-evidence">
              {call.selector && `${call.selector} · `}
              {(call.data.length - 2) / 2} calldata bytes.
              {standards.length > 0 && ` Possible ${standards.join(" / ")} candidate.`} Encoding
              only, not an execution result. Contract behavior, asset effects, source reports and
              current approvals are unverified. Exact fields: Transaction data.
            </p>
          )}
          {interpretations}
        </details>
      )}
      {issues.length > 0 && (
        <ul className="explanation-issues">
          {issues.map((issue) => (
            <li key={issue.code} data-testid="explanation-issue">
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      {groupedBatch && children}
      {groupedDecoding && (
        <FunctionSignatureCandidates
          key={call.data}
          {...functionLookupProps}
          render={({ options: functionOptions, status: functionStatus }) => (
            <ContractAbiCandidates
              {...abiLookupProps}
              render={({ options: abiOptions, status: abiStatus, optionsSummary }) => (
                <>
                  <details
                    className="disclosure explanation-decode-options"
                    data-testid="review-decoding-details"
                  >
                    <summary ref={optionsSummary}>Decoding details</summary>
                    <div className="explanation-decoding-details-body">
                      {batchDecoding}
                      <section className="explanation-candidates">
                        <h3>Calldata interpretation</h3>
                        <p className="explanation-evidence" data-testid="review-decoding-encoding">
                          {`${call.selector} · ${(call.data.length - 2) / 2} calldata bytes`}
                        </p>
                        {interpretations}
                      </section>
                      <section data-testid="function-decode-options">
                        <h3>Function decode options</h3>
                        {functionOptions}
                      </section>
                      <section data-testid="abi-decode-options">
                        <h3>ABI decode options</h3>
                        {abiOptions}
                      </section>
                    </div>
                  </details>
                  <div className="function-lookup" data-testid="function-lookup">
                    {functionStatus}
                  </div>
                  <div className="contract-abi-lookup" data-testid="contract-abi-lookup">
                    {abiStatus}
                  </div>
                </>
              )}
            />
          )}
        />
      )}
      {!groupedDecoding && allowLookups && call.selector !== null && !automatic && (
        <FunctionSignatureCandidates key={call.data} {...functionLookupProps} />
      )}
      {!groupedDecoding && allowLookups && call.selector !== null && (
        <ContractAbiCandidates {...abiLookupProps} />
      )}
      {!groupedBatch &&
        (activity && call.children !== undefined ? (
          <details className="explanation-encoded-calls" data-testid="explanation-encoded-calls">
            <summary>Encoded calls · {call.children.length}</summary>
            {children}
          </details>
        ) : (
          children
        ))}
    </>
  );
}

export function TransactionExplanation({
  explanation,
  nativeCurrency,
  frozenContractEvidence,
  allowLookups = true,
  compact = false,
  variant = "review",
  rootDelegateRiskVisible = false,
  batchOverview,
  nestedEvidence,
  onNestedContract,
  observedTokenAmount,
}: Props) {
  const headingId = useId();
  const amountId = `${headingId}-amount`;
  const call = explanation.root;
  const headline = heading(call, nativeCurrency);
  const activity = variant === "activity";
  const groupedTransfer = !activity && allowLookups && recognizedRootTransfer(call);
  const overview = !activity && compact && call.children !== undefined ? batchOverview : undefined;
  const rootDetails = (summary?: ReactNode, details?: ReactNode) => (
    <CallDetails
      call={call}
      batchOverview={summary}
      batchDecoding={details}
      currency={nativeCurrency}
      explanation={explanation}
      frozenContractEvidence={frozenContractEvidence}
      allowLookups={allowLookups}
      nestedEvidence={nestedEvidence}
      onNestedContract={onNestedContract}
      compact={compact}
      activity={activity}
      rootDelegateRiskVisible={rootDelegateRiskVisible}
      observedTokenAmount={observedTokenAmount}
    />
  );
  return (
    <section
      className={`transaction-explanation${compact ? " compact-explanation" : ""}${activity ? " activity-explanation" : ""}`}
      aria-labelledby={headline.amount ? `${headingId} ${amountId}` : headingId}
      data-testid="transaction-explanation"
    >
      <div className={`explanation-heading${headline.amount ? " explanation-heading-native" : ""}`}>
        {!activity && (
          <span className="explanation-icon" aria-hidden="true">
            <Icon name={call.children ? "grid" : "arrowUpRight"} />
          </span>
        )}
        <div>
          <h2
            id={headingId}
            data-testid="explanation-action"
            aria-describedby={headline.amount ? amountId : undefined}
          >
            <span>{headline.action}</span>
          </h2>
          {!groupedTransfer &&
            !overview &&
            (!activity || call.children !== undefined) &&
            (!compact || call.data !== "0x") && (
              <p>
                {call.children !== undefined
                  ? call.status === "incomplete"
                    ? `${call.children.length} expanded ${call.children.length === 1 ? "call" : "calls"} · interpretation incomplete`
                    : `${call.children.length} ${call.children.length === 1 ? "call" : "calls"} in encoded order`
                  : call.data === "0x"
                    ? "Empty calldata"
                    : `${call.selector ? `${call.selector} · ` : ""}${(call.data.length - 2) / 2} calldata bytes`}
              </p>
            )}
        </div>
        {headline.amount && (
          <span className="explanation-heading-amount" id={amountId}>
            <code className="explanation-heading-quantity">{headline.amount.quantity}</code>{" "}
            <span className="explanation-heading-unit">{headline.amount.unit}</span>
          </span>
        )}
        {(!activity || call.operation === 1) &&
          (!compact || call.operation === 1 || call.data !== "0x") && (
            <span className="badge badge-mono explanation-operation">
              {call.operation === 1 ? "DELEGATECALL" : "CALL"}
            </span>
          )}
      </div>
      {overview && allowLookups && call.selector !== null
        ? overview(rootDetails)
        : rootDetails(overview?.())}
      {!activity && !recognizedRootTransfer(call) && (
        <p
          className={`explanation-footnote${compact && call.operation === 0 && call.data === "0x" && call.value !== "0" ? " sr-only" : ""}`}
        >
          This explains the calldata, not an execution result. The exact signed fields follow below.
        </p>
      )}
    </section>
  );
}
