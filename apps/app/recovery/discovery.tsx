import { useEffect, useRef, useState, type MouseEvent } from "react";
import type {
  PublishedProposalsPage,
  PublishedEoaSignaturesPage,
} from "@safu/core/publication-history";
import { createRecoveryHandoff } from "./input.js";
import { download } from "./download.js";
import {
  readRecoveryHistory,
  parseRecoveryLink,
  matchesRecoveryLink,
  MAX_RECOVERY_LINK_LENGTH,
  type DiscoveredProposal,
  type RecoveryLinkTarget,
} from "./history.js";

const initialScope = {
  chainId: "",
  safe: "",
  proposalPublisher: "",
  approvalPublisher: "",
  fromBlock: "",
  toBlock: "",
};
const scopeFields = [
  ["chainId", "Chain ID", 16],
  ["safe", "Safe address", 42],
  ["proposalPublisher", "Proposal publisher address", 42],
  ["approvalPublisher", "EOA signature publisher address", 42],
  ["fromBlock", "From block (inclusive)", 78],
  ["toBlock", "To block (inclusive)", 78],
] as const;

function Coverage({ page }: { page: PublishedProposalsPage | PublishedEoaSignaturesPage }) {
  return (
    <div className="coverage">
      <h3>
        RPC-reported range · {page.scope.fromBlock}–{page.scope.toBlock}
      </h3>
      <p>Publisher unattested · current Safe authority unverified · not complete history</p>
      <dl className="fields">
        <dt>Range-end anchor</dt>
        <dd>
          {page.coverage.anchor.blockNumber} · {page.coverage.anchor.blockHash}
        </dd>
        <dt>Next possible height</dt>
        <dd>
          {page.coverage.nextFromBlock ?? "None (maximum height)"} — choose any next range
          explicitly
        </dd>
        <dt>Rejected publications</dt>
        <dd>{page.rejected.length}</dd>
        <dt>Duplicate records</dt>
        <dd>
          {page.duplicates.exact} exact / {page.duplicates.alternate} alternate
        </dd>
      </dl>
      <details>
        <summary>Range audit and references</summary>
        <pre>{JSON.stringify(page, null, 2)}</pre>
      </details>
    </div>
  );
}

export function PublicationDiscovery({ onOpen }: { onOpen: (text: string) => void }) {
  const [scope, setScope] = useState(initialScope);
  const [rpc, setRpc] = useState("");
  const [link, setLink] = useState("");
  const [linkTarget, setLinkTarget] = useState<RecoveryLinkTarget>();
  const [linkError, setLinkError] = useState("");
  const [proposals, setProposals] = useState<PublishedProposalsPage>();
  const [selected, setSelected] = useState<DiscoveredProposal>();
  const [approvals, setApprovals] = useState<PublishedEoaSignaturesPage>();
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("No range requested. No network requests made.");
  const [error, setError] = useState("");
  const operation = useRef<AbortController | undefined>(undefined);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const selectionHeading = useRef<HTMLHeadingElement>(null);
  const linkHeading = useRef<HTMLHeadingElement>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const operationControl = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLButtonElement>(null);
  const pendingLink = Boolean(link.trim()) && !linkTarget;

  useEffect(() => {
    const stop = () => operation.current?.abort();
    window.addEventListener("pagehide", stop);
    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
    };
  }, []);

  useEffect(() => {
    if (!busy && restoreFocus.current) {
      const target = restoreFocus.current;
      restoreFocus.current = null;
      if (document.activeElement === document.body && target.isConnected && !target.disabled)
        target.focus();
    }
  }, [busy]);

  useEffect(() => {
    if (proposals || approvals) resultHeading.current?.focus();
  }, [proposals, approvals]);

  function cancel(event?: MouseEvent<HTMLButtonElement>) {
    restoreFocus.current =
      event && document.activeElement === event.currentTarget ? operationControl.current : null;
    operation.current?.abort();
    operation.current = undefined;
    setBusy("");
    setStatus("Cancelled. No further reads will start; late results are discarded.");
  }

  function invalidate(identity: boolean) {
    cancel();
    setProposals(undefined);
    setApprovals(undefined);
    if (identity) setSelected(undefined);
    setError("");
    setStatus("Scope changed. No automatic request; previous range results cleared.");
  }

  function applyLink() {
    invalidate(true);
    setLinkTarget(undefined);
    setLinkError("");
    try {
      const target = parseRecoveryLink(link);
      setScope({ ...scope, chainId: String(target.chainId), safe: target.safe });
      setLinkTarget(target);
      setStatus("Link target applied locally. Confirm publishers, range and RPC; no request made.");
      requestAnimationFrame(() => linkHeading.current?.focus());
    } catch {
      setLinkError(
        "Invalid transaction link. Use a Safu transaction path or HTTPS (loopback HTTP) link without credentials or query parameters.",
      );
    }
  }

  function clearLink() {
    invalidate(true);
    setLink("");
    setLinkTarget(undefined);
    setLinkError("");
    setStatus("Link target cleared. Check the editable scope before reading; no request made.");
    requestAnimationFrame(() => linkField.current?.focus());
  }

  async function scan(includeApprovals: boolean, control: HTMLButtonElement) {
    if (pendingLink) return;
    operationControl.current = control;
    restoreFocus.current = null;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
    setBusy(
      includeApprovals ? "Reading EOA publication range…" : "Reading proposal publication range…",
    );
    setError("");
    setApprovals(undefined);
    setProposals(undefined);
    if (!includeApprovals) setSelected(undefined);
    try {
      if (
        !/^[1-9][0-9]{0,15}$/.test(scope.chainId) ||
        (includeApprovals && (!selected || !matchesRecoveryLink(linkTarget, selected.proposal)))
      )
        throw new Error("Invalid scope");
      const page = await readRecoveryHistory(
        { ...scope, chainId: Number(scope.chainId) },
        rpc,
        signal,
        includeApprovals ? selected : undefined,
      );
      signal.throwIfAborted();
      if (operation.current !== controller) return;
      if ("publications" in page) setProposals(page);
      else setApprovals(page);
      setStatus(
        "Explicit range checked against this RPC only. Coverage and current authority remain limited.",
      );
    } catch {
      if (operation.current === controller) {
        setError(
          signal.aborted
            ? "Range timed out. No successful page retained; retry explicitly."
            : "Range refused. Check the chain, addresses, one-to-ten-block range, endpoint/CORS and resource limits. No successful page retained.",
        );
        setStatus("A refused range is not an empty range or evidence of no pending work.");
      }
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setBusy("");
      }
    }
  }

  function openSelection() {
    if (!selected || busy || pendingLink || !matchesRecoveryLink(linkTarget, selected.proposal))
      return;
    try {
      const value = createRecoveryHandoff(selected.proposal, approvals?.approvals ?? []);
      onOpen(JSON.stringify(value));
    } catch {
      setError("Could not prepare the selected transaction. No handoff opened.");
    }
  }

  const page = approvals ?? proposals;
  return (
    <section className="panel" aria-labelledby="discovery-title">
      <div className="section-title">
        <span className="step">1</span>
        <h2 id="discovery-title">Find published transactions</h2>
        <span className="tag">Explicit network reads</span>
      </div>
      <p>
        No proposal file required. Supply the known chain, Safe, both publisher addresses and one to
        ten blocks. Nothing is discovered automatically; no publisher is publicly deployed by this
        feature.
      </p>
      <p className="muted">
        Publishers are permissionless and unattested. A valid proposal/signature is not an
        endorsement, current approval or pending queue. An empty range does not mean no pending
        transactions.
      </p>
      <details>
        <summary>Use a shared transaction link</summary>
        <label htmlFor="discovery-link">Shared transaction link or path</label>
        <input
          id="discovery-link"
          ref={linkField}
          value={link}
          maxLength={MAX_RECOVERY_LINK_LENGTH}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="discovery-link-help"
          onChange={(event) => {
            invalidate(true);
            setLink(event.target.value);
            setLinkTarget(undefined);
            setLinkError("");
          }}
        />
        <p id="discovery-link-help" className="muted">
          Only chain, Safe and transaction hash are used. The link host is never contacted or
          trusted. An approval fragment is a navigation hint, not a signature or owner authority.
          Publishers, block range and RPC must still be supplied explicitly.
        </p>
        <div className="actions">
          <button disabled={!link.trim()} onClick={applyLink}>
            Use transaction link
          </button>
          {(link || linkTarget) && (
            <button className="quiet" onClick={clearLink}>
              Clear link target
            </button>
          )}
        </div>
        {linkError && (
          <p className="error" role="alert">
            {linkError}
          </p>
        )}
      </details>
      {pendingLink && <p className="muted">Apply or clear the link before reading a range.</p>}
      {linkTarget && (
        <div className="selection">
          <h3 ref={linkHeading} tabIndex={-1}>
            Link target
          </h3>
          <dl className="fields">
            <dt>Chain</dt>
            <dd>{linkTarget.chainId}</dd>
            <dt>Safe</dt>
            <dd>{linkTarget.safe}</dd>
            <dt>Safe transaction hash</dt>
            <dd>{linkTarget.safeTxHash}</dd>
          </dl>
          <p className="muted">
            Chain and Safe below are fixed by this link. Clear the link target to edit them. Only a
            matching canonical proposal can be selected; no current authority is inferred.
          </p>
        </div>
      )}
      <div className="scope-grid">
        {scopeFields.map(([field, label, maximum]) => (
          <div key={field}>
            <label htmlFor={`discovery-${field}`}>{label}</label>
            <input
              id={`discovery-${field}`}
              value={scope[field]}
              maxLength={maximum}
              spellCheck={false}
              autoComplete="off"
              readOnly={Boolean(linkTarget) && (field === "chainId" || field === "safe")}
              onChange={(event) => {
                if (linkTarget && (field === "chainId" || field === "safe")) return;
                invalidate(field !== "fromBlock" && field !== "toBlock");
                setScope({ ...scope, [field]: event.target.value });
              }}
            />
          </div>
        ))}
      </div>
      <label htmlFor="discovery-rpc">Discovery RPC URL</label>
      <input
        id="discovery-rpc"
        type="password"
        value={rpc}
        maxLength={2048}
        spellCheck={false}
        autoComplete="off"
        placeholder="https://… or http://127.0.0.1:8545"
        onChange={(event) => {
          invalidate(true);
          setRpc(event.target.value);
        }}
        aria-describedby="discovery-rpc-help"
      />
      <p id="discovery-rpc-help" className="muted">
        Use HTTPS, or HTTP on localhost or 127.0.0.1. Use a public/browser-safe endpoint with CORS;
        never a private service credential. The provider sees your IP and selected scope. The URL
        stays in this tab, never downloads. At most 28 read-only calls, 1 MiB per response, 4 MiB
        total and 25 seconds per explicit page; no retries, redirects, cookies or backfill.
      </p>
      <p className="muted">
        Each page additionally permits 32 matching logs, eight receipts and 1 MiB compact result
        data. A busy/spammed single block may exceed these bounds; failure never becomes an empty
        result. Changing only the block range keeps your explicitly selected proposal for a separate
        approval range.
      </p>
      <div className="actions">
        <button
          disabled={Boolean(busy) || !rpc.trim() || pendingLink}
          onClick={(event) => void scan(false, event.currentTarget)}
        >
          Read proposal range
        </button>
        {selected && (
          <button
            disabled={Boolean(busy) || !rpc.trim() || pendingLink}
            onClick={(event) => void scan(true, event.currentTarget)}
          >
            Read signatures for selected proposal
          </button>
        )}
        {busy && (
          <button className="quiet" onClick={cancel}>
            Cancel range
          </button>
        )}
      </div>
      <div className="status" role="status" aria-live="polite">
        {busy || status}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {selected && (
        <div className="selection">
          <h3 ref={selectionHeading} tabIndex={-1}>
            Explicitly selected proposal
          </h3>
          <p>
            Nonce {selected.proposal.transaction.nonce} ·{" "}
            <span className="hash">{selected.proposal.safeTxHash}</span>
          </p>
          <p className="muted">
            Retained selection, not a current-state observation. Changing chain, Safe, either
            publisher or RPC clears it.
          </p>
          <p>
            {approvals
              ? `${approvals.approvals.length} historical EOA signature(s) recovered in this range.`
              : "No signature range attached to this selection."}{" "}
            No owner authority is inferred.
          </p>
          <div className="actions">
            <button disabled={Boolean(busy) || pendingLink} onClick={openSelection}>
              {approvals?.approvals.length
                ? "Review proposal and signatures offline"
                : "Review selected proposal offline"}
            </button>
            <button
              className="quiet"
              disabled={Boolean(busy)}
              onClick={() => {
                setSelected(undefined);
                setApprovals(undefined);
              }}
            >
              Clear selection
            </button>
          </div>
        </div>
      )}
      {page && (
        <div className="discovery-results">
          <h3 ref={resultHeading} tabIndex={-1}>
            Bounded discovery result
          </h3>
          {proposals && (
            <>
              <p>
                {proposals.publications.length} valid proposal(s) in this RPC-reported range.
                Competing proposals remain separate choices.
              </p>
              {linkTarget && (
                <p className="muted">
                  {proposals.publications.some((entry) =>
                    matchesRecoveryLink(linkTarget, entry.proposal),
                  )
                    ? "A canonical proposal matches the link target. Select it explicitly below."
                    : "No proposal matches the link target in this bounded page. This is not proof of absence; choose any further range explicitly."}
                </p>
              )}
              <ul className="publication-list">
                {proposals.publications.map((entry) => (
                  <li key={entry.proposal.safeTxHash}>
                    <p>
                      Nonce {entry.proposal.transaction.nonce} ·{" "}
                      <span className="hash">{entry.proposal.safeTxHash}</span>
                    </p>
                    <button
                      className="quiet"
                      disabled={
                        Boolean(busy) ||
                        pendingLink ||
                        !matchesRecoveryLink(linkTarget, entry.proposal)
                      }
                      onClick={() => {
                        if (pendingLink || !matchesRecoveryLink(linkTarget, entry.proposal)) return;
                        setSelected(entry);
                        setApprovals(undefined);
                        requestAnimationFrame(() => selectionHeading.current?.focus());
                      }}
                    >
                      Select proposal {entry.proposal.safeTxHash.slice(0, 10)}…
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <Coverage page={page} />
          <div className="actions">
            <button
              className="quiet"
              onClick={() => {
                try {
                  download(page, "safu-publication-range.json");
                } catch {
                  setError("Range export exceeds the 1 MiB file limit; nothing downloaded.");
                }
              }}
            >
              Download bounded range audit
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
