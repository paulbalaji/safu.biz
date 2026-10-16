import type { SafeProposal } from "@safu/core";

export function TransactionFields({
  proposal,
  showDelegateWarning = true,
}: {
  proposal: SafeProposal;
  showDelegateWarning?: boolean;
}) {
  const transaction = proposal.transaction;
  const fields = [
    ["to", "Transaction target", transaction.to],
    ["value", "Value (base units)", transaction.value],
    [
      "operation",
      "Operation",
      `${transaction.operation} · ${transaction.operation === 0 ? "CALL" : "DELEGATECALL"}`,
    ],
    ["nonce", "Nonce", transaction.nonce],
    ["safeTxGas", "Safe transaction gas", transaction.safeTxGas],
    ["baseGas", "Base gas", transaction.baseGas],
    ["gasPrice", "Gas price", transaction.gasPrice],
    ["gasToken", "Gas token", transaction.gasToken],
    ["refundReceiver", "Refund receiver", transaction.refundReceiver],
  ];
  return (
    <section className="exact-fields" aria-labelledby="signed-fields-heading">
      <div className="section-heading">
        <h2 id="signed-fields-heading">Exact transaction</h2>
        <span className="muted">All signed fields</span>
      </div>
      <dl className="signed-fields">
        {fields.map(([key, label, value]) => (
          <div
            key={key}
            className={
              key === "to" || key === "gasToken" || key === "refundReceiver" ? "wide-field" : ""
            }
          >
            <dt>
              {label}
              <span>{key}</span>
            </dt>
            <dd data-testid={`review-${key}`}>{value}</dd>
          </div>
        ))}
      </dl>
      <label className="review-data-label" htmlFor="review-data">
        Calldata <span>data · {(transaction.data.length - 2) / 2} bytes</span>
      </label>
      <textarea
        id="review-data"
        data-testid="review-data"
        value={transaction.data}
        readOnly
        rows={3}
        spellCheck={false}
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
