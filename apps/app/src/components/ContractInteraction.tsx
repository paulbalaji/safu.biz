import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SafeStateSnapshot } from "@safu/core";
import {
  contractCallFunctions,
  encodeContractCall,
  type EncodedContractCall,
} from "@safu/core/contract-call";
import { zeroAddress } from "viem";
import { AppError } from "../api.js";
import { readContractEvidence } from "../evidence-lookup.js";
import { useReviewFeedbackScroll } from "../use-review-feedback-scroll.js";
import { useAutomaticLookup } from "../use-automatic-lookup.js";
import { safeAddress } from "../proposals.js";
import {
  changeContractTarget,
  changeContractValue,
  type ContractDraft,
} from "../contract-draft.js";
import "./ContractInteraction.css";
import { ContactPickerButton } from "./ContactPicker.js";

interface InteractionProps {
  safe: SafeStateSnapshot;
  networkName?: string | undefined;
  draft: ContractDraft;
  disabled: boolean;
  onChange(draft: ContractDraft): void;
  onLookupResult(draft: ContractDraft): void;
  reviewError?: string | undefined;
}
type Props = InteractionProps &
  (
    | { onReview(call: EncodedContractCall): void; onAddAction?: never }
    | { onAddAction(call: EncodedContractCall): void; onReview?: never }
  );
const reasons = {
  complex_inputs: "Arrays and tuples are not supported in this form.",
  conflicting_labels: "The ABI gives conflicting input labels for this function.",
  selector_collision: "Another ABI function has the same selector. Use the raw transaction flow.",
};

export function ContractInteraction({
  safe,
  networkName,
  draft,
  disabled,
  onChange,
  onLookupResult,
  onReview,
  onAddAction,
  reviewError,
}: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [preparationError, setPreparationError] = useState<string>();
  const displayedReviewError = preparationError ?? reviewError;
  const reviewButton = useReviewFeedbackScroll(displayedReviewError);
  const request = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const lookupButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const { choices, problem } = useMemo(() => {
    try {
      return {
        choices: draft.evidence ? contractCallFunctions(draft.evidence) : [],
        problem: undefined,
      };
    } catch {
      return {
        choices: [],
        problem:
          "This ABI cannot be used in the contract form. You can still open a prepared transaction.",
      };
    }
  }, [draft.evidence]);
  const selected = choices.find((entry) => entry.signature === draft.signature);
  const hasIntegerInputs =
    selected?.supported && selected.inputs.some((input) => /^u?int[0-9]*$/.test(input.type));
  const unavailable = choices.filter((entry) => !entry.supported);
  let automaticKey: string | undefined;
  try {
    const target = safeAddress(draft.target);
    if (target !== zeroAddress)
      automaticKey = `${safe.chainId}:${safe.safe}:${safe.nonce}:${target}`;
  } catch {
    /* An incomplete address never triggers a lookup. */
  }
  const markLookupAttempted = useAutomaticLookup(
    automaticKey,
    () => void lookup(false),
    disabled || pending || draft.evidence !== undefined,
  );

  useEffect(() => {
    setPending(false);
    setError(undefined);
    return () => {
      revision.current += 1;
      request.current?.abort();
    };
  }, [safe.chainId, safe.safe, safe.nonce]);
  useEffect(() => {
    if (!pending && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) lookupButton.current?.focus();
    }
  }, [pending]);

  function stopLookup() {
    revision.current += 1;
    request.current?.abort();
    restoreFocus.current = document.activeElement === cancelButton.current;
    setPending(false);
  }
  function targetChanged(target: string) {
    try {
      const next = changeContractTarget(draft, target);
      stopLookup();
      onChange(next);
      setError(undefined);
      setPreparationError(undefined);
    } catch (cause) {
      setError(cause instanceof AppError ? cause.message : "Check the contract address.");
    }
  }
  async function lookup(refresh = true) {
    if (disabled || pending) return;
    markLookupAttempted();
    setPreparationError(undefined);
    let target: string;
    try {
      target = safeAddress(draft.target);
      if (target === zeroAddress) throw new Error("Zero target");
    } catch {
      setError("Enter a nonzero contract address. Mixed-case addresses need the correct checksum.");
      return;
    }
    const token = ++revision.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(undefined);
    if (refresh) onChange({ ...draft, evidence: undefined, signature: "", values: [] });
    try {
      const evidence = await readContractEvidence(
        safe.chainId,
        target,
        AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
        refresh,
      );
      if (controller.signal.aborted || token !== revision.current) return;
      if (evidence.chainId !== safe.chainId || evidence.address !== target)
        throw new AppError("The returned ABI does not match the selected contract and network.");
      contractCallFunctions(evidence);
      onLookupResult({ target: evidence.address, evidence, signature: "", values: [] });
    } catch (cause) {
      if (!controller.signal.aborted && token === revision.current)
        setError(
          cause instanceof AppError
            ? cause.message.slice(0, 240)
            : "This contract ABI could not be used. You can still open a prepared transaction.",
        );
    } finally {
      if (token === revision.current) {
        restoreFocus.current = document.activeElement === cancelButton.current;
        setPending(false);
      }
    }
  }
  function select(signature: string) {
    const next = choices.find((entry) => entry.signature === signature);
    setError(undefined);
    setPreparationError(undefined);
    onChange({
      ...draft,
      signature,
      values: next?.supported
        ? next.inputs.map((input) => (input.type === "bool" ? undefined : ""))
        : [],
    });
  }
  function inputChanged(index: number, value: string | boolean | undefined) {
    if (!selected?.supported) return;
    try {
      onChange({
        ...draft,
        values: changeContractValue(
          draft.values,
          selected.inputs.map((input) => input.type),
          index,
          value,
        ),
      });
      setPreparationError(undefined);
    } catch (cause) {
      setPreparationError(cause instanceof AppError ? cause.message : "Check this input.");
    }
  }
  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || pending || !draft.evidence || !selected?.supported) return;
    setPreparationError(undefined);
    try {
      const encoded = encodeContractCall(
        {
          chainId: safe.chainId,
          address: draft.target,
          signature: selected.signature,
          values: draft.values,
        },
        draft.evidence,
      );
      if (onAddAction) onAddAction(encoded);
      else onReview(encoded);
    } catch (cause) {
      setPreparationError(
        cause instanceof Error
          ? cause.message.slice(0, 240)
          : "Check every function input before reviewing.",
      );
    }
  }

  return (
    <form
      className="flow-surface contract-form"
      data-testid="contract-interaction"
      onSubmit={review}
    >
      <div className="contract-target-row">
        <div className="contract-field">
          <label htmlFor="contract-target">Contract address</label>
          <div className="contact-address-control">
            <input
              id="contract-target"
              data-testid="contract-target"
              value={draft.target}
              onChange={(event) => targetChanged(event.target.value)}
              disabled={disabled}
              placeholder="0x…"
              spellCheck={false}
              autoComplete="off"
              aria-describedby="contract-lookup-note"
            />
            <ContactPickerButton
              chainId={safe.chainId}
              networkName={networkName}
              disabled={disabled || pending}
              testId="choose-contract-contact"
              onSelect={targetChanged}
            />
          </div>
        </div>
        <button
          ref={lookupButton}
          className="button button-light"
          type="button"
          data-testid="lookup-contract-functions"
          onClick={() => void lookup()}
          disabled={disabled || pending || !draft.target}
        >
          {pending ? "Looking up ABI…" : draft.evidence ? "Refresh ABI" : "Look up ABI"}
        </button>
      </div>
      <p className="field-note" id="contract-lookup-note">
        The lookup shares this address and network with Sourcify through Safu. Inputs are edited
        locally. Review sends the encoded transaction to Safu’s configured RPC service.
      </p>
      {pending && (
        <button
          ref={cancelButton}
          className="text-button"
          type="button"
          data-testid="cancel-contract-lookup"
          onClick={stopLookup}
        >
          Cancel lookup
        </button>
      )}
      <div aria-live="polite" aria-busy={pending}>
        {(error || problem) && (
          <p className="contract-error" role="status" data-testid="contract-error">
            {error ?? problem}
          </p>
        )}
        {draft.evidence && (
          <>
            <div className="contract-association">
              <p>
                ABI matches code read at block{" "}
                <strong data-testid="contract-source-block">{draft.evidence.blockNumber}</strong>.
              </p>
              <p className="field-note">
                This does not verify behavior or intent. Proxy implementations are unresolved; the
                ABI may describe only administration.
              </p>
              {!draft.evidence.complete && (
                <p className="contract-note" data-testid="contract-form-incomplete">
                  Some ABI definitions were omitted. The function list is incomplete.
                </p>
              )}
            </div>
            <div className="contract-field">
              <label htmlFor="contract-function">Function</label>
              <select
                id="contract-function"
                data-testid="contract-function"
                value={draft.signature}
                onChange={(event) => select(event.target.value)}
                disabled={disabled || pending}
                required
              >
                <option value="">Choose a function</option>
                {choices.map((choice) => (
                  <option
                    key={choice.signature}
                    value={choice.signature}
                    disabled={!choice.supported}
                  >
                    {choice.signature}
                    {choice.supported ? "" : " (not supported in this form)"}
                  </option>
                ))}
              </select>
            </div>
            {choices.length === 0 && (
              <p className="field-note">
                No usable function definitions were returned. You can still open a prepared
                transaction.
              </p>
            )}
            {unavailable.length > 0 && (
              <details className="disclosure contract-unavailable">
                <summary>
                  {unavailable.length} {unavailable.length === 1 ? "function is" : "functions are"}{" "}
                  not available in this form
                </summary>
                <ul tabIndex={0} aria-label="Unsupported contract functions">
                  {unavailable.map((choice) => (
                    <li key={choice.signature}>
                      <code>{choice.signature}</code>
                      <p>
                        {choice.unsupportedReason
                          ? reasons[choice.unsupportedReason]
                          : "This function is not supported."}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {selected?.supported && (
              <fieldset className="contract-inputs" disabled={disabled || pending}>
                <legend>
                  <code>{selected.signature}</code>
                </legend>
                {selected.inputs.length === 0 && (
                  <p className="field-note">This function has no inputs.</p>
                )}
                {hasIntegerInputs && (
                  <p className="field-note contract-integer-note" id="contract-integer-note">
                    Integer inputs use raw units. No token-decimal conversion.
                  </p>
                )}
                {selected.inputs.map((input) => {
                  const id = `contract-argument-${input.index}`;
                  const value = draft.values[input.index];
                  const isInteger = /^u?int[0-9]*$/.test(input.type);
                  return (
                    <div className="contract-field" key={input.index}>
                      <label htmlFor={id}>
                        {input.name || `Argument ${input.index + 1}`} <code>{input.type}</code>
                      </label>
                      {input.type === "bool" ? (
                        <select
                          id={id}
                          data-testid={id}
                          value={typeof value === "boolean" ? String(value) : ""}
                          onChange={(event) =>
                            inputChanged(
                              input.index,
                              event.target.value === "" ? undefined : event.target.value === "true",
                            )
                          }
                          required
                        >
                          <option value="">Choose true or false</option>
                          <option value="true">true</option>
                          <option value="false">false</option>
                        </select>
                      ) : input.type === "string" || input.type === "bytes" ? (
                        <textarea
                          id={id}
                          data-testid={id}
                          value={typeof value === "string" ? value : ""}
                          onChange={(event) => inputChanged(input.index, event.target.value)}
                          rows={input.type === "string" ? 2 : 3}
                          spellCheck={false}
                          aria-describedby={`${id}-note`}
                        />
                      ) : (
                        <input
                          id={id}
                          data-testid={id}
                          value={typeof value === "string" ? value : ""}
                          onChange={(event) => inputChanged(input.index, event.target.value)}
                          spellCheck={false}
                          autoComplete="off"
                          required
                          aria-describedby={isInteger ? "contract-integer-note" : `${id}-note`}
                        />
                      )}
                      {input.type !== "bool" && !isInteger && (
                        <p className="field-note" id={`${id}-note`}>
                          {input.type === "string"
                            ? "Text is preserved exactly, including whitespace."
                            : input.type.startsWith("bytes")
                              ? "Hex bytes starting with 0x. No text conversion."
                              : "Full address. Mixed-case addresses require the correct checksum."}
                        </p>
                      )}
                    </div>
                  );
                })}
              </fieldset>
            )}
            <details className="disclosure contract-source" data-testid="contract-source">
              <summary>ABI source and inspected code</summary>
              <dl className="facts">
                <div>
                  <dt>Source</dt>
                  <dd>
                    Sourcify (
                    {draft.evidence.source.runtimeMatch === "exact_match"
                      ? "exact runtime match"
                      : "runtime match; metadata differs"}
                    )
                  </dd>
                </div>
                <div>
                  <dt>Contract</dt>
                  <dd>
                    <code>{draft.evidence.address}</code>
                  </dd>
                </div>
                <div>
                  <dt>Block hash</dt>
                  <dd>
                    <code>{draft.evidence.blockHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>Runtime hash</dt>
                  <dd>
                    <code>{draft.evidence.runtimeCodeHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>ABI digest</dt>
                  <dd>
                    <code>{draft.evidence.abiDigest}</code>
                  </dd>
                </div>
              </dl>
            </details>
          </>
        )}
      </div>
      <div className="contract-submit">
        <p className="field-note">
          Creates a transaction with zero native value. This form does not read function results.
          String and bytes inputs are limited to 4 KiB in total; prepared transaction imports have
          separate limits.
        </p>
        {displayedReviewError && (
          <p
            className="contract-error"
            role="alert"
            id="contract-review-error"
            data-testid="contract-review-error"
          >
            {displayedReviewError}
          </p>
        )}
        <button
          className="button button-dark"
          type="submit"
          ref={reviewButton}
          data-testid="review-contract-transaction"
          aria-describedby={displayedReviewError ? "contract-review-error" : undefined}
          disabled={disabled || pending || !selected?.supported}
        >
          {onAddAction ? "Apply contract action" : "Review transaction"}
        </button>
      </div>
    </form>
  );
}
