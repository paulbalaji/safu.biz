import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  validateOwnerSignatures,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import { Icon } from "../Icon.js";
import { downloadJson } from "../proposals.js";
import { AppError } from "../api.js";
import { mergeApprovalEntries, verifyApprovalFiles, type ApprovalFile } from "./approval-files.js";
import "./ApprovalCollection.css";

export interface ApprovalCollectionProps {
  proposal: SafeProposal;
  inspection?: ProposalInspectionSnapshot | undefined;
  ownSignature?: OwnerSignature | undefined;
  disabled?: boolean | undefined;
  onBusyChange?: (busy: boolean) => void;
  onMessage?: (message: string) => void;
  onError?: (message: string) => void;
}

function snapshotFor(proposal: SafeProposal, inspection: ProposalInspectionSnapshot | undefined) {
  return inspection?.safe === proposal.safe &&
    inspection.chainId === proposal.chainId &&
    inspection.contractHash === proposal.safeTxHash
    ? inspection
    : undefined;
}
function snapshotIdentity(inspection: ProposalInspectionSnapshot | undefined) {
  return inspection
    ? `${inspection.blockNumber}:${inspection.nonce}:${inspection.nonceMatches}:${inspection.threshold}:${inspection.owners.join(",")}`
    : "unknown";
}

export function ApprovalCollection(props: ApprovalCollectionProps) {
  const { proposal, inspection, ownSignature, disabled = false } = props;
  const [collection, setCollection] = useState<{ hash: string; entries: OwnerSignature[] }>({
    hash: proposal.safeTxHash,
    entries: [],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const live = useRef(props);
  live.current = props;
  const entries = collection.hash === proposal.safeTxHash ? collection.entries : [];
  const collectionRef = useRef(collection);
  collectionRef.current = collection;
  const current = snapshotFor(proposal, inspection);
  const snapshotKey = snapshotIdentity(current);
  const available = current !== undefined;
  const nonceCurrent =
    current?.nonceMatches === true && current.nonce === proposal.transaction.nonce;
  const combined = ownSignature
    ? [ownSignature, ...entries.filter((entry) => entry.owner !== ownSignature.owner)]
    : entries;
  const included = current ? combined.filter((entry) => current.owners.includes(entry.owner)) : [];

  function changeBusy(value: boolean) {
    setBusy(value);
    live.current.onBusyChange?.(value);
  }
  function tellError(value: string) {
    setError(value);
    live.current.onError?.(value);
  }
  function tellMessage(value: string) {
    setMessage(value);
    live.current.onMessage?.(value);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      revision.current += 1;
      live.current.onBusyChange?.(false);
    };
  }, []);
  useEffect(() => {
    revision.current += 1;
    setBusy(false);
    live.current.onBusyChange?.(false);
  }, [proposal.safeTxHash, snapshotKey, disabled]);

  async function importFiles(files: readonly ApprovalFile[]) {
    if (files.length === 0 || disabled || !current) return;
    const token = ++revision.current;
    const hash = proposal.safeTxHash;
    const context = current;
    changeBusy(true);
    setError(undefined);
    setMessage(undefined);
    const isCurrent = () =>
      mounted.current &&
      token === revision.current &&
      live.current.proposal.safeTxHash === hash &&
      !live.current.disabled &&
      snapshotIdentity(snapshotFor(live.current.proposal, live.current.inspection)) === snapshotKey;
    try {
      const verified = await verifyApprovalFiles(proposal, files, context.owners, isCurrent);
      if (!isCurrent()) return;
      const previous = collectionRef.current;
      const merged = mergeApprovalEntries(previous.hash === hash ? previous.entries : [], verified);
      setCollection({ hash, entries: merged });
      tellMessage(
        `${verified.length} ${verified.length === 1 ? "owner approval checked" : "owner approvals checked"}. Each owner counts once.`,
      );
    } catch (failure) {
      if (isCurrent())
        tellError(
          failure instanceof AppError ? failure.message : "Could not import these approvals.",
        );
    } finally {
      if (isCurrent()) changeBusy(false);
    }
  }

  function remove(owner: string) {
    const stopped = busy;
    revision.current += 1;
    changeBusy(false);
    setCollection((previous) => ({
      ...previous,
      entries: previous.entries.filter((entry) => entry.owner !== owner),
    }));
    setError(undefined);
    tellMessage(
      stopped
        ? "Approval removed. The pending import was stopped; choose its files again to retry."
        : "Imported approval removed from this collection.",
    );
  }

  async function exportApprovals() {
    if (disabled || busy || !current || included.length === 0) return;
    const token = ++revision.current;
    const hash = proposal.safeTxHash;
    const context = current;
    const originalOwn = ownSignature;
    changeBusy(true);
    setError(undefined);
    try {
      const verified = await validateOwnerSignatures(proposal, included, context.owners);
      if (
        !mounted.current ||
        token !== revision.current ||
        live.current.proposal.safeTxHash !== hash ||
        live.current.disabled ||
        live.current.ownSignature !== originalOwn ||
        snapshotIdentity(snapshotFor(live.current.proposal, live.current.inspection)) !==
          snapshotKey
      )
        return;
      downloadJson(`safu-approvals-${hash.slice(2, 10)}.json`, verified);
      tellMessage("Approval file downloaded. This does not execute the transaction.");
    } catch {
      if (mounted.current && token === revision.current)
        tellError(
          "The approvals could not be verified for this snapshot. Refresh the account check.",
        );
    } finally {
      if (mounted.current && token === revision.current) changeBusy(false);
    }
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (!busy) void importFiles(Array.from(event.dataTransfer.files));
  }

  return (
    <section className="approval-collection" aria-labelledby="approval-collection-heading">
      <div className="collection-heading">
        <div>
          <p className="eyebrow">OWNER APPROVALS</p>
          <h2 id="approval-collection-heading">Collect approvals</h2>
        </div>
        <span className="collection-count" data-testid="approval-count">
          {available ? `${included.length} / ${current.threshold}` : `${combined.length} saved`}
        </span>
      </div>
      <p className="collection-context" data-testid="approval-snapshot">
        {current
          ? `${included.length} current-owner ${included.length === 1 ? "approval" : "approvals"} checked against block ${current.blockNumber}. Threshold: ${current.threshold} of ${current.owners.length}.`
          : "Account state is unavailable. Saved signatures are kept; current ownership and threshold are unknown."}
      </p>
      {!nonceCurrent && current && (
        <p className="collection-stale" data-testid="approval-stale">
          This proposal uses nonce {proposal.transaction.nonce}; the account snapshot uses{" "}
          {current.nonce}. It is not current. Downloaded approvals do not establish executability.
        </p>
      )}
      {combined.length > 0 && (
        <ul className="collection-owners" aria-label="Collected owner approvals">
          {combined.map((entry) => {
            const own = ownSignature?.owner === entry.owner;
            const member = current?.owners.includes(entry.owner);
            return (
              <li key={entry.owner} data-testid="collected-approval" data-owner={entry.owner}>
                <div>
                  <code>{entry.owner}</code>
                  <span>
                    {own ? "Your wallet approval" : "Imported approval"}
                    {current
                      ? member
                        ? " · Current owner"
                        : " · Not a current owner; excluded"
                      : " · Ownership unknown"}
                  </span>
                </div>
                {!own && (
                  <button
                    type="button"
                    className="text-button"
                    data-testid="remove-approval"
                    aria-label={`Remove imported approval from ${entry.owner}`}
                    onClick={() => remove(entry.owner)}
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div
        className={`collection-dropzone${dragging ? " dragging" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled && !busy && available) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <p>Import approvals from other owners</p>
        <span>Choose or drop JSON approval files. They are read locally, never uploaded.</span>
        <input
          id="approval-files"
          data-testid="approval-files"
          type="file"
          multiple
          accept=".json,application/json"
          aria-label="Choose approval JSON files"
          disabled={disabled || busy || !available}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void importFiles(files);
          }}
        />
        <span className="collection-limits">
          Up to 16 files, 1 MiB total and 256 entries per import.
        </span>
      </div>
      {error && (
        <p className="message error-message" role="alert" data-testid="approval-error">
          {error}
        </p>
      )}
      {message && (
        <p className="message" role="status" data-testid="approval-message">
          {message}
        </p>
      )}
      <div className="collection-actions">
        <button
          className="button button-dark"
          data-testid="export-signature"
          type="button"
          disabled={disabled || busy || !available || included.length === 0}
          onClick={() => void exportApprovals()}
        >
          Download {included.length > 1 ? `${included.length} approvals` : "approval"}
          <Icon name="arrowDown" />
        </button>
        <p>
          This collection is kept in this tab. Download it before leaving or reloading. Only
          current-owner approvals are exported; the account can change after this snapshot.
        </p>
      </div>
      {combined.length > 0 && (
        <details className="collection-raw">
          <summary>View collected signature data</summary>
          {combined.length !== included.length && (
            <p>Raw collection includes signatures excluded from the current-owner export.</p>
          )}
          <textarea
            data-testid="signature-output"
            aria-label="Collected owner signature JSON"
            readOnly
            rows={5}
            value={JSON.stringify(combined, null, 2)}
          />
        </details>
      )}
    </section>
  );
}
