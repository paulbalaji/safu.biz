import {
  explainTransactionIntents,
  decodeContractAbiCandidates,
  type SafeProposal,
  type SafeTokenSnapshot,
  type TransactionIntentAction,
} from "@safu/core";
import type { BatchAction } from "@safu/core/batch";
import type { EncodedContractCall } from "@safu/core/contract-call";
import { decodeFunctionData, erc20Abi, formatUnits } from "viem";
import { type NativeBatchRuntimeProof } from "@safu/core/native-batch";
import { type NativeCurrency } from "../proposals.js";
import "./NativeBatch.css";
import { useContacts } from "../contacts-context.js";
import { DecodedArgumentValue } from "./DecodedArgumentValue.js";

export function NativeBatchReview({
  actions,
  tokens,
  contractCalls,
  proposal,
  total,
  currency,
}: {
  actions: readonly BatchAction[];
  tokens?: readonly (SafeTokenSnapshot | undefined)[];
  contractCalls?: readonly (EncodedContractCall | undefined)[];
  proposal: SafeProposal;
  total: string;
  currency: NativeCurrency;
}) {
  const contacts = useContacts();
  const analysis = explainTransactionIntents(proposal);
  const direct = new Map<number, TransactionIntentAction>();
  for (const action of analysis.actions) {
    const position = action.path[0];
    if (action.path.length === 1 && position !== undefined) direct.set(position, action);
  }
  return (
    <section
      className="native-batch-review"
      data-testid="native-batch-review"
      aria-labelledby="batch-review-heading"
    >
      <p className="eyebrow">ORDERED CALL ACTIONS</p>
      <h2 id="batch-review-heading">{actions.length} actions in order</h2>
      {!analysis.structuralComplete && (
        <p className="field-note" data-testid="batch-incomplete-decoding">
          Some nested calls could not be decoded. Inspect the exact calldata before approving.
        </p>
      )}
      <ol className="native-batch-review-list">
        {actions.map((payment, index) => {
          const candidate = direct.get(index);
          const leaf =
            candidate?.target === payment.to &&
            candidate.operation === payment.operation &&
            candidate.value === payment.value &&
            candidate.data === payment.data
              ? candidate
              : undefined;
          const meaning = actionSummary(
            payment,
            proposal,
            tokens?.[index],
            contractCalls?.[index],
            currency,
            leaf?.kind === "token_transfer",
          );
          const meaningContact = contacts.resolve(proposal.chainId, meaning.recipient);
          const targetContact = contacts.resolve(proposal.chainId, payment.to);
          return (
            <li key={index} data-testid="native-batch-payment" data-payment-index={index}>
              <details className="disclosure batch-action-raw batch-review-action">
                <summary>
                  <span className="native-batch-position">{index + 1}</span>
                  <span className="batch-review-meaning">
                    <strong>{meaning.title ?? leaf?.title ?? "Raw CALL"}</strong>
                    {leaf?.kind.startsWith("safe_") && (
                      <small className="batch-critical-warning">
                        Safe configuration request · inspect arguments
                      </small>
                    )}
                    {(leaf?.kind === "ownable_renounce" ||
                      leaf?.kind === "access_role_renounce") && (
                      <small className="batch-critical-warning">
                        Renunciation requested · inspect arguments
                      </small>
                    )}
                    {meaningContact && (
                      <small className="contact-label">Saved · {meaningContact.name}</small>
                    )}
                    <code>
                      {meaning.recipient.slice(0, 6)}…{meaning.recipient.slice(-4)}
                    </code>
                  </span>
                  <span className="batch-review-amount">{meaning.amount}</span>
                </summary>
                <div className="batch-review-action-details">
                  <span className="native-batch-label">
                    {payment.data === "0x" ? "Recipient" : "Target"}
                  </span>
                  {targetContact && (
                    <strong className="contact-label">Saved · {targetContact.name}</strong>
                  )}
                  <code data-testid="batch-review-recipient">{payment.to}</code>
                  <span className="native-batch-label">
                    Native base units: <code data-testid="batch-review-value">{payment.value}</code>
                  </span>
                  {leaf && leaf.arguments.length > 0 && (
                    <dl className="decoded-arguments">
                      {leaf.arguments.map((argument, argumentIndex) => (
                        <div key={argumentIndex}>
                          <dt>
                            {argument.name || `Argument ${argumentIndex + 1}`}{" "}
                            <code>{argument.type}</code>
                          </dt>
                          <dd>
                            <DecodedArgumentValue
                              label={
                                argument.name
                                  ? `${argument.name}, argument ${argumentIndex + 1}`
                                  : `Argument ${argumentIndex + 1}`
                              }
                              argument={argument}
                              chainId={proposal.chainId}
                            />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {leaf?.qualifiers.map((qualifier) => (
                    <p className="field-note" key={qualifier}>
                      {qualifier}
                    </p>
                  ))}
                  <BatchActionNotes
                    action={payment}
                    proposal={proposal}
                    token={tokens?.[index]}
                    contractCall={contractCalls?.[index]}
                  />
                  <dl className="facts">
                    <div>
                      <dt>Operation</dt>
                      <dd>0 · CALL</dd>
                    </div>
                  </dl>
                  <label htmlFor={`batch-review-data-${index}`}>Exact calldata</label>
                  <textarea
                    id={`batch-review-data-${index}`}
                    data-testid="batch-review-data"
                    readOnly
                    value={payment.data}
                    rows={3}
                  />
                </div>
              </details>
            </li>
          );
        })}
      </ol>
      <div className="native-batch-total">
        <span>Total attached native value</span>
        <strong data-testid="native-batch-total">
          {formatUnits(BigInt(total), currency.nativeCurrencyDecimals)}{" "}
          {currency.nativeCurrencySymbol}
        </strong>
      </div>
      <p className="field-note">
        The Safe requests these actions in order. Recipient contracts can run code. These are
        requested values, not a guarantee of net funds received. Token fees, hooks and false returns
        may prevent the intended movement even when the Safe reports success. Decoding establishes
        neither behavior nor approval authority.
      </p>
    </section>
  );
}

function actionSummary(
  action: BatchAction,
  proposal: SafeProposal,
  token: SafeTokenSnapshot | undefined,
  contractCall: EncodedContractCall | undefined,
  currency: NativeCurrency,
  transfer: boolean,
) {
  let recipient = action.to;
  const nativeValue =
    action.value !== "0"
      ? `${formatUnits(BigInt(action.value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
      : "";
  let amount = nativeValue;
  if (transfer) {
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: action.data });
      if (decoded.functionName === "transfer") {
        recipient = decoded.args[0];
        if (
          token &&
          token.chainId === proposal.chainId &&
          token.safe === proposal.safe &&
          token.token === action.to &&
          token.decimals !== null
        )
          amount = `${formatUnits(decoded.args[1], token.decimals)} ${token.symbol ?? "token units"}`;
        else amount = `${decoded.args[1]} token base units`;
        if (nativeValue) amount += ` + ${nativeValue}`;
      }
    } catch {
      /* The exact action remains available if an interpretation is unavailable. */
    }
  }
  const title =
    contractCall &&
    contractCall.chainId === proposal.chainId &&
    contractCall.address === action.to &&
    contractCall.data === action.data
      ? `${contractCall.signature.split("(")[0]} · ABI interpretation`
      : undefined;
  return { recipient, amount, title };
}

function BatchActionNotes({
  action,
  proposal,
  token,
  contractCall,
}: {
  action: BatchAction;
  proposal: SafeProposal;
  token: SafeTokenSnapshot | undefined;
  contractCall: EncodedContractCall | undefined;
}) {
  if (
    token &&
    token.chainId === proposal.chainId &&
    token.safe === proposal.safe &&
    token.token === action.to &&
    token.decimals !== null
  ) {
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: action.data });
      if (decoded.functionName === "transfer")
        return (
          <p className="field-note" data-testid="batch-review-token-units">
            {formatUnits(decoded.args[1], token.decimals)} {token.symbol ?? "token units"} ·
            observed decimals {token.decimals} at block {token.blockNumber}. Contract-reported
            metadata is unverified.
          </p>
        );
    } catch {
      /* An observation never labels incompatible bytes. */
    }
  }
  if (
    contractCall &&
    contractCall.chainId === proposal.chainId &&
    contractCall.address === action.to &&
    contractCall.data === action.data
  ) {
    try {
      const decoded = decodeContractAbiCandidates(
        { chainId: proposal.chainId, address: action.to, data: action.data },
        contractCall.evidence,
      );
      return (
        <div className="batch-abi-note" data-testid="batch-review-contract-arguments">
          <p className="field-note">
            Source-associated ABI interpretation · block {decoded.blockNumber}. Proxy dispatch and
            effects are unverified.
          </p>
          {decoded.candidates.map((candidate, index) => (
            <div key={index}>
              <code>{candidate.signature}</code>
              <dl className="decoded-arguments">
                {candidate.arguments.map((argument, argumentIndex) => (
                  <div key={argumentIndex}>
                    <dt>
                      {argument.name || `Argument ${argumentIndex + 1}`} · {argument.type}
                    </dt>
                    <dd>
                      <DecodedArgumentValue
                        label={
                          argument.name
                            ? `${argument.name}, argument ${argumentIndex + 1}`
                            : `Argument ${argumentIndex + 1}`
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
      );
    } catch {
      return (
        <p className="field-note">
          The saved ABI could not be rebound to this action. Exact bytes remain authoritative.
        </p>
      );
    }
  }
  return null;
}

export function NativeBatchProof({ proof }: { proof: NativeBatchRuntimeProof }) {
  return (
    <details className="disclosure native-batch-proof" data-testid="native-batch-proof">
      <summary>Batch helper code checked at block {proof.blockNumber}</summary>
      <dl className="facts">
        <div>
          <dt>Helper contract</dt>
          <dd data-testid="batch-helper-address">
            <code>{proof.address}</code>
          </dd>
        </div>
        <div>
          <dt>Runtime code hash</dt>
          <dd data-testid="batch-helper-code-hash">
            <code>{proof.codeHash}</code>
          </dd>
        </div>
        <div>
          <dt>Read block hash</dt>
          <dd>
            <code>{proof.blockHash}</code>
          </dd>
        </div>
      </dl>
      <p className="field-note">
        The helper matched the pinned MultiSendCallOnly code at this block. This is a code
        observation, not Safe authority or an execution result. Execution checks it again.
      </p>
    </details>
  );
}
