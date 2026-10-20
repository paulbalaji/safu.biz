import { useEffect, useMemo, useRef, useState } from "react";
import { SAFE_BUILDER_LIMITS } from "@safu/core/safe-builder";
import { BATCH_LIMITS } from "@safu/core/batch";
import type { SafeStateSnapshot, SafeTokenReference } from "@safu/core";
import { formatUnits, zeroAddress } from "viem";
import {
  type BatchDraft,
  type BatchRow,
  changeBatchRows,
  duplicateBatchRow,
  importBatchFile,
  newBatchRow,
  replaceBatchRow,
  batchDraftNativeTotal,
} from "../batch-draft.js";
import { safeAddress, type NativeCurrency } from "../proposals.js";
import { useReviewFeedbackScroll } from "../use-review-feedback-scroll.js";
import { useAssetTokenReads, useAssetsVisible } from "../assets-automation.js";
import { tokenScope } from "../tracked-tokens.js";
import type { TokenReadCache } from "./TrackedTokens.js";
import { ContractInteraction } from "./ContractInteraction.js";
import { ContactPickerButton } from "./ContactPicker.js";
import "./BatchComposer.css";

export function BatchComposer({
  draft,
  safe,
  currency,
  networkName,
  cache,
  tokenRevision,
  disabled,
  onChange,
  onReview,
  reviewError,
}: {
  draft: BatchDraft;
  safe: SafeStateSnapshot;
  currency: NativeCurrency;
  networkName?: string | undefined;
  cache: TokenReadCache;
  tokenRevision: string;
  disabled: boolean;
  onChange(next: BatchDraft, expectedRevision: number): boolean;
  onReview(): void;
  reviewError?: string | undefined;
}) {
  const [focused, setFocused] = useState<number>();
  const [error, setError] = useState<string>();
  const [announcement, setAnnouncement] = useState("");
  const [reading, setReading] = useState(false);
  const current = useRef(draft);
  current.current = draft;
  const fileRevision = useRef(0);
  const mounted = useRef(true);
  // The component is keyed by account; cleanup also fences file.text(), which cannot be aborted.
  // Ref callbacks run synchronously on detach, before an old promise can commit into a new scope.
  const reviewButton = useReviewFeedbackScroll(reviewError);
  function commit(next: BatchDraft) {
    if (disabled) return;
    fileRevision.current++;
    setReading(false);
    setError(undefined);
    onChange(next, draft.revision);
  }
  function edit(next: BatchRow) {
    commit(replaceBatchRow(draft, next, next.revision));
  }
  function text(value: string, max: number, update: () => void) {
    if (value.length > max) {
      setError("This input is too long. Your previous value was kept.");
      return;
    }
    update();
  }
  function move(index: number, offset: -1 | 1) {
    const next = [...draft.rows],
      entry = next[index],
      other = next[index + offset];
    if (!entry || !other) return;
    next[index] = other;
    next[index + offset] = entry;
    commit(changeBatchRows(draft, next));
    setAnnouncement(`Action ${index + 1} moved to position ${index + offset + 1}.`);
  }
  async function importFile(file: File | undefined) {
    if (!file || disabled) return;
    const token = ++fileRevision.current,
      revision = draft.revision;
    setError(undefined);
    setReading(false);
    if (file.size > SAFE_BUILDER_LIMITS.fileBytes) {
      setError("Builder files must be at most 128 KiB. Your draft was kept.");
      return;
    }
    setReading(true);
    try {
      const original = await file.text();
      if (
        !mounted.current ||
        token !== fileRevision.current ||
        current.current.revision !== revision
      )
        return;
      const next = importBatchFile(
        draft,
        original,
        file.name,
        { chainId: safe.chainId, safe: safe.safe },
        currency,
      );
      if (onChange(next, revision)) {
        setFocused(undefined);
        setAnnouncement(
          `Imported ${next.rows.length} ordered actions. Source labels are untrusted.`,
        );
      }
    } catch (cause) {
      if (
        mounted.current &&
        token === fileRevision.current &&
        current.current.revision === revision
      )
        setError(
          `${cause instanceof Error ? cause.message.slice(0, 240) : "Could not import this Builder file."} Your draft was kept.`,
        );
    } finally {
      if (mounted.current && token === fileRevision.current) setReading(false);
    }
  }
  let total: string | undefined;
  try {
    total = batchDraftNativeTotal(draft, currency);
  } catch {
    /* Incomplete rows remain editable. */
  }
  return (
    <section
      className="batch-composer flow-surface"
      data-testid="native-batch-composer"
      ref={(node) => {
        mounted.current = node !== null;
      }}
    >
      <div className="batch-toolbar">
        <div>
          <h2>
            Ordered actions <span>{draft.rows.length}/8</span>
          </h2>
          <p className="field-note">2–8 calls · one Safe nonce · executed in the order shown</p>
        </div>
        <label className="button button-light batch-import">
          {reading ? "Reading file…" : "Import Builder file"}
          <input
            data-testid="batch-builder-file"
            type="file"
            accept=".json,application/json"
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void importFile(file);
            }}
          />
        </label>
      </div>
      <p className="field-note">
        Native payments, ERC-20 transfers and contract calls. Recipient contracts may run code;
        decoded labels and metadata do not establish effects or authority.
      </p>
      {error && (
        <p className="inline-error" role="alert" data-testid="batch-draft-error">
          {error}
        </p>
      )}
      <p className="batch-announcement field-note" role="status">
        {announcement}
      </p>
      <ol className="batch-action-list native-payment-list">
        {draft.rows.map((entry, index) => (
          <li
            key={entry.id}
            data-testid="native-payment-row"
            data-payment-id={entry.id}
            data-row-revision={entry.revision}
            data-action-kind={entry.kind}
            tabIndex={-1}
          >
            <div className="batch-row-heading">
              <strong>Action {index + 1}</strong>
              <select
                aria-label={`Action ${index + 1} type`}
                data-testid="batch-action-type"
                value={entry.kind}
                disabled={disabled}
                onChange={(event) => {
                  const kind = event.target.value;
                  if (
                    kind !== "native" &&
                    kind !== "token" &&
                    kind !== "raw" &&
                    kind !== "contract"
                  )
                    return;
                  edit({ ...newBatchRow(entry.id, kind), revision: entry.revision });
                  setFocused(entry.id);
                }}
              >
                <option value="native">Native payment</option>
                <option value="token">ERC-20 transfer</option>
                <option value="contract">Contract interaction</option>
                <option value="raw">Raw call</option>
              </select>
            </div>
            {entry.kind === "native" ? (
              <div className="native-payment-fields">
                <div>
                  <label htmlFor={`native-recipient-${entry.id}`}>Recipient</label>
                  <div className="contact-address-control">
                    <input
                      id={`native-recipient-${entry.id}`}
                      data-testid="native-payment-recipient"
                      placeholder="0x…"
                      value={entry.recipient}
                      disabled={disabled}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) =>
                        text(event.target.value, 128, () =>
                          edit({ ...entry, recipient: event.target.value }),
                        )
                      }
                    />
                    <ContactPickerButton
                      chainId={safe.chainId}
                      networkName={networkName}
                      disabled={disabled}
                      testId="choose-native-payment-contact"
                      onSelect={(recipient) => edit({ ...entry, recipient })}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor={`native-amount-${entry.id}`}>
                    Amount ({currency.nativeCurrencySymbol})
                  </label>
                  <input
                    id={`native-amount-${entry.id}`}
                    data-testid="native-payment-amount"
                    placeholder="0.0"
                    inputMode="decimal"
                    value={entry.amount}
                    disabled={disabled}
                    onChange={(event) =>
                      text(event.target.value, 115, () =>
                        edit({ ...entry, amount: event.target.value }),
                      )
                    }
                  />
                </div>
              </div>
            ) : (
              <button
                className="batch-row-summary"
                type="button"
                data-testid="edit-batch-action"
                aria-expanded={focused === entry.id}
                disabled={disabled}
                onClick={() => setFocused(focused === entry.id ? undefined : entry.id)}
              >
                <span>
                  {entry.kind === "token"
                    ? entry.token || "Choose token"
                    : entry.kind === "raw"
                      ? entry.target || "Enter target"
                      : entry.draft.target || "Choose contract"}
                </span>
                <small>
                  {entry.kind === "token"
                    ? `${entry.amount || "—"} · ${entry.recipient || "Choose recipient"}`
                    : entry.kind === "raw"
                      ? `${entry.value} native base units · ${(entry.data.length - 2) / 2} calldata bytes`
                      : entry.call
                        ? entry.draft.signature
                        : "Apply a function and arguments"}
                </small>
                <b>{focused === entry.id ? "Close editor" : "Edit action"}</b>
              </button>
            )}
            <div className="batch-row-tools">
              <button
                type="button"
                className="text-button"
                data-testid="move-native-payment-up"
                aria-label={`Move action ${index + 1} up`}
                disabled={disabled || index === 0}
                onClick={() => move(index, -1)}
              >
                Move up
              </button>
              <button
                type="button"
                className="text-button"
                data-testid="move-native-payment-down"
                aria-label={`Move action ${index + 1} down`}
                disabled={disabled || index === draft.rows.length - 1}
                onClick={() => move(index, 1)}
              >
                Move down
              </button>
              <button
                type="button"
                className="text-button"
                data-testid="duplicate-batch-action"
                disabled={disabled || draft.rows.length >= 8}
                onClick={() => commit(duplicateBatchRow(draft, entry.id))}
              >
                Duplicate
              </button>
              <button
                type="button"
                className="text-button batch-row-remove"
                data-testid="remove-native-payment"
                aria-label={`Remove action ${index + 1}`}
                disabled={disabled || draft.rows.length <= 2}
                onClick={() => {
                  commit(
                    changeBatchRows(
                      draft,
                      draft.rows.filter((item) => item.id !== entry.id),
                    ),
                  );
                  setAnnouncement(`Action ${index + 1} removed.`);
                }}
              >
                Remove
              </button>
            </div>
            {focused === entry.id && entry.kind === "raw" && (
              <fieldset className="batch-focused-editor" disabled={disabled}>
                <legend>Raw CALL · action {index + 1}</legend>
                <label htmlFor="batch-raw-target">Target</label>
                <div className="contact-address-control">
                  <input
                    id="batch-raw-target"
                    data-testid="batch-raw-target"
                    value={entry.target}
                    onChange={(event) =>
                      text(event.target.value, 128, () =>
                        edit({ ...entry, target: event.target.value }),
                      )
                    }
                    spellCheck={false}
                  />
                  <ContactPickerButton
                    chainId={safe.chainId}
                    networkName={networkName}
                    disabled={disabled}
                    testId="choose-batch-target-contact"
                    onSelect={(target) => edit({ ...entry, target })}
                  />
                </div>
                <label htmlFor="batch-raw-value">Native value (base units)</label>
                <input
                  id="batch-raw-value"
                  data-testid="batch-raw-value"
                  value={entry.value}
                  onChange={(event) =>
                    text(event.target.value, 78, () =>
                      edit({ ...entry, value: event.target.value }),
                    )
                  }
                  inputMode="numeric"
                />
                <label htmlFor="batch-raw-data">Calldata (hex bytes)</label>
                <textarea
                  id="batch-raw-data"
                  data-testid="batch-raw-data"
                  value={entry.data}
                  rows={3}
                  spellCheck={false}
                  onChange={(event) =>
                    text(event.target.value, 2 + 2 * BATCH_LIMITS.actionDataBytes, () =>
                      edit({ ...entry, data: event.target.value }),
                    )
                  }
                />
                <p className="field-note">
                  Exact bytes; unknown behavior. Native value may be zero. Only CALL is supported.
                </p>
              </fieldset>
            )}
            {focused === entry.id && entry.kind === "token" && (
              <TokenEditor
                key={entry.id}
                row={entry}
                safe={safe}
                cache={cache}
                tokenRevision={tokenRevision}
                networkName={networkName}
                disabled={disabled}
                onChange={edit}
                onError={setError}
              />
            )}
            {focused === entry.id && entry.kind === "contract" && (
              <div className="batch-focused-editor">
                <ContractInteraction
                  key={entry.id}
                  safe={safe}
                  networkName={networkName}
                  draft={entry.draft}
                  disabled={disabled}
                  onChange={(next) => edit({ ...entry, draft: next, call: undefined })}
                  onLookupResult={(next) => {
                    const latest = current.current;
                    const active = latest.rows.find((item) => item.id === entry.id);
                    // Explicit Refresh ABI clears this same row synchronously before its await.
                    // Admit only that exact one-step clear; other edits/replacements never inherit it.
                    const expected =
                      active?.kind === "contract" &&
                      active.revision === entry.revision + 1 &&
                      active.draft.target === entry.draft.target &&
                      active.draft.evidence === undefined &&
                      active.draft.signature === "" &&
                      active.draft.values.length === 0
                        ? active.revision
                        : entry.revision;
                    const updated = replaceBatchRow(
                      latest,
                      { ...entry, draft: next, call: undefined },
                      expected,
                    );
                    if (latest !== updated) onChange(updated, latest.revision);
                  }}
                  onAddAction={(call) => {
                    edit({ ...entry, call });
                    setFocused(undefined);
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="text-button"
        data-testid="add-native-payment"
        disabled={disabled || draft.rows.length >= 8}
        onClick={() =>
          commit(
            changeBatchRows(draft, [...draft.rows, newBatchRow(draft.nextId)], draft.nextId + 1),
          )
        }
      >
        Add action
      </button>
      {draft.source && (
        <details className="disclosure batch-source" data-testid="batch-import-source">
          <summary>
            Builder file · {draft.source.edited ? "Draft edited" : "Original actions"} ·{" "}
            {draft.source.metadata.checksum === "valid" ? "Original checksum valid" : "No checksum"}
          </summary>
          <p>
            Untrusted source: {draft.source.metadata.name} · {draft.source.fileName}
          </p>
          <p className="field-note">
            The original checksum describes the imported file, not this edited draft, deployed
            behavior or Safe authority. Original text stays only in this tab.
          </p>
          <label htmlFor="batch-original-file">Original Builder file</label>
          <textarea
            id="batch-original-file"
            data-testid="batch-original-file"
            readOnly
            value={draft.source.text}
            rows={5}
          />
        </details>
      )}
      <div className="native-batch-total">
        <span>Total attached native value</span>
        <strong data-testid="native-batch-draft-total">
          {total === undefined
            ? "Complete the amounts"
            : `${formatUnits(BigInt(total), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`}
        </strong>
      </div>
      <p className="field-note">
        Token amounts are separate. Review checks the Safe and pinned batch helper. The wallet pays
        execution gas separately. A successful Safe transaction does not prove token movement.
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
        disabled={disabled || reading}
        onClick={onReview}
      >
        Review batch
      </button>
    </section>
  );
}

function TokenEditor({
  row,
  safe,
  cache,
  tokenRevision,
  networkName,
  disabled,
  onChange,
  onError,
}: {
  row: Extract<BatchRow, { kind: "token" }>;
  safe: SafeStateSnapshot;
  cache: TokenReadCache;
  tokenRevision: string;
  networkName?: string | undefined;
  disabled: boolean;
  onChange(row: BatchRow): void;
  onError(error: string): void;
}) {
  const visible = useAssetsVisible();
  const tokens = useMemo<SafeTokenReference[]>(() => {
    try {
      const token = safeAddress(row.token);
      return token === zeroAddress ? [] : [{ chainId: safe.chainId, safe: safe.safe, token }];
    } catch {
      return [];
    }
  }, [row.token, safe.chainId, safe.safe]);
  const results = useAssetTokenReads(
    tokens,
    tokenScope(safe),
    tokenRevision,
    cache,
    !disabled && visible,
    0,
    undefined,
    String(row.id),
  );
  const token = tokens[0]?.token,
    result = token ? results[token] : undefined;
  const snapshot = result && "snapshot" in result ? result.snapshot : undefined;
  useEffect(() => {
    if (
      !row.snapshot &&
      snapshot &&
      snapshot.decimals !== null &&
      snapshot.balance !== null &&
      snapshot.chainId === safe.chainId &&
      snapshot.safe === safe.safe &&
      snapshot.token === token
    ) {
      // Merge only into this rendered row revision; late metadata never restores old inputs.
      onChange({ ...row, snapshot });
    }
  }, [row, snapshot, safe.chainId, safe.safe, token, onChange]);
  function update(field: "token" | "recipient" | "amount", value: string) {
    if (value.length > (field === "amount" ? 115 : 128)) {
      onError("This input is too long. Your previous value was kept.");
      return;
    }
    onChange({ ...row, [field]: value, ...(field === "token" ? { snapshot: undefined } : {}) });
  }
  return (
    <fieldset className="batch-focused-editor" disabled={disabled}>
      <legend>ERC-20 transfer</legend>
      <label htmlFor="batch-token-target">Token address</label>
      <div className="contact-address-control">
        <input
          id="batch-token-target"
          data-testid="batch-token-target"
          value={row.token}
          onChange={(event) => update("token", event.target.value)}
          spellCheck={false}
        />
        <ContactPickerButton
          chainId={safe.chainId}
          networkName={networkName}
          disabled={disabled}
          testId="choose-batch-token-target-contact"
          onSelect={(contractAddress) => update("token", contractAddress)}
        />
      </div>
      <label htmlFor="batch-token-recipient">Recipient</label>
      <div className="contact-address-control">
        <input
          id="batch-token-recipient"
          data-testid="batch-token-recipient"
          value={row.recipient}
          onChange={(event) => update("recipient", event.target.value)}
          spellCheck={false}
        />
        <ContactPickerButton
          chainId={safe.chainId}
          networkName={networkName}
          disabled={disabled}
          testId="choose-batch-token-contact"
          onSelect={(recipient) => update("recipient", recipient)}
        />
      </div>
      <label htmlFor="batch-token-amount">Amount (observed token units)</label>
      <input
        id="batch-token-amount"
        data-testid="batch-token-amount"
        inputMode="decimal"
        value={row.amount}
        onChange={(event) => update("amount", event.target.value)}
      />
      <p className="field-note" data-testid="batch-token-observation">
        {snapshot
          ? `${snapshot.symbol ?? "Unknown symbol"} · decimals ${snapshot.decimals ?? "unavailable"} · observed at block ${snapshot.blockNumber}`
          : result && "unavailable" in result
            ? result.unavailable
            : token
              ? "Reading token units…"
              : "Enter a token address to read its units."}
      </p>
      <p className="field-note">
        Contract-reported metadata is unverified. Exact transfer bytes use these observed decimals;
        fees, hooks, false returns and changed behavior remain possible.
      </p>
    </fieldset>
  );
}
