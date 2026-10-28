import { useLayoutEffect, useRef, useState, type DragEvent } from "react";
import {
  proposalNonceRelation,
  validateOwnerSignatures,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import type { Address } from "viem";
import { Icon } from "../Icon.js";
import { downloadJson } from "../proposals.js";
import {
  createProposalApprovalHandoff,
  parseProposalApprovalHandoff,
  PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION,
} from "../proposal-approval-handoff.js";
import { AppError } from "../api.js";
import { mergeApprovalEntries, verifyApprovalFiles, type ApprovalFile } from "./approval-files.js";
import { AddressIdentity } from "./AddressIdentity.js";
import "./ApprovalCollection.css";

export interface ApprovalCollectionProps {
  proposal: SafeProposal;
  inspection?: ProposalInspectionSnapshot | undefined;
  ownSignature?: OwnerSignature | undefined;
  connectedOwner?: Address | undefined;
  entries: readonly OwnerSignature[];
  onEntriesChange: (entries: OwnerSignature[]) => void;
  disabled?: boolean | undefined;
  compact?: boolean | undefined;
  onBusyChange?: (busy: boolean) => void;
  onExport?: (entries: readonly OwnerSignature[]) => void;
  onExportProposal?: (() => void) | undefined;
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

function ownerAlias(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`.toLowerCase();
}

export function ApprovalCollection(props: ApprovalCollectionProps) {
  const { proposal, inspection, ownSignature, disabled = false } = props;
  const current = snapshotFor(proposal, inspection);
  const [expanded, setExpanded] = useState(!props.compact);
  const [rosterExpanded, setRosterExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<{ text: string; quiet: boolean }>();
  const [dragging, setDragging] = useState(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const live = useRef(props);
  live.current = props;
  const entries = props.entries;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const snapshotKey = snapshotIdentity(current);
  const available = current !== undefined;
  const nonceRelation = current
    ? proposalNonceRelation(proposal.transaction.nonce, current.nonce)
    : undefined;
  const nonceCurrent = nonceRelation === "current" && current?.nonceMatches === true;
  const combined = ownSignature
    ? [ownSignature, ...entries.filter((entry) => entry.owner !== ownSignature.owner)]
    : entries;
  const included = current ? combined.filter((entry) => current.owners.includes(entry.owner)) : [];
  const quorumCollected = current !== undefined && included.length >= current.threshold;
  // Colliding compact identities keep full visible addresses, including retained owners.
  const ownerAliases = new Map<string, Set<string>>();
  if (props.compact) {
    for (const owner of [...(current?.owners ?? []), ...combined.map((entry) => entry.owner)]) {
      const alias = ownerAlias(owner);
      const identities = ownerAliases.get(alias) ?? new Set<string>();
      identities.add(owner.toLowerCase());
      ownerAliases.set(alias, identities);
    }
  }

  function changeBusy(value: boolean) {
    setBusy(value);
    live.current.onBusyChange?.(value);
  }
  function tellError(value: string) {
    setError(value);
  }
  function tellMessage(value: string, quiet = false) {
    setMessage({ text: value, quiet });
  }

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      revision.current += 1;
      live.current.onBusyChange?.(false);
    };
  }, []);
  useLayoutEffect(() => {
    revision.current += 1;
    setBusy(false);
    live.current.onBusyChange?.(false);
  }, [proposal.safeTxHash, snapshotKey, disabled]);
  useLayoutEffect(() => {
    setMessage(undefined);
  }, [proposal.safeTxHash, snapshotKey]);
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
      const merged = mergeApprovalEntries(entriesRef.current, verified);
      live.current.onEntriesChange(merged);
      tellMessage(
        `${verified.length} ${verified.length === 1 ? "owner approval checked" : "owner approvals checked"}. Each owner counts once.`,
        true,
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
    live.current.onEntriesChange(entriesRef.current.filter((entry) => entry.owner !== owner));
    setError(undefined);
    tellMessage(
      stopped
        ? "Approval removed. The pending file action was stopped; try again to continue."
        : "Imported approval removed from this collection.",
    );
  }

  async function exportApprovals(format: "approvals" | "handoff") {
    if (disabled || busy || !current || included.length === 0) return;
    const token = ++revision.current;
    const hash = proposal.safeTxHash;
    const context = current;
    const originalOwn = ownSignature;
    changeBusy(true);
    setError(undefined);
    try {
      const isStale = () =>
        !mounted.current ||
        token !== revision.current ||
        live.current.proposal.safeTxHash !== hash ||
        live.current.disabled ||
        live.current.ownSignature !== originalOwn ||
        snapshotIdentity(snapshotFor(live.current.proposal, live.current.inspection)) !==
          snapshotKey;
      let verified: OwnerSignature[];
      try {
        verified = await validateOwnerSignatures(proposal, included, context.owners);
      } catch {
        if (!isStale())
          tellError(
            "The approvals could not be verified for this snapshot. Refresh the account check.",
          );
        return;
      }
      if (isStale()) return;
      try {
        downloadJson(
          `safu-${format === "handoff" ? "handoff" : "approvals"}-${hash.slice(2, 10)}.json`,
          format === "handoff" ? createProposalApprovalHandoff(proposal, verified) : verified,
        );
      } catch {
        if (!isStale())
          tellError("Could not download this file. The checked approvals were kept in this tab.");
        return;
      }
      live.current.onExport?.(verified);
      tellMessage(
        format === "handoff"
          ? "Proposal and approvals handoff downloaded. This does not execute the transaction."
          : "Approval file downloaded. This does not execute the transaction.",
      );
    } finally {
      if (mounted.current && token === revision.current) changeBusy(false);
    }
  }

  function exportSavedBackup() {
    if (disabled || busy || combined.length === 0) return;
    setError(undefined);
    try {
      // This is retained evidence, not the checked current-owner export above.
      // Opening the existing handoff format still requires fresh owner validation.
      const backup = parseProposalApprovalHandoff({
        schemaVersion: PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION,
        proposal,
        approvals: combined,
      });
      downloadJson(`safu-saved-approvals-${proposal.safeTxHash.slice(2, 10)}.json`, backup);
    } catch {
      setError("Could not download this backup. Saved approvals were kept in this review.");
      return;
    }
    live.current.onExport?.(combined);
    tellMessage(
      "Saved approval backup downloaded. Current owner eligibility must be checked again.",
    );
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (!busy) void importFiles(Array.from(event.dataTransfer.files));
  }

  function ownerRow(owner: Address, entry: OwnerSignature | undefined) {
    const own = ownSignature?.owner === owner;
    const member = current?.owners.includes(owner);
    return (
      <li
        key={owner}
        data-testid={entry ? "collected-approval" : "owner-approval"}
        data-owner={owner}
        data-current-owner={current ? String(member) : undefined}
      >
        <div className="collection-owner-identity">
          {props.compact ? (
            <details className="collection-owner-address" title={owner}>
              <summary aria-label={`Show full address for approval owner ${owner}`}>
                <AddressIdentity
                  chainId={proposal.chainId}
                  address={owner}
                  compact={ownerAliases.get(ownerAlias(owner))?.size === 1}
                />
                <Icon name="chevronDown" size={12} />
              </summary>
              <code className="collection-owner-exact">{owner}</code>
            </details>
          ) : (
            <code>{owner}</code>
          )}
          {entry && (
            <span className="collection-owner-source">
              {own ? "Signed in this tab" : "Imported approval"}
              {current
                ? member
                  ? " · Current owner"
                  : " · Not a current owner; excluded"
                : " · Ownership unknown"}
            </span>
          )}
        </div>
        {(props.connectedOwner === owner || member) && (
          <div className="collection-owner-badges">
            {props.connectedOwner === owner && (
              <span className="badge" data-testid="connected-owner">
                Connected wallet
              </span>
            )}
            {member && (
              <span
                className={`badge${entry ? " badge-positive" : ""}`}
                data-testid="owner-approval-status"
              >
                {entry ? "Approval collected" : "Not collected here"}
              </span>
            )}
          </div>
        )}
        {entry && !own && (
          <button
            type="button"
            className="text-button"
            data-testid="remove-approval"
            aria-label={`Remove imported approval from ${owner}`}
            onClick={() => remove(owner)}
          >
            Remove
          </button>
        )}
      </li>
    );
  }

  const exportControls = (
    <div
      className={`collection-actions${props.onExportProposal ? " collection-sharing" : ""}`}
      role={props.onExportProposal ? "group" : undefined}
      aria-label={props.onExportProposal ? "Share transaction" : undefined}
    >
      {(!props.onExportProposal || included.length > 0) && (
        <>
          <button
            className="button button-light"
            data-testid="export-handoff"
            type="button"
            disabled={disabled || busy || !available || included.length === 0}
            onClick={() => void exportApprovals("handoff")}
          >
            {props.onExportProposal ? "Proposal + approvals" : "Download transaction"}
            <Icon name="arrowDown" />
          </button>
          <button
            className="text-button"
            data-testid="export-signature"
            type="button"
            disabled={disabled || busy || !available || included.length === 0}
            onClick={() => void exportApprovals("approvals")}
          >
            Approval files only
            <Icon name="arrowDown" />
          </button>
        </>
      )}
      {props.onExportProposal && (
        <button
          className="text-button"
          data-testid="export-proposal"
          type="button"
          onClick={props.onExportProposal}
        >
          Proposal only <Icon name="arrowDown" />
        </button>
      )}
      <p>
        {props.onExportProposal && included.length === 0 ? (
          "Proposal only contains no approvals."
        ) : (
          <>
            {current
              ? `Includes the transaction and approvals checked at block ${current.blockNumber}. Download before leaving; ownership can change.`
              : "Saved approvals remain in this tab. Current ownership is unknown."}
            {props.onExportProposal && " Proposal only contains no approvals."}
          </>
        )}
      </p>
    </div>
  );
  return (
    <section
      className={`approval-collection panel${props.compact ? " approval-collection-compact" : ""}`}
      aria-labelledby={props.compact ? undefined : "approval-collection-heading"}
      aria-label={props.compact ? "Approval files and owners" : undefined}
      aria-busy={busy}
    >
      {!props.compact && (
        <div className="collection-heading">
          <h2 id="approval-collection-heading">
            {quorumCollected ? "Approval files" : "Collect approvals"}
          </h2>
          <span
            className="collection-count badge badge-numeric"
            role="group"
            aria-label={
              available
                ? `Collected current-owner approvals: ${included.length}; required: ${current.threshold}`
                : `Saved approvals: ${combined.length}; current quorum unknown`
            }
            data-testid="approval-count"
          >
            {available ? `${included.length} / ${current.threshold}` : `${combined.length} saved`}
          </span>
        </div>
      )}
      {nonceRelation === "queued" && current && (
        <p className="collection-stale" data-testid="approval-queued">
          Queued nonce {proposal.transaction.nonce}; the Safe is currently at {current.nonce}.
          Collected approvals do not establish executability.
        </p>
      )}
      {nonceRelation === "stale" && current && (
        <p className="collection-stale" data-testid="approval-stale">
          This proposal uses consumed nonce {proposal.transaction.nonce}; the Safe is currently at{" "}
          {current.nonce}. Safu will not request another approval or execute it. Existing approval
          files remain available here.
        </p>
      )}
      {nonceRelation === "current" && !nonceCurrent && current && (
        <p className="collection-stale" data-testid="approval-stale">
          The account check reports inconsistent nonce evidence. Refresh before executing.
        </p>
      )}
      {props.connectedOwner && current && !current.owners.includes(props.connectedOwner) && (
        <p className="collection-connected-note" data-testid="connected-nonowner">
          Connected wallet <code>{props.connectedOwner}</code> is not an owner in this snapshot.
        </p>
      )}
      {props.connectedOwner && !current && (
        <p className="collection-connected-note">
          Connected wallet membership is unknown while account state is unavailable.
        </p>
      )}
      {combined.some((entry) => !current?.owners.includes(entry.owner)) && (
        <div className="collection-retained" data-testid="retained-approvals">
          {current && <h3>Excluded approvals</h3>}
          <ul
            className="collection-owners"
            aria-label={
              current
                ? "Approvals from former owners, excluded"
                : "Saved approvals with unknown ownership"
            }
          >
            {combined
              .filter((entry) => !current?.owners.includes(entry.owner))
              .map((entry) => ownerRow(entry.owner, entry))}
          </ul>
        </div>
      )}
      {(!props.compact || !current || !nonceCurrent) && (
        <p className="collection-context" data-testid="approval-snapshot">
          {current
            ? `Current owners checked at block ${current.blockNumber}. Threshold: ${current.threshold} of ${current.owners.length}.`
            : "Account state is unavailable. Saved signatures are kept; current ownership and threshold are unknown."}
        </p>
      )}
      {combined.length > included.length && (
        <div className="collection-backup">
          <button
            className={props.onExportProposal ? "text-button" : "button button-light"}
            data-testid="export-saved-approvals"
            type="button"
            disabled={disabled || busy}
            onClick={exportSavedBackup}
          >
            Download saved approval backup <Icon name="arrowDown" />
          </button>
          <p className="field-note">
            Includes this transaction and retained signatures. Current ownership is unverified.
          </p>
        </div>
      )}
      {busy && (
        <p className="collection-context" role="status">
          Processing approval files…
        </p>
      )}
      <details
        className="disclosure collection-manage"
        data-testid="collection-manage"
        open={!props.compact || expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary hidden={!props.compact}>Add approval files or view owners</summary>
        <div
          className={`collection-dropzone${dragging ? " dragging" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!disabled && !busy && available) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
        >
          <label htmlFor="approval-files">Add approval files</label>
          <span>Choose or drop JSON files from other owners. Files are checked locally.</span>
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
            Up to 16 files, 1 MiB total and 256 entries per import. Simulation shares the proposal
            and approval quorum with Safu’s read service.
          </span>
        </div>
        {current && (
          <details
            className="disclosure collection-roster"
            data-testid="owner-checklist"
            open={rosterExpanded}
            onToggle={(event) => setRosterExpanded(event.currentTarget.open)}
          >
            <summary>Current owners ({current.owners.length})</summary>
            <p className="collection-roster-note">
              This checklist shows approvals collected in this tab, not signatures held elsewhere.
            </p>
            <ul
              className="collection-owners"
              aria-label="Current owners and approvals collected here"
              tabIndex={0}
            >
              {current.owners.map((owner) =>
                ownerRow(
                  owner,
                  combined.find((entry) => entry.owner === owner),
                ),
              )}
            </ul>
          </details>
        )}
        {props.compact && included.length === 0 && !props.onExportProposal && exportControls}
      </details>
      {error && (
        <p className="message error-message" role="alert" data-testid="approval-error">
          {error}
        </p>
      )}
      {message && (
        <p
          className={message.quiet ? "field-note" : "message"}
          role="status"
          data-testid="approval-message"
        >
          {message.text}
        </p>
      )}
      {(!props.compact || included.length > 0 || props.onExportProposal !== undefined) &&
        exportControls}
      {combined.length > 0 && (
        <details className="disclosure collection-raw" data-testid="collection-raw">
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
