import type { SafeProposal } from "@safu/core";
import { useId } from "react";
import { selectTextAfterFocus } from "../text-selection.js";
import "./TransactionFields.css";

export function selectExactValue(element: HTMLElement) {
  const selection = element.ownerDocument.getSelection();
  if (!selection) return;
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function TransactionFields({
  proposal,
  showDelegateWarning = true,
}: {
  proposal: SafeProposal;
  showDelegateWarning?: boolean;
}) {
  const id = useId();
  const headingId = `${id}-signed-fields-heading`;
  const dataId = `${id}-transaction-data`;
  const transaction = proposal.transaction;
  const fields = [
    { key: "to", label: "Target", value: transaction.to },
    { key: "value", label: "Value (base units)", value: transaction.value },
    {
      key: "operation",
      label: "Operation",
      value: String(transaction.operation),
      meaning: transaction.operation === 0 ? "CALL" : "DELEGATECALL",
    },
    { key: "nonce", label: "Nonce", value: transaction.nonce },
    { key: "safeTxGas", label: "Safe tx gas", value: transaction.safeTxGas },
    { key: "baseGas", label: "Base gas", value: transaction.baseGas },
    { key: "gasPrice", label: "Gas price", value: transaction.gasPrice },
    { key: "gasToken", label: "Gas token", value: transaction.gasToken },
    { key: "refundReceiver", label: "Refund receiver", value: transaction.refundReceiver },
  ] as const;
  return (
    <section className="exact-fields transaction-fields" aria-labelledby={headingId}>
      <div className="section-heading">
        <h2 id={headingId}>Exact transaction</h2>
        <span className="muted">All signed fields</span>
      </div>
      <dl className="signed-fields">
        {fields.map(({ key, label, value, ...metadata }) => (
          <div
            key={key}
            className={
              key === "to" || key === "gasToken" || key === "refundReceiver" ? "wide-field" : ""
            }
          >
            <dt title={`Signed field: ${key}`}>{label}</dt>
            <dd data-testid={`review-${key}`}>
              <code
                className="transaction-copy-value"
                tabIndex={0}
                aria-label={`${label}. Select exact value to copy.`}
                onFocus={(event) => selectExactValue(event.currentTarget)}
                onClick={(event) => selectExactValue(event.currentTarget)}
              >
                {value}
              </code>
              {"meaning" in metadata && (
                <span className="transaction-field-meaning">{` · ${metadata.meaning}`}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <label
        className="review-data-label"
        htmlFor={dataId}
        title="Signed field: data"
        data-testid="review-data-label"
      >
        Calldata <span>{(transaction.data.length - 2) / 2} bytes</span>
      </label>
      <textarea
        id={dataId}
        data-testid="review-data"
        value={transaction.data}
        readOnly
        rows={2}
        spellCheck={false}
        aria-label={`Calldata, ${(transaction.data.length - 2) / 2} bytes. Select exact value to copy.`}
        onFocus={(event) => selectTextAfterFocus(event.currentTarget)}
        onClick={(event) => event.currentTarget.select()}
      />
      {showDelegateWarning && transaction.operation === 1 && (
        <p className="delegate-note">
          Delegatecall runs target code using the Safe’s storage. Review its target and complete
          calldata before approving.
        </p>
      )}
    </section>
  );
}
