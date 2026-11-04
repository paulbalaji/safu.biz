import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SafeGovernanceChange, SafeGovernancePlan, SafeStateSnapshot } from "@safu/core";
import { safeGovernanceChangeSchema } from "@safu/core";
import { AddressIdentity } from "./AddressIdentity.js";
import { ContactPickerButton } from "./ContactPicker.js";
import "./SafeGovernance.css";

type Editor =
  | { kind: "add_owner" }
  | { kind: "remove_owner"; owner: SafeStateSnapshot["safe"] }
  | { kind: "replace_owner"; owner: SafeStateSnapshot["safe"] }
  | { kind: "change_threshold" };

export function SafeGovernance({
  state,
  networkName,
  connectedOwner,
  disabled,
  onReview,
}: {
  state: SafeStateSnapshot;
  networkName?: string | undefined;
  connectedOwner?: SafeStateSnapshot["safe"] | undefined;
  disabled: boolean;
  onReview(change: SafeGovernanceChange): Promise<void>;
}) {
  const [editor, setEditor] = useState<Editor>();
  const [address, setAddress] = useState("");
  const [threshold, setThreshold] = useState(String(state.threshold));
  const [error, setError] = useState<string>();
  const [reviewing, setReviewing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (editor) heading.current?.focus();
  }, [editor]);

  function open(next: Editor, button: HTMLButtonElement) {
    trigger.current = button;
    setEditor(next);
    setAddress("");
    setThreshold(
      next.kind === "remove_owner"
        ? String(Math.min(state.threshold, state.owners.length - 1))
        : String(state.threshold),
    );
    setError(undefined);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editor || reviewing || disabled) return;
    if (!/^\d+$/.test(threshold)) {
      setError("Enter a whole-number threshold.");
      return;
    }
    const requestedThreshold = Number(threshold);
    let candidate: unknown;
    if (editor.kind === "add_owner")
      candidate = { kind: editor.kind, owner: address, threshold: requestedThreshold };
    else if (editor.kind === "remove_owner")
      candidate = { kind: editor.kind, owner: editor.owner, threshold: requestedThreshold };
    else if (editor.kind === "replace_owner")
      candidate = { kind: editor.kind, owner: editor.owner, replacement: address };
    else candidate = { kind: editor.kind, threshold: requestedThreshold };
    const parsed = safeGovernanceChangeSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(
        "Check the full address and resulting threshold. Mixed-case addresses need a valid checksum.",
      );
      return;
    }
    setReviewing(true);
    setError(undefined);
    try {
      await onReview(parsed.data);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "This owner-policy request could not be prepared. Check the fields and try again.",
      );
    } finally {
      setReviewing(false);
    }
  }

  return (
    <div className="safe-governance" data-testid="safe-governance">
      <div className="section-heading owners-heading">
        <h3>Owners</h3>
        <span className="muted">
          Threshold {state.threshold} of {state.owners.length}
        </span>
      </div>
      <ol className="owners-list">
        {state.owners.map((owner, index) => (
          <li key={owner}>
            <span className="owner-avatar">{index + 1}</span>
            <AddressIdentity chainId={state.chainId} address={owner} testId="owner-address" />
            {connectedOwner === owner && <span className="badge badge-positive">Connected</span>}
            <span className="owner-policy-actions">
              <button
                type="button"
                className="text-button"
                disabled={disabled}
                onClick={(event) => open({ kind: "replace_owner", owner }, event.currentTarget)}
              >
                Replace
              </button>
              <button
                type="button"
                className="text-button"
                disabled={disabled || state.owners.length === 1}
                onClick={(event) => open({ kind: "remove_owner", owner }, event.currentTarget)}
              >
                Remove
              </button>
            </span>
          </li>
        ))}
      </ol>
      <div className="owner-policy-primary-actions">
        <button
          type="button"
          className="button button-light"
          disabled={disabled}
          onClick={(event) => open({ kind: "add_owner" }, event.currentTarget)}
        >
          Add owner
        </button>
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={(event) => open({ kind: "change_threshold" }, event.currentTarget)}
        >
          Change threshold
        </button>
      </div>
      {editor && (
        <form className="owner-policy-editor" onSubmit={(event) => void submit(event)}>
          <div className="owner-policy-editor-heading">
            <h4 ref={heading} tabIndex={-1}>
              {editor.kind === "add_owner"
                ? "Add owner"
                : editor.kind === "remove_owner"
                  ? "Remove owner"
                  : editor.kind === "replace_owner"
                    ? "Replace owner"
                    : "Change threshold"}
            </h4>
            <button
              type="button"
              className="text-button"
              disabled={reviewing}
              onClick={() => {
                setEditor(undefined);
                trigger.current?.focus();
              }}
            >
              Cancel
            </button>
          </div>
          {(editor.kind === "remove_owner" || editor.kind === "replace_owner") && (
            <p className="owner-policy-target">
              Current owner
              <AddressIdentity chainId={state.chainId} address={editor.owner} />
            </p>
          )}
          {(editor.kind === "add_owner" || editor.kind === "replace_owner") && (
            <>
              <label htmlFor="owner-policy-address">
                {editor.kind === "add_owner" ? "Owner address" : "Replacement address"}
              </label>
              <div className="owner-policy-address-row">
                <input
                  id="owner-policy-address"
                  data-testid="governance-owner-address"
                  value={address}
                  spellCheck="false"
                  autoComplete="off"
                  disabled={reviewing}
                  onChange={(event) => setAddress(event.target.value)}
                />
                <ContactPickerButton
                  chainId={state.chainId}
                  networkName={networkName}
                  disabled={reviewing}
                  testId="governance-contact-picker"
                  onSelect={setAddress}
                />
              </div>
              <p className="field-note">
                Contact names are advisory. Review the full address before approval.
              </p>
            </>
          )}
          {editor.kind !== "replace_owner" && (
            <label htmlFor="owner-policy-threshold">
              Resulting threshold
              <input
                id="owner-policy-threshold"
                data-testid="governance-threshold"
                type="number"
                min="1"
                max={
                  editor.kind === "add_owner"
                    ? state.owners.length + 1
                    : editor.kind === "remove_owner"
                      ? state.owners.length - 1
                      : state.owners.length
                }
                step="1"
                value={threshold}
                disabled={reviewing}
                onChange={(event) => setThreshold(event.target.value)}
              />
            </label>
          )}
          {error && (
            <p className="form-error" role="alert" data-testid="governance-error">
              {error}
            </p>
          )}
          <button
            className="button button-dark"
            data-testid="review-governance"
            disabled={disabled || reviewing}
          >
            {reviewing ? "Checking owner policy…" : "Review change"}
          </button>
          <p className="field-note">
            Safu refreshes the exact owner order, threshold and nonce before Review. No wallet
            request is made until you explicitly choose Approve.
          </p>
        </form>
      )}
    </div>
  );
}

export function SafeGovernanceReview({ plan }: { plan: SafeGovernancePlan }) {
  const change = plan.change;
  return (
    <section className="governance-review" data-testid="governance-review">
      <p className="eyebrow">OWNER POLICY CHANGE</p>
      <h2>
        {change.kind === "add_owner"
          ? "Add owner"
          : change.kind === "remove_owner"
            ? "Remove owner"
            : change.kind === "replace_owner"
              ? "Replace owner"
              : "Change threshold"}
      </h2>
      {change.kind === "add_owner" && (
        <p>
          Add <code>{change.owner}</code> and set threshold to {change.threshold}.
        </p>
      )}
      {change.kind === "remove_owner" && (
        <p>
          Remove <code>{change.owner}</code> and set threshold to {change.threshold}.
        </p>
      )}
      {change.kind === "replace_owner" && (
        <p>
          Replace <code>{change.owner}</code> with <code>{change.replacement}</code>.
        </p>
      )}
      {change.kind === "change_threshold" && <p>Set threshold to {change.threshold}.</p>}
      <p className="field-note">
        Prepared from nonce {plan.basis.nonce}, threshold {plan.basis.threshold} of{" "}
        {plan.basis.owners.length}, observed at block {plan.basis.blockNumber}. Owners may change
        again before execution; Safu rechecks this exact ordered policy but cannot make that state
        atomic with the signed call.
      </p>
    </section>
  );
}
