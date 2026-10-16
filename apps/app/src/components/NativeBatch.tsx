import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import {
  NATIVE_BATCH_LIMITS,
  type NativeBatchPayment,
  type NativeBatchRuntimeProof,
} from "@safu/core/native-batch";
import { useReviewFeedbackScroll } from "../use-review-feedback-scroll.js";
import { nativeAmount, type NativeCurrency } from "../proposals.js";
import "./NativeBatch.css";

export interface NativePaymentDraft {
  id: number;
  recipient: string;
  amount: string;
}
export function initialNativePayments(): NativePaymentDraft[] {
  return [
    { id: 1, recipient: "", amount: "" },
    { id: 2, recipient: "", amount: "" },
  ];
}

export function NativeBatchComposer({
  payments,
  currency,
  disabled,
  onChange,
  onAdd,
  onReview,
  reviewError,
}: {
  payments: readonly NativePaymentDraft[];
  currency: NativeCurrency;
  disabled: boolean;
  onChange(payments: NativePaymentDraft[]): void;
  onAdd(): number;
  onReview(): void;
  reviewError?: string | undefined;
}) {
  const [error, setError] = useState<string>();
  const reviewButton = useReviewFeedbackScroll(reviewError);
  const [announcement, setAnnouncement] = useState("");
  const rows = useRef(new Map<number, HTMLLIElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const added = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (added.current === undefined) return;
    rows.current.get(added.current)?.querySelector("input")?.focus();
    added.current = undefined;
  }, [payments]);
  let total: string | undefined;
  try {
    const values = payments.map((payment) => BigInt(nativeAmount(payment.amount, currency)));
    if (values.every((value) => value > 0n))
      total = formatUnits(
        values.reduce((sum, value) => sum + value, 0n),
        currency.nativeCurrencyDecimals,
      );
  } catch {
    // Incomplete edits are not a valid amount and are not displayed as zero.
    total = undefined;
  }
  function edit(id: number, field: "recipient" | "amount", value: string) {
    if (value.length > (field === "recipient" ? 128 : 115)) {
      setError(
        field === "recipient"
          ? "Enter only the recipient address. Your previous value was kept."
          : "This amount is too long. Your previous value was kept.",
      );
      return;
    }
    setError(undefined);
    onChange(
      payments.map((payment) => (payment.id === id ? { ...payment, [field]: value } : payment)),
    );
  }
  function move(index: number, offset: -1 | 1) {
    const next = [...payments];
    const payment = next[index];
    const other = next[index + offset];
    if (!payment || !other || disabled) return;
    next[index] = other;
    next[index + offset] = payment;
    onChange(next);
    rows.current.get(payment.id)?.focus();
    setAnnouncement(`Payment ${index + 1} moved to position ${index + offset + 1}.`);
  }
  function remove(index: number) {
    if (disabled || payments.length <= NATIVE_BATCH_LIMITS.minPayments) return;
    const remaining = payments.filter((_, position) => position !== index);
    onChange(remaining);
    const target = remaining[Math.min(index, remaining.length - 1)];
    if (target) rows.current.get(target.id)?.focus();
    else addButton.current?.focus();
    setAnnouncement(`Payment ${index + 1} removed.`);
  }
  return (
    <form
      className="native-batch-composer flow-surface"
      data-testid="native-batch-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) {
          setError(undefined);
          onReview();
        }
      }}
    >
      <p className="field-note native-batch-intro">
        Send native currency to 2–8 addresses in one Safe transaction. Payments run in the order
        shown. Recipient contracts can run receive or fallback code.
      </p>
      {error && (
        <p className="inline-error" role="alert" data-testid="native-batch-error">
          {error}
        </p>
      )}
      <p className="field-note" role="status">
        {announcement}
      </p>
      <ol className="native-payment-list">
        {payments.map((payment, index) => (
          <li
            key={payment.id}
            data-testid="native-payment-row"
            data-payment-id={payment.id}
            tabIndex={-1}
            ref={(element) => {
              if (element) rows.current.set(payment.id, element);
              else rows.current.delete(payment.id);
            }}
          >
            <div className="native-payment-heading">
              <h2>Payment {index + 1}</h2>
              <div className="native-payment-tools">
                <button
                  className="text-button"
                  type="button"
                  data-testid="move-native-payment-up"
                  aria-label={`Move payment ${index + 1} up`}
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                >
                  Move up
                </button>
                <button
                  className="text-button"
                  type="button"
                  data-testid="move-native-payment-down"
                  aria-label={`Move payment ${index + 1} down`}
                  disabled={disabled || index === payments.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Move down
                </button>
                <button
                  className="text-button"
                  type="button"
                  data-testid="remove-native-payment"
                  aria-label={`Remove payment ${index + 1}`}
                  disabled={disabled || payments.length <= NATIVE_BATCH_LIMITS.minPayments}
                  onClick={() => remove(index)}
                >
                  Remove
                </button>
              </div>
            </div>
            <div className="native-payment-fields">
              <div>
                <label htmlFor={`native-recipient-${payment.id}`}>Recipient</label>
                <input
                  id={`native-recipient-${payment.id}`}
                  data-testid="native-payment-recipient"
                  autoComplete="off"
                  spellCheck={false}
                  value={payment.recipient}
                  placeholder="0x…"
                  disabled={disabled}
                  onChange={(event) => edit(payment.id, "recipient", event.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor={`native-amount-${payment.id}`}>
                  Amount ({currency.nativeCurrencySymbol})
                </label>
                <input
                  id={`native-amount-${payment.id}`}
                  data-testid="native-payment-amount"
                  autoComplete="off"
                  inputMode="decimal"
                  value={payment.amount}
                  placeholder="0.0"
                  disabled={disabled}
                  onChange={(event) => edit(payment.id, "amount", event.target.value)}
                  required
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
      <button
        ref={addButton}
        type="button"
        className="text-button"
        data-testid="add-native-payment"
        disabled={disabled || payments.length >= NATIVE_BATCH_LIMITS.maxPayments}
        onClick={() => {
          setError(undefined);
          added.current = onAdd();
        }}
      >
        Add payment
      </button>
      <div className="native-batch-total">
        <span>Total requested</span>
        <strong data-testid="native-batch-draft-total">
          {total === undefined
            ? "Complete the amounts"
            : `${total} ${currency.nativeCurrencySymbol}`}
        </strong>
      </div>
      <p className="field-note">
        This draft stays in this tab. Review checks the Safe and batch helper before approval. The
        wallet pays execution gas separately.
      </p>
      {reviewError && (
        <p
          className="inline-error"
          role="alert"
          id="native-batch-review-error"
          data-testid="native-batch-review-error"
        >
          {reviewError}
        </p>
      )}
      <button
        className="button button-dark"
        ref={reviewButton}
        data-testid="review-native-batch"
        aria-describedby={reviewError ? "native-batch-review-error" : undefined}
        disabled={
          disabled ||
          payments.length < NATIVE_BATCH_LIMITS.minPayments ||
          payments.length > NATIVE_BATCH_LIMITS.maxPayments
        }
      >
        Review batch
      </button>
    </form>
  );
}

export function NativeBatchReview({
  payments,
  total,
  currency,
}: {
  payments: readonly NativeBatchPayment[];
  total: string;
  currency: NativeCurrency;
}) {
  return (
    <section
      className="native-batch-review"
      data-testid="native-batch-review"
      aria-labelledby="batch-review-heading"
    >
      <p className="eyebrow">NATIVE PAYMENTS</p>
      <h2 id="batch-review-heading">{payments.length} payments in order</h2>
      <ol className="native-batch-review-list">
        {payments.map((payment, index) => (
          <li key={index} data-testid="native-batch-payment" data-payment-index={index}>
            <span className="native-batch-position">{index + 1}</span>
            <div>
              <span className="native-batch-label">Recipient</span>
              <code data-testid="batch-review-recipient">{payment.to}</code>
              <strong>
                {formatUnits(BigInt(payment.value), currency.nativeCurrencyDecimals)}{" "}
                {currency.nativeCurrencySymbol}
              </strong>
              <span className="native-batch-label">
                Base units: <code data-testid="batch-review-value">{payment.value}</code>
              </span>
            </div>
          </li>
        ))}
      </ol>
      <div className="native-batch-total">
        <span>Total requested</span>
        <strong data-testid="native-batch-total">
          {formatUnits(BigInt(total), currency.nativeCurrencyDecimals)}{" "}
          {currency.nativeCurrencySymbol}
        </strong>
      </div>
      <p className="field-note">
        The Safe pays these amounts. Recipient contracts can run receive or fallback code. These are
        requested values, not a guarantee of net funds received.
      </p>
    </section>
  );
}

export function NativeBatchProof({ proof }: { proof: NativeBatchRuntimeProof }) {
  return (
    <details className="native-batch-proof" data-testid="native-batch-proof">
      <summary>Batch helper code checked at block {proof.blockNumber}</summary>
      <dl>
        <div>
          <dt>Helper contract</dt>
          <dd data-testid="batch-helper-address">{proof.address}</dd>
        </div>
        <div>
          <dt>Runtime code hash</dt>
          <dd data-testid="batch-helper-code-hash">{proof.codeHash}</dd>
        </div>
        <div>
          <dt>Read block hash</dt>
          <dd>{proof.blockHash}</dd>
        </div>
      </dl>
      <p className="field-note">
        The helper matched the pinned MultiSendCallOnly code at this block. This is a code
        observation, not Safe authority or an execution result. Execution checks it again.
      </p>
    </details>
  );
}
